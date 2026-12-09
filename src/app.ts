import express from 'express';
import type { Express, NextFunction, Request, Response } from 'express';
import type { WhatsAppMessageHandler } from './models/whatsapp-webhook.model.js';
import {
  createWhatsAppWebhookRouter,
  type WhatsAppWebhookConfig,
} from './routes/whatsapp-webhook.routes.js';
import { WhatsAppWebhookService } from './services/whatsapp-webhook.service.js';

export interface CreateAppOptions {
  readonly whatsApp: WhatsAppWebhookConfig;
  readonly onWhatsAppMessage?: WhatsAppMessageHandler;
}

function errorStatus(error: unknown): number {
  if (typeof error !== 'object' || error === null || !('status' in error)) {
    return 500;
  }

  const status: unknown = error.status;
  return typeof status === 'number' && status >= 400 && status < 600 ? status : 500;
}

export function createApp(options: CreateAppOptions): Express {
  const app = express();
  const messageHandler = options.onWhatsAppMessage ?? ((): void => undefined);
  const webhookService = new WhatsAppWebhookService(messageHandler);

  app.disable('x-powered-by');
  app.get('/health', (_request, response) => {
    response.status(200).json({ status: 'ok' });
  });
  app.use(
    '/webhooks/whatsapp',
    createWhatsAppWebhookRouter(options.whatsApp, webhookService),
  );

  app.use((_request, response) => {
    response.status(404).json({ error: 'Not found' });
  });

  app.use((error: unknown, _request: Request, response: Response, next: NextFunction) => {
    if (response.headersSent) {
      next(error);
      return;
    }

    const status = errorStatus(error);
    response.status(status).json({
      error: status === 500 ? 'Internal server error' : 'Request could not be processed',
    });
  });

  return app;
}
