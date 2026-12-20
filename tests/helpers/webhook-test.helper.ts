import { createHmac } from 'node:crypto';
import type { Express } from 'express';
import request from 'supertest';
import type { WhatsAppContact, WhatsAppMessage } from '../../src/models/whatsapp-webhook.model.js';
import { textMessageWebhook } from '../fixtures/whatsapp-webhook.fixture.js';

export function signPayload(payload: string, appSecret: string): string {
  const digest = createHmac('sha256', appSecret).update(payload).digest('hex');
  return `sha256=${digest}`;
}

export function postWhatsAppMessage(
  app: Express, appSecret: string, message: WhatsAppMessage, contacts?: readonly WhatsAppContact[],
) {
  const [entry] = textMessageWebhook.entry;
  const [change] = entry.changes;
  const payload = JSON.stringify({
    ...textMessageWebhook,
    entry: [{
      ...entry,
      changes: [{
        ...change,
        value: { ...change.value, ...(contacts ? { contacts } : {}), messages: [message] },
      }],
    }],
  });
  return request(app).post('/webhooks/whatsapp')
    .set('Content-Type', 'application/json')
    .set('X-Hub-Signature-256', signPayload(payload, appSecret))
    .send(payload);
}
