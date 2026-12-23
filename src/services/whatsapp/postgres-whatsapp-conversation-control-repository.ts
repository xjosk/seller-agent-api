import type { PoolClient } from 'pg';
import type { ConversationPageQuery } from '../../models/whatsapp-conversation-admin.model.js';
import type { WhatsAppAuxiliaryWebhookEvent, WhatsAppContact, WhatsAppMessage } from '../../models/whatsapp-webhook.model.js';
import { queryRows, withTransaction, type PostgresPool } from '../database/postgres-database.js';

export interface WhatsAppScope {
  readonly businessId: string;
  readonly phoneNumberId: string;
}

export interface WhatsAppAlias {
  readonly kind: 'BSUID' | 'PHONE';
  readonly value: string;
}

type Mode = 'BOT_ACTIVE' | 'HUMAN_ACTIVE';

export interface WhatsAppControl {
  readonly id: string;
  readonly mode: Mode;
  readonly revision: string;
  readonly legacySenderId: string | null;
  readonly resumedAt?: Date | null;
}

export interface WhatsAppControlCommand {
  readonly conversationId: string;
  readonly expectedRevision: string;
  readonly operationId: string;
  readonly actor: string;
  readonly mode: Mode;
  readonly reason: string;
}

export class WhatsAppControlError extends Error {
  constructor(readonly status: 403 | 404 | 409, message: string) {
    super(message);
  }
}

const controlColumns = 'id, mode, revision, legacy_sender_id AS "legacySenderId"';
const resolverColumns = `${controlColumns}, resumed_at AS "resumedAt"`;

const summaryColumns = `
  c.id, c.mode,
  COALESCE(customer.custom_name, profile.name, sender.display_name) AS label,
  GREATEST(c.mode_changed_at, activity.at) AS "lastActivityAt",
  sends.started AS "startedSends", sends.uncertain AS "uncertainSends"
`;
const summaryJoins = `
  LEFT JOIN whatsapp_senders sender ON sender.whatsapp_sender_id = c.legacy_sender_id
  LEFT JOIN customers customer ON customer.whatsapp_sender_id = c.legacy_sender_id
    AND customer.archived_at IS NULL
  LEFT JOIN LATERAL (
    SELECT NULLIF(btrim(e.data #>> '{contact,profile,name}'), '') AS name
    FROM whatsapp_conversation_events e
    WHERE e.conversation_id = c.id AND e.type = 'MESSAGE_CREATED'
      AND NULLIF(btrim(e.data #>> '{contact,profile,name}'), '') IS NOT NULL
    ORDER BY e.id DESC LIMIT 1
  ) profile ON TRUE
  CROSS JOIN LATERAL (
    SELECT max(m.received_at) AS at
    FROM whatsapp_conversation_messages m WHERE m.conversation_id = c.id
  ) activity
  CROSS JOIN LATERAL (
    SELECT count(*) FILTER (WHERE a.state = 'STARTED')::int AS started,
      count(*) FILTER (WHERE a.state = 'UNCERTAIN')::int AS uncertain
    FROM whatsapp_agent_jobs j JOIN whatsapp_agent_attempts a ON a.job_id = j.id
    WHERE j.conversation_id = c.id AND a.state IN ('STARTED', 'UNCERTAIN')
  ) sends
`;

function page<T extends { id: string }>(rows: readonly T[], limit: number) {
  const items = rows.slice(0, limit);
  return { items, nextCursor: rows.length > limit ? items.at(-1)?.id ?? null : null };
}

function senderAliases(phone: string | undefined, userId: string | undefined): WhatsAppAlias[] {
  const aliases: WhatsAppAlias[] = [];
  if (userId?.trim()) aliases.push({ kind: 'BSUID', value: userId });
  if (phone && /^[1-9]\d{5,14}$/.test(phone)) aliases.push({ kind: 'PHONE', value: phone });
  return aliases;
}

