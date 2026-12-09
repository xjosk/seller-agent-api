import type { WhatsAppMessage } from '../models/whatsapp-webhook.model.js';
import type { ConversationService } from './conversation.service.js';
import type { WhatsAppMessageService } from './whatsapp-message.service.js';

const unsupportedContentReply = 'Por ahora solo puedo responder mensajes de texto.';

export class WhatsAppConversationService {
  private readonly queues = new Map<string, Promise<void>>();

  constructor(
    private readonly conversation: Pick<ConversationService, 'generateReply'>,
    private readonly messages: Pick<WhatsAppMessageService, 'sendTextReply'>,
  ) {}

  get activeThreadCount(): number {
    return this.queues.size;
  }

  async handleMessage(message: WhatsAppMessage): Promise<void> {
    const threadId = this.threadId(message);
    const previousTurn = this.queues.get(threadId) ?? Promise.resolve();
    const currentTurn = previousTurn
      .catch(() => undefined)
      .then(() => this.processMessage(message, threadId));
    this.queues.set(threadId, currentTurn);

    try {
      await currentTurn;
    } finally {
      if (this.queues.get(threadId) === currentTurn) {
        this.queues.delete(threadId);
      }
    }
  }

  private async processMessage(message: WhatsAppMessage, threadId: string): Promise<void> {
    const text = message.text?.body;
    if (message.type !== 'text' || !text?.trim()) {
      await this.messages.sendTextReply(message, unsupportedContentReply);
      return;
    }

    const reply = await this.conversation.generateReply(threadId, text);
    await this.messages.sendTextReply(message, reply);
  }

  private threadId(message: WhatsAppMessage): string {
    const senderId = message.from_user_id ?? message.from;
    if (!senderId) {
      throw new Error('Incoming WhatsApp message has no sender identifier');
    }

    return `whatsapp:${senderId}`;
  }
}
