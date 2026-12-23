import type {
  WhatsAppMessageHandler,
  WhatsAppWebhookPayload,
} from '../../models/whatsapp-webhook.model.js';
import type { WhatsAppPaymentReportService } from './whatsapp-payment-report.service.js';
import type { PostgresWhatsAppConversationControlRepository } from './postgres-whatsapp-conversation-control-repository.js';

const MESSAGE_TIMESTAMP_WINDOW_SECONDS = 120;

export interface ProcessWebhookResult {
  readonly messagesProcessed: number;
}

export interface DurableWhatsAppWebhook {
  readonly repository: Pick<PostgresWhatsAppConversationControlRepository, 'scope' | 'receiveMessage' | 'receiveDeliveryStatus'>;
  readonly hasActiveThread: (threadId: string) => Promise<boolean>;
}

function deliveryStatus(value: unknown): { id: string; status: string; timestamp: string } | null {
  if (!value || typeof value !== 'object' || !('id' in value) || !('status' in value) || !('timestamp' in value)) {
    return null;
  }
  return typeof value.id === 'string' && typeof value.status === 'string' && typeof value.timestamp === 'string'
    ? { id: value.id, status: value.status, timestamp: value.timestamp } : null;
}

export class WhatsAppWebhookService {
  constructor(
    private readonly messageHandler: WhatsAppMessageHandler,
    private readonly paymentReports?: Pick<WhatsAppPaymentReportService, 'handle'>,
    private readonly durable?: DurableWhatsAppWebhook,
  ) {}

  async process(payload: WhatsAppWebhookPayload): Promise<ProcessWebhookResult> {
    const receivedAtSeconds = Math.floor(Date.now() / 1000);
    let messagesProcessed = 0;

    for (const entry of payload.entry) {
      for (const change of entry.changes) {
        if (this.durable) {
          const { scope } = this.durable.repository;
          if (entry.id !== scope.businessId || change.value.metadata.phone_number_id !== scope.phoneNumberId) continue;
          if (change.field !== 'messages') continue;
          for (const value of change.value.statuses ?? []) {
            const status = deliveryStatus(value);
            if (status) {
              await this.durable.repository.receiveDeliveryStatus(status.id, status.status, status.timestamp, value);
            }
          }
        }
        for (const message of change.value.messages ?? []) {
          const timestampOffsetSeconds = Number(message.timestamp) - receivedAtSeconds;
          const contacts = change.value.contacts ?? [];
          const contactByUserId = message.from_user_id
            ? contacts.find(({ user_id }) => user_id === message.from_user_id)
            : undefined;
          const contact = contactByUserId ?? contacts.find(({ wa_id, user_id }) =>
            message.from && wa_id === message.from && (!message.from_user_id || !user_id || user_id === message.from_user_id),
          );
          if (this.durable) {
            const paymentAttachment = !!this.paymentReports && (message.type === 'image' || message.type === 'document');
            const eligible = timestampOffsetSeconds <= MESSAGE_TIMESTAMP_WINDOW_SECONDS &&
              (paymentAttachment || timestampOffsetSeconds >= -MESSAGE_TIMESTAMP_WINDOW_SECONDS);
            if (await this.durable.repository.receiveMessage({ message, contact, eligible }, this.durable.hasActiveThread)) {
              messagesProcessed += 1;
            }
            continue;
          }
          if (timestampOffsetSeconds > MESSAGE_TIMESTAMP_WINDOW_SECONDS) continue;
          if (await this.paymentReports?.handle(message)) {
            messagesProcessed += 1;
            continue;
          }
          if (timestampOffsetSeconds < -MESSAGE_TIMESTAMP_WINDOW_SECONDS) continue;
          if (contact) await this.messageHandler(message, contact);
          else await this.messageHandler(message);
          messagesProcessed += 1;
        }
      }
    }

    return { messagesProcessed };
  }
}
