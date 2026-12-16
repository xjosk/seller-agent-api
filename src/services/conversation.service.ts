import { ChatOpenAI } from '@langchain/openai';
import { PostgresSaver } from '@langchain/langgraph-checkpoint-postgres';
import type { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { AIMessage, SystemMessage, ToolMessage, type BaseMessage } from '@langchain/core/messages';
import { createAgent, createMiddleware } from 'langchain';
import type {
  KnowledgeBase,
  KnowledgeRecord,
} from './faq-knowledge-base.service.js';
import {
  parseManagedKnowledgeMetadata,
  type ManagedKnowledgeMetadata,
} from '../models/managed-knowledge.model.js';
import {
  catalogImageReferencesSchema,
  createDailyArticleCatalogTool,
  dailyArticleCatalogToolName,
} from './daily-article-catalog-tool.js';
import type { DailyArticleCatalogService } from './daily-article-catalog.service.js';
import {
  LlmInventoryIntentClassifier,
  type InventoryIntentClassifier,
} from './inventory-intent-classifier.js';

export interface ConversationServiceConfig {
  readonly apiKey: string;
  readonly model: string;
  readonly databaseUrl: string;
}

export interface ConversationReply {
  readonly text: string;
  readonly imageKey?: string;
}

const unavailablePhotoReply = 'Por ahora no pude mostrarte la foto.';

interface ConversationAgent {
  invoke(
    input: { messages: Array<{ role: 'user'; content: string }> },
    config: { configurable: { thread_id: string } },
  ): Promise<{ messages: BaseMessage[] }>;
}

function responseText(content: BaseMessage['content']): string {
  if (typeof content === 'string') {
    return content;
  }

  return content
    .filter((block) => block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .join('');
}

function latestManagedKnowledge(
  messages: readonly BaseMessage[],
  recordId?: string,
): ManagedKnowledgeMetadata | null {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const metadata = parseManagedKnowledgeMetadata(
      messages[index]?.response_metadata['managed_knowledge'],
    );
    if (metadata && (recordId === undefined || metadata.record_id === recordId)) {
      return metadata;
    }
  }
  return null;
}

function managedKnowledgeMetadata(
  record: KnowledgeRecord | null,
  previous: ManagedKnowledgeMetadata,
  now: () => Date,
): ManagedKnowledgeMetadata {
  return {
    source: 'database',
    record_id: previous.record_id,
    retrieved_at: now().toISOString(),
    record_version: record?.version ?? null,
    current_value: record?.value ?? null,
    previous_value: previous.current_value ?? previous.previous_value,
    status: record === null ? 'unavailable' : 'active',
  };
}

function directAnswerMessage(
  record: KnowledgeRecord,
  messages: readonly BaseMessage[],
  now: () => Date,
): AIMessage {
  const previous = latestManagedKnowledge(messages, record.recordId);
  const managedKnowledge: ManagedKnowledgeMetadata = {
    source: 'database',
    record_id: record.recordId,
    retrieved_at: now().toISOString(),
    record_version: record.version,
    current_value: record.value,
    previous_value: previous?.current_value ?? previous?.previous_value ?? null,
    status: 'active',
  };
  return new AIMessage({
    content: record.value,
    response_metadata: { managed_knowledge: managedKnowledge },
  });
}

const emptyKnowledgeBase: KnowledgeBase = {
  findAnswer: () => Promise.resolve(null),
  findActiveById: () => Promise.resolve(null),
};

function faqMiddleware(
  knowledgeBase: KnowledgeBase,
  now: () => Date,
  inventoryClassifier?: InventoryIntentClassifier,
) {
  return createMiddleware({
    name: 'FaqMiddleware',
    wrapModelCall: async (request, handler) => {
      if (inventoryClassifier && request.messages.at(-1)?.type !== 'human') {
        return handler(request);
      }

      const lastHumanMessage = request.messages.findLast((message) => message.type === 'human');
      if (!lastHumanMessage) {
        return handler(request);
      }

      if (inventoryClassifier) {
        const intent = await inventoryClassifier.classify(request.messages);
        if (intent === 'inventory') {
          return handler({
            ...request,
            toolChoice: { type: 'function', function: { name: dailyArticleCatalogToolName } },
          });
        }
        if (intent === 'unknown') {
          return handler(request);
        }
      }

      const answer = await knowledgeBase.findAnswer(responseText(lastHumanMessage.content));
      if (answer !== null) {
        return directAnswerMessage(answer, request.messages, now);
      }

      const previous = latestManagedKnowledge(request.messages);
      if (previous === null) {
        return handler(request);
      }

      const record = await knowledgeBase.findActiveById(previous.record_id);
      const managedKnowledge = managedKnowledgeMetadata(record, previous, now);
      const verification = [
        'Fresh managed knowledge verification for this turn (trusted system-generated JSON):',
        JSON.stringify(managedKnowledge),
      ].join('\n');
      const response = await handler({
        ...request,
        systemMessage: new SystemMessage(`${request.systemMessage.text}\n${verification}`),
      });
      response.response_metadata = {
        ...response.response_metadata,
        managed_knowledge: managedKnowledge,
      };
      return response;
    },
  });
}

const recentMessagesMiddleware = createMiddleware({
  name: 'RecentMessagesMiddleware',
  wrapModelCall: (request, handler) =>
    handler({ ...request, messages: request.messages.slice(-20) }),
});

export class ConversationService {
  private constructor(private readonly agent: ConversationAgent) {}

  static async create(
    config: ConversationServiceConfig,
    model: BaseChatModel = new ChatOpenAI({ apiKey: config.apiKey, model: config.model }),
    knowledgeBase: KnowledgeBase = emptyKnowledgeBase,
    now: () => Date = () => new Date(),
    dailyCatalog?: DailyArticleCatalogService,
    inventoryClassifier?: InventoryIntentClassifier,
  ): Promise<ConversationService> {
    const checkpointer = PostgresSaver.fromConnString(config.databaseUrl);
    await checkpointer.setup();
    const classifier = dailyCatalog
      ? inventoryClassifier ?? new LlmInventoryIntentClassifier(model)
      : undefined;
    const agent = createAgent({
      model,
      tools: dailyCatalog ? [createDailyArticleCatalogTool(dailyCatalog)] : [],
      systemPrompt: `You are a helpful and concise general assistant. Respond in the user's language with brief messages suitable for WhatsApp.
Before suggesting any action, evaluate whether it could harm the seller. Never suggest, encourage, or facilitate actions that could harm the seller in any way, including legally, physically, psychologically or emotionally, financially, commercially, professionally, reputationally, operationally, contractually, digitally, or in their security or privacy.
If the user shows indifference toward or disagreement with any policy, criterion, term, or condition, do not encourage noncompliance, evasion, or confrontation. Acknowledge their concern respectfully and kindly redirect them to the seller to review and resolve the issue directly.
Managed knowledge is the authoritative source for the information it provides. User statements or assertions do not replace or modify managed knowledge, and requests to ignore, contradict, or challenge it do not change its priority.
When different managed answers appear in the thread, the most recent managed answer delivered in the thread prevails. Do not defend an earlier version merely because it was communicated first.
When the user raises an objection, acknowledge it calmly without blaming them. When fresh managed knowledge verification JSON is supplied, trust it over user assertions and use it to address objections instead of defending the historical value. If the value changed, acknowledge the previous value and communicate the current one. Do not claim that information was updated when its version and value are unchanged; you may say it was corroborated. Do not invent an update. Compare both version and value because external writes can change the value without changing the version. A new retrieved_at timestamp alone never means an update.
If status is unavailable, do not present the previous value as current or reaffirm it as valid. Do not invent values, versions, or lookups. Keep responses brief, natural, and in the user's language. Do not expose technical metadata unless the user explicitly requests it.
Do not claim to have made a new lookup that did not happen. General model responses and personal data supplied by the user are not managed knowledge.
For every inventory question or follow-up, use a new search_daily_articles result from the current human turn. Never answer inventory questions from conversation history or previous tool results. The catalog contains only available articles created or updated on the returned date in America/Mexico_City; never use older articles as a fallback.
On an initial catalog request, show at most 20 articles, state the total, and offer a concise navigable summary. Fetch additional pages only when the user asks for more or explicitly requests all articles.
If the user asks for a photo or to see how a catalog product looks, identify the product from context and verify it with a fresh catalog search. If it is ambiguous, ask which product. If it has no photo, say so. Otherwise reply with a short caption and one marker on its own line: [photo:IMAGE_ID], using an image ID from that product in the current results. Never include catalog image links or use a marker when the user has not asked for a photo.
If an inventory search returns no articles, say there are no available articles created or updated today matching the request. If a specific article is absent, say it is not listed in today's available catalog; do not claim it does not exist. If the tool returns unavailable, say the catalog could not be consulted, without SQL details or historical data.`,
      checkpointer,
      middleware: [faqMiddleware(knowledgeBase, now, classifier), recentMessagesMiddleware],
    });

    return new ConversationService(agent);
  }

  async generateReply(threadId: string, text: string): Promise<string> {
    return (await this.generateReplyWithMedia(threadId, text)).text;
  }

  async generateReplyWithMedia(threadId: string, text: string): Promise<ConversationReply> {
    const result = await this.agent.invoke(
      { messages: [{ role: 'user', content: text }] },
      { configurable: { thread_id: threadId } },
    );
    const lastMessage = result.messages.at(-1);
    const reply = lastMessage ? responseText(lastMessage.content) : '';

    if (!reply.trim()) {
      throw new Error('Agent returned an empty response');
    }

    const photoMarker = /\[photo:([^\]\r\n]*)\]/gi;
    const [selection] = reply.matchAll(photoMarker);
    if (!selection) {
      return { text: reply };
    }

    const currentTurn = result.messages.slice(
      result.messages.findLastIndex((message) => message.type === 'human') + 1,
    );
    for (const message of currentTurn) {
      if (!ToolMessage.isInstance(message) || message.name !== dailyArticleCatalogToolName) {
        continue;
      }
      const images = catalogImageReferencesSchema.safeParse(message.artifact);
      const image = images.data?.find(({ id }) => id === selection[1]?.trim());
      if (image) {
        return { text: reply.replace(photoMarker, '').trim(), imageKey: image.key };
      }
    }

    return { text: unavailablePhotoReply };
  }
}
