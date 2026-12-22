import type {
  ConfirmedCustomer, Reservation, ReservationListQuery, ReservationPage, ReservationStatus,
} from '../../models/reservation-admin.model.js';
import { queryRows, type PostgresPool } from '../database/postgres-database.js';
import type { ReservationAdminRepository } from './reservation-admin-repository.js';

interface ReservationRow {
  folio: string;
  created_at: Date;
  status: ReservationStatus;
  article_ids: string[];
  article_names: string[];
  display_name: string | null;
  phone_number: string | null;
  sender_id: string;
  notice_status: NonNullable<Reservation['noticeStatus']> | null;
  expires_at: Date | null;
  payment_reported_at: Date | null;
  confirmed_at: Date | null;
  amount: string | null;
  needs_reconciliation: boolean;
}

type HistoryEvent = NonNullable<Reservation['history']>[number];
type HistoryRow = Omit<HistoryEvent, 'occurredAt' | 'actorInfo'> & {
  occurredAt: Date;
  senderId: string | null;
  displayName: string | null;
  phoneNumber: string | null;
  customerId: string | null;
  customName: string | null;
};

function historyEvent(row: HistoryRow, reservation: ReservationRow): HistoryEvent {
  const { occurredAt, senderId, displayName, phoneNumber, customerId, customName, ...event } = row;
  const kind = row.actor === 'system' ? 'system'
    : customerId ? 'customer'
    : senderId || row.actor === reservation.sender_id ? 'whatsapp'
    : /^[^\s@]+@[^\s@]+$/.test(row.actor) ? 'administrator'
    : 'unknown';
  return {
    ...event,
    occurredAt: occurredAt.toISOString(),
    actorInfo: {
      kind,
      name: customName ?? displayName,
      phoneNumber: phoneNumber ?? (row.actor === reservation.sender_id ? reservation.phone_number : null),
    },
  };
}

const reconciliation = `EXISTS (
  SELECT 1 FROM whatsapp_reservation_payments AS payment
  WHERE payment.folio = orders.folio AND payment.status = 'reconciliation_required'
)`;
const effectiveStatus = `CASE WHEN orders.status = 'awaiting_payment' AND orders.expires_at <= statement_timestamp()
  THEN 'expired' ELSE orders.status END`;
const ordersWithContact = `
  SELECT orders.folio::text, orders.created_at, ${effectiveStatus} AS status, orders.article_ids, orders.article_names,
         orders.expires_at, orders.payment_reported_at, orders.confirmed_at,
         (SELECT sum(unit_price_mxn)::text FROM whatsapp_reservation_items WHERE folio = orders.folio) AS amount,
         ${reconciliation} AS needs_reconciliation,
          sender.display_name, COALESCE(orders.delivery_phone_number, sender.phone_number) AS phone_number,
          orders.whatsapp_sender_id AS sender_id, outbox.delivery_state AS notice_status
  FROM whatsapp_reservation_orders AS orders
   LEFT JOIN whatsapp_senders AS sender USING (whatsapp_sender_id)
   LEFT JOIN whatsapp_reservation_outbox AS outbox ON outbox.folio = orders.folio
     AND outbox.event_type = 'payment_authorized'
`;

function toReservation(row: ReservationRow): Reservation {
  return {
    folio: row.folio,
    createdAt: row.created_at.toISOString(),
    status: row.status,
    articleIds: row.article_ids,
    articleNames: row.article_names,
    displayName: row.display_name,
    phoneNumber: row.phone_number,
    senderId: row.sender_id,
    noticeStatus: row.notice_status,
    expiresAt: row.expires_at?.toISOString() ?? null,
    paymentReportedAt: row.payment_reported_at?.toISOString() ?? null,
    confirmedAt: row.confirmed_at?.toISOString() ?? null,
    amount: row.amount,
    needsReconciliation: row.needs_reconciliation,
  };
}

export class PostgresReservationAdminRepository implements ReservationAdminRepository {
  constructor(private readonly pool: PostgresPool) {}

