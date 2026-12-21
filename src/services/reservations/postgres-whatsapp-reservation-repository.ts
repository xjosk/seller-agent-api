import type { PoolClient } from 'pg';
import { formatArticleHeading } from '../articles/article-heading.js';
import { queryRows, retryTransaction, withTransaction, type PostgresPool } from '../database/postgres-database.js';

type CleanupReason = 'confirmed' | 'cancelled' | 'unavailable';
export type ReservationDecision = 'confirm' | 'cancel' | null;
export type ReservationSelection = readonly string[] | 'unassigned' | 'reopen' | null;

export interface ReservationSenderProfile {
  readonly displayName: string | null;
  readonly phoneNumber: string | null;
  readonly metaUserId: string | null;
}

interface ReservationOrder {
  readonly folio: string;
  readonly article_names: string[];
  readonly status: string;
  readonly expires_at: Date | null;
  readonly amount_mxn: string | null;
}

export interface PaymentNotice {
  folio: string;
  article_names: string[];
  expires_at: Date;
  amount_mxn: string;
  phone_number: string | null;
}

interface NoticeTurn {
  readonly senderId: string;
  readonly messageId: string;
}

type NoticeChannel = { type: 'turn'; messageId: string } | { type: 'template' };

interface Confirmation {
  readonly article_ids: string[];
  readonly article_names: string[] | null;
  readonly cleanup_reason: CleanupReason | null;
  readonly confirmation_message_id: string | null;
}

export type ReservationOutcome =
  | {
    readonly kind: 'confirmed';
    readonly order: ReservationOrder;
    readonly cleanup: boolean;
    readonly code?: 'INSUFFICIENT_STOCK';
  }
  | { readonly kind: 'cancelled' | 'unavailable'; readonly cleanup: true }
  | { readonly kind: 'pending'; readonly names: readonly string[] }
  | { readonly kind: 'reopen' | 'unassigned' | 'resolve_selection' | 'payments_disabled' };

interface SelectedArticle {
  id: string;
  brand: string;
  product_line: string | null;
  model: string;
  variant: string | null;
  type: string;
  price: string;
  status: string;
}

async function selectedArticles(client: PoolClient, ids: readonly string[], lock: boolean) {
  return queryRows<SelectedArticle>(client, `
    SELECT id::text, brand, product_line, model, variant, type, price_mxn::text AS price, status
    FROM articles WHERE id = ANY($1::bigint[])
    ORDER BY articles.id ${lock ? 'FOR UPDATE' : ''}
  `, [ids]);
}

function selectedNames(rows: readonly SelectedArticle[], ids: readonly string[]): string[] | null {
  const names = new Map(rows.map((row) => [
    row.id, formatArticleHeading({ ...row, productLine: row.product_line }),
  ]));
  const orderedNames = ids.map((id) => names.get(id));
  return orderedNames.every((name) => name !== undefined) ? orderedNames : null;
}

export function effectiveCommitment(at: string): string {
  return `(orders.status = 'payment_review' OR
    (orders.status = 'awaiting_payment' AND orders.expires_at > ${at}))`;
}

const orderResult = `
  folio::text, article_names, expires_at,
  CASE WHEN status = 'awaiting_payment' AND expires_at <= clock_timestamp()
       THEN 'expired' ELSE status END AS status,
  (SELECT sum(unit_price_mxn)::text FROM whatsapp_reservation_items AS items
   WHERE items.folio = whatsapp_reservation_orders.folio) AS amount_mxn
`;

async function acquisitionAvailability(client: PoolClient, ids: readonly string[], articles: readonly SelectedArticle[]) {
  const [clock] = await queryRows<{ now: string }>(client, 'SELECT clock_timestamp()::text AS now');
  if (!clock) throw new Error('Missing database clock');
  const committed = await queryRows(client, `
    SELECT 1 FROM whatsapp_reservation_items AS items
    JOIN whatsapp_reservation_orders AS orders USING (folio)
    WHERE items.article_id = ANY($1::bigint[]) AND ${effectiveCommitment('$2::timestamptz')}
    LIMIT 1
  `, [ids, clock.now]);
  return {
    now: clock.now,
    acquired: articles.length === ids.length && articles.every(({ status }) => status === 'available')
      && committed.length === 0,
  };
}

