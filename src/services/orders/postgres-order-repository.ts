import type { PoolClient } from 'pg';
import { articleIdSchema } from '../../models/article.model.js';
import type { Order, OrderItem, OrderStatus } from '../../models/order.model.js';
import {
  OrderArticleNotFoundError,
  OrderArticleUnavailableError,
  OrderItemConflictError,
  OrderNotFoundError,
  OrderStateConflictError,
  PendingOrderConflictError,
  type AddToPendingResult,
  type OrderRepository,
  type OrderSummaryArticle,
  type WhatsAppOrderCancellation,
  type WhatsAppOrderConfirmation,
} from './order-repository.js';
import { findLockedArticle, mapArticleRow } from '../articles/postgres-article-repository.js';
import { queryRows, withTransaction, type PostgresPool } from '../database/postgres-database.js';

interface OrderRow {
  readonly id: string;
  readonly whatsapp_sender_id: string;
  readonly status: OrderStatus;
  readonly created_at: Date;
  readonly updated_at: Date;
  readonly items: readonly OrderItem[];
}

const itemArticleId = 'COALESCE(cell_phone_article_id, computer_article_id, smart_glasses_article_id)';
const orderColumns = `
  id, whatsapp_sender_id, status, created_at, updated_at,
  (SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'id', order_items.id::text, 'articleId', ${itemArticleId}::text
  ) ORDER BY order_items.id), '[]'::jsonb)
  FROM order_items WHERE order_id = orders.id) AS items
`;

function mapOrder(row: OrderRow): Order {
  return {
    id: row.id,
    whatsappSenderId: row.whatsapp_sender_id,
    status: row.status,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
    items: row.items,
  };
}

async function requireAvailableArticle(client: PoolClient, articleId: string) {
  if (!articleIdSchema.safeParse(articleId).success) throw new OrderArticleNotFoundError(articleId);
  // A shared row lock lets other orders select this article while blocking catalog updates.
  const article = await findLockedArticle(client, articleId, 'SHARE');
  if (!article) throw new OrderArticleNotFoundError(articleId);
  if (article.status !== 'available') throw new OrderArticleUnavailableError(articleId);
  return article;
}

async function availableArticleReferences(client: PoolClient, articleId: string) {
  const article = await requireAvailableArticle(client, articleId);
  return [
    article.type === 'cell_phone' ? article.id : null,
    article.type === 'computer' ? article.id : null,
    article.type === 'smart_glasses' ? article.id : null,
  ];
}

async function lockOrder(client: PoolClient, senderId: string, orderId: string): Promise<OrderRow> {
  if (!articleIdSchema.safeParse(orderId).success) throw new OrderNotFoundError(orderId);
  const { rows: [row] } = await client.query<OrderRow>(`
    SELECT id FROM orders WHERE whatsapp_sender_id = $1 AND id = $2 FOR NO KEY UPDATE
  `, [senderId, orderId]);
  if (!row) throw new OrderNotFoundError(orderId);
  // Read the lines with a fresh snapshot after acquiring the header lock.
  return readOrder(client, row.id);
}

async function readOrder(client: PoolClient, orderId: string): Promise<OrderRow> {
  const { rows: [row] } = await client.query<OrderRow>(`
    SELECT ${orderColumns} FROM orders WHERE id = $1
  `, [orderId]);
  if (!row) throw new OrderNotFoundError(orderId);
  return row;
}

async function insertItem(
  client: PoolClient,
  orderId: string,
  references: Awaited<ReturnType<typeof availableArticleReferences>>,
): Promise<void> {
  await client.query(`
    INSERT INTO order_items (order_id, cell_phone_article_id, computer_article_id, smart_glasses_article_id)
    VALUES ($1, $2, $3, $4)
  `, [orderId, ...references]);
}

async function touchOrder(client: PoolClient, orderId: string): Promise<void> {
  await client.query('UPDATE orders SET updated_at = statement_timestamp() WHERE id = $1', [orderId]);
}

export class PostgresOrderRepository implements OrderRepository {
  constructor(private readonly pool: PostgresPool) {}

  async create(senderId: string, articleId: string): Promise<Order> {
    return withTransaction(this.pool, async (client) => {
      const references = await availableArticleReferences(client, articleId);
      const { rows: [row] } = await client.query<{ id: string }>(`
        INSERT INTO orders (whatsapp_sender_id) VALUES ($1)
        ON CONFLICT (whatsapp_sender_id) WHERE status = 'pending' DO NOTHING
        RETURNING id
      `, [senderId]);
      if (!row) throw new PendingOrderConflictError(senderId);
      await insertItem(client, row.id, references);
      return mapOrder(await readOrder(client, row.id));
    });
  }

