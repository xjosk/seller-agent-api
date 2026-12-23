import type { PoolClient } from 'pg';
import type { ConfirmedCustomer } from '../../models/reservation-admin.model.js';
import { formatArticleHeading } from '../articles/article-heading.js';
import {
  queryRows, retryTransaction, withClientTransaction, withTransaction, type PostgresPool,
} from '../database/postgres-database.js';
import type {
  EvidenceMediaType, PaymentReportIdentity, ReportOutcome, WhatsAppPaymentReports,
} from '../whatsapp/whatsapp-payment-report.service.js';
import { isWhatsAppDestination } from '../whatsapp/whatsapp-message.service.js';
import { whatsappBusinessAction } from '../whatsapp/whatsapp-agent-jobs.js';

type CleanupReason = 'confirmed' | 'cancelled' | 'unavailable';
export type ReservationDecision = 'confirm' | 'cancel' | null;
export type ReservationSelection = readonly string[] | 'unassigned' | 'reopen' | null;

export interface ReservationSenderProfile {
  readonly displayName: string | null;
  readonly phoneNumber: string | null;
  readonly metaUserId: string | null;
  readonly deliveryDestination?: string | null;
  readonly receivedAt?: Date | null;
}

interface ReservationOrder {
  readonly folio: string;
  readonly article_names: string[];
  readonly status: string;
  readonly expires_at: Date | null;
  readonly amount_mxn: string | null;
}

export type ReservationNoticeEvent = 'payment_authorized' | 'payment_confirmed' | 'request_rejected' | 'article_unavailable';

interface NoticeDelivery {
  folio: string;
  destination: string | null;
  custom_text: string | null;
  chat_open: boolean;
}

export interface PaymentNotice extends NoticeDelivery {
  event_type: 'payment_authorized';
  article_names: string[];
  expires_at: Date;
  amount_mxn: string;
}

type ReservationNotice = PaymentNotice
  | (NoticeDelivery & { event_type: 'payment_confirmed' })
  | (NoticeDelivery & { event_type: 'request_rejected' | 'article_unavailable'; custom_text: string });

type NoticeResult = 'sent' | 'failed' | 'skipped' | { body: string; externalId: string | null };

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
  }
  | { readonly kind: 'cancelled' | 'unavailable'; readonly cleanup: true }
  | { readonly kind: 'pending'; readonly names: readonly string[] }
  | { readonly kind: 'reopen' | 'unassigned' | 'resolve_selection' };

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
  client: PoolClient, folio: string, articles: readonly SelectedArticle[],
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
}

async function findOrder(client: PoolClient, senderId: string, messageId: string | null) {
  const [order] = await queryRows<ReservationOrder>(client, `
    SELECT ${orderResult} FROM whatsapp_reservation_orders
    WHERE whatsapp_sender_id = $1 AND confirmation_message_id = $2
  `, [senderId, messageId]);
  return order;
}

function acquisitionOutcome(order: ReservationOrder, cleanup: boolean): ReservationOutcome {
  return { kind: 'confirmed', order, cleanup };
}

export type PaymentDecision =
  | { action: 'confirm'; paymentId: string }
  | { action: 'reject'; paymentId: string; reason: string }
  | { action: 'reconcile'; paymentId: string; reason: string }
  | { action: 'cancel'; reason: string };

export type PaymentDecisionResult =
  'ok' | 'request_rejected' | 'not_found' | 'INVALID_TRANSITION' | 'RESERVATION_EXPIRED' | ConfirmedCustomer;

export interface ReservationApprovalConfiguration {
  loadMessages?(): Promise<string | undefined>;
  issue?: 'RECEIVING_ACCOUNT_UNAVAILABLE' | 'EVIDENCE_STORAGE_UNAVAILABLE';
}

export type ReservationApprovalResult = 'ok' | 'not_found' | 'INVALID_TRANSITION'
  | 'INSUFFICIENT_STOCK' | 'ACTIVE_LIMIT_REACHED' | 'PAYMENTS_DISABLED'
  | NonNullable<ReservationApprovalConfiguration['issue']>;

