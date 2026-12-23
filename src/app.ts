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
import { createArticleImageReadRouter, type ArticleImageReader } from './routes/article-image-read.routes.js';
import { createAgentMessageAdminRouter } from './routes/agent-message-admin.routes.js';
import { createReservationAdminRouter, type ReservationPaymentAdministration } from './routes/reservation-admin.routes.js';
import { createCustomerAdminRouter } from './routes/customer-admin.routes.js';
import { createWhatsAppConversationAdminRouter } from './routes/whatsapp-conversation-admin.routes.js';
import type { AgentMessageAdministrationService } from './services/agent-messages/agent-message-administration.service.js';
import type { AdminAuthService } from './services/auth/admin-auth.service.js';
import type { ArticleAdministrationService } from './services/articles/article-administration.service.js';
import type { CatalogFeatureOptions } from './services/articles/catalog/catalog-feature.js';
import type { ArticleInferenceService } from './services/articles/article-inference.service.js';
import type { FaqAdministrationService } from './services/faq/faq-administration.service.js';
import type { ReservationAdminRepository } from './services/reservations/reservation-admin-repository.js';
import {
  WhatsAppConversationService,
  type WhatsAppConversationDependencies,
} from './services/whatsapp/whatsapp-conversation.service.js';
import { WhatsAppWebhookService, type DurableWhatsAppWebhook } from './services/whatsapp/whatsapp-webhook.service.js';
import type { WhatsAppPaymentReportService } from './services/whatsapp/whatsapp-payment-report.service.js';

export interface CreateAppOptions {
  readonly whatsApp: WhatsAppWebhookConfig;
  readonly onWhatsAppMessage?: WhatsAppMessageHandler;
  readonly whatsAppConversation?: WhatsAppConversationDependencies;
  readonly whatsAppPaymentReports?: Pick<WhatsAppPaymentReportService, 'handle'>;
  readonly durableWhatsAppWebhook?: DurableWhatsAppWebhook;
  readonly catalog?: CatalogFeatureOptions;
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
    readonly images?: ArticleImageReader;
  };
  readonly agentMessageAdmin?: {
    readonly administration: AgentMessageAdministrationService;
    readonly authentication: AdminAuthService;
  };
  readonly reservationAdmin?: {
    readonly administration: ReservationAdminRepository;
    readonly authentication: AdminAuthService;
    readonly payments?: ReservationPaymentAdministration;
  };
  readonly customerAdmin?: {
    readonly administration: Parameters<typeof createCustomerAdminRouter>[0];
    readonly authentication: AdminAuthService;
  };
  readonly whatsAppConversationAdmin?: {
    readonly repository: Parameters<typeof createWhatsAppConversationAdminRouter>[0];
    readonly authentication: AdminAuthService;
  };
}

function errorStatus(error: unknown): number {
  if (typeof error !== 'object' || error === null || !('status' in error)) {
    return 500;
  }

  const status: unknown = error.status;
  return typeof status === 'number' && status >= 400 && status < 600 ? status : 500;
}

function conversationHandler(
  dependencies: WhatsAppConversationDependencies,
  catalogOptions: CatalogFeatureOptions | undefined,
): WhatsAppMessageHandler {
  const { conversation, messages, images, selections, catalog, faqs, agentMessages, reservations } = dependencies;
  const service = new WhatsAppConversationService(
    conversation, messages, images, selections, catalogOptions, catalog, faqs, agentMessages, reservations,
  );
  return async (message, contact) => {
    console.info(JSON.stringify({
      event: 'whatsapp.message.received',
      messageId: message.id,
      messageType: message.type,
      senderId: message.from_user_id ?? message.from ?? null,
    }));
    try {
      await service.handleMessage(message, contact);
      console.info(JSON.stringify({ event: 'whatsapp.message.reply.sent', replyTo: message.id }));
    } catch (error) {
      console.error(JSON.stringify({
        event: 'whatsapp.message.reply.failed',
        replyTo: message.id,
        error: error instanceof Error ? error.message : 'UnknownError',
      }));
      throw error;
    }
  };
}

export function createApp(options: CreateAppOptions): Express {
  const app = express();
  const messageHandler = options.onWhatsAppMessage
    ?? (options.whatsAppConversation
      ? conversationHandler(options.whatsAppConversation, options.catalog)
      : () => undefined);
  const webhookService = new WhatsAppWebhookService(
    messageHandler, options.whatsAppPaymentReports, options.durableWhatsAppWebhook,
  );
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
    if (options.articleAdmin.images) {
      app.use('/media/files/articles', createArticleImageReadRouter(
        options.articleAdmin.authentication, options.articleAdmin.images,
      ));
    }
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

  if (options.agentMessageAdmin) {
    app.use(
      '/api/admin/agent-messages',
      createAgentMessageAdminRouter(
        options.agentMessageAdmin.administration,
        options.agentMessageAdmin.authentication,
      ),
    );
  }

  if (options.reservationAdmin) {
    app.use(
      '/api/admin/reservations',
      createReservationAdminRouter(
        options.reservationAdmin.administration,
        options.reservationAdmin.authentication,
        options.reservationAdmin.payments,
      ),
    );
  }

  if (options.customerAdmin) {
    app.use('/api/admin/customers', createCustomerAdminRouter(
      options.customerAdmin.administration, options.customerAdmin.authentication,
    ));
  }

  if (options.whatsAppConversationAdmin) {
    app.use('/api/admin/whatsapp/conversations', createWhatsAppConversationAdminRouter(
      options.whatsAppConversationAdmin.repository, options.whatsAppConversationAdmin.authentication,
    ));
  }

  const openApi = createOpenApiDocument({
    auth: options.auth !== undefined,
    articles: options.articleAdmin !== undefined,
    articleInference: options.articleAdmin?.inference !== undefined,
    articleImageRead: options.articleAdmin?.images !== undefined,
    faqs: options.faqAdmin !== undefined,
    agentMessages: options.agentMessageAdmin !== undefined,
    reservations: options.reservationAdmin !== undefined,
    customers: options.customerAdmin !== undefined,
    whatsAppConversations: options.whatsAppConversationAdmin !== undefined,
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
