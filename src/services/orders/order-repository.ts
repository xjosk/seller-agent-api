import type { Article } from '../../models/article.model.js';
import type { Order, OrderStatus } from '../../models/order.model.js';
import type { ArticleHeadingFields } from '../articles/article-heading.js';

export type OrderSummaryArticle = ArticleHeadingFields & Pick<Article, 'brand' | 'variant' | 'priceMxn' | 'status'>;

export interface WhatsAppOrderConfirmation {
  readonly messageId: string;
  readonly summarize: (order: Order, articles: readonly OrderSummaryArticle[]) => string;
}

export interface WhatsAppOrderCancellation {
  readonly messageId: string;
  readonly reply: string;
}

export interface AddToPendingResult {
  readonly order: Order;
  readonly added: boolean;
}

export interface OrderRepository {
  create(senderId: string, articleId: string): Promise<Order>;
  addToPending(senderId: string, articleId: string): Promise<AddToPendingResult>;
  getPending(senderId: string): Promise<Order | null>;
  getById(senderId: string, orderId: string): Promise<Order | null>;
  list(senderId: string): Promise<readonly Order[]>;
  changeArticle(senderId: string, orderId: string, articleId: string, previousArticleId?: string): Promise<Order>;
  confirm(senderId: string, orderId: string, confirmation?: WhatsAppOrderConfirmation): Promise<Order>;
  cancel(senderId: string, orderId: string, cancellation?: WhatsAppOrderCancellation): Promise<Order>;
}

export class OrderItemConflictError extends Error {
  constructor(readonly orderId: string) {
    super(`Cannot replace the requested article in order ${orderId}`);
    this.name = 'OrderItemConflictError';
  }
}

export class OrderNotFoundError extends Error {
  constructor(readonly orderId: string) {
    super(`Order not found: ${orderId}`);
    this.name = 'OrderNotFoundError';
  }
}

export class OrderStateConflictError extends Error {
  constructor(readonly orderId: string, readonly status: OrderStatus) {
    super(`Order ${orderId} has incompatible status: ${status}`);
    this.name = 'OrderStateConflictError';
  }
}

export class PendingOrderConflictError extends Error {
  constructor(readonly senderId: string) {
    super(`Sender already has a pending order: ${senderId}`);
    this.name = 'PendingOrderConflictError';
  }
}

export class OrderArticleNotFoundError extends Error {
  constructor(readonly articleId: string) {
    super(`Article not found: ${articleId}`);
    this.name = 'OrderArticleNotFoundError';
  }
}

export class OrderArticleUnavailableError extends Error {
  constructor(readonly articleId: string) {
    super(`Article is not available: ${articleId}`);
    this.name = 'OrderArticleUnavailableError';
  }
}
