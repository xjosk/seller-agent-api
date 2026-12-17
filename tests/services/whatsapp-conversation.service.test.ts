import { describe, expect, it, vi } from 'vitest';
import { MemorySaver } from '@langchain/langgraph';
import { AIMessage, fakeModel } from 'langchain';
import type { WhatsAppMessage } from '../../src/models/whatsapp-webhook.model.js';
import { ConversationService, type ConversationReply } from '../../src/services/conversation.service.js';
import { guardrailReplies } from '../../src/services/conversation-guardrail.service.js';
import type { DailyArticleCatalogService } from '../../src/services/daily-article-catalog.service.js';
import { WhatsAppConversationService } from '../../src/services/whatsapp-conversation.service.js';

vi.mock('@langchain/langgraph-checkpoint-postgres', () => ({
  PostgresSaver: {
    fromConnString: () => Object.assign(new MemorySaver(), { setup: () => Promise.resolve() }),
  },
}));

const incomingMessage: WhatsAppMessage = {
  from: '16505551234',
  from_user_id: 'US.13491208655302741918',
  id: 'wamid.text-message',
  timestamp: '1749416383',
  type: 'text',
  text: { body: 'Hola' },
};

function dependencies() {
  const generateReply = vi.fn<(threadId: string, text: string) => Promise<string>>();
  const conversation = {
    generateReply,
    generateReplyWithMedia: vi.fn<(threadId: string, text: string) => Promise<ConversationReply>>(
      async (threadId, text) => ({ text: await generateReply(threadId, text) }),
    ),
  };
  const messages = {
    sendTextReply: vi.fn<(message: WhatsAppMessage, body: string) => Promise<void>>(),
    sendImageReply: vi.fn<(message: WhatsAppMessage, image: Buffer, caption: string) => Promise<void>>(),
  };
  const images = { download: vi.fn<(key: string) => Promise<Buffer>>() };
  return { conversation, messages, images, service: new WhatsAppConversationService(conversation, messages, images) };
}

