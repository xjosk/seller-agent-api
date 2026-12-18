import { articleCatalogDate } from '../articles/catalog/daily-article-catalog.service.js';
import { queryRows, withTransaction, type PostgresPool } from '../database/postgres-database.js';

export type WhatsAppCatalogPendingStep =
  | 'choose_action'
  | 'choose_detail_number'
  | 'choose_add_number'
  | 'offer_photo';

export interface WhatsAppCatalogSelection {
  readonly catalogDate: string;
  readonly articleIds: readonly string[];
  readonly pendingStep?: WhatsAppCatalogPendingStep;
  readonly selectedArticleId?: string;
}

export type WhatsAppCatalogFollowUp = Pick<WhatsAppCatalogSelection, 'pendingStep' | 'selectedArticleId'>;

interface WhatsAppCatalogSelectionRow {
  article_ids: string[];
  pending_step: WhatsAppCatalogPendingStep | null;
  selected_article_id: string | null;
}

type OrderCloseAction = 'confirm' | 'cancel';
export type OrderCloseIntent = 'explicit' | 'brief' | 'affirmative' | 'cancel-affirmative';

interface OrderCloseAttempt {
  order_id: string | null;
  action: OrderCloseAction;
  ignored: boolean;
  reply: string | null;
  sent: boolean;
}

