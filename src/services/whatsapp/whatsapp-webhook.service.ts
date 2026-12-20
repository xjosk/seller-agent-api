import type {
  WhatsAppMessageHandler,
  WhatsAppWebhookPayload,
} from '../../models/whatsapp-webhook.model.js';

const MESSAGE_TIMESTAMP_WINDOW_SECONDS = 120;

export interface ProcessWebhookResult {
  readonly messagesProcessed: number;
}

export class WhatsAppWebhookService {
  constructor(private readonly messageHandler: WhatsAppMessageHandler) {}

  async process(payload: WhatsAppWebhookPayload): Promise<ProcessWebhookResult> {
    const receivedAtSeconds = Math.floor(Date.now() / 1000);
    let messagesProcessed = 0;

    for (const entry of payload.entry) {
      for (const change of entry.changes) {
        for (const message of change.value.messages ?? []) {
          const timestampOffsetSeconds = Number(message.timestamp) - receivedAtSeconds;
          if (Math.abs(timestampOffsetSeconds) > MESSAGE_TIMESTAMP_WINDOW_SECONDS) {
            continue;
          }

          await this.messageHandler(message);
          messagesProcessed += 1;
        }
      }
    }

    return { messagesProcessed };
  }
}