async function saveItems(
  client: PoolClient, folio: string, articles: readonly SelectedArticle[], channel?: NoticeChannel,
) {
  await client.query(`
    INSERT INTO whatsapp_reservation_items
      (folio, article_id, article_name, unit_price_mxn, cell_phone_id, computer_id, smart_glasses_id)
    SELECT $1, item.id, item.name, item.price,
      CASE WHEN item.type = 'cell_phone' THEN item.id END,
      CASE WHEN item.type = 'computer' THEN item.id END,
      CASE WHEN item.type = 'smart_glasses' THEN item.id END
    FROM jsonb_to_recordset($2::jsonb) AS item(id bigint, name text, price numeric, type text)
  `, [folio, JSON.stringify(articles.map((article) => ({
    ...article, name: formatArticleHeading({ ...article, productLine: article.product_line }),
  })))]);
  if (channel) {
    await client.query(`
      INSERT INTO whatsapp_reservation_outbox (folio, event_type, amount_mxn, channel, turn_message_id)
      SELECT $1, 'payment_authorized', sum(unit_price_mxn), $2, $3
      FROM whatsapp_reservation_items WHERE folio = $1
    `, [folio, channel.type, channel.type === 'turn' ? channel.messageId : null]);
  }
}

async function findOrder(client: PoolClient, senderId: string, messageId: string | null) {
  const [order] = await queryRows<ReservationOrder>(client, `
    SELECT ${orderResult} FROM whatsapp_reservation_orders
    WHERE whatsapp_sender_id = $1 AND confirmation_message_id = $2
  `, [senderId, messageId]);
  return order;
}

function acquisitionOutcome(order: ReservationOrder, cleanup: boolean): ReservationOutcome {
  return {
    kind: 'confirmed', order, cleanup,
    ...(order.status === 'waitlisted' ? { code: 'INSUFFICIENT_STOCK' } : {}),
  };
}

export class PostgresWhatsAppReservationRepository {
  constructor(private readonly pool: PostgresPool, private readonly ttlMinutes = 15) {
    if (!Number.isSafeInteger(ttlMinutes) || ttlMinutes < 1 || ttlMinutes > 2147483647) {
      throw new Error('Reservation TTL must be a positive integer number of minutes');
    }
  }

  async availability(ids: readonly string[]): Promise<readonly string[]> {
    const rows = await queryRows<{ id: string }>(this.pool, `
      SELECT id::text FROM articles WHERE id = ANY($1::bigint[]) AND status = 'available'
        AND NOT EXISTS (
          SELECT 1 FROM whatsapp_reservation_items AS items
          JOIN whatsapp_reservation_orders AS orders USING (folio)
          WHERE items.article_id = articles.id
            AND ${effectiveCommitment('statement_timestamp()')}
        )
    `, [ids]);
    return rows.map(({ id }) => id);
  }

  private async acquire(
    client: PoolClient, senderId: string, messageId: string, ids: readonly string[], historicalNames: readonly string[],
    notifyInTurn: boolean,
  ): Promise<ReservationOrder> {
    const articles = await selectedArticles(client, ids, true);
    const { now, acquired } = await acquisitionAvailability(client, ids, articles);
    const status = acquired ? 'awaiting_payment' : 'waitlisted';
    const [inserted] = await queryRows<{ folio: string }>(client, `
      INSERT INTO whatsapp_reservation_orders
        (whatsapp_sender_id, confirmation_message_id, article_ids, article_names, status, expires_at)
      VALUES ($1, $2, $3, $4, $5, CASE WHEN $5 = 'awaiting_payment'
        THEN $6::timestamptz + make_interval(mins => $7::integer) END)
      RETURNING folio::text
    `, [senderId, messageId, ids, selectedNames(articles, ids) ?? historicalNames, status, now, this.ttlMinutes]);
    if (!inserted) throw new Error('PostgreSQL did not return the reservation folio');
    if (acquired) {
      await saveItems(client, inserted.folio, articles, notifyInTurn ? { type: 'turn', messageId } : undefined);
    }
    await client.query(`
      INSERT INTO whatsapp_reservation_transitions (folio, operation_id, actor, occurred_at, reason, from_status, to_status)
      VALUES ($1, $2, $3, $4, $5, 'pending', $6)
    `, [inserted.folio, messageId, senderId, now, acquired ? 'acquired' : 'INSUFFICIENT_STOCK', status]);
    const order = await findOrder(client, senderId, messageId);
    if (!order) throw new Error('Missing persisted reservation result');
    return order;
  }