async function lockOrder(client: PoolClient, folio: string, senderId?: string) {
  const [selection] = await queryRows<{ article_ids: string[] }>(client, `
    SELECT article_ids FROM whatsapp_reservation_orders
    WHERE folio = $1 AND ($2::text IS NULL OR whatsapp_sender_id = $2)
  `, [folio, senderId ?? null]);
  if (!selection) return;
  const articles = await selectedArticles(client, selection.article_ids, true);
  const [order] = await queryRows<{ status: string }>(client, `
    SELECT status FROM whatsapp_reservation_orders WHERE folio = $1 FOR UPDATE
  `, [folio]);
  if (!order) return;
  const [clock] = await queryRows<{ now: string; expired: boolean }>(client, `
    WITH time AS MATERIALIZED (SELECT clock_timestamp() AS now)
    SELECT now::text, COALESCE(expires_at <= now, false) AS expired
    FROM whatsapp_reservation_orders CROSS JOIN time WHERE folio = $1
  `, [folio]);
  if (!clock) throw new Error('Missing reservation clock');
  return { ...order, ...clock, articles, articleIds: selection.article_ids };
}

export class PostgresWhatsAppReservationRepository implements WhatsAppPaymentReports {
  constructor(
    private readonly pool: PostgresPool, private readonly ttlMinutes = 15,
    private readonly activeLimit = Number.MAX_SAFE_INTEGER,
    private readonly loadConfirmationMessages?: () => Promise<string | undefined>,
    private readonly recordAdministrativeNotice?: (
      client: PoolClient, folio: string, event: ReservationNoticeEvent, body: string, externalId: string | null,
    ) => Promise<void>,
  ) {
    if (!Number.isSafeInteger(ttlMinutes) || ttlMinutes < 1 || ttlMinutes > 2147483647) {
      throw new Error('Reservation TTL must be a positive integer number of minutes');
    }
    if (!Number.isSafeInteger(activeLimit) || activeLimit < 1) throw new Error('Invalid active reservation limit');
  }

  private async belowActiveLimit(client: PoolClient, senderId: string, now: string): Promise<boolean> {
    const [count] = await queryRows<{ allowed: boolean }>(client, `
      SELECT count(*) < $3::bigint AS allowed FROM whatsapp_reservation_orders AS orders
      WHERE whatsapp_sender_id = $1 AND ${effectiveCommitment('$2::timestamptz')}
    `, [senderId, now, this.activeLimit]);
    return count?.allowed === true;
  }

  async approve(
    folio: string, actor: string, requestId: string, configuration?: ReservationApprovalConfiguration,
  ): Promise<ReservationApprovalResult> {
    const operationId = `admin:${requestId}`;
    const customText = configuration?.issue ? undefined : await configuration?.loadMessages?.();
    return retryTransaction(this.pool, async (client) => {
      const [candidate] = await queryRows<{
        whatsapp_sender_id: string; delivery_destination: string | null;
      }>(client, `
        SELECT whatsapp_sender_id, delivery_destination
        FROM whatsapp_reservation_orders
        WHERE folio = $1
      `, [folio]);
      if (!candidate) return 'not_found';
      await client.query('SELECT 1 FROM whatsapp_senders WHERE whatsapp_sender_id = $1 FOR UPDATE',
        [candidate.whatsapp_sender_id]);
      const order = await lockOrder(client, folio);
      if (!order) return 'not_found';
      const [previous] = await queryRows<{ actor: string }>(client, `
        SELECT actor FROM whatsapp_reservation_transitions
        WHERE folio = $1 AND operation_id = $2 AND to_status = 'awaiting_payment'
      `, [folio, operationId]);
      if (previous) return previous.actor === actor ? 'ok' : 'INVALID_TRANSITION';
      if (order.status !== 'pending') return 'INVALID_TRANSITION';
      if (!configuration) return 'PAYMENTS_DISABLED';
      if (configuration.issue) return configuration.issue;

      const { now, acquired } = await acquisitionAvailability(client, order.articleIds, order.articles);
      const destination = isWhatsAppDestination(candidate.delivery_destination) ? candidate.delivery_destination : null;
      if (!acquired) return 'INSUFFICIENT_STOCK';
      if (!await this.belowActiveLimit(client, candidate.whatsapp_sender_id, now)) return 'ACTIVE_LIMIT_REACHED';

      await client.query(`
        UPDATE whatsapp_reservation_orders SET status = 'awaiting_payment', article_names = $2,
          expires_at = $3::timestamptz + make_interval(mins => $4::integer) WHERE folio = $1
      `, [folio, selectedNames(order.articles, order.articleIds), now, this.ttlMinutes]);
      await saveItems(client, folio, order.articles);
      await client.query(`
        INSERT INTO whatsapp_reservation_outbox
          (folio, event_type, amount_mxn, destination, custom_text)
        SELECT $1, 'payment_authorized', sum(unit_price_mxn), $2, $3
        FROM whatsapp_reservation_items WHERE folio = $1
      `, [folio, destination, customText?.trim() || null]);
      await client.query(`
        INSERT INTO whatsapp_reservation_transitions
          (folio, operation_id, actor, occurred_at, reason, from_status, to_status)
        VALUES ($1, $2, $3, $4, 'approved', 'pending', 'awaiting_payment')
      `, [folio, operationId, actor, now]);
      await client.query(`
        INSERT INTO whatsapp_reservation_conflict_jobs (folio, approved_at) VALUES ($1, $2)
      `, [folio, now]);
      return 'ok';
    });
  }

