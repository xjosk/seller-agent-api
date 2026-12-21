import type {
  WhatsAppMessageHandler,
  WhatsAppWebhookPayload,
} from '../../models/whatsapp-webhook.model.js';
import type { WhatsAppPaymentReportService } from './whatsapp-payment-report.service.js';

const MESSAGE_TIMESTAMP_WINDOW_SECONDS = 120;

export interface ProcessWebhookResult {
  readonly messagesProcessed: number;
}

export class WhatsAppWebhookService {
  constructor(
    private readonly messageHandler: WhatsAppMessageHandler,
    private readonly paymentReports?: Pick<WhatsAppPaymentReportService, 'handle'>,
  ) {}

  async process(payload: WhatsAppWebhookPayload): Promise<ProcessWebhookResult> {
    const receivedAtSeconds = Math.floor(Date.now() / 1000);
    let messagesProcessed = 0;

    for (const entry of payload.entry) {
      for (const change of entry.changes) {
        for (const message of change.value.messages ?? []) {
          const timestampOffsetSeconds = Number(message.timestamp) - receivedAtSeconds;
          if (timestampOffsetSeconds > MESSAGE_TIMESTAMP_WINDOW_SECONDS) continue;
          if (await this.paymentReports?.handle(message)) {
            messagesProcessed += 1;
            continue;
          }
          if (timestampOffsetSeconds < -MESSAGE_TIMESTAMP_WINDOW_SECONDS) continue;

          const contacts = change.value.contacts ?? [];
          const contactByUserId = message.from_user_id
            ? contacts.find(({ user_id }) => user_id === message.from_user_id)
            : undefined;
          const contact = contactByUserId ?? contacts.find(({ wa_id, user_id }) =>
            message.from && wa_id === message.from && (!message.from_user_id || !user_id || user_id === message.from_user_id),
          );
          if (contact) await this.messageHandler(message, contact);
          else await this.messageHandler(message);
          messagesProcessed += 1;
        }
      }
    }

    return { messagesProcessed };
  }
}
