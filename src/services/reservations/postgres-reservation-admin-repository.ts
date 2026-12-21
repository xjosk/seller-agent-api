import type {
  Reservation, ReservationListQuery, ReservationPage, ReservationStatus, ReservationTargetStatus,
} from '../../models/reservation-admin.model.js';
import { randomUUID } from 'node:crypto';
import { queryRows, type PostgresPool } from '../database/postgres-database.js';
import type { ReservationAdminRepository, ReservationTransition } from './reservation-admin-repository.js';
import { PostgresWhatsAppReservationRepository } from './postgres-whatsapp-reservation-repository.js';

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
  private readonly reservations: PostgresWhatsAppReservationRepository;

  constructor(private readonly pool: PostgresPool) {
    this.reservations = new PostgresWhatsAppReservationRepository(pool);
  }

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

  async changeStatus(folio: string, status: ReservationTargetStatus, actor: string): Promise<ReservationTransition> {
    // Recording a sale requires the payment review flow.
    const reservation = await this.findByFolio(folio);
    if (!reservation) return { kind: 'not_found' };
    if (status === 'confirmed') {
      return { kind: reservation.status === status ? 'unchanged' : 'conflict', reservation };
    }
    const kind = await this.reservations.resolve(folio, status, actor, randomUUID());
    if (kind === 'not_found') return { kind };
    const current = await this.findByFolio(folio);
    return current ? { kind, reservation: current } : { kind: 'not_found' };
  }
}
