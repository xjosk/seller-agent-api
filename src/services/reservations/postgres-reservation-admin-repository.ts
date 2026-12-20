import type {
  Reservation, ReservationListQuery, ReservationPage, ReservationStatus, ReservationTargetStatus,
} from '../../models/reservation-admin.model.js';
import { queryRows, withTransaction, type PostgresPool } from '../database/postgres-database.js';
import type { ReservationAdminRepository, ReservationTransition } from './reservation-admin-repository.js';

interface ReservationRow {
  folio: string;
  created_at: Date;
  status: ReservationStatus;
  article_ids: string[];
  article_names: string[];
  display_name: string | null;
  phone_number: string | null;
}

const ordersWithContact = `
  SELECT orders.folio::text, orders.created_at, orders.status, orders.article_ids, orders.article_names,
         sender.display_name, sender.phone_number
  FROM whatsapp_reservation_orders AS orders
  LEFT JOIN whatsapp_senders AS sender USING (whatsapp_sender_id)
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
  };
}

export class PostgresReservationAdminRepository implements ReservationAdminRepository {
  constructor(private readonly pool: PostgresPool) {}

  async list({ page, pageSize, status }: ReservationListQuery): Promise<ReservationPage> {
    const offset = (BigInt(page) - 1n) * BigInt(pageSize);
    const rows = await queryRows<({ folio: null } | ReservationRow) & { total: string }>(this.pool, `
      SELECT page_rows.*, counts.total
      FROM (
        SELECT count(*)::text AS total FROM whatsapp_reservation_orders
        WHERE ($1::text IS NULL OR status = $1)
      ) AS counts
      LEFT JOIN (
        ${ordersWithContact}
        WHERE ($1::text IS NULL OR orders.status = $1)
        ORDER BY orders.created_at DESC, orders.folio DESC
        LIMIT $2 OFFSET $3
      ) AS page_rows ON true
      ORDER BY page_rows.created_at DESC, page_rows.folio::bigint DESC
    `, [status ?? null, pageSize, offset.toString()]);
    return {
      reservations: rows.filter((row) => row.folio !== null).map(toReservation),
      total: Number(rows[0]?.total ?? 0),
      page,
      pageSize,
    };
  }

  async findByFolio(folio: string): Promise<Reservation | undefined> {
    const [row] = await queryRows<ReservationRow>(this.pool, `
      ${ordersWithContact} WHERE orders.folio = $1
    `, [folio]);
    return row && toReservation(row);
  }

  changeStatus(folio: string, status: ReservationTargetStatus): Promise<ReservationTransition> {
    return withTransaction(this.pool, async (client) => {
      if (status === 'confirmed') {
        // Serialize confirmations before taking order locks: each successful one can update any pending order.
        await client.query("SELECT pg_advisory_xact_lock(hashtext('whatsapp_reservation_admin_confirmation'))");
      }
      const [row] = await queryRows<ReservationRow>(client, `
        ${ordersWithContact} WHERE orders.folio = $1 FOR UPDATE OF orders
      `, [folio]);
      if (!row) return { kind: 'not_found' };

      const reservation = toReservation(row);
      if (reservation.status === status) return { kind: 'unchanged', reservation };
      if (reservation.status !== 'pending_admin_confirmation') return { kind: 'conflict', reservation };

      let nextStatus: ReservationStatus = status;
      if (status === 'confirmed') {
        const articles = await queryRows<{ id: string; status: string }>(client, `
          SELECT id::text, status FROM articles
          WHERE id::text = ANY($1::text[])
          ORDER BY articles.id FOR UPDATE
        `, [reservation.articleIds]);
        const available = new Set(articles.filter((article) => article.status === 'available').map(({ id }) => id));
        if (!reservation.articleIds.every((id) => available.has(id))) {
          nextStatus = 'unavailable';
        } else {
          await client.query("UPDATE articles SET status = 'reserved' WHERE id::text = ANY($1::text[])", [
            reservation.articleIds,
          ]);
        }
      }

      await client.query('UPDATE whatsapp_reservation_orders SET status = $2 WHERE folio = $1', [folio, nextStatus]);
      if (nextStatus === 'confirmed') {
        await client.query(`
          UPDATE whatsapp_reservation_orders AS orders SET status = 'unavailable'
          WHERE orders.status = 'pending_admin_confirmation' AND EXISTS (
            SELECT 1 FROM unnest(orders.article_ids) AS selected(article_id)
            WHERE NOT EXISTS (
              SELECT 1 FROM articles WHERE id::text = selected.article_id AND status = 'available'
            )
          )
        `);
      }
      return {
        kind: nextStatus === 'unavailable' ? 'conflict' : 'changed',
        reservation: { ...reservation, status: nextStatus },
      };
    });
  }
}
