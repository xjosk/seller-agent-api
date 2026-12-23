import { ChatOpenAI } from '@langchain/openai';
import { createApp } from './app.js';
import { createAuth } from './auth.js';
import { AgentMessageAdministrationService } from './services/agent-messages/agent-message-administration.service.js';
import { PostgresAgentMessageRepository } from './services/agent-messages/postgres-agent-message-repository.js';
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
import { createPostgresPool, queryRows } from './services/database/postgres-database.js';
import { PostgresFaqRepository } from './services/faq/postgres-faq-repository.js';
import { PostgresArticleRepository } from './services/articles/postgres-article-repository.js';
import { PostgresReservationAdminRepository } from './services/reservations/postgres-reservation-admin-repository.js';
import { PostgresCustomerAdminRepository } from './services/customers/postgres-customer-admin-repository.js';
import {
  PostgresWhatsAppReservationRepository, type ReservationApprovalConfiguration,
} from './services/reservations/postgres-whatsapp-reservation-repository.js';
import { S3PaymentEvidence } from './services/reservations/s3-payment-evidence.js';
import {
  processReservationConflicts, processReservationJobs, sendReservationNotice,
} from './services/reservations/whatsapp-reservation-jobs.js';
import { WhatsAppReservationService } from './services/reservations/whatsapp-reservation.service.js';
import { PostgresWhatsAppCatalogSelectionRepository } from './services/whatsapp/postgres-whatsapp-catalog-selection-repository.js';
import {
  PostgresWhatsAppConversationControlRepository, type WhatsAppScope,
} from './services/whatsapp/postgres-whatsapp-conversation-control-repository.js';
import { processWhatsAppAgentJob, reconcileWhatsAppAgentAttempts } from './services/whatsapp/whatsapp-agent-jobs.js';
import { WhatsAppConversationService } from './services/whatsapp/whatsapp-conversation.service.js';
import { WhatsAppMessageService } from './services/whatsapp/whatsapp-message.service.js';
import { WhatsAppPaymentReportService } from './services/whatsapp/whatsapp-payment-report.service.js';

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
const dailyArticleCatalog = new DailyArticleCatalogService({
  findById: (id) => articleRepository.findById(id, true),
  list: (query) => articleRepository.list(query, true),
});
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
const whatsappPhoneNumberId = requiredEnvironmentVariable('WHATSAPP_PHONE_NUMBER_ID');
const whatsappBusinessId = process.env['WHATSAPP_COEXISTENCE_BUSINESS_ID']?.trim();
const whatsappWabaId = process.env['WHATSAPP_COEXISTENCE_WABA_ID']?.trim();
if (Boolean(whatsappBusinessId) !== Boolean(whatsappWabaId)) {
  throw new Error('Configure both WhatsApp Coexistence business and WABA IDs');
}
const conversationControl = whatsappBusinessId && whatsappWabaId
  ? new PostgresWhatsAppConversationControlRepository(postgresPool, {
    businessId: whatsappBusinessId,
    phoneNumberId: whatsappPhoneNumberId,
  })
  : undefined;
if (conversationControl) {
  await postgresPool.query(`
    INSERT INTO whatsapp_number_automation (business_id, waba_id, phone_number_id, reason, actor)
    VALUES ($1, $2, $3, 'PILOT_NOT_VALIDATED', 'deployment')
    ON CONFLICT DO NOTHING
  `, [whatsappBusinessId, whatsappWabaId, whatsappPhoneNumberId]);
  const [configured] = await queryRows(postgresPool, `
    SELECT 1 FROM whatsapp_number_automation WHERE business_id = $1 AND waba_id = $2 AND phone_number_id = $3
  `, [whatsappBusinessId, whatsappWabaId, whatsappPhoneNumberId]);
  if (!configured) throw new Error('WhatsApp Coexistence WABA does not match the persisted scope');
}
const messageService = new WhatsAppMessageService({
  accessToken: requiredEnvironmentVariable('WHATSAPP_ACCESS_TOKEN'),
  phoneNumberId: whatsappPhoneNumberId,
  graphApiVersion: process.env['WHATSAPP_GRAPH_API_VERSION'] ?? 'v25.0',
});
const authorizePayments = process.env['WHATSAPP_RESERVATION_PAYMENTS_ENABLED'] === 'true';
const receivingAccountId = process.env['WHATSAPP_RESERVATION_RECEIVING_ACCOUNT_ID']?.trim();
const evidenceBucket = process.env['WHATSAPP_RESERVATION_EVIDENCE_BUCKET']?.trim();
const activeLimit = process.env['WHATSAPP_RESERVATION_ACTIVE_LIMIT']?.trim();
const evidence = evidenceBucket && evidenceBucket !== process.env['S3_BUCKET'] ? new S3PaymentEvidence({
  bucket: evidenceBucket,
  endpoint: requiredEnvironmentVariable('S3_ENDPOINT'),
  region: process.env['S3_REGION'] ?? 'us-east-1',
  accessKeyId: requiredEnvironmentVariable('S3_ACCESS_KEY_ID'),
  secretAccessKey: requiredEnvironmentVariable('S3_SECRET_ACCESS_KEY'),
}) : undefined;
const agentMessageAdministrationService = new AgentMessageAdministrationService(
  new PostgresAgentMessageRepository(postgresPool),
);

