import { AsyncLocalStorage } from 'node:async_hooks';
import type { PoolClient } from 'pg';
import type { WhatsAppContact, WhatsAppMessage } from '../../models/whatsapp-webhook.model.js';
import { queryRows, withClientTransaction, withTransaction, type PostgresPool } from '../database/postgres-database.js';
import type { WhatsAppScope } from './postgres-whatsapp-conversation-control-repository.js';

interface AgentJob {
  readonly id: string;
  readonly messageId: string;
  readonly conversationId: string;
  readonly revision: string;
  readonly numberVersion: string;
  readonly legacySenderId: string | null;
  readonly data: { readonly message: WhatsAppMessage; readonly contact?: WhatsAppContact };
  readonly claimCount: number;
}

export interface WhatsAppAgentTurn {
  readonly id: string;
  readonly messageId: string;
  readonly conversationId: string;
  readonly revision: string;
  readonly numberVersion: string;
  readonly legacySenderId: string | null;
  readonly signal: AbortSignal;
  readonly check: () => Promise<void>;
  readonly pool: PostgresPool;
  readonly claimCount: number;
  readonly nextDispatch: () => string;
}

export class WhatsAppAgentTurnCancelled extends Error {}
export class WhatsAppDispatchUncertain extends Error {}

export async function reconcileWhatsAppAgentAttempts(pool: PostgresPool, scope: WhatsAppScope): Promise<void> {
  await withTransaction(pool, async (client) => {
    const candidates = await queryRows<{ id: string }>(client, `
      SELECT DISTINCT c.id FROM whatsapp_conversations c
      JOIN whatsapp_agent_jobs j ON j.conversation_id = c.id
      JOIN whatsapp_agent_attempts a ON a.job_id = j.id
      WHERE c.business_id = $1 AND c.phone_number_id = $2 AND a.state = 'STARTED'
        AND j.state IN ('DONE', 'CANCELLED', 'FAILED')
      ORDER BY c.id LIMIT 50
    `, [scope.businessId, scope.phoneNumberId]);
    for (const { id } of candidates) {
      const [lock] = await queryRows<{ acquired: boolean }>(client,
        'SELECT pg_try_advisory_xact_lock($1::bigint) AS acquired', [id]);
      if (!lock?.acquired) continue;
      await client.query(`
        UPDATE whatsapp_agent_attempts a SET state = 'UNCERTAIN', updated_at = now(),
          result = a.result || jsonb_build_object('overlap',
            a.revision <> c.revision OR a.expected_number_version <> n.version)
        FROM whatsapp_agent_jobs j JOIN whatsapp_conversations c ON c.id = j.conversation_id
        JOIN whatsapp_number_automation n ON n.business_id = c.business_id AND n.phone_number_id = c.phone_number_id
        WHERE a.job_id = j.id AND c.id = $1 AND a.state = 'STARTED'
          AND j.state IN ('DONE', 'CANCELLED', 'FAILED')
      `, [id]);
    }
  });
}

const agentTurns = new AsyncLocalStorage<WhatsAppAgentTurn>();

export function currentWhatsAppAgentTurn(): WhatsAppAgentTurn | undefined {
  return agentTurns.getStore();
}

export async function authorizeWhatsAppAgentTurn(
  client: PoolClient,
  turn: WhatsAppAgentTurn,
): Promise<void> {
  turn.signal.throwIfAborted();
  const [authorized] = await queryRows(client, `
    SELECT c.id FROM whatsapp_conversations c JOIN whatsapp_agent_jobs j ON j.conversation_id = c.id
    WHERE c.id = $1 AND c.revision = $2 AND c.mode = 'BOT_ACTIVE'
      AND j.id = $3 AND j.claim_count = $4 AND j.state = 'RUNNING' FOR NO KEY UPDATE OF c
  `, [turn.conversationId, turn.revision, turn.id, turn.claimCount]);
  if (!authorized) throw new WhatsAppAgentTurnCancelled();
  const [enabled] = await queryRows(client, `
    SELECT n.version FROM whatsapp_conversations c JOIN whatsapp_number_automation n USING (business_id, phone_number_id)
    WHERE c.id = $1 AND n.status = 'ENABLED' AND n.version = $2 FOR SHARE OF n
  `, [turn.conversationId, turn.numberVersion]);
  if (!enabled) throw new WhatsAppAgentTurnCancelled();
  turn.signal.throwIfAborted();
}

