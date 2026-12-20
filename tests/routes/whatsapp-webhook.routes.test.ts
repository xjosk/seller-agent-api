import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Express } from 'express';
import { createApp } from '../../src/app.js';
import type { WhatsAppMessageHandler } from '../../src/models/whatsapp-webhook.model.js';
import {
  deliveredStatusWebhook,
  textMessageWebhook,
  webhookReferenceTimeMs,
} from '../fixtures/whatsapp-webhook.fixture.js';
import { signPayload } from '../helpers/webhook-test.helper.js';

const verifyToken = 'test-verify-token';
const appSecret = 'test-app-secret';

let app: Express;
let messageHandler: ReturnType<typeof vi.fn<WhatsAppMessageHandler>>;

beforeEach(() => {
  messageHandler = vi.fn<WhatsAppMessageHandler>();
  app = createApp({
    whatsApp: { verifyToken, appSecret },
    onWhatsAppMessage: messageHandler,
  });
});

describe('GET /webhooks/whatsapp', () => {
  it('returns the challenge when Meta verification is valid', async () => {
    const response = await request(app)
      .get('/webhooks/whatsapp')
      .query({
        'hub.mode': 'subscribe',
        'hub.verify_token': verifyToken,
        'hub.challenge': '1158201444',
      })
      .expect(200);

    expect(response.text).toBe('1158201444');
  });

  it('rejects an invalid verification token', async () => {
    await request(app)
      .get('/webhooks/whatsapp')
      .query({
        'hub.mode': 'subscribe',
        'hub.verify_token': 'wrong-token',
        'hub.challenge': '1158201444',
      })
      .expect(403, { error: 'Webhook verification failed' });
  });

  it('rejects a verification request with an invalid mode', async () => {
    await request(app)
      .get('/webhooks/whatsapp')
      .query({
        'hub.mode': 'unsubscribe',
        'hub.verify_token': verifyToken,
        'hub.challenge': '1158201444',
      })
      .expect(403);
  });
});

describe('POST /webhooks/whatsapp', () => {
  beforeEach(() => {
    vi.spyOn(Date, 'now').mockReturnValue(webhookReferenceTimeMs);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('receives a signed message', async () => {
    const rawBody = JSON.stringify(textMessageWebhook);

    await request(app)
      .post('/webhooks/whatsapp')
      .set('Content-Type', 'application/json')
      .set('X-Hub-Signature-256', signPayload(rawBody, appSecret))
      .send(rawBody)
      .expect(200, {
        status: 'received',
        messagesProcessed: 1,
      });

    expect(messageHandler).toHaveBeenCalledTimes(1);
  });

  it('acknowledges a signed delivery with only expired messages', async () => {
    vi.mocked(Date.now).mockReturnValue(webhookReferenceTimeMs + 121_000);
    const rawBody = JSON.stringify(textMessageWebhook);

    await request(app)
      .post('/webhooks/whatsapp')
      .set('Content-Type', 'application/json')
      .set('X-Hub-Signature-256', signPayload(rawBody, appSecret))
      .send(rawBody)
      .expect(200, { status: 'received', messagesProcessed: 0 });

    expect(messageHandler).not.toHaveBeenCalled();
  });

  it('rejects a missing signature', async () => {
    await request(app)
      .post('/webhooks/whatsapp')
      .set('Content-Type', 'application/json')
      .send(JSON.stringify(textMessageWebhook))
      .expect(401, { error: 'Invalid webhook signature' });

    expect(messageHandler).not.toHaveBeenCalled();
  });

  it('rejects an invalid signature', async () => {
    const rawBody = JSON.stringify(textMessageWebhook);

    await request(app)
      .post('/webhooks/whatsapp')
      .set('Content-Type', 'application/json')
      .set('X-Hub-Signature-256', signPayload(rawBody, 'another-secret'))
      .send(rawBody)
      .expect(401, { error: 'Invalid webhook signature' });

    expect(messageHandler).not.toHaveBeenCalled();
  });

  it('rejects malformed JSON', async () => {
    const rawBody = '{"object":';

    await request(app)
      .post('/webhooks/whatsapp')
      .set('Content-Type', 'application/json')
      .set('X-Hub-Signature-256', signPayload(rawBody, appSecret))
      .send(rawBody)
      .expect(400, { error: 'Invalid JSON payload' });
  });

  it('rejects a payload that does not match the WhatsApp schema', async () => {
    const rawBody = JSON.stringify({ object: 'page', entry: [] });

    await request(app)
      .post('/webhooks/whatsapp')
      .set('Content-Type', 'application/json')
      .set('X-Hub-Signature-256', signPayload(rawBody, appSecret))
      .send(rawBody)
      .expect(400, { error: 'Invalid WhatsApp webhook payload' });
  });

  it('acknowledges a signed delivery status', async () => {
    const rawBody = JSON.stringify(deliveredStatusWebhook);

    await request(app)
      .post('/webhooks/whatsapp')
      .set('Content-Type', 'application/json')
      .set('X-Hub-Signature-256', signPayload(rawBody, appSecret))
      .send(rawBody)
      .expect(200, {
        status: 'received',
        messagesProcessed: 0,
      });

    expect(messageHandler).not.toHaveBeenCalled();
  });
});

describe('GET /health', () => {
  it('reports that the application is available', async () => {
    await request(app).get('/health').expect(200, { status: 'ok' });
  });
});