interface InboundEvent {
  readonly message: WhatsAppMessage;
  readonly contact: WhatsAppContact | undefined;
  readonly eligible: boolean;
}

export class PostgresWhatsAppConversationControlRepository {
  constructor(
    private readonly pool: PostgresPool,
    readonly scope: WhatsAppScope,
  ) {}

  async listAdminConversations({ cursor, limit }: ConversationPageQuery) {
    const rows = await queryRows<{ id: string }>(this.pool, `
      SELECT ${summaryColumns}
      FROM whatsapp_conversations c ${summaryJoins}
      WHERE c.business_id = $1 AND c.phone_number_id = $2 AND ($3::bigint IS NULL OR c.id < $3)
      ORDER BY c.id DESC LIMIT $4
    `, [this.scope.businessId, this.scope.phoneNumberId, cursor ?? null, limit + 1]);
    return page(rows, limit);
  }

  async findAdminConversation(id: string) {
    const [row] = await queryRows(this.pool, `
      SELECT ${summaryColumns}, c.revision, c.pause_reason AS "pauseReason",
        CASE WHEN c.mode = 'HUMAN_ACTIVE' THEN c.mode_changed_at END AS "pausedAt",
        c.last_human_message_at AS "lastHumanMessageAt", c.resumed_at AS "resumedAt",
        COALESCE(n.status, 'UNVALIDATED') AS "numberStatus", n.reason AS "numberReason"
      FROM whatsapp_conversations c ${summaryJoins}
      LEFT JOIN whatsapp_number_automation n ON n.business_id = c.business_id AND n.phone_number_id = c.phone_number_id
      WHERE c.business_id = $1 AND c.phone_number_id = $2 AND c.id = $3
    `, [this.scope.businessId, this.scope.phoneNumberId, id]);
    return row ?? null;
  }

  listAdminMessages(id: string, query: ConversationPageQuery) {
    return this.listAdminConversationEntries(id, query, `
      SELECT m.id, COALESCE(m.provider_at, m.received_at) AS at, m.direction, m.origin, m.type,
        CASE WHEN m.type = 'text' THEN m.content->>'text'
          WHEN m.type IN ('image', 'document') THEN COALESCE(m.content->>'caption', m.content->>'text') END AS text,
        m.decision AS status
      FROM whatsapp_conversation_messages m
      WHERE m.conversation_id = c.id AND ($4::bigint IS NULL OR m.id < $4)
      ORDER BY m.id DESC LIMIT $5
    `);
  }

  listAdminControlHistory(id: string, query: ConversationPageQuery) {
    return this.listAdminConversationEntries(id, query, `
      SELECT h.id, h.previous_mode AS "previousMode", h.new_mode AS "newMode",
        h.revision, h.actor, h.reason, h.changed_at AS at
      FROM whatsapp_conversation_control_history h
      WHERE h.conversation_id = c.id AND ($4::bigint IS NULL OR h.id < $4)
      ORDER BY h.id DESC LIMIT $5
    `);
  }

  private async listAdminConversationEntries(id: string, { cursor, limit }: ConversationPageQuery, entries: string) {
    const rows = await queryRows<{ id: string | null }>(this.pool, `
      SELECT entry.* FROM whatsapp_conversations c
      LEFT JOIN LATERAL (${entries}) entry ON TRUE
      WHERE c.business_id = $1 AND c.phone_number_id = $2 AND c.id = $3
      ORDER BY entry.id DESC
    `, [this.scope.businessId, this.scope.phoneNumberId, id, cursor ?? null, limit + 1]);
    if (!rows.length) return null;
    return page(rows.filter((row): row is { id: string } => row.id !== null), limit);
  }