  async lookup({ senderId, folio, messageId }: PaymentReportIdentity) {
    const [row] = await queryRows<{ outcome: ReportOutcome | null }>(this.pool, `
      SELECT payment.report_outcome AS outcome
      FROM whatsapp_reservation_orders AS orders
      LEFT JOIN whatsapp_reservation_payments AS payment ON payment.folio = orders.folio AND payment.message_id = $3
      WHERE orders.folio = $1 AND orders.whatsapp_sender_id = $2
    `, [folio, senderId, messageId]);
    return row ? (row.outcome ? { outcome: row.outcome } : {}) : undefined;
  }

  async referencesEvidence(key: string) {
    return (await queryRows(this.pool, `
      SELECT 1 FROM whatsapp_reservation_payments WHERE evidence_key = $1
    `, [key])).length > 0;
  }

  async suggestFolio(senderId: string): Promise<string | undefined> {
    const candidates = await queryRows<{ folio: string }>(this.pool, `
      SELECT folio::text
      FROM whatsapp_reservation_orders
      WHERE whatsapp_sender_id = $1 AND status IN ('awaiting_payment', 'expired')
      LIMIT 2
    `, [senderId]);
    return candidates.length === 1 ? candidates[0]?.folio : undefined;
  }

  async record(identity: PaymentReportIdentity, evidenceKey: string, mediaType: EvidenceMediaType, receivedAt?: Date) {
    const { folio, senderId, messageId } = identity;
    return retryTransaction(this.pool, (client) => whatsappBusinessAction(client, 'payment:record', async () => {
      const order = await lockOrder(client, folio, senderId);
      if (!order) return;
      const review = order.status === 'awaiting_payment' && !order.expired;
      const outcome: ReportOutcome = review ? 'payment_review' : 'reconciliation_required';
      const status = review ? 'reported' : 'reconciliation_required';
      const inserted = await client.query(`
        INSERT INTO whatsapp_reservation_payments
          (folio, message_id, evidence_key, evidence_media_type, reported_at, report_outcome, status, message_received_at)
        VALUES ($1, $2, $3, $4, $5, $6, $7, CASE WHEN $8::timestamptz IS NOT NULL THEN LEAST($8, $5) END)
        ON CONFLICT (message_id) DO NOTHING
      `, [folio, messageId, evidenceKey, mediaType, order.now, outcome, status, receivedAt ?? null]);
      if (!inserted.rowCount) {
        const [existing] = await queryRows<{ outcome: ReportOutcome; evidenceKey: string }>(client, `
          SELECT report_outcome AS outcome, evidence_key AS "evidenceKey"
          FROM whatsapp_reservation_payments WHERE message_id = $1 AND folio = $2
        `, [messageId, folio]);
        return existing;
      }
      if (review) {
        await client.query(`
          UPDATE whatsapp_reservation_orders SET status = 'payment_review', payment_reported_at = $2 WHERE folio = $1
        `, [folio, order.now]);
        await client.query(`
          INSERT INTO whatsapp_reservation_transitions
            (folio, operation_id, actor, occurred_at, reason, from_status, to_status)
          VALUES ($1, $2, $3, $4, 'payment_reported', 'awaiting_payment', 'payment_review')
        `, [folio, `report:${messageId}`, senderId, order.now]);
      }
      await client.query(`
        INSERT INTO whatsapp_reservation_payment_operations
          (operation_id, folio, payment_id, actor, occurred_at, reason, action, to_status)
        SELECT 'report:' || message_id, folio, id, $2, reported_at, report_outcome, 'report', status
        FROM whatsapp_reservation_payments WHERE message_id = $1
      `, [messageId, senderId]);
      return { outcome, evidenceKey };
    }));
  }

