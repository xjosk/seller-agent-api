import type { Order } from '../../models/order.model.js';
import type { AddToPendingResult, OrderRepository, WhatsAppOrderCancellation, WhatsAppOrderConfirmation } from './order-repository.js';

function validateSenderId(senderId: string): void {
  if (!senderId.trim()) throw new TypeError('WhatsApp sender ID must not be empty');
}

export class OrderService {
  constructor(private readonly repository: OrderRepository) {}

  async create(senderId: string, articleId: string): Promise<Order> {
    validateSenderId(senderId);
    return this.repository.create(senderId, articleId);
  }

  async addToPending(senderId: string, articleId: string): Promise<AddToPendingResult> {
    validateSenderId(senderId);
    return this.repository.addToPending(senderId, articleId);
  }

  async getPending(senderId: string): Promise<Order | null> {
    validateSenderId(senderId);
    return this.repository.getPending(senderId);
  }

  async getById(senderId: string, orderId: string): Promise<Order | null> {
    validateSenderId(senderId);
    return this.repository.getById(senderId, orderId);
  }

  async list(senderId: string): Promise<readonly Order[]> {
    validateSenderId(senderId);
    return this.repository.list(senderId);
  }

  async changeArticle(
    senderId: string,
    orderId: string,
    articleId: string,
    previousArticleId?: string,
  ): Promise<Order> {
    validateSenderId(senderId);
    return previousArticleId === undefined
      ? this.repository.changeArticle(senderId, orderId, articleId)
      : this.repository.changeArticle(senderId, orderId, articleId, previousArticleId);
  }

  async confirm(senderId: string, orderId: string, confirmation?: WhatsAppOrderConfirmation): Promise<Order> {
    validateSenderId(senderId);
    return confirmation === undefined
      ? this.repository.confirm(senderId, orderId)
      : this.repository.confirm(senderId, orderId, confirmation);
  }

  async cancel(senderId: string, orderId: string, cancellation?: WhatsAppOrderCancellation): Promise<Order> {
    validateSenderId(senderId);
    return cancellation === undefined
      ? this.repository.cancel(senderId, orderId)
      : this.repository.cancel(senderId, orderId, cancellation);
  }
}
