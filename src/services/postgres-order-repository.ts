import type { PoolClient } from 'pg';
import { articleIdSchema } from '../models/article.model.js';
import type { Order, OrderStatus } from '../models/order.model.js';
import {
  OrderArticleNotFoundError,
  OrderArticleUnavailableError,
  OrderNotFoundError,
  OrderStateConflictError,
  PendingOrderConflictError,
  type OrderRepository,
} from './order-repository.js';
import { findLockedArticle } from './postgres-article-repository.js';
import { queryRows, withTransaction, type PostgresPool } from './postgres-database.js';

interface OrderRow {
  readonly id: string;
  readonly whatsapp_sender_id: string;
  readonly status: OrderStatus;
  readonly created_at: Date;
  readonly updated_at: Date;
  readonly article_id: string;
}

const orderColumns = `
  id, whatsapp_sender_id, status, created_at, updated_at,
  COALESCE(cell_phone_article_id, computer_article_id, smart_glasses_article_id) AS article_id
`;

function mapOrder(row: OrderRow): Order {
  return {
    id: row.id,
    whatsappSenderId: row.whatsapp_sender_id,
    status: row.status,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
    articleId: row.article_id,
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
    SELECT ${orderColumns} FROM orders WHERE whatsapp_sender_id = $1 AND id = $2 FOR NO KEY UPDATE
  `, [senderId, orderId]);
  if (!row) throw new OrderNotFoundError(orderId);
  return row;
}

export class PostgresOrderRepository implements OrderRepository {
  constructor(private readonly pool: PostgresPool) {}

  async create(senderId: string, articleId: string): Promise<Order> {
    return withTransaction(this.pool, async (client) => {
      const references = await availableArticleReferences(client, articleId);
      const { rows: [row] } = await client.query<OrderRow>(`
        INSERT INTO orders (
          whatsapp_sender_id, cell_phone_article_id, computer_article_id, smart_glasses_article_id
        ) VALUES ($1, $2, $3, $4)
        ON CONFLICT (whatsapp_sender_id) WHERE status = 'pending' DO NOTHING
        RETURNING ${orderColumns}
      `, [senderId, ...references]);
      if (!row) throw new PendingOrderConflictError(senderId);
      return mapOrder(row);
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

  async changeArticle(senderId: string, orderId: string, articleId: string): Promise<Order> {
    return withTransaction(this.pool, async (client) => {
      const order = await lockOrder(client, senderId, orderId);
      if (order.status !== 'pending') throw new OrderStateConflictError(orderId, order.status);
      const references = await availableArticleReferences(client, articleId);
      const { rows: [row] } = await client.query<OrderRow>(`
        UPDATE orders SET
          cell_phone_article_id = $3, computer_article_id = $4, smart_glasses_article_id = $5,
          updated_at = statement_timestamp()
        WHERE whatsapp_sender_id = $1 AND id = $2
        RETURNING ${orderColumns}
      `, [senderId, orderId, ...references]);
      if (!row) throw new Error('PostgreSQL did not return the updated order');
      return mapOrder(row);
    });
  }

  confirm(senderId: string, orderId: string): Promise<Order> {
    return this.close(senderId, orderId, 'confirmed');
  }

  cancel(senderId: string, orderId: string): Promise<Order> {
    return this.close(senderId, orderId, 'cancelled');
  }

  private async close(
    senderId: string,
    orderId: string,
    status: Exclude<OrderStatus, 'pending'>,
  ): Promise<Order> {
    return withTransaction(this.pool, async (client) => {
      const order = await lockOrder(client, senderId, orderId);
      if (order.status === status) return mapOrder(order);
      if (order.status !== 'pending') throw new OrderStateConflictError(orderId, order.status);
      if (status === 'confirmed') await requireAvailableArticle(client, order.article_id);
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