  async decidePayment(
    folio: string, actor: string, requestId: string, decision: PaymentDecision,
  ): Promise<PaymentDecisionResult> {
    const operationId = `admin:${requestId}`;
    const reason = decision.action === 'confirm' ? 'administratively_confirmed' : decision.reason;
    const customText = decision.action === 'confirm' ? await this.loadConfirmationMessages?.() : undefined;
    try {
      return await retryTransaction(this.pool, async (client) => {
        const order = await lockOrder(client, folio);
        if (!order) return 'not_found';
        const [previous] = await queryRows<{ matches: boolean } & ConfirmedCustomer>(client, `
          SELECT operations.folio = $2 AND operations.actor = $3 AND action = $4 AND payment_id = $5
            AND ($4 = 'confirm' OR operations.reason = $6) AS matches,
            customers.id::text, customers.custom_name AS "customName"
          FROM whatsapp_reservation_payment_operations AS operations
          JOIN whatsapp_reservation_orders AS orders USING (folio)
          LEFT JOIN customers USING (whatsapp_sender_id)
          WHERE operation_id = $1
        `, [operationId, folio, actor, decision.action, 'paymentId' in decision ? decision.paymentId : null,
          reason]);
        if (previous) {
          if (!previous.matches) return 'INVALID_TRANSITION';
          if (decision.action !== 'confirm') return 'ok';
          return previous.id ? { id: previous.id, customName: previous.customName } : 'INVALID_TRANSITION';
        }
        let customer: ConfirmedCustomer | undefined;
        let closesOrder = decision.action === 'confirm' || decision.action === 'cancel';
        if (decision.action === 'cancel') {
          const [cancelled] = await queryRows<{ actor: string }>(client, `
            SELECT actor FROM whatsapp_reservation_transitions
            WHERE folio = $1 AND operation_id = $2 AND to_status = 'cancelled'
          `, [folio, operationId]);
          if (cancelled) return cancelled.actor === actor ? 'ok' : 'INVALID_TRANSITION';
          if (order.status === 'expired' || (order.status === 'awaiting_payment' && order.expired)) {
            return 'RESERVATION_EXPIRED';
          }
          if (!['pending', 'awaiting_payment'].includes(order.status)) return 'INVALID_TRANSITION';
        } else {
          const [payment] = await queryRows<{ status: string }>(client, `
            SELECT status FROM whatsapp_reservation_payments WHERE folio = $1 AND id = $2 FOR UPDATE
          `, [folio, decision.paymentId]);
          if (!payment) return 'not_found';
          if (decision.action === 'confirm' &&
              (order.status === 'expired' || (order.status === 'awaiting_payment' && order.expired))) {
            return 'RESERVATION_EXPIRED';
          }
          const isOpen = ['reported', 'reconciliation_required'].includes(payment.status);
          if (!isOpen || (decision.action === 'reconcile' && payment.status !== 'reconciliation_required')
              || (decision.action === 'reject' && (payment.status !== 'reported' || order.status !== 'payment_review'))) {
            return 'INVALID_TRANSITION';
          }
          if (decision.action === 'confirm') {
            if (order.status !== 'payment_review'
                || payment.status !== 'reported'
                || order.articles.length !== order.articleIds.length
                || order.articles.some(({ status }) => status !== 'available')) return 'INVALID_TRANSITION';
            const [sale] = await queryRows<{ amount: string }>(client, `
              SELECT sum(unit_price_mxn)::text AS amount
              FROM whatsapp_reservation_items AS items
              WHERE folio = $1 AND article_id = ANY($2::bigint[])
                AND num_nonnulls(cell_phone_id, computer_id, smart_glasses_id) = 1
                AND NOT EXISTS (
                  SELECT 1 FROM whatsapp_reservation_items AS other
                  JOIN whatsapp_reservation_orders AS orders USING (folio)
                  WHERE other.folio <> items.folio AND other.article_id = items.article_id
                    AND ${effectiveCommitment('$3::timestamptz')}
                )
              HAVING count(*) = cardinality($2::bigint[])
            `, [folio, order.articleIds, order.now]);
            if (!sale) return 'INVALID_TRANSITION';
            await client.query(`
              UPDATE whatsapp_reservation_payments SET status = 'verified', reviewed_at = $2,
                resolved_at = $2, resolution_actor = $3, resolution_reason = $4 WHERE id = $1
            `, [decision.paymentId, order.now, actor, reason]);
            await client.query(`UPDATE articles SET status = 'sold' WHERE id = ANY($1::bigint[])`, [order.articleIds]);
            await client.query(`
              UPDATE whatsapp_reservation_orders SET status = 'confirmed', confirmed_at = $2 WHERE folio = $1
             `, [folio, order.now]);
            [customer] = await queryRows<ConfirmedCustomer>(client, `
              INSERT INTO customers (whatsapp_sender_id)
              SELECT whatsapp_sender_id FROM whatsapp_reservation_orders WHERE folio = $1
              ON CONFLICT (whatsapp_sender_id) DO UPDATE SET
                updated_at = CASE WHEN customers.archived_at IS NOT NULL THEN NOW() ELSE customers.updated_at END,
                archived_at = NULL
              RETURNING id::text, custom_name AS "customName"
            `, [folio]);
            if (!customer) throw new Error('Missing customer for confirmed reservation');
            await this.enqueuePaymentConfirmation(client, folio, decision.paymentId, sale.amount, customText);
          } else {
            closesOrder = decision.action === 'reject';
            await client.query(`
              UPDATE whatsapp_reservation_payments SET status = 'rejected', reviewed_at = $2,
                resolved_at = $2, resolution_actor = $3, resolution_reason = $4 WHERE id = $1
            `, [decision.paymentId, order.now, actor, reason]);
          }
          await client.query(`
            INSERT INTO whatsapp_reservation_payment_operations
              (operation_id, folio, payment_id, actor, occurred_at, reason, action, from_status, to_status)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
          `, [operationId, folio, decision.paymentId, actor, order.now,
            reason, decision.action,
            payment.status, decision.action === 'confirm' ? 'verified' : 'rejected']);
        }
        if (closesOrder) {
          if (decision.action !== 'confirm') {
            await client.query(`
              UPDATE whatsapp_reservation_orders SET status = 'cancelled', cancelled_at = $2,
                cancellation_reason = $3 WHERE folio = $1
            `, [folio, order.now, reason]);
          }
          await client.query(`
            INSERT INTO whatsapp_reservation_transitions
              (folio, operation_id, actor, occurred_at, reason, from_status, to_status)
            VALUES ($1, $2, $3, $4, $5, $6, $7)
          `, [folio, operationId, actor, order.now, reason,
            order.status, decision.action === 'confirm' ? 'confirmed' : 'cancelled']);
        }
        if (decision.action === 'reject' || (decision.action === 'cancel' && order.status === 'pending')) {
          await this.enqueueRequestRejection(client, folio, reason, decision.action === 'reject' ? decision.paymentId : null);
          return 'request_rejected';
        }
        return customer ?? 'ok';
      });
    } catch (error) {
      if (error instanceof Error && 'constraint' in error &&
          error.constraint === 'whatsapp_reservation_payment_operations_pkey') return 'INVALID_TRANSITION';
      throw error;
    }
  }