  async recordAdministrativeNotice(
    client: PoolClient, folio: string, eventType: string, text: string, externalId: string | null,
  ): Promise<void> {
    const { businessId, phoneNumberId } = this.scope;
    const [event] = await queryRows<{ id: string; conversation_id: string | null }>(client, `
      INSERT INTO whatsapp_conversation_events
        (business_id, phone_number_id, conversation_id, type, semantic_key, data, result)
      SELECT $1, $2, c.id, 'ADMIN_NOTIFICATION', $3,
        jsonb_build_object('senderId', o.whatsapp_sender_id, 'text', $4::text, 'externalId', $5::text), 'CONFIRMED'
      FROM whatsapp_reservation_orders o
      LEFT JOIN whatsapp_conversations c ON c.business_id = $1 AND c.phone_number_id = $2 AND (
        c.legacy_sender_id = o.whatsapp_sender_id OR 'conversation:' || c.id::text = o.whatsapp_sender_id
      )
      WHERE o.folio = $6
      ON CONFLICT DO NOTHING RETURNING id, conversation_id
    `, [businessId, phoneNumberId, `${folio}:${eventType}`, text, externalId, folio]);
    if (event?.conversation_id) {
      await this.writeAdministrativeMessages(client, event.conversation_id, [event.id]);
    }
  }

  private async writeAdministrativeMessages(client: PoolClient, conversationId: string, events: readonly string[]) {
    await client.query(`
      INSERT INTO whatsapp_conversation_messages
        (conversation_id, meta_message_id, direction, origin, type, content, received_at, decision)
      SELECT $1, data->>'externalId', 'OUTBOUND', 'ADMIN_NOTIFICATION', 'text',
        jsonb_build_object('text', data->>'text'), received_at, 'CONFIRMED'
      FROM whatsapp_conversation_events WHERE id = ANY($2::bigint[])
      ON CONFLICT (conversation_id, meta_message_id) DO NOTHING
    `, [conversationId, events]);
  }

  receiveMessage(
    { message, contact, eligible }: InboundEvent,
    hasActiveThread: (threadId: string) => Promise<boolean>,
  ): Promise<boolean> {
    return withTransaction(this.pool, async (client) => {
      const { businessId, phoneNumberId } = this.scope;
      const data = JSON.stringify({ message, contact });
      const [event] = await queryRows<{ id: string }>(client, `
        INSERT INTO whatsapp_conversation_events
          (business_id, phone_number_id, type, semantic_key, data, result)
        VALUES ($1, $2, 'MESSAGE_CREATED', $3, $4, 'RECEIVED')
        ON CONFLICT DO NOTHING RETURNING id
      `, [businessId, phoneNumberId, message.id, data]);
      if (!event) return false;
      const aliases = senderAliases(message.from, message.from_user_id);
      const control = await this.resolve(client, aliases, this.findLegacy(client, hasActiveThread));
      const [number] = await queryRows<{ version: string }>(client, `
        SELECT version FROM whatsapp_number_automation
        WHERE business_id = $1 AND phone_number_id = $2 AND status = 'ENABLED' FOR SHARE
      `, [businessId, phoneNumberId]);
      const decision = !control ? 'IDENTITY_UNRESOLVED' : control.mode === 'HUMAN_ACTIVE'
        ? 'SUPPRESSED_HUMAN_MODE' : eligible && !control.resumedAt && number ? 'QUEUED' : 'INELIGIBLE';
      if (control) {
        if (control.legacySenderId) {
          const linked = await queryRows<{ id: string }>(client, `
            UPDATE whatsapp_conversation_events SET conversation_id = $1
            WHERE business_id = $2 AND phone_number_id = $3 AND conversation_id IS NULL
              AND type = 'ADMIN_NOTIFICATION' AND data->>'senderId' = $4 RETURNING id
          `, [control.id, businessId, phoneNumberId, control.legacySenderId]);
          if (linked.length) await this.writeAdministrativeMessages(client, control.id, linked.map(({ id }) => id));
        }
        const providerAt = new Date(Number(message.timestamp) * 1000);
        const [stored] = await queryRows<{ id: string }>(client, `
          INSERT INTO whatsapp_conversation_messages
            (conversation_id, meta_message_id, direction, origin, type, content, provider_at, decision)
          VALUES ($1, $2, 'INBOUND', 'CUSTOMER', $3, $4, $5, $6)
          ON CONFLICT (conversation_id, meta_message_id) DO NOTHING RETURNING id
        `, [control.id, message.id, message.type, JSON.stringify(message.text ? { text: message.text.body } :
          message.image ?? message.document ?? null),
          Number.isFinite(providerAt.getTime()) ? providerAt : null, decision]);
        if (decision === 'QUEUED' && stored && number) {
          await client.query(`
            INSERT INTO whatsapp_agent_jobs (conversation_id, message_id, expected_revision, expected_number_version)
            VALUES ($1, $2, $3, $4)
          `, [control.id, stored.id, control.revision, number.version]);
        }
      }
      await client.query('UPDATE whatsapp_conversation_events SET conversation_id = $2, result = $3 WHERE id = $1',
        [event.id, control?.id ?? null, decision]);
      return true;
    });
  }