  async list({ page, pageSize, status, queue }: ReservationListQuery): Promise<ReservationPage> {
    const offset = (BigInt(page) - 1n) * BigInt(pageSize);
    const rows = await queryRows<({ folio: null } | ReservationRow) & { total: string }>(this.pool, `
      SELECT page_rows.*, counts.total
      FROM (
        SELECT count(*)::text AS total FROM whatsapp_reservation_orders AS orders
        WHERE ($1::text IS NULL OR ${effectiveStatus} = $1) AND (NOT $4::boolean OR ${reconciliation})
      ) AS counts
      LEFT JOIN (
        ${ordersWithContact}
        WHERE ($1::text IS NULL OR ${effectiveStatus} = $1) AND (NOT $4::boolean OR ${reconciliation})
        ORDER BY orders.created_at DESC, orders.folio DESC
        LIMIT $2 OFFSET $3
      ) AS page_rows ON true
      ORDER BY page_rows.created_at DESC, page_rows.folio::bigint DESC
    `, [status ?? null, pageSize, offset.toString(), queue === 'reconciliation']);
    return {
      reservations: rows.filter((row) => row.folio !== null).map(toReservation),
      total: Number(rows[0]?.total ?? 0),
      page,
      pageSize,
    };
  }

  async findByFolio(folio: string): Promise<Reservation | undefined> {
    const [row] = await queryRows<ReservationRow & { customer: ConfirmedCustomer | null }>(this.pool, `
      SELECT reservation.*, (
        SELECT json_build_object('id', customer.id::text, 'customName', customer.custom_name)
        FROM customers AS customer
        WHERE customer.whatsapp_sender_id = reservation.sender_id AND customer.archived_at IS NULL
      ) AS customer
      FROM (${ordersWithContact} WHERE orders.folio = $1) AS reservation
    `, [folio]);
    if (!row) return;
    const [payments, history] = await Promise.all([
      queryRows<NonNullable<Reservation['payments']>[number] & { reported: Date; reviewed: Date | null }>(this.pool, `
        SELECT id::text, status, reported_at AS reported, reviewed_at AS reviewed, amount::text, currency,
          bank_transaction_id AS "bankTransactionId", evidence_media_type AS "evidenceMediaType",
          resolution_reason AS reason FROM whatsapp_reservation_payments WHERE folio = $1 ORDER BY reported_at, id
      `, [folio]),
      queryRows<HistoryRow>(this.pool, `
        SELECT actor, occurred_at AS "occurredAt", operation_id AS "operationId",
          from_status AS "fromStatus", to_status AS "toStatus", reason, action AS "paymentAction",
          sender.whatsapp_sender_id AS "senderId", NULLIF(btrim(sender.display_name), '') AS "displayName",
          NULLIF(btrim(sender.phone_number), '') AS "phoneNumber", customer.id::text AS "customerId",
          customer.custom_name AS "customName"
        FROM (
          SELECT actor, occurred_at, operation_id, from_status, to_status, reason, NULL::text AS action
          FROM whatsapp_reservation_transitions WHERE folio = $1
          UNION ALL
          SELECT actor, occurred_at, operation_id, from_status, to_status, reason, action
          FROM whatsapp_reservation_payment_operations WHERE folio = $1
        ) AS history
        LEFT JOIN whatsapp_senders AS sender ON sender.whatsapp_sender_id = history.actor
        LEFT JOIN customers AS customer ON customer.whatsapp_sender_id = sender.whatsapp_sender_id
          AND customer.archived_at IS NULL
        ORDER BY occurred_at, operation_id, to_status
      `, [folio]),
    ]);
    return {
      ...toReservation(row),
      ...(row.customer ? { customer: row.customer } : {}),
      payments: payments.map(({ reported, reviewed, ...payment }) => ({
        ...payment, reportedAt: reported.toISOString(), reviewedAt: reviewed?.toISOString() ?? null,
      })),
      history: history.map((event) => historyEvent(event, row)),
    };
  }

  async evidence(folio: string, paymentId: string) {
    const [row] = await queryRows<{ key: string; mediaType: string }>(this.pool, `
      SELECT evidence_key AS key, evidence_media_type AS "mediaType"
      FROM whatsapp_reservation_payments WHERE folio = $1 AND id = $2
    `, [folio, paymentId]);
    return row;
  }

}
