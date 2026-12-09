import type { WhatsAppMessage } from '../models/whatsapp-webhook.model.js';

function normalizeRecipientPhoneNumber(phoneNumber: string): string {
  return phoneNumber.replace(/^521(\d{10})$/, '52$1');
}

export interface WhatsAppMessageServiceConfig {
  readonly accessToken: string;
  readonly phoneNumberId: string;
  readonly graphApiVersion: string;
}

export class WhatsAppMessageService {
  constructor(
    private readonly config: WhatsAppMessageServiceConfig,
    private readonly fetchImplementation: typeof fetch = fetch,
  ) {}

  async sendTextReply(message: WhatsAppMessage, body: string): Promise<void> {
    const recipient = this.recipient(message);
    const response = await this.fetchImplementation(
      `https://graph.facebook.com/${this.config.graphApiVersion}/${this.config.phoneNumberId}/messages`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.config.accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          messaging_product: 'whatsapp',
          recipient_type: 'individual',
          ...recipient,
          context: { message_id: message.id },
          type: 'text',
          text: { body },
        }),
      },
    );

    if (!response.ok) {
      const responseBody = await response.text();
      throw new Error(
        `WhatsApp Cloud API request failed (${String(response.status)}): ${responseBody}`,
      );
    }
  }

  private recipient(message: WhatsAppMessage): { to: string } | { recipient: string } {
    if (message.from) {
      return { to: normalizeRecipientPhoneNumber(message.from) };
    }

    if (message.from_user_id) {
      return { recipient: message.from_user_id };
    }

    throw new Error('Incoming WhatsApp message has no recipient identifier');
  }
}