  async addToPending(senderId: string, articleId: string): Promise<AddToPendingResult> {
    return withTransaction(this.pool, async (client) => {
      // The partial unique index serializes competing inserts and locks an existing pending order.
      const { rows: [row] } = await client.query<{ id: string }>(`
        INSERT INTO orders (whatsapp_sender_id) VALUES ($1)
        ON CONFLICT (whatsapp_sender_id) WHERE status = 'pending'
        DO UPDATE SET whatsapp_sender_id = EXCLUDED.whatsapp_sender_id
        RETURNING id
      `, [senderId]);
      if (!row) throw new Error('PostgreSQL did not return the pending order');
      const order = await readOrder(client, row.id);
      if (order.items.some((item) => item.articleId === articleId)) {
        await requireAvailableArticle(client, articleId);
        return { order: mapOrder(order), added: false };
      }
      const references = await availableArticleReferences(client, articleId);
      await insertItem(client, row.id, references);
      await touchOrder(client, row.id);
      return { order: mapOrder(await readOrder(client, row.id)), added: true };
    });
  }

  async getPending(senderId: string): Promise<Order | null> {
    const [row] = await queryRows<OrderRow>(this.pool, `
      SELECT ${orderColumns} FROM orders WHERE whatsapp_sender_id = $1 AND status = 'pending'
    `, [senderId]);
    return row ? mapOrder(row) : null;
  }

  async getById(senderId: string, orderId: string): Promise<Order | null> {
    if (!articleIdSchema.safeParse(orderId).success) return null;
    const [row] = await queryRows<OrderRow>(this.pool, `
      SELECT ${orderColumns} FROM orders WHERE whatsapp_sender_id = $1 AND id = $2
    `, [senderId, orderId]);
    return row ? mapOrder(row) : null;
  }

  async list(senderId: string): Promise<readonly Order[]> {
    const rows = await queryRows<OrderRow>(this.pool, `
      SELECT ${orderColumns} FROM orders WHERE whatsapp_sender_id = $1
      ORDER BY created_at DESC, id DESC
    `, [senderId]);
    return rows.map(mapOrder);
  }

  async changeArticle(
    senderId: string,
    orderId: string,
    articleId: string,
    previousArticleId?: string,
  ): Promise<Order> {
    return withTransaction(this.pool, async (client) => {
      const order = await lockOrder(client, senderId, orderId);
      if (order.status !== 'pending') throw new OrderStateConflictError(orderId, order.status);
      const item = previousArticleId === undefined && order.items.length === 1
        ? order.items[0]
        : order.items.find((line) => line.articleId === previousArticleId);
      if (!item || order.items.some((line) => line.id !== item.id && line.articleId === articleId)) {
        throw new OrderItemConflictError(orderId);
      }
      const references = await availableArticleReferences(client, articleId);
      await client.query(`
        UPDATE order_items SET
          cell_phone_article_id = $2, computer_article_id = $3, smart_glasses_article_id = $4
        WHERE id = $1
      `, [item.id, ...references]);
      await touchOrder(client, orderId);
      return mapOrder(await readOrder(client, orderId));
    });
  }

  confirm(senderId: string, orderId: string, confirmation?: WhatsAppOrderConfirmation): Promise<Order> {
    return this.close(senderId, orderId, 'confirmed', confirmation);
  }

  cancel(senderId: string, orderId: string, cancellation?: WhatsAppOrderCancellation): Promise<Order> {
    return this.close(senderId, orderId, 'cancelled', cancellation && {
      messageId: cancellation.messageId,
      summarize: () => cancellation.reply,
    });
  }

  private async close(
    senderId: string,
    orderId: string,
    status: Exclude<OrderStatus, 'pending'>,
    whatsappReply?: WhatsAppOrderConfirmation,
  ): Promise<Order> {
    return withTransaction(this.pool, async (client) => {
      const order = await lockOrder(client, senderId, orderId);
      if (order.status === status && !whatsappReply) return mapOrder(order);
      if (order.status !== 'pending') throw new OrderStateConflictError(orderId, order.status);
      const articles: OrderSummaryArticle[] = [];
      if (status === 'confirmed') {
        for (const item of order.items) {
          const row = await requireAvailableArticle(client, item.articleId);
          if (whatsappReply) articles.push(mapArticleRow(row));
        }
      }
      if (whatsappReply) {
        if (status === 'confirmed' && !articles.length) throw new OrderNotFoundError(orderId);
        // Store the WhatsApp reply and cleanup marker in the same transaction as the status change.
        const reply = whatsappReply.summarize(mapOrder(order), articles);
        const result = await client.query(`
          UPDATE whatsapp_order_close_attempts SET reply = $4, needs_cleanup = TRUE
          WHERE whatsapp_sender_id = $1 AND message_id = $2 AND order_id = $3 AND reply IS NULL
        `, [senderId, whatsappReply.messageId, orderId, reply]);
        if (result.rowCount !== 1) throw new Error('Missing unresolved WhatsApp order close attempt');
      }
      const { rows: [row] } = await client.query<OrderRow>(`
        UPDATE orders SET status = $3, updated_at = statement_timestamp()
        WHERE whatsapp_sender_id = $1 AND id = $2
        RETURNING ${orderColumns}
      `, [senderId, orderId, status]);
      if (!row) throw new Error('PostgreSQL did not return the closed order');
      return mapOrder(row);
    });
  }
}
