import { describe, expect, it, vi } from 'vitest';
import type { WhatsAppMessage } from '../../src/models/whatsapp-webhook.model.js';
import { WhatsAppConversationService } from '../../src/services/whatsapp-conversation.service.js';

const incomingMessage: WhatsAppMessage = {
  from: '16505551234',
  from_user_id: 'US.13491208655302741918',
  id: 'wamid.text-message',
  timestamp: '1749416383',
  type: 'text',
  text: { body: 'Hola' },
};

function dependencies() {
  return {
    conversation: { generateReply: vi.fn<(threadId: string, text: string) => Promise<string>>() },
    messages: {
      sendTextReply: vi.fn<(message: WhatsAppMessage, body: string) => Promise<void>>(),
    },
  };
}

describe('WhatsAppConversationService', () => {
  it('generates and sends a reply using the business-scoped sender ID', async () => {
    const { conversation, messages } = dependencies();
    conversation.generateReply.mockResolvedValue('Hola, ¿en qué puedo ayudarte?');
    const service = new WhatsAppConversationService(conversation, messages);

    await service.handleMessage(incomingMessage);

    expect(conversation.generateReply).toHaveBeenCalledWith(
      'whatsapp:US.13491208655302741918',
      'Hola',
    );
    expect(messages.sendTextReply).toHaveBeenCalledWith(
      incomingMessage,
      'Hola, ¿en qué puedo ayudarte?',
    );
  });

  it('falls back to the sender phone number for the thread ID', async () => {
    const { conversation, messages } = dependencies();
    conversation.generateReply.mockResolvedValue('Respuesta');
    const service = new WhatsAppConversationService(conversation, messages);
    const message: WhatsAppMessage = {
      from: incomingMessage.from,
      id: incomingMessage.id,
      timestamp: incomingMessage.timestamp,
      type: 'text',
      text: { body: 'Hola' },
    };

    await service.handleMessage(message);

    expect(conversation.generateReply).toHaveBeenCalledWith('whatsapp:16505551234', 'Hola');
  });

  it('uses independent thread IDs for different senders', async () => {
    const { conversation, messages } = dependencies();
    conversation.generateReply.mockResolvedValue('Respuesta');
    const service = new WhatsAppConversationService(conversation, messages);

    await service.handleMessage(incomingMessage);
    await service.handleMessage({ ...incomingMessage, from_user_id: 'US.other-sender' });

    expect(conversation.generateReply.mock.calls.map(([threadId]) => threadId)).toEqual([
      'whatsapp:US.13491208655302741918',
      'whatsapp:US.other-sender',
    ]);
  });

  it.each<{ message: WhatsAppMessage; description: string }>([
    {
      message: { ...incomingMessage, type: 'image', text: undefined },
      description: 'non-text messages',
    },
    {
      message: { ...incomingMessage, text: { body: '   ' } },
      description: 'blank text messages',
    },
  ])('sends the fixed unsupported-content response for $description', async ({ message }) => {
    const { conversation, messages } = dependencies();
    messages.sendTextReply.mockResolvedValue();
    const service = new WhatsAppConversationService(conversation, messages);

    await service.handleMessage(message);

    expect(conversation.generateReply).not.toHaveBeenCalled();
    expect(messages.sendTextReply).toHaveBeenCalledWith(
      message,
      'Por ahora solo puedo responder mensajes de texto.',
    );
  });

  it('propagates generation errors without sending a reply', async () => {
    const { conversation, messages } = dependencies();
    conversation.generateReply.mockRejectedValue(new Error('Generation failed'));
    const service = new WhatsAppConversationService(conversation, messages);

    await expect(service.handleMessage(incomingMessage)).rejects.toThrow('Generation failed');
    expect(messages.sendTextReply).not.toHaveBeenCalled();
  });

  it('serializes generation and delivery for the same sender', async () => {
    const { conversation, messages } = dependencies();
    let releaseFirstReply: ((reply: string) => void) | undefined;
    conversation.generateReply
      .mockImplementationOnce(
        () =>
          new Promise<string>((resolve) => {
            releaseFirstReply = resolve;
          }),
      )
      .mockResolvedValueOnce('Segunda respuesta');
    messages.sendTextReply.mockResolvedValue();
    const service = new WhatsAppConversationService(conversation, messages);

    const firstTurn = service.handleMessage(incomingMessage);
    const secondTurn = service.handleMessage({ ...incomingMessage, id: 'wamid.second' });
    await vi.waitFor(() => {
      expect(conversation.generateReply).toHaveBeenCalledTimes(1);
    });
    expect(messages.sendTextReply).not.toHaveBeenCalled();

    releaseFirstReply?.('Primera respuesta');
    await firstTurn;
    await secondTurn;

    expect(conversation.generateReply).toHaveBeenCalledTimes(2);
    expect(messages.sendTextReply.mock.calls.map(([, body]) => body)).toEqual([
      'Primera respuesta',
      'Segunda respuesta',
    ]);
  });

  it('continues with the next turn after a failure and cleans up its queue', async () => {
    const { conversation, messages } = dependencies();
    conversation.generateReply
      .mockRejectedValueOnce(new Error('Generation failed'))
      .mockResolvedValueOnce('Respuesta recuperada');
    messages.sendTextReply.mockResolvedValue();
    const service = new WhatsAppConversationService(conversation, messages);

    const firstTurn = service.handleMessage(incomingMessage);
    const secondTurn = service.handleMessage({ ...incomingMessage, id: 'wamid.second' });

    await expect(firstTurn).rejects.toThrow('Generation failed');
    await expect(secondTurn).resolves.toBeUndefined();
    expect(messages.sendTextReply).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'wamid.second' }),
      'Respuesta recuperada',
    );
    expect(service.activeThreadCount).toBe(0);
  });

  it('processes different senders in parallel', async () => {
    const { conversation, messages } = dependencies();
    let releaseFirstReply: ((reply: string) => void) | undefined;
    conversation.generateReply
      .mockImplementationOnce(
        () =>
          new Promise<string>((resolve) => {
            releaseFirstReply = resolve;
          }),
      )
      .mockResolvedValueOnce('Respuesta del segundo remitente');
    messages.sendTextReply.mockResolvedValue();
    const service = new WhatsAppConversationService(conversation, messages);

    const firstTurn = service.handleMessage(incomingMessage);
    const secondTurn = service.handleMessage({
      ...incomingMessage,
      id: 'wamid.second',
      from_user_id: 'US.other-sender',
    });

    await expect(secondTurn).resolves.toBeUndefined();
    expect(messages.sendTextReply).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'wamid.second' }),
      'Respuesta del segundo remitente',
    );

    releaseFirstReply?.('Respuesta del primer remitente');
    await firstTurn;
    expect(service.activeThreadCount).toBe(0);
  });
});
