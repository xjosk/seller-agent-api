import express, { Router } from 'express';
import type { RequestHandler } from 'express';
import { whatsAppWebhookEnvelopeSchema } from '../models/whatsapp-webhook.model.js';
import { isValidWhatsAppSignature } from '../services/whatsapp/whatsapp-signature.service.js';
import type { WhatsAppWebhookService } from '../services/whatsapp/whatsapp-webhook.service.js';

export interface WhatsAppWebhookConfig {
  readonly verifyToken: string;
  readonly appSecret: string;
}

function queryString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

export function createWhatsAppWebhookRouter(
  config: WhatsAppWebhookConfig,
  webhookService: WhatsAppWebhookService,
): Router {
  const router = Router();

  const verifyWebhook: RequestHandler = (request, response) => {
    const mode = queryString(request.query['hub.mode']);
    const verifyToken = queryString(request.query['hub.verify_token']);
    const challenge = queryString(request.query['hub.challenge']);

    if (mode !== 'subscribe' || verifyToken !== config.verifyToken || !challenge) {
      response.status(403).json({ error: 'Webhook verification failed' });
      return;
    }

    response.status(200).type('text/plain').send(challenge);
  };

  const receiveWebhook: RequestHandler = async (request, response) => {
    const rawBody: unknown = request.body;
    if (!Buffer.isBuffer(rawBody)) {
      response.status(400).json({ error: 'Expected an application/json request body' });
      return;
    }

    const signature = request.header('X-Hub-Signature-256');
    if (!isValidWhatsAppSignature(rawBody, signature, config.appSecret)) {
      response.status(401).json({ error: 'Invalid webhook signature' });
      return;
    }

    let jsonBody: unknown;
    try {
      jsonBody = JSON.parse(rawBody.toString('utf8')) as unknown;
    } catch {
      response.status(400).json({ error: 'Invalid JSON payload' });
      return;
    }

    const parsedPayload = whatsAppWebhookEnvelopeSchema.safeParse(jsonBody);
    if (!parsedPayload.success) {
      response.status(400).json({ error: 'Invalid WhatsApp webhook payload' });
      return;
    }

    // The durable flow commits the event and any resulting job before acknowledging Meta.
    let result;
    try {
      result = await webhookService.process(parsedPayload.data);
    } catch {
      console.error(JSON.stringify({ event: 'whatsapp.webhook.ingestion_failed' }));
      response.status(500).json({ error: 'Webhook processing unavailable' });
      return;
    }

    response.status(200).json({
      status: 'received',
      messagesProcessed: result.messagesProcessed,
    });
  };

  router.get('/', verifyWebhook);
  router.post('/', express.raw({ type: 'application/json', limit: '3mb' }), receiveWebhook);

  return router;
}
