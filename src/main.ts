import { mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from './app.js';
import { ConversationService } from './services/conversation.service.js';
import {
  parseFaqSimilarityThreshold,
  SemanticFaqKnowledgeBase,
} from './services/faq-knowledge-base.service.js';
import { JsonFaqRepository } from './services/json-faq-repository.js';
import { OpenAIFaqEmbeddingModel } from './services/openai-faq-embedding-model.js';
import { WhatsAppConversationService } from './services/whatsapp-conversation.service.js';
import { WhatsAppMessageService } from './services/whatsapp-message.service.js';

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
const sqlitePath = process.env['LANGGRAPH_SQLITE_PATH'] ?? './data/langgraph.sqlite';
await mkdir(dirname(sqlitePath), { recursive: true });
const apiKey = requiredEnvironmentVariable('OPENAI_API_KEY');
const knowledgeBase = await SemanticFaqKnowledgeBase.create(
  new JsonFaqRepository(fileURLToPath(new URL('./data/faqs.json', import.meta.url))),
  new OpenAIFaqEmbeddingModel(apiKey, requiredEnvironmentVariable('OPENAI_EMBEDDING_MODEL')),
  parseFaqSimilarityThreshold(process.env['FAQ_SIMILARITY_THRESHOLD']),
);
const conversationService = await ConversationService.create(
  {
    apiKey,
    model: requiredEnvironmentVariable('OPENAI_MODEL'),
    sqlitePath,
  },
  undefined,
  knowledgeBase,
);
const messageService = new WhatsAppMessageService({
  accessToken: requiredEnvironmentVariable('WHATSAPP_ACCESS_TOKEN'),
  phoneNumberId: requiredEnvironmentVariable('WHATSAPP_PHONE_NUMBER_ID'),
  graphApiVersion: process.env['WHATSAPP_GRAPH_API_VERSION'] ?? 'v25.0',
});
const whatsAppConversationService = new WhatsAppConversationService(
  conversationService,
  messageService,
);
const app = createApp({
  whatsApp: {
    verifyToken: requiredEnvironmentVariable('WHATSAPP_VERIFY_TOKEN'),
    appSecret: requiredEnvironmentVariable('WHATSAPP_APP_SECRET'),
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
          error: error instanceof Error ? error.name : 'UnknownError',
        }),
      );
    }
  },
});

app.listen(port, () => {
  console.info(`Server listening on http://localhost:${String(port)}`);
});