  private async noticeDestination(client: PoolClient, folio: string) {
    const [recipient] = await queryRows<{
      delivery_destination: string | null; delivery_phone_number: string | null; whatsapp_sender_id: string;
    }>(client, `
      SELECT delivery_destination, delivery_phone_number, whatsapp_sender_id
      FROM whatsapp_reservation_orders WHERE folio = $1
    `, [folio]);
    return [
      recipient?.delivery_destination, recipient?.delivery_phone_number, recipient?.whatsapp_sender_id,
    ].find(isWhatsAppDestination) ?? null;
  }

  private async enqueueRequestRejection(client: PoolClient, folio: string, reason: string, paymentId: string | null) {
    const destination = await this.noticeDestination(client, folio);
    await client.query(`
      INSERT INTO whatsapp_reservation_outbox
        (folio, event_type, destination, custom_text, chat_received_at)
      SELECT orders.folio, 'request_rejected', $3, $4,
        GREATEST(payment.message_received_at, orders.confirmation_received_at)
      FROM whatsapp_reservation_orders AS orders
      LEFT JOIN whatsapp_reservation_payments AS payment ON payment.folio = orders.folio AND payment.id = $2
      WHERE orders.folio = $1
    `, [folio, paymentId, destination, reason]);
  }

  private async enqueuePaymentConfirmation(
    client: PoolClient, folio: string, paymentId: string, amount: string, customText: string | undefined,
  ) {
    const destination = await this.noticeDestination(client, folio);
    await client.query(`
      INSERT INTO whatsapp_reservation_outbox
        (folio, event_type, amount_mxn, destination, custom_text, chat_received_at)
      SELECT orders.folio, 'payment_confirmed', $3, $4, $5,
        GREATEST(payment.message_received_at, orders.confirmation_received_at)
      FROM whatsapp_reservation_orders AS orders
      JOIN whatsapp_reservation_payments AS payment USING (folio)
      WHERE orders.folio = $1 AND payment.id = $2
    `, [folio, paymentId, amount, destination, customText?.trim() || null]);
  }

