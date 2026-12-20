import type { PoolClient } from 'pg';
import type { OrderCloseAction, OrderCloseAttempt, OrderCloseIntent, OrderCloseRepository } from '../orders/orders-feature.js';
import type { PostgresOrderCloseWriter } from '../orders/postgres-order-repository.js';
import { queryRows, withTransaction, type PostgresPool } from '../database/postgres-database.js';

export class PostgresWhatsAppOrderCloseRepository implements OrderCloseRepository, PostgresOrderCloseWriter {
  constructor(private readonly pool: PostgresPool) {}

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
      SELECT order_id AS "orderId", action, ignored, reply, sent FROM attempt
    `, [senderId, messageId, intent]);
    return attempt ? { attempt, created: true }
      : { attempt: await this.getOrderCloseAttempt(senderId, messageId), created: false };
  }

  async getOrderCloseAttempt(senderId: string, messageId: string): Promise<OrderCloseAttempt> {
    const attempt = await this.findOrderCloseAttempt(senderId, messageId);
    if (!attempt) throw new Error('Missing WhatsApp order close attempt');
    return attempt;
  }

  async findOrderCloseAttempt(senderId: string, messageId: string): Promise<OrderCloseAttempt | undefined> {
    const [attempt] = await queryRows<OrderCloseAttempt>(this.pool, `
      SELECT order_id AS "orderId", action, ignored, reply, sent FROM whatsapp_order_close_attempts
      WHERE whatsapp_sender_id = $1 AND message_id = $2
    `, [senderId, messageId]);
    return attempt;
  }

  async saveOrderCloseFailure(senderId: string, messageId: string, reply: string): Promise<void> {
    await this.pool.query(`
      UPDATE whatsapp_order_close_attempts SET reply = $3
      WHERE whatsapp_sender_id = $1 AND message_id = $2 AND reply IS NULL
    `, [senderId, messageId, reply]);
  }

  async recordClosedOrder(
    client: PoolClient,
    customerId: string,
    eventId: string,
    orderId: string,
    reply: string,
  ): Promise<void> {
    const result = await client.query(`
      UPDATE whatsapp_order_close_attempts SET reply = $4, needs_cleanup = TRUE
      WHERE whatsapp_sender_id = $1 AND message_id = $2 AND order_id = $3 AND reply IS NULL
    `, [customerId, eventId, orderId, reply]);
    if (result.rowCount !== 1) throw new Error('Missing unresolved WhatsApp order close attempt');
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
      await client.query(`
        UPDATE whatsapp_catalog_selections
        SET article_ids = '{}', pending_step = NULL, selected_article_id = NULL
        WHERE whatsapp_sender_id = $1 AND cardinality(article_ids) > 0
      `, [senderId]);
      await client.query('DELETE FROM whatsapp_order_close_prompts WHERE whatsapp_sender_id = $1', [senderId]);
      await client.query(`
        UPDATE whatsapp_order_close_attempts SET needs_cleanup = FALSE WHERE whatsapp_sender_id = $1 AND needs_cleanup
      `, [senderId]);
    });
  }
}
