import sharp from 'sharp';
import { describe, expect, it, vi } from 'vitest';
import type { WhatsAppMessage } from '../../../src/models/whatsapp-webhook.model.js';
import { WhatsAppMessageService } from '../../../src/services/whatsapp/whatsapp-message.service.js';

const config = {
  accessToken: 'test-access-token',
  phoneNumberId: '106540352242922',
  graphApiVersion: 'v25.0',
};

const incomingMessage: WhatsAppMessage = {
  from: '16505551234',
  from_user_id: 'US.13491208655302741918',
  id: 'wamid.text-message',
  timestamp: '1749416383',
  type: 'text',
  text: { body: 'Hola' },
};

describe('WhatsAppMessageService', () => {
  it('sends a contextual text reply to the sender phone number', async () => {
    const fetchImplementation = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ messages: [{ id: 'wamid.outgoing-message' }] }), {
        status: 200,
      }),
    );
    const service = new WhatsAppMessageService(config, fetchImplementation);

    await service.sendTextReply(incomingMessage, 'Hola bienvenido');

    expect(fetchImplementation).toHaveBeenCalledWith(
      'https://graph.facebook.com/v25.0/106540352242922/messages',
      {
        method: 'POST',
        signal: expect.any(AbortSignal) as AbortSignal,
        headers: {
          Authorization: 'Bearer test-access-token',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          messaging_product: 'whatsapp',
          recipient_type: 'individual',
          to: '16505551234',
          context: { message_id: 'wamid.text-message' },
          type: 'text',
          text: { body: 'Hola bienvenido' },
        }),
      },
    );
  });

  it('removes the extra prefix from Mexican sender phone numbers', async () => {
    const fetchImplementation = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(null, { status: 200 }),
    );
    const service = new WhatsAppMessageService(config, fetchImplementation);
    const mexicanMessage: WhatsAppMessage = {
      ...incomingMessage,
      from: '5219831565900',
    };

    await service.sendTextReply(mexicanMessage, 'Hola bienvenido');

    const request = fetchImplementation.mock.calls[0]?.[1];
    expect(request?.body).toEqual(expect.stringContaining('"to":"529831565900"'));
  });

  it('uploads a JPEG and sends it as a contextual image reply using the media ID', async () => {
    const fetchImplementation = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ id: 'media-123' }))
      .mockResolvedValueOnce(new Response());
    const service = new WhatsAppMessageService(config, fetchImplementation);
    const webp = await sharp({
      create: { width: 2, height: 2, channels: 3, background: '#f00' },
    }).webp().toBuffer();

    await service.sendImageReply(incomingMessage, webp, 'Así se ve.');

    expect(fetchImplementation).toHaveBeenNthCalledWith(
      1,
      'https://graph.facebook.com/v25.0/106540352242922/media',
      expect.objectContaining({ method: 'POST', headers: { Authorization: 'Bearer test-access-token' } }),
    );
    const upload = fetchImplementation.mock.calls[0]?.[1]?.body;
    if (!(upload instanceof FormData)) {
      throw new Error('Expected a multipart upload');
    }
    expect(upload.get('messaging_product')).toBe('whatsapp');
    expect(upload.get('type')).toBe('image/jpeg');
    const file = upload.get('file');
    if (!(file instanceof File)) {
      throw new Error('Expected an uploaded file');
    }
    expect(file.type).toBe('image/jpeg');
    expect((await sharp(Buffer.from(await file.arrayBuffer())).metadata()).format).toBe('jpeg');
    expect(fetchImplementation).toHaveBeenNthCalledWith(
      2,
      'https://graph.facebook.com/v25.0/106540352242922/messages',
      expect.objectContaining({
        body: JSON.stringify({
          messaging_product: 'whatsapp',
          recipient_type: 'individual',
          to: '16505551234',
          context: { message_id: 'wamid.text-message' },
          type: 'image',
          image: { id: 'media-123', caption: 'Así se ve.' },
        }),
      }),
    );
  });

  it('uses the business-scoped user ID when no phone number is available', async () => {
    const fetchImplementation = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(null, { status: 200 }),
    );
    const service = new WhatsAppMessageService(config, fetchImplementation);
    const messageWithoutPhone: WhatsAppMessage = {
      from_user_id: incomingMessage.from_user_id,
      id: incomingMessage.id,
      timestamp: incomingMessage.timestamp,
      type: incomingMessage.type,
    };

    await service.sendTextReply(messageWithoutPhone, 'Hola bienvenido');

    const request = fetchImplementation.mock.calls[0]?.[1];
    if (typeof request?.body !== 'string') {
      throw new Error('Expected a JSON request body');
    }
    const body = JSON.parse(request.body) as Record<string, unknown>;
    expect(body).toMatchObject({ recipient: 'US.13491208655302741918' });
    expect(body).not.toHaveProperty('to');
  });

  it('rejects messages without a recipient identifier', async () => {
    const fetchImplementation = vi.fn<typeof fetch>();
    const service = new WhatsAppMessageService(config, fetchImplementation);
    const messageWithoutRecipient: WhatsAppMessage = {
      id: incomingMessage.id,
      timestamp: incomingMessage.timestamp,
      type: incomingMessage.type,
    };

    await expect(service.sendTextReply(messageWithoutRecipient, 'Hola bienvenido')).rejects.toThrow(
      'Incoming WhatsApp message has no recipient identifier',
    );
    expect(fetchImplementation).not.toHaveBeenCalled();
  });

  it('reports Cloud API errors', async () => {
    const fetchImplementation = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ error: { message: 'Invalid access token' } }), {
        status: 401,
      }),
    );
    const service = new WhatsAppMessageService(config, fetchImplementation);

    await expect(service.sendTextReply(incomingMessage, 'Hola bienvenido')).rejects.toThrow(
      'WhatsApp Cloud API request failed (401)',
    );
  });
});
