import { describe, expect, it, vi } from 'vitest';
import type { WhatsAppMessage } from '../../src/models/whatsapp-webhook.model.js';
import type { ConversationReply } from '../../src/services/conversation.service.js';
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

  it('sends a text fallback when the selected photo cannot be sent', async () => {
    const { conversation, images, messages, service } = dependencies();
    conversation.generateReplyWithMedia.mockResolvedValue({ text: 'Así se ve.', imageKey: 'photo.webp' });
    images.download.mockResolvedValue(Buffer.from('webp'));
    messages.sendImageReply.mockRejectedValue(new Error('Upload failed'));

    await service.handleMessage(incomingMessage);

    expect(messages.sendTextReply).toHaveBeenCalledWith(incomingMessage, 'Por ahora no pude mostrarte la foto.');
  });
});
