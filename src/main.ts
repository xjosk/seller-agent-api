import { ChatOpenAI } from '@langchain/openai';
import { createApp } from './app.js';
import { createAuth } from './auth.js';
import { AdminAuthService } from './services/auth/admin-auth.service.js';
import { ArticleAdministrationService } from './services/articles/article-administration.service.js';
import { ArticleImageDeletionService } from './services/articles/images/article-image-deletion.service.js';
import { SharpArticleImageProcessor } from './services/articles/images/article-image-processor.js';
import { ArticleInferenceService } from './services/articles/article-inference.service.js';
import { S3ArticleImageStorage } from './services/articles/images/s3-article-image-storage.js';
import { ConversationService } from './services/conversation/conversation.service.js';
import { DailyArticleCatalogService } from './services/articles/catalog/daily-article-catalog.service.js';
import { FaqAdministrationService } from './services/faq/faq-administration.service.js';
import {
  parseFaqSimilarityThreshold,
  SemanticFaqKnowledgeBase,
} from './services/faq/faq-knowledge-base.service.js';
import { OpenAIFaqEmbeddingModel } from './services/faq/openai-faq-embedding-model.js';
import { createPostgresPool } from './services/database/postgres-database.js';
import { PostgresFaqRepository } from './services/faq/postgres-faq-repository.js';
import { PostgresArticleRepository } from './services/articles/postgres-article-repository.js';
import { PostgresOrderRepository } from './services/orders/postgres-order-repository.js';
import { OrderService } from './services/orders/order.service.js';
import { PostgresWhatsAppCatalogSelectionRepository } from './services/whatsapp/postgres-whatsapp-catalog-selection-repository.js';
import { WhatsAppConversationService } from './services/whatsapp/whatsapp-conversation.service.js';
import { WhatsAppMessageService } from './services/whatsapp/whatsapp-message.service.js';

function requiredEnvironmentVariable(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }

  return value;
}

function serverPort(): number {
  const port = Number(process.env['PORT'] ?? '3000');
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('PORT must be an integer between 1 and 65535');
  }

  return port;
}

const port = serverPort();
const databaseUrl = requiredEnvironmentVariable('DATABASE_URL');
const apiKey = requiredEnvironmentVariable('OPENAI_API_KEY');
const postgresPool = createPostgresPool(databaseUrl);
const faqRepository = new PostgresFaqRepository(postgresPool);
const articleRepository = new PostgresArticleRepository(postgresPool);
const articleImageStorage = new S3ArticleImageStorage({
  endpoint: requiredEnvironmentVariable('S3_ENDPOINT'),
  region: process.env['S3_REGION'] ?? 'us-east-1',
  bucket: requiredEnvironmentVariable('S3_BUCKET'),
  accessKeyId: requiredEnvironmentVariable('S3_ACCESS_KEY_ID'),
  secretAccessKey: requiredEnvironmentVariable('S3_SECRET_ACCESS_KEY'),
  publicBaseUrl: requiredEnvironmentVariable('S3_PUBLIC_BASE_URL'),
});
const articleImageDeletions = new ArticleImageDeletionService(
  postgresPool,
  articleImageStorage,
  (event) => {
    console.error(JSON.stringify({ event: 'article.image.deletion.failed', ...event }));
  },
);
articleImageDeletions.start();
const dailyArticleCatalog = new DailyArticleCatalogService(articleRepository);
const auth = createAuth(postgresPool);
const adminAuthService = new AdminAuthService(auth);
const knowledgeBase = await SemanticFaqKnowledgeBase.create(
  faqRepository,
  new OpenAIFaqEmbeddingModel(apiKey, requiredEnvironmentVariable('OPENAI_EMBEDDING_MODEL')),
  parseFaqSimilarityThreshold(process.env['FAQ_SIMILARITY_THRESHOLD']),
);
const faqAdministrationService = new FaqAdministrationService(
  faqRepository,
  knowledgeBase,
  () => new Date(),
  (event) => {
    console.info(JSON.stringify({ event: 'faq.administration.mutation', ...event }));
  },
);
const articleAdministrationService = new ArticleAdministrationService(
  articleRepository,
  () => new Date(),
  (event) => {
    console.info(JSON.stringify({ event: 'article.administration.mutation', ...event }));
  },
  {
    storage: articleImageStorage,
    processor: new SharpArticleImageProcessor(),
    deletions: articleImageDeletions,
  },
);
const model = requiredEnvironmentVariable('OPENAI_MODEL');
const chatModel = new ChatOpenAI({ apiKey, model });
const articleInferenceService = new ArticleInferenceService(chatModel);
const conversationService = await ConversationService.create(
  {
    apiKey,
    model,
    databaseUrl,
  },
  chatModel,
  knowledgeBase,
  undefined,
  dailyArticleCatalog,
);
const messageService = new WhatsAppMessageService({
  accessToken: requiredEnvironmentVariable('WHATSAPP_ACCESS_TOKEN'),
  phoneNumberId: requiredEnvironmentVariable('WHATSAPP_PHONE_NUMBER_ID'),
  graphApiVersion: process.env['WHATSAPP_GRAPH_API_VERSION'] ?? 'v25.0',
});
const whatsAppConversationService = new WhatsAppConversationService(
  conversationService,
  messageService,
  articleImageStorage,
  new PostgresWhatsAppCatalogSelectionRepository(postgresPool),
  { orders: new OrderService(new PostgresOrderRepository(postgresPool)), articles: articleRepository },
  dailyArticleCatalog,
  faqRepository,
);
const app = createApp({
  auth,
  whatsApp: {
    verifyToken: requiredEnvironmentVariable('WHATSAPP_VERIFY_TOKEN'),
    appSecret: requiredEnvironmentVariable('WHATSAPP_APP_SECRET'),
  },
  faqAdmin: {
    administration: faqAdministrationService,
    authentication: adminAuthService,
  },
  articleAdmin: {
    administration: articleAdministrationService,
    authentication: adminAuthService,
    inference: articleInferenceService,
  },
  onWhatsAppMessage: async (message) => {
    console.info(
      JSON.stringify({
        event: 'whatsapp.message.received',
        messageId: message.id,
        messageType: message.type,
        senderId: message.from_user_id ?? message.from ?? null,
      }),
    );

    try {
      await whatsAppConversationService.handleMessage(message);
      console.info(
        JSON.stringify({
          event: 'whatsapp.message.reply.sent',
          replyTo: message.id,
        }),
      );
    } catch (error) {
      console.error(
        JSON.stringify({
          event: 'whatsapp.message.reply.failed',
          replyTo: message.id,
          error: error instanceof Error ? error.message : 'UnknownError',
        }),
      );
    }
  },
});

app.listen(port, () => {
  console.info(`Server listening on http://localhost:${String(port)}`);
});
