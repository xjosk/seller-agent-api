import type { PoolClient } from 'pg';
import { formatArticleHeading } from '../articles/article-heading.js';
import { queryRows, withTransaction, type PostgresPool } from '../database/postgres-database.js';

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
}

interface Confirmation {
  readonly article_ids: string[];
  readonly cleanup_reason: CleanupReason | null;
  readonly confirmation_message_id: string | null;
}

export type ReservationOutcome =
  | { readonly kind: 'confirmed'; readonly order: ReservationOrder; readonly cleanup: boolean }
  | { readonly kind: 'cancelled' | 'unavailable'; readonly cleanup: true }
  | { readonly kind: 'pending'; readonly names: readonly string[] }
  | { readonly kind: 'reopen' | 'unassigned' | 'resolve_selection' };

async function availableNames(client: PoolClient, ids: readonly string[]): Promise<string[] | null> {
  const rows = await queryRows<{
    id: string; brand: string; product_line: string | null; model: string; variant: string | null;
  }>(client, `
    SELECT id::text, brand, product_line, model, variant FROM articles
    WHERE id = ANY($1::bigint[]) AND status = 'available'
    ORDER BY articles.id FOR SHARE
  `, [ids]);
  const names = new Map(rows.map((row) => [
    row.id, formatArticleHeading({ ...row, productLine: row.product_line }),
  ]));
  const orderedNames = ids.map((id) => names.get(id));
  return orderedNames.every((name) => name !== undefined) ? orderedNames : null;
}

async function findOrder(client: PoolClient, senderId: string, messageId: string | null) {
  const [order] = await queryRows<ReservationOrder>(client, `
    SELECT folio::text, article_names FROM whatsapp_reservation_orders
    WHERE whatsapp_sender_id = $1 AND confirmation_message_id = $2
  `, [senderId, messageId]);
  return order;
}

export class PostgresWhatsAppReservationRepository {
  constructor(private readonly pool: PostgresPool) {}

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
        SELECT article_ids, cleanup_reason, confirmation_message_id
        FROM whatsapp_reservation_confirmations WHERE whatsapp_sender_id = $1
      `, [senderId]);
      if (pending?.cleanup_reason === 'confirmed') {
        const order = await findOrder(client, senderId, pending.confirmation_message_id);
        if (!order) throw new Error('Missing reservation order for pending cleanup');
        return { kind: 'confirmed', order, cleanup: true };
      }
      if (pending?.cleanup_reason) return { kind: pending.cleanup_reason, cleanup: true };

      const existing = decision === 'confirm' ? await findOrder(client, senderId, messageId) : undefined;
      if (existing) return { kind: 'confirmed', order: existing, cleanup: false };

      if (!pending) {
        if (selection === null) return null;
        if (selection === undefined) return { kind: 'resolve_selection' };
        if (typeof selection === 'string') return { kind: selection };

        const names = await availableNames(client, selection);
        await client.query(`
          INSERT INTO whatsapp_reservation_confirmations (whatsapp_sender_id, article_ids, cleanup_reason)
          VALUES ($1, $2, $3)
        `, [senderId, selection, names ? null : 'unavailable']);
        return names ? { kind: 'pending', names } : { kind: 'unavailable', cleanup: true };
      }

      const names = await availableNames(client, pending.article_ids);
      if (!names || decision === 'cancel') {
        const kind = names ? 'cancelled' : 'unavailable';
        await client.query(`
          UPDATE whatsapp_reservation_confirmations SET cleanup_reason = $2 WHERE whatsapp_sender_id = $1
        `, [senderId, kind]);
        return { kind, cleanup: true };
      }
      if (decision !== 'confirm') return { kind: 'pending', names };

      const [order] = await queryRows<ReservationOrder>(client, `
        INSERT INTO whatsapp_reservation_orders (whatsapp_sender_id, confirmation_message_id, article_ids, article_names)
        VALUES ($1, $2, $3, $4) RETURNING folio::text, article_names
      `, [senderId, messageId, pending.article_ids, names]);
      if (!order) throw new Error('PostgreSQL did not return the reservation order');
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
      return { kind: 'confirmed', order, cleanup: true };
    });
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

  private withSender<T>(
    senderId: string,
    createSender: boolean,
    operation: (client: PoolClient) => Promise<T>,
  ): Promise<T | undefined> {
    return withTransaction(this.pool, async (client) => {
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