  private findLegacy(
    client: PoolClient, hasActiveThread: (threadId: string) => Promise<boolean>,
  ): Parameters<PostgresWhatsAppConversationControlRepository['materialize']>[1] {
    const { businessId, phoneNumberId } = this.scope;
    return async (aliases) => {
        const phones = aliases.filter(({ kind }) => kind === 'PHONE').map(({ value }) => value);
        const userIds = aliases.filter(({ kind }) => kind === 'BSUID').map(({ value }) => value);
        const values = [...phones, ...userIds];
        const records = await queryRows<{ sender_id: string }>(client, `
          SELECT whatsapp_sender_id AS sender_id FROM whatsapp_senders
          WHERE whatsapp_sender_id NOT LIKE 'conversation:%' AND
            (whatsapp_sender_id = ANY($1) OR phone_number = ANY($2) OR meta_user_id = ANY($3))
          UNION SELECT whatsapp_sender_id FROM whatsapp_catalog_pages WHERE whatsapp_sender_id = ANY($1)
          UNION SELECT whatsapp_sender_id FROM whatsapp_catalog_numbering WHERE whatsapp_sender_id = ANY($1)
        `, [values, phones, userIds]);
        const senderIds = new Set(records.map(({ sender_id }) => sender_id));
        for (const value of values) {
          if (await hasActiveThread(`whatsapp:${value}`)) senderIds.add(value);
        }
        if (senderIds.size > 0 || aliases.length !== 1) return { senderIds: [...senderIds], ambiguous: false };
        const [schema] = await queryRows<{ checkpoints: string | null }>(client,
          "SELECT to_regclass('checkpoints')::text AS checkpoints");
        const [unlinked] = await queryRows<{ present: boolean }>(client, `
          SELECT EXISTS (
            SELECT 1 FROM (
              SELECT whatsapp_sender_id FROM whatsapp_senders
              UNION SELECT whatsapp_sender_id FROM whatsapp_catalog_pages
              UNION SELECT whatsapp_sender_id FROM whatsapp_catalog_numbering
              ${schema?.checkpoints ? `UNION SELECT substr(thread_id, length('whatsapp:') + 1)
                FROM checkpoints WHERE thread_id LIKE 'whatsapp:%'` : ''}
            ) legacy LEFT JOIN whatsapp_senders s USING (whatsapp_sender_id)
            WHERE legacy.whatsapp_sender_id NOT LIKE 'conversation:%'
              AND CASE WHEN $3 = 'PHONE' THEN s.phone_number IS NULL AND legacy.whatsapp_sender_id !~ '^[0-9]+$'
                ELSE s.meta_user_id IS NULL AND legacy.whatsapp_sender_id ~ '^[0-9]+$' END
              AND NOT EXISTS (
                SELECT 1 FROM whatsapp_conversations c
                WHERE c.business_id = $1 AND c.phone_number_id = $2
                  AND c.legacy_sender_id = legacy.whatsapp_sender_id
              )
          ) AS present
        `, [businessId, phoneNumberId, aliases[0]?.kind]);
        return { senderIds: [], ambiguous: unlinked?.present === true };
    };
  }