  async availability(ids: readonly string[], database: PostgresPool | PoolClient = this.pool): Promise<readonly string[]> {
    const rows = await queryRows<{ id: string }>(database, `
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

  private async createRequest(
    client: PoolClient, senderId: string, messageId: string, ids: readonly string[], historicalNames: readonly string[],
    profile?: ReservationSenderProfile,
  ): Promise<ReservationOrder> {
    const [inserted] = await queryRows<{ folio: string }>(client, `
      INSERT INTO whatsapp_reservation_orders
        (whatsapp_sender_id, confirmation_message_id, article_ids, article_names,
         delivery_destination, delivery_phone_number, confirmation_received_at)
      VALUES ($1, $2, $3, $4, $5, $6,
        CASE WHEN $7::timestamptz IS NOT NULL THEN LEAST($7, clock_timestamp()) END)
      RETURNING folio::text
    `, [senderId, messageId, ids, historicalNames, profile?.deliveryDestination?.trim() || null,
      profile?.phoneNumber?.trim() || null, profile?.receivedAt ?? null]);
    if (!inserted) throw new Error('PostgreSQL did not return the reservation folio');
    await client.query(`
      INSERT INTO whatsapp_reservation_transitions (folio, operation_id, actor, occurred_at, reason, from_status, to_status)
      VALUES ($1, $2, $3, clock_timestamp(), 'requested', NULL, 'pending')
    `, [inserted.folio, messageId, senderId]);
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
        const available = await this.availability(ids, client);
        const names = available.length === ids.length
          ? selectedNames(await selectedArticles(client, ids, false), ids) : null;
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
      // Use the same article lock order as approval and read availability after acquiring the locks.
      await selectedArticles(client, pending.article_ids, true);
      if ((await this.availability(pending.article_ids, client)).length !== pending.article_ids.length) {
        await client.query(`
          UPDATE whatsapp_reservation_confirmations SET cleanup_reason = 'unavailable' WHERE whatsapp_sender_id = $1
        `, [senderId]);
        return { kind: 'unavailable', cleanup: true };
      }
      const order = await this.createRequest(client, senderId, messageId, pending.article_ids, names, profile);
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
    }, true, selection === undefined ? 'reservation:read-selection' : 'reservation:advance');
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
    }, false, 'reservation:cleanup');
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

  async processConflictBatch(limit = 50): Promise<void> {
    await retryTransaction(this.pool, async (client) => {
      const [job] = await queryRows<{
        folio: string; last_folio: string; article_ids: string[]; whatsapp_sender_id: string;
      }>(client, `
        SELECT jobs.folio::text, jobs.last_folio::text, approved.article_ids, approved.whatsapp_sender_id
        FROM whatsapp_reservation_conflict_jobs AS jobs
        JOIN whatsapp_reservation_orders AS approved USING (folio)
        JOIN whatsapp_reservation_outbox AS payment USING (folio)
        WHERE jobs.completed_at IS NULL AND payment.event_type = 'payment_authorized'
          AND CASE payment.delivery_state
            WHEN 'pending' THEN false
            WHEN 'uncertain' THEN pg_try_advisory_xact_lock(-jobs.folio)
            ELSE true
          END
        ORDER BY jobs.approved_at, jobs.folio
        LIMIT 1 FOR UPDATE OF jobs SKIP LOCKED
      `);
      if (!job) return;

      const candidates = await queryRows<{ folio: string }>(client, `
        SELECT orders.folio::text FROM whatsapp_reservation_orders AS orders
        JOIN whatsapp_reservation_conflict_jobs AS jobs ON jobs.folio = $1
        WHERE orders.status = 'pending' AND orders.folio > $2
          AND orders.created_at <= jobs.approved_at AND orders.whatsapp_sender_id <> $3
          AND orders.article_ids && $4::text[]
        ORDER BY orders.folio LIMIT $5
      `, [job.folio, job.last_folio, job.whatsapp_sender_id, job.article_ids, limit]);

      if (candidates.length) {
        // Lock every potentially shared article before locking any candidate folio.
        await selectedArticles(client, job.article_ids, true);
        for (const { folio } of candidates) await this.cancelConflictingRequest(client, folio, job);
      }

      await client.query(`
        UPDATE whatsapp_reservation_conflict_jobs SET last_folio = $2,
          completed_at = CASE WHEN $3 THEN clock_timestamp() END WHERE folio = $1
      `, [job.folio, candidates.at(-1)?.folio ?? job.last_folio, candidates.length < limit]);
    });
  }

  private async cancelConflictingRequest(
    client: PoolClient, folio: string, job: { folio: string; article_ids: string[] },
  ): Promise<void> {
    const [order] = await queryRows<{ article_ids: string[]; article_names: string[] }>(client, `
      SELECT article_ids, article_names FROM whatsapp_reservation_orders
      WHERE folio = $1 AND status = 'pending' FOR UPDATE
    `, [folio]);
    if (!order) return;
    const shared = new Set(job.article_ids);
    const available = new Set(await this.availability(order.article_ids.filter((id) => shared.has(id)), client));
    const names = order.article_names.filter((_, index) => {
      const id = order.article_ids[index];
      return id !== undefined && shared.has(id) && !available.has(id);
    });
    if (!names.length) return;

    const destination = await this.noticeDestination(client, folio);
    await client.query(`
      WITH cancelled AS (
        UPDATE whatsapp_reservation_orders SET status = 'cancelled', cancelled_at = clock_timestamp(),
          cancellation_reason = 'article_unavailable' WHERE folio = $1
        RETURNING folio, cancelled_at
      ), transition AS (
        INSERT INTO whatsapp_reservation_transitions
          (folio, operation_id, actor, occurred_at, reason, from_status, to_status)
        SELECT folio, $2, 'system', cancelled_at, 'article_unavailable', 'pending', 'cancelled' FROM cancelled
      )
      INSERT INTO whatsapp_reservation_outbox (folio, event_type, destination, custom_text)
      SELECT folio, 'article_unavailable', $3, $4 FROM cancelled
    `, [folio, `conflict:${job.folio}`, destination, names.join(', ')]);
  }

  async checkOrder(folio: string, senderId: string): Promise<ReservationOutcome | null> {
    const [order] = await queryRows<ReservationOrder>(this.pool, `
      SELECT ${orderResult} FROM whatsapp_reservation_orders WHERE folio = $1 AND whatsapp_sender_id = $2
    `, [folio, senderId]);
    return order ? acquisitionOutcome(order, false) : null;
  }

  async pendingNotices(limit = 50, conflictsOnly = false): Promise<readonly { folio: string; event_type: ReservationNoticeEvent }[]> {
    return queryRows<{ folio: string; event_type: ReservationNoticeEvent }>(this.pool, `
      SELECT folio::text, event_type FROM whatsapp_reservation_outbox
      WHERE delivery_state = 'pending' AND (NOT $2 OR event_type = 'article_unavailable')
      ORDER BY created_at, whatsapp_reservation_outbox.folio LIMIT $1
    `, [limit, conflictsOnly]);
  }

  async dispatchPaymentNotice(
    folio: string, send: (notice: ReservationNotice) => Promise<NoticeResult>,
    event: ReservationNoticeEvent = 'payment_authorized',
  ): Promise<boolean> {
    const client = await this.pool.connect();
    let discardClient = false;
    try {
      if (event === 'payment_authorized') {
        // Negative folios are reserved for approval delivery locks. The lock survives the claim commit,
        // but disappears on disconnect, allowing conflict processing to recover an uncertain attempt.
        const [lock] = await queryRows<{ acquired: boolean }>(client,
          'SELECT pg_try_advisory_lock(-$1::bigint) AS acquired', [folio]);
        if (!lock?.acquired) return false;
        try {
          return await this.dispatchNotice(client, folio, send, event);
        } finally {
          await client.query('SELECT pg_advisory_unlock(-$1::bigint)', [folio]);
        }
      }
      return await this.dispatchNotice(client, folio, send, event);
    } catch (error) {
      discardClient = true;
      throw error;
    } finally {
      client.release(discardClient);
    }
  }

  private async dispatchNotice(
    client: PoolClient, folio: string, send: (notice: ReservationNotice) => Promise<NoticeResult>,
    event: ReservationNoticeEvent,
  ): Promise<boolean> {
    // Persist an uncertain result before performing any external side effect. A crash cannot trigger a blind resend.
    const claimed = await client.query(`
      UPDATE whatsapp_reservation_outbox AS outbox SET delivery_state = 'uncertain'
      WHERE outbox.folio = $1 AND outbox.event_type = $2 AND outbox.delivery_state = 'pending'
    `, [folio, event]);
    if (claimed.rowCount !== 1) return false;
    return withClientTransaction(client, async () => {
      await client.query('SELECT 1 FROM whatsapp_reservation_orders WHERE folio = $1 FOR UPDATE', [folio]);
      const [notice] = await queryRows<ReservationNotice>(client, `
        SELECT orders.folio::text, outbox.event_type, orders.article_names, orders.expires_at, outbox.amount_mxn::text,
          outbox.destination, outbox.custom_text,
          COALESCE(COALESCE(outbox.chat_received_at, orders.confirmation_received_at)
            > clock_timestamp() - interval '24 hours', false) AS chat_open
        FROM whatsapp_reservation_orders AS orders
        JOIN whatsapp_reservation_outbox AS outbox USING (folio)
        WHERE orders.folio = $1 AND outbox.event_type = $2 AND (
          ($2 = 'payment_authorized' AND orders.status = 'awaiting_payment' AND orders.expires_at > clock_timestamp())
          OR ($2 = 'payment_confirmed' AND orders.status = 'confirmed')
           OR ($2 IN ('request_rejected', 'article_unavailable') AND orders.status = 'cancelled'
             AND outbox.custom_text IS NOT NULL))
      `, [folio, event]);
      const result = notice ? await send(notice) : 'skipped';
      const state = typeof result === 'string' ? result : 'sent';
      if (typeof result !== 'string') {
        await this.recordAdministrativeNotice?.(client, folio, event, result.body, result.externalId);
      }
      await client.query(`
        UPDATE whatsapp_reservation_outbox SET delivery_state = $3 WHERE folio = $1 AND event_type = $2
      `, [folio, event, state]);
      return state === 'sent';
    });
  }

  async resolve(
    folio: string, target: 'expired' | 'cancelled', actor: string, operationId: string, senderId?: string,
  ): Promise<'changed' | 'unchanged' | 'conflict' | 'not_found'> {
    return retryTransaction(this.pool, (client) => whatsappBusinessAction(client, 'reservation:resolve', async () => {
      const order = await lockOrder(client, folio, senderId);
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
              status = 'pending' OR (status = 'awaiting_payment' AND expires_at > now)
            ))
          ) RETURNING folio, now
        )
        INSERT INTO whatsapp_reservation_transitions
          (folio, operation_id, actor, occurred_at, reason, from_status, to_status)
        SELECT folio, $4, $5, now, $3, $6, $2 FROM changed
      `, [folio, target, reason, operationId, actor, order.status]);
      return result.rowCount === 1 ? 'changed' : 'conflict';
    }));
  }

  private withSender<T>(
    senderId: string,
    createSender: boolean,
    operation: (client: PoolClient) => Promise<T>,
    retry = false,
    key?: string,
  ): Promise<T | undefined> {
    return (retry ? retryTransaction : withTransaction)(this.pool, (client) => whatsappBusinessAction(
      client, key ?? 'reservation:sender', async () => {
      if (createSender) {
        await client.query(`
          INSERT INTO whatsapp_senders (whatsapp_sender_id) VALUES ($1) ON CONFLICT DO NOTHING
        `, [senderId]);
      }
      const [sender] = await queryRows(client, `
        SELECT 1 FROM whatsapp_senders WHERE whatsapp_sender_id = $1 FOR UPDATE
      `, [senderId]);
      return sender ? operation(client) : undefined;
      },
    ));
  }
}
