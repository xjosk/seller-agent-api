import sharp from 'sharp';
import { z } from 'zod';
import { createHash } from 'node:crypto';
import type { WhatsAppMessage } from '../../models/whatsapp-webhook.model.js';
import { MAX_INPUT_PIXELS } from '../articles/images/article-image-processor.js';
import { queryRows, withTransaction } from '../database/postgres-database.js';
import {
  authorizeWhatsAppAgentTurn, currentWhatsAppAgentTurn, WhatsAppAgentTurnCancelled, WhatsAppDispatchUncertain,
} from './whatsapp-agent-jobs.js';

const mediaUploadSchema = z.object({ id: z.string().min(1) });
const mediaDownloadSchema = z.object({ url: z.string().min(1) });
const sentMessageSchema = z.object({ messages: z.array(z.object({ id: z.string().min(1) })).min(1) });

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
    await this.dispatchReply(message, { type: 'text', text: body },
      () => Promise.resolve({ type: 'text', text: { body } }));
  }

  async sendReservationNotice(destination: string, body: string): Promise<string | null> {
    const response = await this.post('messages', {
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        ...notificationRecipient(destination),
        type: 'text',
        text: { body },
      }),
    });
    return this.sentMessageId(response);
  }

  async sendImageReply(message: WhatsAppMessage, source: Buffer, caption: string): Promise<void> {
    const text = caption.slice(0, 1024);
    await this.dispatchReply(message, {
      type: 'image', text, fingerprint: createHash('sha256').update(source).digest('hex'),
    }, () => this.prepareImage(source, text));
  }

  private async prepareImage(source: Buffer, caption: string): Promise<WhatsAppReplyContent> {
    const jpeg = await sharp(source, { limitInputPixels: MAX_INPUT_PIXELS })
      .flatten({ background: '#fff' })
      .jpeg({ quality: 85 })
      .toBuffer();
    const form = new FormData();
    form.set('messaging_product', 'whatsapp');
    form.set('type', 'image/jpeg');
    form.set('file', new Blob([Uint8Array.from(jpeg)], { type: 'image/jpeg' }), 'photo.jpg');
    const turn = currentWhatsAppAgentTurn();
    let upload: Promise<Response> | undefined;
    if (turn) {
      await withTransaction(turn.pool, async (client) => {
        await authorizeWhatsAppAgentTurn(client, turn);
        upload = this.post('media', { body: form });
        void upload.catch(() => undefined);
      });
    } else {
      upload = this.post('media', { body: form });
    }
    if (!upload) throw new WhatsAppAgentTurnCancelled();
    const response = await upload;
    const { id } = mediaUploadSchema.parse(await response.json());

    return { type: 'image', image: { id, caption } };
  }

  private async dispatchReply(
    message: WhatsAppMessage,
    intent: { type: 'text' | 'image'; text: string; fingerprint?: string },
    prepare: () => Promise<WhatsAppReplyContent>,
  ): Promise<void> {
    const turn = currentWhatsAppAgentTurn();
    if (!turn) {
      await this.sendReply(message, await prepare());
      return;
    }
    const { id, revision, pool, conversationId } = turn;
    const key = turn.nextDispatch();
    const serialized = JSON.stringify(intent);
    const attempt = await withTransaction(pool, async (client) => {
      await authorizeWhatsAppAgentTurn(client, turn);
      await client.query(`
        INSERT INTO whatsapp_agent_attempts (job_id, action_key, revision, state, result, expected_number_version)
        VALUES ($1, $2, $3, 'PREPARED', jsonb_build_object('intent', $4::jsonb), $5)
        ON CONFLICT DO NOTHING
      `, [id, key, revision, serialized, turn.numberVersion]);
      const [stored] = await queryRows<{ state: string; matches: boolean; failure: string | null }>(client, `
        SELECT state, result->'intent' = $3::jsonb AS matches, result->>'failure' AS failure
        FROM whatsapp_agent_attempts WHERE job_id = $1 AND action_key = $2
      `, [id, key, serialized]);
      if (stored?.state === 'STARTED') {
        await client.query(`
          UPDATE whatsapp_agent_attempts SET state = 'UNCERTAIN', updated_at = now()
          WHERE job_id = $1 AND action_key = $2
        `, [id, key]);
      }
      return stored;
    }).catch(async (error: unknown) => {
      if (error instanceof WhatsAppAgentTurnCancelled) {
        await pool.query(`
          INSERT INTO whatsapp_agent_attempts (job_id, action_key, revision, state, result, expected_number_version)
          SELECT j.id, $2, $3, 'DISCARDED', jsonb_build_object('failure', 'STALE'), $4
          FROM whatsapp_agent_jobs j JOIN whatsapp_conversations c ON c.id = j.conversation_id
          WHERE j.id = $1 AND c.revision <> $3 ON CONFLICT DO NOTHING
        `, [id, key, revision, turn.numberVersion]);
      }
      throw error;
    });
    if (attempt?.matches && attempt.state === 'CONFIRMED') return;
    if (attempt?.matches && attempt.state === 'DISCARDED' && attempt.failure) throw new WhatsAppRequestRejected();
    if (!attempt?.matches || attempt.state !== 'PREPARED') throw new WhatsAppDispatchUncertain();

    const settle = async (
      state: 'CONFIRMED' | 'DISCARDED' | 'UNCERTAIN', externalId: string | null, failure?: string,
    ) => {
      await withTransaction(pool, async (client) => {
        await client.query(`
          UPDATE whatsapp_agent_attempts a SET state = $3, external_id = $4, updated_at = now(),
            result = a.result || jsonb_build_object(
              'overlap', (a.revision <> c.revision OR a.expected_number_version <> n.version)
                AND $3 <> 'DISCARDED', 'failure', $6::text
            )
          FROM whatsapp_conversations c JOIN whatsapp_number_automation n USING (business_id, phone_number_id)
          WHERE c.id = $5 AND a.job_id = $1 AND a.action_key = $2
        `, [id, key, state, externalId, conversationId, failure ?? null]);
        if (state !== 'CONFIRMED') return;
        await client.query(`
          INSERT INTO whatsapp_conversation_messages
            (conversation_id, meta_message_id, direction, origin, type, content, decision, reply_to_message_id)
          VALUES ($1, $2, 'OUTBOUND', 'BOT', $3, $4, 'CONFIRMED', $5)
          ON CONFLICT (conversation_id, meta_message_id) DO NOTHING
        `, [conversationId, externalId, intent.type, JSON.stringify({ text: intent.text }), turn.messageId]);
      });
    };

    let content: WhatsAppReplyContent;
    try {
      content = await prepare();
    } catch (error) {
      await settle('DISCARDED', null, error instanceof WhatsAppAgentTurnCancelled ? undefined : 'PREPARATION');
      throw error;
    }
    let pending: Promise<Response> | undefined;
    try {
      // Commit STARTED before attempting transport so a process crash cannot cause a blind resend.
      await withTransaction(pool, async (client) => {
        await authorizeWhatsAppAgentTurn(client, turn);
        await client.query(`
          UPDATE whatsapp_agent_attempts SET state = 'STARTED', updated_at = now()
          WHERE job_id = $1 AND action_key = $2 AND state = 'PREPARED'
        `, [id, key]);
      });
      await withTransaction(pool, async (client) => {
        await authorizeWhatsAppAgentTurn(client, turn);
        pending = this.sendReply(message, content);
        void pending.catch(() => undefined);
      });
    } catch (error) {
      if (!pending && error instanceof WhatsAppAgentTurnCancelled) await settle('DISCARDED', null);
      throw error;
    }
    if (!pending) throw new WhatsAppDispatchUncertain();
    let externalId: string | null;
    try {
      externalId = await this.sentMessageId(await pending);
    } catch (error) {
      if (error instanceof WhatsAppRequestRejected) {
        await settle('DISCARDED', null, 'REJECTED');
        throw error;
      }
      await settle('UNCERTAIN', null);
      throw new WhatsAppDispatchUncertain();
    }
    await settle('CONFIRMED', externalId);
  }

  private async sentMessageId(response: Response): Promise<string | null> {
    const parsed = sentMessageSchema.safeParse(await response.json().catch(() => null));
    return parsed.data?.messages[0]?.id ?? null;
  }

  private sendReply(message: WhatsAppMessage, content: WhatsAppReplyContent): Promise<Response> {
    const recipient = this.recipient(message);
    return this.post('messages', {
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