export async function whatsappBusinessAction<T>(client: PoolClient, key: string, apply: () => Promise<T>): Promise<T> {
  const turn = currentWhatsAppAgentTurn();
  if (!turn) return apply();
  await authorizeWhatsAppAgentTurn(client, turn);
  const [previous] = await queryRows<{ result: { value?: T } }>(client, `
    SELECT result FROM whatsapp_agent_attempts WHERE job_id = $1 AND action_key = $2 AND state = 'CONFIRMED'
  `, [turn.id, key]);
  if (previous) return previous.result.value as T;
  const value = await apply();
  await client.query(`
    INSERT INTO whatsapp_agent_attempts (job_id, action_key, revision, state, result, expected_number_version)
    VALUES ($1, $2, $3, 'CONFIRMED', $4, $5)
  `, [turn.id, key, turn.revision, JSON.stringify({ value }), turn.numberVersion]);
  return value;
}

type RunTurn = (message: WhatsAppMessage, contact: WhatsAppContact | undefined, turn: WhatsAppAgentTurn) => Promise<void>;
type ReportOutcome = (outcome: {
  readonly jobId: string;
  readonly conversationId: string;
  readonly revision: string;
  readonly state: string;
}) => void;

export async function processWhatsAppAgentJob(
  pool: PostgresPool,
  scope: WhatsAppScope,
  run: RunTurn,
  report?: ReportOutcome,
): Promise<boolean> {
  const client = await pool.connect();
  let discardConnection = false;
  try {
    const candidates = await queryRows<{ id: string; conversationId: string }>(client, `
      SELECT first_job.id, c.id AS "conversationId"
      FROM whatsapp_conversations c
      CROSS JOIN LATERAL (
        SELECT j.id, j.available_at FROM whatsapp_agent_jobs j
        WHERE j.conversation_id = c.id AND j.state IN ('PENDING', 'RUNNING')
        ORDER BY j.id LIMIT 1
      ) first_job
      JOIN whatsapp_number_automation n USING (business_id, phone_number_id)
      WHERE c.business_id = $1 AND c.phone_number_id = $2 AND first_job.available_at <= now() AND n.status = 'ENABLED'
      ORDER BY first_job.id LIMIT 50
    `, [scope.businessId, scope.phoneNumberId]);
    for (const candidate of candidates) {
      const [lock] = await queryRows<{ acquired: boolean }>(client,
        'SELECT pg_try_advisory_lock($1::bigint) AS acquired', [candidate.conversationId]);
      if (!lock?.acquired) continue;
      const unlock = async () => {
        await client.query('SELECT pg_advisory_unlock($1::bigint)', [candidate.conversationId]);
      };
      const processed = await runClaimedJob(client, pool, candidate, run, report).finally(unlock).catch((error: unknown) => {
        discardConnection = true;
        throw error;
      });
      if (processed) return true;
    }
    return false;
  } finally {
    client.release(discardConnection);
  }
}