  async advance(
    senderId: string,
    messageId: string,
    decision: ReservationDecision,
    selection: ReservationSelection | undefined,
    profile?: ReservationSenderProfile,
    paymentAuthorization?: boolean,
  ): Promise<ReservationOutcome | null> {
    const createSender = selection != null && typeof selection !== 'string';
    const outcome = await this.withSender<ReservationOutcome | null>(senderId, createSender, async (client) => {
      const [pending] = await queryRows<Confirmation>(client, `
        SELECT article_ids, article_names, cleanup_reason, confirmation_message_id
        FROM whatsapp_reservation_confirmations WHERE whatsapp_sender_id = $1
      `, [senderId]);
      const existing = decision === 'confirm' ? await findOrder(client, senderId, messageId) : undefined;
      if (existing) return acquisitionOutcome(existing, pending?.confirmation_message_id === messageId);
      if (pending?.cleanup_reason === 'confirmed') {
        const order = await findOrder(client, senderId, pending.confirmation_message_id);
        if (!order) throw new Error('Missing reservation order for pending cleanup');
        return acquisitionOutcome(order, true);
      }
      if (pending?.cleanup_reason) return { kind: pending.cleanup_reason, cleanup: true };

      if (!pending) {
        if (selection === null) return null;
        if (selection === undefined) return { kind: 'resolve_selection' };
        if (typeof selection === 'string') return { kind: selection };

        const ids = [...new Set(selection)];
        const names = selectedNames(await selectedArticles(client, ids, false), ids);
        await client.query(`
          INSERT INTO whatsapp_reservation_confirmations (whatsapp_sender_id, article_ids, cleanup_reason, article_names)
          VALUES ($1, $2, $3, $4)
        `, [senderId, ids, names ? null : 'unavailable', names]);
        return names ? { kind: 'pending', names } : { kind: 'unavailable', cleanup: true };
      }

      const names = pending.article_names;
      if (!names) throw new Error('Missing reservation selection summary');
      if (decision === 'cancel') {
        const kind = 'cancelled';
        await client.query(`
          UPDATE whatsapp_reservation_confirmations SET cleanup_reason = $2 WHERE whatsapp_sender_id = $1
        `, [senderId, kind]);
        return { kind, cleanup: true };
      }
      if (decision !== 'confirm') return { kind: 'pending', names };
      if (paymentAuthorization === false) return { kind: 'payments_disabled' };

      const order = await this.acquire(client, senderId, messageId, pending.article_ids, names, !!paymentAuthorization);
      if (profile) {
        await client.query(`
          UPDATE whatsapp_senders
          SET display_name = COALESCE($2, display_name),
              phone_number = COALESCE($3, phone_number),
              meta_user_id = COALESCE($4, meta_user_id)
          WHERE whatsapp_sender_id = $1
        `, [senderId, profile.displayName, profile.phoneNumber, profile.metaUserId]);
      }
      await client.query(`
        UPDATE whatsapp_reservation_confirmations
        SET cleanup_reason = 'confirmed', confirmation_message_id = $2 WHERE whatsapp_sender_id = $1
      `, [senderId, messageId]);
      return acquisitionOutcome(order, true);
    }, true);
    if (outcome !== undefined) return outcome;
    if (selection === undefined) return { kind: 'resolve_selection' };
    return typeof selection === 'string' ? { kind: selection } : null;
  }

  async cleanup(senderId: string, deleteThread: () => Promise<void>): Promise<void> {
    await this.withSender(senderId, false, async (client) => {
      const [pending] = await queryRows(client, `
        SELECT 1 FROM whatsapp_reservation_confirmations
        WHERE whatsapp_sender_id = $1 AND cleanup_reason IS NOT NULL
      `, [senderId]);
      if (!pending) return;

      // Keep the durable cleanup marker if deleting the thread or either SQL operation fails.
      await deleteThread();
      await client.query('DELETE FROM whatsapp_catalog_pages WHERE whatsapp_sender_id = $1', [senderId]);
      await client.query('DELETE FROM whatsapp_reservation_confirmations WHERE whatsapp_sender_id = $1', [senderId]);
    });
  }