  async receiveDeliveryStatus(id: string, status: string, timestamp: string, data: unknown): Promise<void> {
    const { businessId, phoneNumberId } = this.scope;
    await this.pool.query(`
      WITH matched AS (
        SELECT j.conversation_id, a.job_id, a.action_key FROM whatsapp_agent_attempts a
        JOIN whatsapp_agent_jobs j ON j.id = a.job_id
        JOIN whatsapp_conversations c ON c.id = j.conversation_id
        WHERE c.business_id = $1 AND c.phone_number_id = $2 AND a.external_id = $5
      ), recorded AS (
        INSERT INTO whatsapp_conversation_events
          (business_id, phone_number_id, conversation_id, type, semantic_key, data, result)
        VALUES ($1, $2, (SELECT min(conversation_id) FROM matched HAVING count(*) = 1),
          'DELIVERY_STATUS', $3, $4, 'RECORDED')
        ON CONFLICT DO NOTHING RETURNING conversation_id
      )
      UPDATE whatsapp_agent_attempts a SET result = COALESCE(a.result, '{}'::jsonb) ||
        jsonb_build_object('delivery_statuses', COALESCE(a.result->'delivery_statuses', '{}'::jsonb)
          || jsonb_build_object($6::text, $7::text))
      FROM matched m JOIN recorded r USING (conversation_id)
      WHERE a.job_id = m.job_id AND a.action_key = m.action_key
        AND COALESCE((a.result->'delivery_statuses'->>$6)::numeric, -1) <= $7::numeric
    `, [businessId, phoneNumberId, JSON.stringify([id, status, timestamp]), JSON.stringify(data), id, status, timestamp]);
  }