async function runClaimedJob(
  client: PoolClient,
  pool: PostgresPool,
  candidate: Pick<AgentJob, 'id' | 'conversationId'>,
  run: RunTurn,
  report?: ReportOutcome,
): Promise<boolean> {
  const job = await withClientTransaction(client, async () => {
    const [control] = await queryRows<{ mode: string; revision: string }>(client,
      'SELECT mode, revision FROM whatsapp_conversations WHERE id = $1 FOR UPDATE', [candidate.conversationId]);
    const [number] = await queryRows<{ version: string }>(client, `
      SELECT n.version FROM whatsapp_conversations c JOIN whatsapp_number_automation n USING (business_id, phone_number_id)
      WHERE c.id = $1 AND n.status = 'ENABLED' FOR SHARE OF n
    `, [candidate.conversationId]);
    if (!number) return undefined;
    const [claimed] = await queryRows<AgentJob>(client, `
      UPDATE whatsapp_agent_jobs j SET state = 'RUNNING', claimed_at = now(), claim_count = claim_count + 1
      FROM whatsapp_conversations c, whatsapp_conversation_messages m, whatsapp_conversation_events e
      WHERE j.id = $1 AND j.state IN ('PENDING', 'RUNNING') AND j.available_at <= now()
        AND c.id = j.conversation_id AND m.id = j.message_id AND e.conversation_id = c.id
        AND e.type = 'MESSAGE_CREATED' AND e.semantic_key = m.meta_message_id
      RETURNING j.id, j.message_id AS "messageId", c.id AS "conversationId", j.expected_revision AS revision,
        c.legacy_sender_id AS "legacySenderId", e.data, j.claim_count AS "claimCount",
        j.expected_number_version AS "numberVersion"
    `, [candidate.id]);
    if (claimed && (control?.mode !== 'BOT_ACTIVE' || control.revision !== claimed.revision ||
      number.version !== claimed.numberVersion)) {
      await client.query("UPDATE whatsapp_agent_jobs SET state = 'CANCELLED' WHERE id = $1", [claimed.id]);
      return undefined;
    }
    if (claimed) {
      await client.query(`
        UPDATE whatsapp_agent_attempts SET state = 'UNCERTAIN', updated_at = now()
        WHERE job_id = $1 AND state = 'STARTED'
      `, [claimed.id]);
    }
    return claimed;
  });
  if (!job) return false;
  const controller = new AbortController();
  const onDisconnect = () => { controller.abort(new WhatsAppAgentTurnCancelled()); };
  client.once('error', onDisconnect);
  let checking = false;
  const check = async () => {
    controller.signal.throwIfAborted();
    try {
      const [active] = await queryRows(pool, `
        SELECT c.id FROM whatsapp_conversations c JOIN whatsapp_number_automation n USING (business_id, phone_number_id)
        WHERE c.id = $1 AND c.revision = $2 AND c.mode = 'BOT_ACTIVE' AND n.status = 'ENABLED' AND n.version = $3
      `, [job.conversationId, job.revision, job.numberVersion]);
      if (!active) onDisconnect();
    } catch {
      onDisconnect();
    }
    controller.signal.throwIfAborted();
  };
  const timer = setInterval(() => {
    if (checking || controller.signal.aborted) return;
    checking = true;
    void check().catch(onDisconnect).finally(() => { checking = false; });
  }, 250);
  try {
    await check();
    let dispatch = 0;
    const turn = {
      id: job.id, messageId: job.messageId, conversationId: job.conversationId, revision: job.revision,
      numberVersion: job.numberVersion,
      legacySenderId: job.legacySenderId, signal: controller.signal, check, pool, claimCount: job.claimCount,
      nextDispatch: () => `dispatch:${String(++dispatch)}`,
    };
    await agentTurns.run(turn, () => run(job.data.message, job.data.contact, turn));
    await client.query("UPDATE whatsapp_agent_jobs SET state = 'DONE' WHERE id = $1 AND state = 'RUNNING'", [job.id]);
  } catch (error) {
    const state = error instanceof WhatsAppAgentTurnCancelled || controller.signal.aborted ? 'CANCELLED'
      : error instanceof WhatsAppDispatchUncertain || job.claimCount >= 3 ? 'FAILED' : 'PENDING';
    await client.query(`
      UPDATE whatsapp_agent_jobs SET state = $2, available_at = now() + interval '30 seconds'
      WHERE id = $1 AND state = 'RUNNING'
    `, [job.id, state]);
  } finally {
    clearInterval(timer);
    client.removeListener('error', onDisconnect);
  }
  if (report) {
    const [outcome] = await queryRows<{ state: string }>(client,
      'SELECT state FROM whatsapp_agent_jobs WHERE id = $1', [job.id]);
    if (outcome) report({ jobId: job.id, conversationId: job.conversationId, revision: job.revision, state: outcome.state });
  }
  return true;
}