  async expireBatch(limit = 50): Promise<number> {
    const rows = await queryRows<{ folio: string }>(this.pool, `
      SELECT folio::text FROM whatsapp_reservation_orders
      WHERE status = 'awaiting_payment' AND expires_at <= statement_timestamp()
      ORDER BY expires_at, whatsapp_reservation_orders.folio LIMIT $1
    `, [limit]);
    let expired = 0;
    for (const { folio } of rows) {
      if (await this.resolve(folio, 'expired', 'system', `expire:${folio}`) === 'changed') expired++;
    }
    return expired;
  }

  async *promoteWaitlist(): AsyncGenerator<string> {
    const rows = await queryRows<{ folio: string }>(this.pool, `
      SELECT orders.folio::text FROM whatsapp_reservation_orders AS orders
      JOIN whatsapp_senders AS senders USING (whatsapp_sender_id)
      WHERE orders.status = 'waitlisted' AND NULLIF(btrim(senders.phone_number), '') IS NOT NULL
      ORDER BY orders.created_at, orders.folio
    `);
    for (const { folio } of rows) {
      if (await this.promote(folio)) yield folio;
    }
  }

  async checkWaitlistedOrder(folio: string, turn: NoticeTurn, paymentReportingEnabled: boolean): Promise<ReservationOutcome | null> {
    if (paymentReportingEnabled) await this.promote(folio, turn);
    const [order] = await queryRows<ReservationOrder>(this.pool, `
      SELECT ${orderResult} FROM whatsapp_reservation_orders WHERE folio = $1 AND whatsapp_sender_id = $2
    `, [folio, turn.senderId]);
    return order ? acquisitionOutcome(order, false) : null;
  }

  private async promote(folio: string, turn?: NoticeTurn): Promise<boolean> {
    return retryTransaction(this.pool, async (client) => {
      const [candidate] = await queryRows<{ article_ids: string[] }>(client, `
        SELECT article_ids FROM whatsapp_reservation_orders
        WHERE folio = $1 AND ($2::text IS NULL OR whatsapp_sender_id = $2)
      `, [folio, turn?.senderId ?? null]);
      if (!candidate) return false;
      const articles = await selectedArticles(client, candidate.article_ids, true);
      const [order] = await queryRows<{ status: string; phone_number: string | null }>(client, `
        SELECT orders.status, senders.phone_number FROM whatsapp_reservation_orders AS orders
        JOIN whatsapp_senders AS senders USING (whatsapp_sender_id)
        WHERE orders.folio = $1 FOR UPDATE OF orders
      `, [folio]);
      if (order?.status !== 'waitlisted' || (!turn && !order.phone_number?.trim())) return false;
      const { now, acquired } = await acquisitionAvailability(client, candidate.article_ids, articles);
      if (turn) {
        const operation = await client.query(`
          INSERT INTO whatsapp_reservation_promotion_turns (folio, message_id, acquired)
          VALUES ($1, $2, $3) ON CONFLICT DO NOTHING
        `, [folio, turn.messageId, acquired]);
        if (!operation.rowCount) return false;
      }
      if (!acquired) return false;
      await client.query(`
        UPDATE whatsapp_reservation_orders SET status = 'awaiting_payment', article_names = $2,
          expires_at = $3::timestamptz + make_interval(mins => $4::integer) WHERE folio = $1
      `, [folio, selectedNames(articles, candidate.article_ids), now, this.ttlMinutes]);
      await saveItems(client, folio, articles, turn ? { type: 'turn', messageId: turn.messageId } : { type: 'template' });
      await client.query(`
        INSERT INTO whatsapp_reservation_transitions
          (folio, operation_id, actor, occurred_at, reason, from_status, to_status)
        VALUES ($1, $2, $3, $4, 'promoted', 'waitlisted', 'awaiting_payment')
      `, [folio, turn?.messageId ?? `promote:${folio}`, turn?.senderId ?? 'system', now]);
      return true;
    });
  }

  async pendingTemplateNotices(limit = 50): Promise<readonly { folio: string }[]> {
    return queryRows<{ folio: string }>(this.pool, `
      SELECT folio::text FROM whatsapp_reservation_outbox
      WHERE delivery_state = 'pending' AND channel = 'template'
      ORDER BY whatsapp_reservation_outbox.folio LIMIT $1
    `, [limit]);
  }

