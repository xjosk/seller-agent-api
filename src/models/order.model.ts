export type OrderStatus = 'pending' | 'confirmed' | 'cancelled';

export interface Order {
  readonly id: string;
  readonly whatsappSenderId: string;
  readonly status: OrderStatus;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly articleId: string;
}
