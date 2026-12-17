export type OrderStatus = 'pending' | 'confirmed' | 'cancelled';

export interface OrderItem {
  readonly id: string;
  readonly articleId: string;
}

export interface Order {
  readonly id: string;
  readonly whatsappSenderId: string;
  readonly status: OrderStatus;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly items: readonly OrderItem[];
}
