import type {
  WhatsAppMessageHandler,
  WhatsAppWebhookPayload,
} from '../../models/whatsapp-webhook.model.js';

export interface ProcessWebhookResult {
  readonly messagesProcessed: number;
}

export class WhatsAppWebhookService {
  constructor(private readonly messageHandler: WhatsAppMessageHandler) {}

  async process(payload: WhatsAppWebhookPayload): Promise<ProcessWebhookResult> {
    let messagesProcessed = 0;

    for (const entry of payload.entry) {
      for (const change of entry.changes) {
        for (const message of change.value.messages ?? []) {
          await this.messageHandler(message);
          messagesProcessed += 1;
        }
      }
    }

    return { messagesProcessed };
  }
}