export class PostgresWhatsAppCatalogSelectionRepository {
  constructor(
    private readonly pool: PostgresPool,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async expectOrderClose(senderId: string, orderId: string, action: OrderCloseAction = 'confirm'): Promise<void> {
    await this.pool.query(`
      INSERT INTO whatsapp_order_close_prompts (whatsapp_sender_id, order_id, action) VALUES ($1, $2, $3)
      ON CONFLICT (whatsapp_sender_id) DO UPDATE SET order_id = EXCLUDED.order_id, action = EXCLUDED.action
    `, [senderId, orderId, action]);
  }

  async clearOrderClosePrompt(senderId: string): Promise<void> {
    await this.pool.query('DELETE FROM whatsapp_order_close_prompts WHERE whatsapp_sender_id = $1', [senderId]);
  }

  async beginOrderClose(senderId: string, messageId: string, intent: OrderCloseIntent) {
    const [attempt] = await queryRows<OrderCloseAttempt>(this.pool, `
      WITH prompt AS (
        SELECT order_id, action FROM whatsapp_order_close_prompts
        WHERE whatsapp_sender_id = $1 AND (
          $3 = 'affirmative' OR ($3 = 'brief' AND action = 'confirm')
          OR ($3 = 'cancel-affirmative' AND action = 'cancel')
        )
        FOR UPDATE
      ), target AS (
        SELECT order_id, action FROM prompt
        UNION ALL
        SELECT id, 'confirm' FROM orders
        WHERE $3 = 'explicit' AND whatsapp_sender_id = $1 AND status = 'pending'
      ), attempt AS (
        INSERT INTO whatsapp_order_close_attempts (whatsapp_sender_id, message_id, order_id, action, ignored)
        SELECT $1, $2, target.order_id, COALESCE(target.action, 'confirm'),
          $3 <> 'explicit' AND target.order_id IS NULL
        FROM (VALUES (1)) AS incoming(event) LEFT JOIN target ON TRUE
        ON CONFLICT DO NOTHING
        RETURNING order_id, action, ignored, reply, sent
      ), consumed AS (
        DELETE FROM whatsapp_order_close_prompts USING attempt
        WHERE whatsapp_sender_id = $1 AND NOT attempt.ignored
      )
      SELECT order_id, action, ignored, reply, sent FROM attempt
    `, [senderId, messageId, intent]);
    return attempt ? { attempt, created: true }
      : { attempt: await this.getOrderCloseAttempt(senderId, messageId), created: false };
  }

  async getOrderCloseAttempt(senderId: string, messageId: string): Promise<OrderCloseAttempt> {
    const [attempt] = await queryRows<OrderCloseAttempt>(this.pool, `
      SELECT order_id, action, ignored, reply, sent FROM whatsapp_order_close_attempts
      WHERE whatsapp_sender_id = $1 AND message_id = $2
    `, [senderId, messageId]);
    if (!attempt) throw new Error('Missing WhatsApp order close attempt');
    return attempt;
  }

  async saveOrderCloseFailure(senderId: string, messageId: string, reply: string): Promise<void> {
    await this.pool.query(`
      UPDATE whatsapp_order_close_attempts SET reply = $3
      WHERE whatsapp_sender_id = $1 AND message_id = $2 AND reply IS NULL
    `, [senderId, messageId, reply]);
  }

  async markOrderCloseSent(senderId: string, messageId: string): Promise<void> {
    await this.pool.query(`
      UPDATE whatsapp_order_close_attempts SET sent = TRUE WHERE whatsapp_sender_id = $1 AND message_id = $2
    `, [senderId, messageId]);
  }

  async needsOrderCloseCleanup(senderId: string): Promise<boolean> {
    const [row] = await queryRows(this.pool, `
      SELECT 1 FROM whatsapp_order_close_attempts WHERE whatsapp_sender_id = $1 AND needs_cleanup LIMIT 1
    `, [senderId]);
    return row !== undefined;
  }

  async finishOrderCloseCleanup(senderId: string): Promise<void> {
    await withTransaction(this.pool, async (client) => {
      await client.query('DELETE FROM whatsapp_catalog_selections WHERE whatsapp_sender_id = $1', [senderId]);
      await client.query('DELETE FROM whatsapp_order_close_prompts WHERE whatsapp_sender_id = $1', [senderId]);
      await client.query(`
        UPDATE whatsapp_order_close_attempts SET needs_cleanup = FALSE WHERE whatsapp_sender_id = $1 AND needs_cleanup
      `, [senderId]);
    });
  }

  async save(senderId: string, selection: WhatsAppCatalogSelection): Promise<void> {
    await this.pool.query(`
      INSERT INTO whatsapp_catalog_selections (
        whatsapp_sender_id, catalog_date, article_ids, pending_step, selected_article_id
      )
      VALUES ($1, $2, $3, $4, $5)
      ON CONFLICT (whatsapp_sender_id) DO UPDATE
      SET catalog_date = EXCLUDED.catalog_date,
          article_ids = EXCLUDED.article_ids,
          pending_step = EXCLUDED.pending_step,
          selected_article_id = EXCLUDED.selected_article_id
      WHERE whatsapp_catalog_selections.catalog_date <= EXCLUDED.catalog_date
    `, [
      senderId,
      selection.catalogDate,
      selection.articleIds,
      selection.pendingStep ?? null,
      selection.selectedArticleId ?? null,
    ]);
  }

  async getCurrent(senderId: string): Promise<WhatsAppCatalogSelection | null> {
    const catalogDate = articleCatalogDate(this.now());
    const [row] = await queryRows<WhatsAppCatalogSelectionRow>(this.pool, `
      SELECT article_ids, pending_step, selected_article_id FROM whatsapp_catalog_selections
      WHERE whatsapp_sender_id = $1 AND catalog_date = $2
    `, [senderId, catalogDate]);
    if (!row) return null;

    return {
      catalogDate,
      articleIds: row.article_ids,
      ...(row.pending_step !== null ? { pendingStep: row.pending_step } : {}),
      ...(row.selected_article_id !== null ? { selectedArticleId: row.selected_article_id } : {}),
    };
  }

  async updateFollowUp(
    senderId: string,
    current: WhatsAppCatalogSelection,
    next: WhatsAppCatalogFollowUp,
  ): Promise<boolean> {
    if (current.catalogDate !== articleCatalogDate(this.now())) return false;

    const [row] = await queryRows<{ whatsapp_sender_id: string }>(this.pool, `
      UPDATE whatsapp_catalog_selections
      SET pending_step = $6, selected_article_id = $7
      WHERE whatsapp_sender_id = $1 AND catalog_date = $2 AND article_ids = $3
        AND pending_step IS NOT DISTINCT FROM $4
        AND selected_article_id IS NOT DISTINCT FROM $5
      RETURNING whatsapp_sender_id
    `, [
      senderId,
      current.catalogDate,
      current.articleIds,
      current.pendingStep ?? null,
      current.selectedArticleId ?? null,
      next.pendingStep ?? null,
      next.selectedArticleId ?? null,
    ]);
    return row !== undefined;
  }
}
