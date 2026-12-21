import sharp from 'sharp';
import { z } from 'zod';
import type { WhatsAppMessage } from '../../models/whatsapp-webhook.model.js';
import { MAX_INPUT_PIXELS } from '../articles/images/article-image-processor.js';

const mediaUploadSchema = z.object({ id: z.string().min(1) });
const mediaDownloadSchema = z.object({ url: z.string().min(1) });

export class InvalidWhatsAppMediaError extends Error {}

export class WhatsAppRequestRejected extends Error {}

type WhatsAppReplyContent =
  | { type: 'text'; text: { body: string } }
  | { type: 'image'; image: { id: string; caption: string } };

function normalizeRecipientPhoneNumber(phoneNumber: string): string {
  return phoneNumber.replace(/^521(\d{10})$/, '52$1');
}

const whatsappPhoneNumber = /^[1-9]\d{6,14}$/;
const whatsappUserId = /^[A-Z]{2}\.[A-Za-z0-9]{1,128}$/;

export function isWhatsAppDestination(destination: string | null | undefined): destination is string {
  return !!destination && (whatsappPhoneNumber.test(destination) || whatsappUserId.test(destination));
}

function notificationRecipient(destination: string) {
  return whatsappPhoneNumber.test(destination)
    ? { to: normalizeRecipientPhoneNumber(destination) } : { recipient: destination };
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

  async downloadMedia(id: string, maxBytes: number): Promise<Buffer> {
    const headers = { Authorization: `Bearer ${this.config.accessToken}` };
    const signal = AbortSignal.timeout(15_000);
    const metadata = await this.fetchImplementation(
      `https://graph.facebook.com/${this.config.graphApiVersion}/${encodeURIComponent(id)}`
      + `?phone_number_id=${encodeURIComponent(this.config.phoneNumberId)}`,
      { headers, signal, redirect: 'error' },
    );
    if (!metadata.ok) throw new Error('WhatsApp media lookup failed');
    const { url } = mediaDownloadSchema.parse(await metadata.json());
    const source = new URL(url);
    if (source.origin !== 'https://lookaside.fbsbx.com' || source.username || source.password) {
      throw new Error('Unexpected WhatsApp media origin');
    }
    const response = await this.fetchImplementation(source, { headers, signal, redirect: 'error' });
    if (!response.ok || !response.body) throw new Error('WhatsApp media download failed');
    const chunks: Uint8Array[] = [];
    let size = 0;
    const reader = (response.body as ReadableStream<Uint8Array>).getReader();
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > maxBytes) {
          await reader.cancel();
          throw new InvalidWhatsAppMediaError('Media exceeds maximum size');
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }
    return Buffer.concat(chunks, size);
  }

  async sendTextReply(message: WhatsAppMessage, body: string): Promise<void> {
    await this.sendReply(message, { type: 'text', text: { body } });
  }

  async sendReservationNotice(destination: string, body: string): Promise<void> {
    await this.post('messages', {
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        ...notificationRecipient(destination),
        type: 'text',
        text: { body },
      }),
    });
  }

  async sendTemplate(destination: string, name: string, language: string, parameters: readonly string[]): Promise<void> {
    await this.post('messages', {
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        ...notificationRecipient(destination),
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
        signal: AbortSignal.timeout(10_000),
        headers: {
          ...options.headers,
          Authorization: `Bearer ${this.config.accessToken}`,
        },
      },
    );

    if (!response.ok) {
      const responseBody = await response.text();
      const Rejection = response.status >= 400 && response.status < 500 && response.status !== 408
        ? WhatsAppRequestRejected : Error;
      throw new Rejection(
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
