import type { Order, OrderStatus } from '../models/order.model.js';

export interface OrderRepository {
  create(senderId: string, articleId: string): Promise<Order>;
  getPending(senderId: string): Promise<Order | null>;
  getById(senderId: string, orderId: string): Promise<Order | null>;
  list(senderId: string): Promise<readonly Order[]>;
  changeArticle(senderId: string, orderId: string, articleId: string): Promise<Order>;
  confirm(senderId: string, orderId: string): Promise<Order>;
  cancel(senderId: string, orderId: string): Promise<Order>;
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
