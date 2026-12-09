import { ChatOpenAI } from '@langchain/openai';
import { SqliteSaver } from '@langchain/langgraph-checkpoint-sqlite';
import type { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { AIMessage, type BaseMessage } from '@langchain/core/messages';
import { createAgent, createMiddleware } from 'langchain';
import type { KnowledgeBase } from './faq-knowledge-base.service.js';

export interface ConversationServiceConfig {
  readonly apiKey: string;
  readonly model: string;
  readonly sqlitePath: string;
}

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

const emptyKnowledgeBase: KnowledgeBase = {
  findAnswer: () => Promise.resolve(null),
};

function faqMiddleware(knowledgeBase: KnowledgeBase) {
  return createMiddleware({
    name: 'FaqMiddleware',
    wrapModelCall: async (request, handler) => {
      const lastHumanMessage = request.messages.findLast((message) => message.type === 'human');
      if (!lastHumanMessage) {
        return handler(request);
      }

      const answer = await knowledgeBase.findAnswer(responseText(lastHumanMessage.content));
      return answer === null ? handler(request) : new AIMessage(answer);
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
  ): Promise<ConversationService> {
    const checkpointer = SqliteSaver.fromConnString(config.sqlitePath);
    await (checkpointer as unknown as { setup(): void | Promise<void> }).setup();
    const agent = createAgent({
      model,
      tools: [],
      systemPrompt:
        'You are a helpful and concise general assistant. Respond in the user\'s language with brief messages suitable for WhatsApp.',
      checkpointer,
      middleware: [faqMiddleware(knowledgeBase), recentMessagesMiddleware],
    });

    return new ConversationService(agent);
  }

  async generateReply(threadId: string, text: string): Promise<string> {
    const result = await this.agent.invoke(
      { messages: [{ role: 'user', content: text }] },
      { configurable: { thread_id: threadId } },
    );
    const lastMessage = result.messages.at(-1);
    const reply = lastMessage ? responseText(lastMessage.content) : '';

    if (!reply.trim()) {
      throw new Error('Agent returned an empty response');
    }

    return reply;
  }
}