  receiveAuxiliaryEvent(
    event: WhatsAppAuxiliaryWebhookEvent,
    hasActiveThread: (threadId: string) => Promise<boolean>,
  ): Promise<void> {
    const { businessId, phoneNumberId } = this.scope;
    return withTransaction(this.pool, async (client) => {
      const message = 'message' in event ? event.message : undefined;
      const [record] = await queryRows<{ id: string }>(client, `
        INSERT INTO whatsapp_conversation_events
          (business_id, phone_number_id, type, semantic_key, data, result)
        VALUES ($1, $2, $3, $4, $5, 'RECORDED')
        ON CONFLICT DO NOTHING RETURNING id
      `, [businessId, phoneNumberId, event.kind, message?.id ?? 'history',
        JSON.stringify(message ? { message } : {})]);
      if (!record || !message) return;

      if (event.kind === 'SYSTEM' && message.system?.previous_user_id && message.system.user_id &&
        ['user_changed_number', 'user_changed_user_id'].includes(message.system.type)) {
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))', [businessId, phoneNumberId]);
        const aliases = senderAliases(message.system.wa_id, message.system.user_id);
        const [linked] = await queryRows<{ id: string }>(client, `
          SELECT conversation_id AS id FROM whatsapp_conversation_aliases
          WHERE business_id = $1 AND phone_number_id = $2 AND kind = 'BSUID' AND value = $3
        `, [businessId, phoneNumberId, message.system.previous_user_id]);
        if (!linked) return;
        const [conflict] = await queryRows(client, `
          SELECT 1 FROM whatsapp_conversation_aliases
          JOIN unnest($4::text[], $5::text[]) AS input(input_kind, input_value)
            ON kind = input_kind AND value = input_value
          WHERE business_id = $1 AND phone_number_id = $2 AND conversation_id <> $3
        `, [businessId, phoneNumberId, linked.id, aliases.map(({ kind }) => kind), aliases.map(({ value }) => value)]);
        if (!conflict) {
          await client.query(`
            INSERT INTO whatsapp_conversation_aliases (business_id, phone_number_id, kind, value, conversation_id)
            SELECT $1, $2, kind, value, $3 FROM unnest($4::text[], $5::text[]) AS input(kind, value)
            ON CONFLICT DO NOTHING
          `, [businessId, phoneNumberId, linked.id, aliases.map(({ kind }) => kind), aliases.map(({ value }) => value)]);
        }
        await client.query('UPDATE whatsapp_conversation_events SET conversation_id = $2, result = $3 WHERE id = $1',
          [record.id, linked.id, conflict ? 'IDENTITY_CONFLICT' : 'ALIASES_LINKED']);
        return;
      }

      if (event.kind !== 'BUSINESS_APP') return;
      const control = await this.resolve(client, senderAliases(message.to, message.to_user_id),
        this.findLegacy(client, hasActiveThread));
      if (!control) {
        await client.query("UPDATE whatsapp_conversation_events SET result = 'IDENTITY_UNRESOLVED' WHERE id = $1", [record.id]);
        return;
      }
      const providerAt = new Date(Number(message.timestamp) * 1000);
      const [stored] = await queryRows(client, `
        INSERT INTO whatsapp_conversation_messages
          (conversation_id, meta_message_id, direction, origin, type, content, provider_at, decision)
        SELECT $1, $2, 'OUTBOUND', 'BUSINESS_APP', $3, $4, $5, 'CONFIRMED'
        WHERE NOT EXISTS (
          SELECT 1 FROM whatsapp_agent_attempts a JOIN whatsapp_agent_jobs j ON j.id = a.job_id
          WHERE j.conversation_id = $1 AND a.external_id = $2
        )
        ON CONFLICT (conversation_id, meta_message_id) DO NOTHING RETURNING id
      `, [control.id, message.id, message.type, JSON.stringify(message.text ? { text: message.text.body } :
        message.image ?? message.document ?? null), Number.isFinite(providerAt.getTime()) ? providerAt : null]);
      const result = !stored ? 'ALREADY_CORRELATED' : control.resumedAt ? 'ORDER_AMBIGUOUS' : 'RECORDED';
      await client.query('UPDATE whatsapp_conversation_events SET conversation_id = $2, result = $3 WHERE id = $1',
        [record.id, control.id, result]);
      if (!stored) return;

      const [updated] = await queryRows<{ revision: string }>(client, `
        UPDATE whatsapp_conversations SET mode = 'HUMAN_ACTIVE', revision = revision + 1,
          last_human_message_at = GREATEST(last_human_message_at, clock_timestamp()),
          mode_changed_at = CASE WHEN mode = 'BOT_ACTIVE' THEN clock_timestamp() ELSE mode_changed_at END,
          mode_changed_by = CASE WHEN mode = 'BOT_ACTIVE' THEN 'whatsapp_business_app' ELSE mode_changed_by END,
          pause_reason = COALESCE(pause_reason, 'BUSINESS_APP')
        WHERE id = $1 RETURNING revision
      `, [control.id]);
      if (!updated) throw new Error('WhatsApp echo control transition failed');
      await client.query(`
        INSERT INTO whatsapp_conversation_control_history
          (conversation_id, previous_mode, new_mode, revision, actor, reason)
        VALUES ($1, $2, 'HUMAN_ACTIVE', $3, 'whatsapp_business_app', $4)
      `, [control.id, control.mode, updated.revision, result === 'ORDER_AMBIGUOUS' ? result : 'BUSINESS_APP']);
      await this.invalidateConversationWork(client, control.id, updated.revision);
    });
  }

  private async invalidateConversationWork(client: PoolClient, id: string, revision: string): Promise<void> {
    await client.query(`
      UPDATE whatsapp_agent_jobs SET state = 'CANCELLED'
      WHERE conversation_id = $1 AND expected_revision < $2 AND state IN ('PENDING', 'RUNNING')
    `, [id, revision]);
    await client.query(`
      UPDATE whatsapp_agent_attempts a SET state = 'DISCARDED', updated_at = now()
      FROM whatsapp_agent_jobs j
      WHERE a.job_id = j.id AND j.conversation_id = $1 AND a.revision < $2 AND a.state = 'PREPARED'
    `, [id, revision]);
  }

  materialize(aliases: readonly WhatsAppAlias[], findLegacy: (aliases: readonly WhatsAppAlias[]) => Promise<{
    readonly senderIds: readonly string[];
    readonly ambiguous: boolean;
  }>): Promise<WhatsAppControl | null> {
    return withTransaction(this.pool, (client) => this.resolve(client, aliases, findLegacy));
  }

  async resolve(
    client: PoolClient,
    aliases: readonly WhatsAppAlias[],
    findLegacy: Parameters<PostgresWhatsAppConversationControlRepository['materialize']>[1],
  ): Promise<WhatsAppControl | null> {
    if (!aliases.length) return null;
    const { businessId, phoneNumberId } = this.scope;
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))', [businessId, phoneNumberId]);
    const matches = await queryRows<WhatsAppControl>(client, `
      SELECT ${resolverColumns} FROM whatsapp_conversations
      WHERE id IN (
        SELECT conversation_id FROM whatsapp_conversation_aliases
        JOIN unnest($3::text[], $4::text[]) AS input(input_kind, input_value)
          ON kind = input_kind AND value = input_value
        WHERE business_id = $1 AND phone_number_id = $2
      ) FOR UPDATE
    `, [businessId, phoneNumberId, aliases.map(({ kind }) => kind), aliases.map(({ value }) => value)]);
    if (matches.length > 1) return null;

    const [known] = await queryRows<{ count: string }>(client, `
      SELECT count(*) FROM whatsapp_conversation_aliases
      JOIN unnest($3::text[], $4::text[]) AS input(input_kind, input_value)
        ON kind = input_kind AND value = input_value
      WHERE business_id = $1 AND phone_number_id = $2
    `, [businessId, phoneNumberId, aliases.map(({ kind }) => kind), aliases.map(({ value }) => value)]);
    if (matches[0] && Number(known?.count) === aliases.length) return matches[0];
    const legacy = await findLegacy(aliases);
    const ownedElsewhere = await queryRows<{ legacy_sender_id: string }>(client, `
      SELECT legacy_sender_id FROM whatsapp_conversations WHERE legacy_sender_id = ANY($1::text[])
        AND (business_id, phone_number_id) <> ($2, $3)
    `, [legacy.senderIds, businessId, phoneNumberId]);
    const otherSenderIds = new Set(ownedElsewhere.map(({ legacy_sender_id }) => legacy_sender_id));
    const legacyIds = [...new Set(legacy.senderIds)].filter((id) => !otherSenderIds.has(id));
    let [control] = matches;
    if (legacyIds.length > 1 || legacy.ambiguous ||
      (control && legacyIds.length === 1 && control.legacySenderId !== legacyIds[0])) return null;

    if (!control) {
      const requestedLegacy = legacyIds[0] ?? null;
      const create = (senderId: string | null) => queryRows<WhatsAppControl>(client, `
        INSERT INTO whatsapp_conversations (
          business_id, phone_number_id, customer_id, legacy_sender_id, mode, mode_changed_by, pause_reason
        ) VALUES ($1, $2, gen_random_uuid()::text, $3, $4, 'system', $5)
        ON CONFLICT (legacy_sender_id) DO NOTHING
        RETURNING ${controlColumns}
      `, [businessId, phoneNumberId, senderId, senderId === null ? 'BOT_ACTIVE' : 'HUMAN_ACTIVE',
        senderId === null ? null : 'EXISTING_CHAT']);
      let [created] = await create(requestedLegacy);
      if (!created) {
        [control] = await queryRows<WhatsAppControl>(client, `
          SELECT ${controlColumns} FROM whatsapp_conversations
          WHERE business_id = $1 AND phone_number_id = $2 AND legacy_sender_id = $3 FOR UPDATE
        `, [businessId, phoneNumberId, requestedLegacy]);
        // Legacy storage is unscoped and can only be adopted by one conversation.
        if (!control) [created] = await create(null);
      }
      if (created) {
        await client.query(`
          INSERT INTO whatsapp_conversation_control_history (conversation_id, new_mode, revision, actor, reason)
          VALUES ($1, $2, 0, 'system', $3)
        `, [created.id, created.mode, created.legacySenderId === null ? null : 'EXISTING_CHAT']);
        control = created;
      }
      if (!control) throw new Error('WhatsApp conversation could not be materialized');
    }

    for (const { kind, value } of aliases) {
      await client.query(`
        INSERT INTO whatsapp_conversation_aliases (business_id, phone_number_id, kind, value, conversation_id)
        VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING
      `, [businessId, phoneNumberId, kind, value, control.id]);
    }
    return control;
  }

  async changeMode(
    command: WhatsAppControlCommand,
    authorize: (scope: WhatsAppScope, command: WhatsAppControlCommand) => Promise<boolean>,
  ): Promise<WhatsAppControl> {
    if (!await authorize(this.scope, command)) throw new WhatsAppControlError(403, 'WhatsApp control command forbidden');
    const { businessId, phoneNumberId } = this.scope;
    const { conversationId, operationId, mode, reason, actor, expectedRevision } = command;
    const request = JSON.stringify({ conversationId, mode, reason, actor, expectedRevision });
    return withTransaction(this.pool, async (client) => {
      // Operation IDs are unique across conversations in this scope.
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))', [businessId, phoneNumberId]);
      const [control] = await queryRows<WhatsAppControl>(client, `
        SELECT ${controlColumns} FROM whatsapp_conversations
        WHERE business_id = $1 AND phone_number_id = $2 AND id = $3 FOR UPDATE
      `, [businessId, phoneNumberId, conversationId]);
      if (!control) throw new WhatsAppControlError(404, 'WhatsApp conversation not found');
      const [previous] = await queryRows<{ same: boolean; result: WhatsAppControl }>(client, `
        SELECT request = $4::jsonb AS same, result FROM whatsapp_conversation_control_operations
        WHERE business_id = $1 AND phone_number_id = $2 AND operation_id = $3
      `, [businessId, phoneNumberId, operationId, request]);
      if (previous) {
        if (!previous.same) throw new WhatsAppControlError(409, 'WhatsApp control operation ID conflict');
        return previous.result;
      }
      if (control.revision !== expectedRevision) throw new WhatsAppControlError(409, 'Stale WhatsApp conversation revision');

      let result = control;
      if (control.mode !== mode) {
        const [updated] = await queryRows<WhatsAppControl>(client, `
          UPDATE whatsapp_conversations SET
            mode = $2, revision = revision + 1, mode_changed_at = now(), mode_changed_by = $3,
            pause_reason = CASE WHEN $2 = 'HUMAN_ACTIVE' THEN $4 ELSE NULL END,
            resumed_at = CASE WHEN $2 = 'BOT_ACTIVE' THEN now() ELSE resumed_at END
          WHERE id = $1 RETURNING ${controlColumns}
        `, [conversationId, mode, actor, reason]);
        if (!updated) throw new Error('WhatsApp conversation update failed');
        result = updated;
        await client.query(`
          INSERT INTO whatsapp_conversation_control_history
            (conversation_id, previous_mode, new_mode, revision, actor, reason, operation_id)
          VALUES ($1, $2, $3, $4, $5, $6, $7)
        `, [conversationId, control.mode, mode, updated.revision, actor, reason, operationId]);
        await this.invalidateConversationWork(client, conversationId, updated.revision);
      }
      await client.query(`
        INSERT INTO whatsapp_conversation_control_operations
          (business_id, phone_number_id, conversation_id, operation_id, request, result)
        VALUES ($1, $2, $3, $4, $5, $6)
      `, [businessId, phoneNumberId, conversationId, operationId, request, JSON.stringify(result)]);
      return result;
    });
  }
}