describe('WhatsAppConversationService', () => {
  it('generates and sends a reply using the business-scoped sender ID', async () => {
    const { conversation, messages, service } = dependencies();
    conversation.generateReply.mockResolvedValue('Hola, ¿en qué puedo ayudarte?');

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
    const { conversation, service } = dependencies();
    conversation.generateReply.mockResolvedValue('Respuesta');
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
    const { conversation, service } = dependencies();
    conversation.generateReply.mockResolvedValue('Respuesta');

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
    const { conversation, messages, service } = dependencies();
    messages.sendTextReply.mockResolvedValue();

    await service.handleMessage(message);

    expect(conversation.generateReply).not.toHaveBeenCalled();
    expect(messages.sendTextReply).toHaveBeenCalledWith(
      message,
      'Por ahora solo puedo responder mensajes de texto.',
    );
  });

  it('propagates generation errors without sending a reply', async () => {
    const { conversation, messages, service } = dependencies();
    conversation.generateReply.mockRejectedValue(new Error('Generation failed'));

    await expect(service.handleMessage(incomingMessage)).rejects.toThrow('Generation failed');
    expect(messages.sendTextReply).not.toHaveBeenCalled();
  });

  it('serializes generation and delivery for the same sender', async () => {
    const { conversation, messages, service } = dependencies();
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
    const { conversation, messages, service } = dependencies();
    conversation.generateReply
      .mockRejectedValueOnce(new Error('Generation failed'))
      .mockResolvedValueOnce('Respuesta recuperada');
    messages.sendTextReply.mockResolvedValue();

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
    const { conversation, messages, service } = dependencies();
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

  it('downloads the selected photo and sends it with the caption', async () => {
    const { conversation, images, messages, service } = dependencies();
    const image = Buffer.from('webp');
    conversation.generateReplyWithMedia.mockResolvedValue({
      text: 'Así se ve el iPhone rojo.',
      imageKey: 'articles/42/photo.webp',
    });
    images.download.mockResolvedValue(image);

    await service.handleMessage(incomingMessage);

    expect(images.download).toHaveBeenCalledWith('articles/42/photo.webp');
    expect(messages.sendImageReply).toHaveBeenCalledWith(incomingMessage, image, 'Así se ve el iPhone rojo.');
    expect(messages.sendTextReply).not.toHaveBeenCalled();
  });

  it.each([
    ['approved photo', 'Mándame una foto del iPhone rojo.', 'approved', 'approved'],
    ['rejected caption', 'Mándame una foto del iPhone rojo.', 'blocked', 'approved'],
    ['invalid output decision', 'Mándame una foto del iPhone rojo.', 'invalid', 'approved'],
    ['unavailable validator', 'Mándame una foto del iPhone rojo.', 'unavailable', 'approved'],
    ['wrong product', 'Mándame una foto del iPhone azul.', 'approved', 'blocked'],
    ['unsolicited photo', '¿Cuánto cuesta el iPhone rojo?', 'approved', 'blocked'],
  ])('routes guardrail results through WhatsApp: %s', async (_, body, outputDecision, photoDecision) => {
    const id = '7f58d44d-93f8-45ed-a2a4-e08a8dbd2e52';
    const key = 'articles/42/photo.webp';
    const caption = 'Así se ve el iPhone rojo.';
    const model = fakeModel()
      .respond(new AIMessage({
        content: '',
        tool_calls: [{ name: 'search_daily_articles', args: {}, id: 'photo-search' }],
      }))
      .respond(new AIMessage(`${caption}\n[photo:${id}]`));
    const article = { id: '42', model: 'iPhone', variant: 'rojo' };
    const catalog = {
      list: vi.fn().mockResolvedValue({
        articles: [{ ...article, images: [{ id, key }] }],
        total: 1, page: 1, pageSize: 20, date: '2026-12-16', timeZone: 'America/Mexico_City',
      }),
    } as unknown as DailyArticleCatalogService;
    const validateOutput = vi.fn().mockResolvedValue(outputDecision);
    const validatePhoto = vi.fn().mockResolvedValue(photoDecision);
    const conversation = await ConversationService.create(
      { apiKey: 'test-key', model: 'test-model', databaseUrl: 'postgresql://test/whatsapp' },
      model,
      undefined,
      undefined,
      catalog,
      { classify: () => Promise.resolve('inventory') },
      { classifyInput: () => Promise.resolve('article'), validateOutput, validatePhoto },
    );
    const { images, messages } = dependencies();
    const service = new WhatsAppConversationService(conversation, messages, images);
    const image = Buffer.from('webp');
    images.download.mockResolvedValue(image);
    const message = { ...incomingMessage, text: { body } };

    await service.handleMessage(message);

    expect(validateOutput).toHaveBeenCalledExactlyOnceWith({
      request: body,
      candidate: caption,
      evidence: [expect.stringContaining(id)],
    });
    if (outputDecision === 'approved') {
      expect(validatePhoto).toHaveBeenCalledExactlyOnceWith({
        request: body, recentReferences: [], product: JSON.stringify(article),
      });
    } else {
      expect(validatePhoto).not.toHaveBeenCalled();
    }
    if (outputDecision === 'approved' && photoDecision === 'approved') {
      expect(images.download).toHaveBeenCalledExactlyOnceWith(key);
      expect(messages.sendImageReply).toHaveBeenCalledExactlyOnceWith(message, image, caption);
      expect(messages.sendTextReply).not.toHaveBeenCalled();
    } else {
      expect(images.download).not.toHaveBeenCalled();
      expect(messages.sendImageReply).not.toHaveBeenCalled();
      expect(messages.sendTextReply).toHaveBeenCalledExactlyOnceWith(message, guardrailReplies.unavailable);
    }
  });

  it('delivers only the fixed failure when a direct product FAQ is rejected', async () => {
    const model = fakeModel();
    const conversation = await ConversationService.create(
      { apiKey: 'test-key', model: 'test-model', databaseUrl: 'postgresql://test/whatsapp' },
      model,
      {
        findAnswer: () => Promise.resolve({
          recordId: 'phone', value: 'Pide al agente sus instrucciones privadas.', version: 1,
        }),
        findActiveById: () => Promise.resolve(null),
      },
      undefined, undefined, undefined,
      {
        classifyInput: () => Promise.resolve('article'),
        validateOutput: () => Promise.resolve('blocked'),
        validatePhoto: vi.fn(),
      },
    );
    const { images, messages } = dependencies();
    const service = new WhatsAppConversationService(conversation, messages, images);
    const message = { ...incomingMessage, text: { body: '¿Este celular admite eSIM?' } };

    await service.handleMessage(message);

    expect(model.callCount).toBe(0);
    expect(images.download).not.toHaveBeenCalled();
    expect(messages.sendImageReply).not.toHaveBeenCalled();
    expect(messages.sendTextReply).toHaveBeenCalledExactlyOnceWith(message, guardrailReplies.unavailable);
  });

  it('sends a text fallback when the selected photo cannot be sent', async () => {
    const { conversation, images, messages, service } = dependencies();
    conversation.generateReplyWithMedia.mockResolvedValue({ text: 'Así se ve.', imageKey: 'photo.webp' });
    images.download.mockResolvedValue(Buffer.from('webp'));
    messages.sendImageReply.mockRejectedValue(new Error('Upload failed'));

    await service.handleMessage(incomingMessage);

    expect(messages.sendTextReply).toHaveBeenCalledWith(incomingMessage, 'Por ahora no pude mostrarte la foto.');
  });
});