async function loadReservationMessages(event: 'reserved' | 'payment_confirmed') {
  const messages = await agentMessageAdministrationService.list();
  return messages.filter(({ showWhen }) => showWhen === event).map(({ text }) => text.trim()).join('\n');
}

const reservationRepository = new PostgresWhatsAppReservationRepository(
  postgresPool, Number(process.env['WHATSAPP_RESERVATION_TTL_MINUTES'] ?? '15'),
  Number(activeLimit || '1'),
  () => loadReservationMessages('payment_confirmed'),
  conversationControl?.recordAdministrativeNotice.bind(conversationControl),
);

function startReservationFlow(): WhatsAppReservationService {
  const run = async () => {
    try {
      await processReservationJobs(reservationRepository, messageService, logUncertainNotice);
    } catch (error) {
      console.error('Reservation maintenance failed', error);
    } finally {
      setTimeout(() => { void run(); }, 30_000).unref();
    }
  };
  void run();
  return new WhatsAppReservationService(reservationRepository);
}

function logUncertainNotice(folio: string): void {
  console.error(JSON.stringify({ event: 'reservation.notice.uncertain', folio }));
}

const reservations = startReservationFlow();
const approvalConfiguration: ReservationApprovalConfiguration | undefined = authorizePayments ? {
  loadMessages: () => loadReservationMessages('reserved'),
  ...(!receivingAccountId ? { issue: 'RECEIVING_ACCOUNT_UNAVAILABLE' as const }
    : !evidence ? { issue: 'EVIDENCE_STORAGE_UNAVAILABLE' as const } : {}),
} : undefined;
const reservationAdminRepository = new PostgresReservationAdminRepository(postgresPool);
const catalogOptions = { showOnFirstGreet: true, catalogFormat: 'photo' } as const;
const catalogSelections = new PostgresWhatsAppCatalogSelectionRepository(postgresPool);
const paymentReports = evidence ? new WhatsAppPaymentReportService(messageService, reservationRepository, evidence) : undefined;

function startConversationControlMaintenance(scope: WhatsAppScope): void {
  let lastAlertedVersion: string | undefined;
  const run = async () => {
    try {
      const [number] = await queryRows<{ status: string; version: string }>(postgresPool, `
        SELECT status, version FROM whatsapp_number_automation WHERE business_id = $1 AND phone_number_id = $2
      `, [scope.businessId, scope.phoneNumberId]);
      if (number?.status === 'BLOCKED' && number.version !== lastAlertedVersion) {
        console.error(JSON.stringify({ event: 'whatsapp.automation.blocked', version: number.version }));
        lastAlertedVersion = number.version;
      }
      await reconcileWhatsAppAgentAttempts(postgresPool, scope);
      await paymentReports?.reconcileAgentEvidence(postgresPool);
      const [metrics] = await queryRows(postgresPool, `
        WITH scoped AS (
          SELECT id, revision FROM whatsapp_conversations WHERE business_id = $1 AND phone_number_id = $2
        ), jobs AS (
          SELECT j.id, j.state, s.revision FROM whatsapp_agent_jobs j JOIN scoped s ON s.id = j.conversation_id
        ), attempts AS (
          SELECT a.state, a.result, a.revision <> j.revision AS obsolete
          FROM whatsapp_agent_attempts a JOIN jobs j ON j.id = a.job_id WHERE a.action_key LIKE 'dispatch:%'
        )
        SELECT
          (SELECT count(*) FROM whatsapp_conversation_control_history h JOIN scoped s ON s.id = h.conversation_id
           WHERE h.previous_mode IS NOT NULL AND h.previous_mode <> h.new_mode) AS transitions,
          (SELECT count(*) FROM whatsapp_conversation_messages m JOIN scoped s ON s.id = m.conversation_id
           WHERE m.decision = 'SUPPRESSED_HUMAN_MODE') AS suppressed_messages,
          (SELECT count(*) FROM jobs WHERE state = 'CANCELLED') AS cancelled_jobs,
          (SELECT count(*) FROM attempts WHERE obsolete AND state = 'DISCARDED') AS obsolete_dispatches,
          (SELECT count(*) FROM attempts WHERE state = 'UNCERTAIN') AS uncertain_attempts,
          (SELECT count(*) FROM attempts WHERE result->>'overlap' = 'true') AS potential_overlaps,
          (SELECT count(*) FROM whatsapp_conversation_events WHERE business_id = $1 AND phone_number_id = $2
            AND result = 'ORDER_AMBIGUOUS') AS echo_order_conflicts,
          (SELECT max(extract(epoch FROM (received_at - provider_at)))
           FROM whatsapp_conversation_messages m JOIN scoped s ON s.id = m.conversation_id
           WHERE m.origin = 'BUSINESS_APP' AND m.received_at >= now() - interval '5 minutes') AS echo_timestamp_delta_seconds
      `, [scope.businessId, scope.phoneNumberId]);
      console.info(JSON.stringify({ event: 'whatsapp.control.metrics', ...metrics }));
    } catch {
      console.error(JSON.stringify({ event: 'whatsapp.control.maintenance.failed' }));
    } finally {
      setTimeout(() => { void run(); }, 30_000).unref();
    }
  };
  void run();
}

