import express from 'express';
import type { Express, NextFunction, Request, Response } from 'express';
import cors from 'cors';
import { toNodeHandler } from 'better-auth/node';
import swaggerUi from 'swagger-ui-express';
import type { Auth } from './auth.js';
import { createOpenApiDocument } from './openapi.js';
import type { WhatsAppMessageHandler } from './models/whatsapp-webhook.model.js';
import {
  createWhatsAppWebhookRouter,
  type WhatsAppWebhookConfig,
} from './routes/whatsapp-webhook.routes.js';
import { createFaqAdminRouter } from './routes/faq-admin.routes.js';
import { createArticleAdminRouter } from './routes/article-admin.routes.js';
import type { AdminAuthService } from './services/auth/admin-auth.service.js';
import type { ArticleAdministrationService } from './services/articles/article-administration.service.js';
import type { ArticleInferenceService } from './services/articles/article-inference.service.js';
import type { FaqAdministrationService } from './services/faq/faq-administration.service.js';
import { WhatsAppWebhookService } from './services/whatsapp/whatsapp-webhook.service.js';

export interface CreateAppOptions {
  readonly whatsApp: WhatsAppWebhookConfig;
  readonly onWhatsAppMessage?: WhatsAppMessageHandler;
  readonly auth?: Auth;
  readonly cors?: {
    readonly allowedOrigins: readonly string[];
  };
  readonly faqAdmin?: {
    readonly administration: FaqAdministrationService;
    readonly authentication: AdminAuthService;
  };
  readonly articleAdmin?: {
    readonly administration: ArticleAdministrationService;
    readonly authentication: AdminAuthService;
    readonly inference?: ArticleInferenceService;
  };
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
  const configuredOrigins = options.cors?.allowedOrigins
    ?? (process.env['CORS_ALLOWED_ORIGINS'] ?? '').split(',');
  const allowedOrigins = new Set(
    configuredOrigins
      .map((origin) => origin.trim())
      .filter((origin) => origin.length > 0 && origin !== '*'),
  );

  app.disable('x-powered-by');
  app.use(cors({
    origin: (origin, callback) => {
      callback(null, origin === undefined || allowedOrigins.has(origin));
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Accept'],
  }));
  if (options.auth) {
    app.all('/api/auth/{*any}', toNodeHandler(options.auth));
  }
  app.get('/health', (_request, response) => {
    response.status(200).json({ status: 'ok' });
  });
  app.use(
    '/webhooks/whatsapp',
    createWhatsAppWebhookRouter(options.whatsApp, webhookService),
  );
  if (options.articleAdmin) {
    app.use(
      '/api/admin/articles',
      createArticleAdminRouter(
        options.articleAdmin.administration,
        options.articleAdmin.authentication,
        options.articleAdmin.inference,
      ),
    );
  }
  if (options.faqAdmin) {
    app.use(
      '/api/admin/faqs',
      createFaqAdminRouter(
        options.faqAdmin.administration,
        options.faqAdmin.authentication,
      ),
    );
  }

  const openApi = createOpenApiDocument({
    auth: options.auth !== undefined,
    articles: options.articleAdmin !== undefined,
    articleInference: options.articleAdmin?.inference !== undefined,
    faqs: options.faqAdmin !== undefined,
  });
  const swaggerOptions = {
    customSiteTitle: 'Seller Agent API',
    swaggerOptions: { url: '/openapi.json', deepLinking: true, validatorUrl: null },
  };
  app.get('/openapi.json', (_request, response) => {
    response.json(openApi);
  });
  app.use('/api-docs', swaggerUi.serveFiles(undefined, swaggerOptions));
  app.get('/api-docs', swaggerUi.setup(null, swaggerOptions));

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
