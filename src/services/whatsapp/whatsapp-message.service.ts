import sharp from 'sharp';
import { z } from 'zod';
import type { WhatsAppMessage } from '../../models/whatsapp-webhook.model.js';
import { MAX_INPUT_PIXELS } from '../articles/images/article-image-processor.js';

const mediaUploadSchema = z.object({ id: z.string().min(1) });

type WhatsAppReplyContent =
  | { type: 'text'; text: { body: string } }
  | { type: 'image'; image: { id: string; caption: string } };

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
    await this.sendReply(message, { type: 'text', text: { body } });
  }

  async sendTemplate(phone: string, name: string, language: string, parameters: readonly string[]): Promise<void> {
    await this.post('messages', {
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        to: normalizeRecipientPhoneNumber(phone),
        type: 'template',
        template: {
          name,
          language: { code: language },
          components: [{
            type: 'body',
            parameters: parameters.map((text) => ({ type: 'text', text })),
          }],
        },
      }),
    });
  }

  async sendImageReply(message: WhatsAppMessage, source: Buffer, caption: string): Promise<void> {
    const jpeg = await sharp(source, { limitInputPixels: MAX_INPUT_PIXELS })
      .flatten({ background: '#fff' })
      .jpeg({ quality: 85 })
      .toBuffer();
    const form = new FormData();
    form.set('messaging_product', 'whatsapp');
    form.set('type', 'image/jpeg');
    form.set('file', new Blob([Uint8Array.from(jpeg)], { type: 'image/jpeg' }), 'photo.jpg');
    const response = await this.post('media', { body: form });
    const { id } = mediaUploadSchema.parse(await response.json());

    await this.sendReply(message, { type: 'image', image: { id, caption: caption.slice(0, 1024) } });
  }

  private async sendReply(message: WhatsAppMessage, content: WhatsAppReplyContent): Promise<void> {
    const recipient = this.recipient(message);
    await this.post('messages', {
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        ...recipient,
        context: { message_id: message.id },
        ...content,
      }),
    });
  }

  private async post(
    endpoint: 'media' | 'messages',
    options: { body: string | FormData; headers?: Record<string, string> },
  ): Promise<Response> {
    const response = await this.fetchImplementation(
      `https://graph.facebook.com/${this.config.graphApiVersion}/${this.config.phoneNumberId}/${endpoint}`,
      {
        ...options,
        method: 'POST',
        headers: {
          ...options.headers,
          Authorization: `Bearer ${this.config.accessToken}`,
        },
      },
    );

    if (!response.ok) {
      const responseBody = await response.text();
      throw new Error(
        `WhatsApp Cloud API request failed (${String(response.status)}): ${responseBody}`,
      );
    }
    return response;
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