  async dispatchPaymentNotice(
    folio: string, channel: 'turn' | 'template', send: (notice: PaymentNotice) => Promise<void>,
    turn?: NoticeTurn,
  ): Promise<boolean> {
    // Persist an uncertain result before performing any external side effect. A crash cannot trigger a blind resend.
    const claimed = await this.pool.query(`
      UPDATE whatsapp_reservation_outbox AS outbox SET delivery_state = 'uncertain'
      FROM whatsapp_reservation_orders AS orders
      WHERE outbox.folio = $1 AND outbox.folio = orders.folio AND outbox.channel = $2
        AND ($2 = 'template' OR (orders.whatsapp_sender_id = $3 AND outbox.turn_message_id = $4))
        AND outbox.delivery_state = 'pending'
    `, [folio, channel, turn?.senderId ?? null, turn?.messageId ?? null]);
    if (claimed.rowCount !== 1) return false;
    return withTransaction(this.pool, async (client) => {
      await client.query('SELECT 1 FROM whatsapp_reservation_orders WHERE folio = $1 FOR UPDATE', [folio]);
      const [notice] = await queryRows<PaymentNotice>(client, `
        SELECT orders.folio::text, orders.article_names, orders.expires_at, outbox.amount_mxn::text, senders.phone_number
        FROM whatsapp_reservation_orders AS orders
        JOIN whatsapp_reservation_outbox AS outbox USING (folio)
        JOIN whatsapp_senders AS senders USING (whatsapp_sender_id)
        WHERE orders.folio = $1 AND orders.status = 'awaiting_payment' AND orders.expires_at > clock_timestamp()
      `, [folio]);
      if (notice) await send(notice);
      await client.query(`
        UPDATE whatsapp_reservation_outbox SET delivery_state = $2 WHERE folio = $1
      `, [folio, notice ? 'sent' : 'skipped']);
      return !!notice;
    });
  }

  async resolve(
    folio: string, target: 'expired' | 'cancelled', actor: string, operationId: string, senderId?: string,
  ): Promise<'changed' | 'unchanged' | 'conflict' | 'not_found'> {
    return retryTransaction(this.pool, async (client) => {
      const [selection] = await queryRows<{ article_ids: string[] }>(client, `
        SELECT article_ids FROM whatsapp_reservation_orders
        WHERE folio = $1 AND ($2::text IS NULL OR whatsapp_sender_id = $2)
      `, [folio, senderId ?? null]);
      if (!selection) return 'not_found';
      await selectedArticles(client, selection.article_ids, true);
      const [order] = await queryRows<{ status: string }>(client, `
        SELECT status FROM whatsapp_reservation_orders WHERE folio = $1 FOR UPDATE
      `, [folio]);
      if (!order) return 'not_found';
      if (order.status === target) return 'unchanged';
      const reason = target === 'expired' ? 'ttl_elapsed' : 'requested';
      const result = await client.query(`
        WITH transition_time AS MATERIALIZED (SELECT clock_timestamp() AS now),
        changed AS (
          UPDATE whatsapp_reservation_orders
          SET status = $2, cancelled_at = CASE WHEN $2 = 'cancelled' THEN now END,
              cancellation_reason = CASE WHEN $2 = 'cancelled' THEN $3::text END
          FROM transition_time
          WHERE folio = $1 AND (
            ($2 = 'expired' AND status = 'awaiting_payment' AND expires_at <= now)
            OR ($2 = 'cancelled' AND (
              status IN ('pending', 'waitlisted') OR (status = 'awaiting_payment' AND expires_at > now)
            ))
          ) RETURNING folio, now
        )
        INSERT INTO whatsapp_reservation_transitions
          (folio, operation_id, actor, occurred_at, reason, from_status, to_status)
        SELECT folio, $4, $5, now, $3, $6, $2 FROM changed
      `, [folio, target, reason, operationId, actor, order.status]);
      return result.rowCount === 1 ? 'changed' : 'conflict';
    });
  }

  private withSender<T>(
    senderId: string,
    createSender: boolean,
    operation: (client: PoolClient) => Promise<T>,
    retry = false,
  ): Promise<T | undefined> {
    return (retry ? retryTransaction : withTransaction)(this.pool, async (client) => {
      if (createSender) {
        await client.query(`
          INSERT INTO whatsapp_senders (whatsapp_sender_id) VALUES ($1) ON CONFLICT DO NOTHING
        `, [senderId]);
      }
      const [sender] = await queryRows(client, `
        SELECT 1 FROM whatsapp_senders WHERE whatsapp_sender_id = $1 FOR UPDATE
      `, [senderId]);
      return sender ? operation(client) : undefined;
    });
  }
}