if (conversationControl) {
  const handler = new WhatsAppConversationService(
    conversationService, messageService, articleImageStorage, catalogSelections, catalogOptions,
    dailyArticleCatalog, faqRepository, agentMessageAdministrationService, reservations,
  );
  const scope = conversationControl.scope;
  const run = async () => {
    let processed = false;
    try {
      processed = await processWhatsAppAgentJob(postgresPool, scope, async (message, contact, turn) => {
        if (!await paymentReports?.handle(message)) await handler.handleMessage(message, contact, turn);
      }, (outcome) => {
        console.info(JSON.stringify({ event: 'whatsapp.agent.job.result', ...outcome }));
      });
    } catch {
      console.error(JSON.stringify({ event: 'whatsapp.agent.worker.failed' }));
    } finally {
      setTimeout(() => { void run(); }, processed ? 0 : 1000).unref();
    }
  };
  startConversationControlMaintenance(scope);
  void run();
}

const app = createApp({
  auth: auth,
  catalog: catalogOptions,
  whatsApp: {
    verifyToken: requiredEnvironmentVariable('WHATSAPP_VERIFY_TOKEN'),
    appSecret: requiredEnvironmentVariable('WHATSAPP_APP_SECRET'),
  },
  ...(conversationControl && whatsappWabaId ? {
    durableWhatsAppWebhook: {
      repository: conversationControl,
      wabaId: whatsappWabaId,
      hasActiveThread: (threadId: string) => conversationService.hasActiveThread(threadId),
    },
  } : {}),
  whatsAppConversation: {
    conversation: conversationService,
    messages: messageService,
    images: articleImageStorage,
    selections: catalogSelections,
    catalog: dailyArticleCatalog,
    faqs: faqRepository,
    agentMessages: agentMessageAdministrationService,
    reservations,
  },
  ...(paymentReports ? { whatsAppPaymentReports: paymentReports } : {}),
  faqAdmin: {
    administration: faqAdministrationService,
    authentication: adminAuthService,
  },
  agentMessageAdmin: {
    administration: agentMessageAdministrationService,
    authentication: adminAuthService,
  },
  articleAdmin: {
    administration: articleAdministrationService,
    authentication: adminAuthService,
    inference: articleInferenceService,
    images: articleImageStorage,
  },
  ...(conversationControl ? {
    whatsAppConversationAdmin: { repository: conversationControl, authentication: adminAuthService },
  } : {}),
  customerAdmin: {
    administration: new PostgresCustomerAdminRepository(postgresPool),
    authentication: adminAuthService,
  },
  reservationAdmin: {
    administration: reservationAdminRepository,
    authentication: adminAuthService,
    payments: {
      repository: reservationRepository,
      approve: reservationRepository.approve.bind(reservationRepository),
      onApproved: (folio) => {
        void sendReservationNotice(reservationRepository, messageService, folio, 'payment_authorized')
          .catch(() => { logUncertainNotice(folio); })
          .then(() => processReservationConflicts(reservationRepository, messageService, logUncertainNotice))
          .catch((error: unknown) => { console.error('Reservation conflict processing failed', error); });
      },
      onPaymentConfirmed: (folio) => {
        void sendReservationNotice(reservationRepository, messageService, folio, 'payment_confirmed')
          .catch(() => { logUncertainNotice(folio); });
      },
      onRequestRejected: (folio) => {
        void sendReservationNotice(reservationRepository, messageService, folio, 'request_rejected')
          .catch(() => { logUncertainNotice(folio); });
      },
      ...(approvalConfiguration ? { approvalConfiguration } : {}),
      evidenceMetadata: reservationAdminRepository,
      ...(evidence ? { evidenceStorage: evidence } : {}),
    },
  },
});

app.listen(port, () => {
  console.info(`Server listening on http://localhost:${String(port)}`);
});
