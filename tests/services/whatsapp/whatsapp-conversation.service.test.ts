import { describe, expect, it, vi } from 'vitest';
import { MemorySaver } from '@langchain/langgraph';
import { AIMessage, fakeModel } from 'langchain';
import { createApp } from '../../../src/app.js';
import type { AgentMessage } from '../../../src/models/agent-message.model.js';
import type { WhatsAppMessage } from '../../../src/models/whatsapp-webhook.model.js';
import { ConversationService, type ConversationReply } from '../../../src/services/conversation/conversation.service.js';
import { guardrailReplies } from '../../../src/services/conversation/conversation-guardrail.service.js';
import { DailyArticleCatalogService } from '../../../src/services/articles/catalog/daily-article-catalog.service.js';
import { formatArticleHeading } from '../../../src/services/articles/article-heading.js';
import type { ArticleRepository } from '../../../src/services/articles/article-repository.js';
import type { CellPhoneArticle } from '../../../src/models/article.model.js';
import type { PostgresWhatsAppCatalogSelectionRepository } from '../../../src/services/whatsapp/postgres-whatsapp-catalog-selection-repository.js';
import { WhatsAppConversationService } from '../../../src/services/whatsapp/whatsapp-conversation.service.js';
import { postWhatsAppMessage } from '../../helpers/webhook-test.helper.js';

vi.mock('@langchain/langgraph-checkpoint-postgres', () => ({
  PostgresSaver: {
    fromConnString: () => Object.assign(new MemorySaver(), { setup: () => Promise.resolve() }),
  },
}));

const incomingMessage: WhatsAppMessage = {
  from: '16505551234',
  from_user_id: 'US.13491208655302741918',
  id: 'wamid.text-message',
  timestamp: String(Math.floor(Date.now() / 1000)),
  type: 'text',
  text: { body: 'Hola' },
};

function dependencies() {
  const generateReply = vi.fn<(threadId: string, text: string) => Promise<string>>();
  const conversation = {
    generateReply,
    deleteThread: vi.fn<ConversationService['deleteThread']>(),
    hasActiveThread: vi.fn<ConversationService['hasActiveThread']>().mockResolvedValue(true),
    ensureThread: vi.fn<ConversationService['ensureThread']>(),
    openWelcomeCatalog: vi.fn<ConversationService['openWelcomeCatalog']>(),
    tryKnowledgeReply: vi.fn<ConversationService['tryKnowledgeReply']>().mockResolvedValue(null),
    generateFallbackReplyWithMedia: vi.fn<(threadId: string, text: string) => Promise<ConversationReply>>(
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

function selectionDependencies() {
  type Selections = Pick<PostgresWhatsAppCatalogSelectionRepository, 'getCurrent' | 'save'>;
  const getCurrent = vi.fn<Selections['getCurrent']>().mockResolvedValue(null);
  const save = vi.fn<Selections['save']>().mockImplementation((_senderId, next) => {
    getCurrent.mockResolvedValue(next);
    return Promise.resolve();
  });
  return { getCurrent, save };
}

function greetings(...texts: string[]): AgentMessage[] {
  return texts.map<AgentMessage>((text, index) => ({
    id: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
    text, showWhen: 'greeting', position: 0,
    createdAt: '2026-12-20T12:00:00Z', updatedAt: '2026-12-20T12:00:00Z',
  })).reverse();
}

describe('WhatsAppConversationService', () => {
  it.each(['Hola', '¿Hacen envíos?', '¿Tienen iPhone 15?', 'Ver catálogo'])(
    'sends the same welcome for "%s" without processing the opening text', async (body) => {
    const { conversation, messages, images } = dependencies();
    const records = greetings('Bienvenido', 'Somos la tienda', 'Gracias por escribir');
    const list = vi.fn().mockResolvedValue([
      ...records,
      { text: 'Datos bancarios', showWhen: 'reservation_bank_instructions' },
      { text: 'Tu solicitud salió de la lista de espera', showWhen: 'reservation_waitlist_promotion' },
    ]);
    conversation.hasActiveThread.mockResolvedValue(false);
    const service = new WhatsAppConversationService(conversation, messages, images, undefined, undefined, undefined,
      undefined, { list });

    await service.handleMessage({ ...incomingMessage, text: { body } });

    const sent = messages.sendTextReply.mock.calls.map(([, text]) => text);
    expect(sent).toEqual([
      ...records.map(({ text }) => text),
      expect.stringContaining('Puedes usar estas sugerencias'),
    ]);
    expect(sent.join('\n')).not.toContain(guardrailReplies.greeting);
    expect(conversation.hasActiveThread).toHaveBeenCalledBefore(list);
    expect(conversation.tryKnowledgeReply).not.toHaveBeenCalled();
    expect(conversation.generateFallbackReplyWithMedia).not.toHaveBeenCalled();
    expect(conversation.openWelcomeCatalog).not.toHaveBeenCalled();
  });

  it('finishes the fragments of each greeting and only welcomes the first queued text', async () => {
    const { conversation, messages, images } = dependencies();
    const firstFragment = 'A'.repeat(1750);
    const secondFragment = 'B'.repeat(1750);
    const list = vi.fn().mockResolvedValue(greetings('Segundo saludo', `${firstFragment}${secondFragment}C`));
    let active = false;
    conversation.hasActiveThread.mockImplementation(() => Promise.resolve(active));
    conversation.ensureThread.mockImplementation(() => {
      active = true;
      return Promise.resolve();
    });
    conversation.tryKnowledgeReply.mockResolvedValue('Respuesta directa');
    const service = new WhatsAppConversationService(conversation, messages, images, undefined, undefined, undefined,
      undefined, { list });

    await service.handleMessage({ ...incomingMessage, text: { body: '   ' } });
    expect(list).not.toHaveBeenCalled();
    expect(conversation.ensureThread).not.toHaveBeenCalled();
    expect(messages.sendTextReply.mock.calls.map(([, text]) => text))
      .toEqual(['Por ahora solo puedo responder mensajes de texto.']);
    messages.sendTextReply.mockClear();

    await Promise.all([
      service.handleMessage(incomingMessage),
      service.handleMessage({ ...incomingMessage, id: 'wamid.follow-up', text: { body: '¿Hacen envíos?' } }),
    ]);

    expect(messages.sendTextReply.mock.calls.map(([, text]) => text))
      .toEqual([
        firstFragment, `${secondFragment}\nC`, 'Segundo saludo',
        expect.stringContaining('Puedes usar estas sugerencias'),
        'Respuesta directa',
      ]);
    expect(list).toHaveBeenCalledTimes(1);
    expect(conversation.ensureThread).toHaveBeenCalledTimes(1);
    expect(conversation.generateFallbackReplyWithMedia).not.toHaveBeenCalled();
  });

  it.each([undefined, new Error('No se pudo leer')])('preserves the fixed greeting and FAQ suggestions (%s)', async (error) => {
    const { conversation, messages, images } = dependencies();
    const list = error ? vi.fn().mockRejectedValue(error) : vi.fn().mockResolvedValue([]);
    const faqs = { listActive: vi.fn().mockResolvedValue([{ question: '¿Hacen envíos?', alternativeQuestions: [] }]) };
    conversation.hasActiveThread.mockResolvedValue(false);
    const service = new WhatsAppConversationService(conversation, messages, images, undefined, undefined, undefined,
      faqs, { list });

    await service.handleMessage(incomingMessage);

    expect(list).toHaveBeenCalledTimes(1);
    expect(messages.sendTextReply).toHaveBeenCalledTimes(2);
    expect(messages.sendTextReply).toHaveBeenNthCalledWith(1, incomingMessage, guardrailReplies.greeting);
    expect(messages.sendTextReply.mock.lastCall?.[1]).toContain('Puedes usar estas sugerencias');
    expect(messages.sendTextReply.mock.lastCall?.[1]).toContain('¿Hacen envíos?');
  });

  it.each([
    ['saludo en texto', 'text', 'Hola', true],
    ['pregunta frecuente en texto', 'text', '¿Hacen envíos?', true],
    ['consulta de modelo en texto', 'text', '¿Tienen iPhone 15?', true],
    ['saludo en fotos', 'photo', 'Hola', true],
    ['comando en texto', 'text', '¡VÉR, CATÁLOGO!', false],
    ['comando en fotos', 'photo', 'Ver catálogo', false],
  ] as const)('opens without FAQs and preserves pagination: %s', async (_label, format, opening, automatic) => {
    const phone: CellPhoneArticle = {
      id: '42', type: 'cell_phone', status: 'available', brand: 'Marca', model: 'Uno',
      variant: null, description: null, priceMxn: '100.00', productLine: null, generation: null,
      createdAt: '2026-12-16T12:00:00Z', updatedAt: '2026-12-16T12:00:00Z',
      storageGb: null, ramGb: null, carrier: null, simType: null,
      batteryPercentage: null, screenSizeInches: null,
      images: [
        { id: '1', key: 'first.webp', url: 'https://example.com/first.webp', width: 100, height: 100 },
        { id: '2', key: 'extra.webp', url: 'https://example.com/extra.webp', width: 100, height: 100 },
      ],
    };
    const second = { ...phone, id: '43', model: 'Dos', images: [] };
    const third = { ...phone, id: '44', model: 'Tres' };
    const list = vi.fn<ArticleRepository['list']>().mockImplementation(({ page, pageSize }) => Promise.resolve({
      articles: page === 1 ? [phone, second] : page === 2 ? [third] : [],
      page, pageSize, total: 3,
    }));
    const findById = vi.fn<ArticleRepository['findById']>().mockResolvedValue(third);
    const catalog = new DailyArticleCatalogService({ list, findById }, () => new Date('2026-12-16T18:00:00Z'));
    const classifyInput = vi.fn((text: string) => Promise.resolve<'greeting' | 'article'>(
      text === 'Hola' ? 'greeting' : 'article',
    ));
    const conversation = await ConversationService.create(
      { apiKey: 'test-key', model: 'test-model', databaseUrl: 'postgresql://test/whatsapp' },
      fakeModel(), undefined, undefined, catalog, undefined,
      {
        classifyInput,
        validateOutput: vi.fn(),
        validatePhoto: vi.fn(),
      },
    );
    const { messages, images } = dependencies();
    const selections = selectionDependencies();
    const image = Buffer.from('webp');
    images.download.mockResolvedValue(image);
    const options = { showOnFirstGreet: automatic, catalogFormat: format };
    const agentMessages = automatic ? { list: vi.fn().mockResolvedValue(greetings('Bienvenido')) } : undefined;
    const reservations = { handleTurn: vi.fn().mockResolvedValue(null) };
    const service = new WhatsAppConversationService(conversation, messages, images, selections,
      options, catalog, undefined, agentMessages, reservations);
    const send = (body: string) => service.handleMessage({ ...incomingMessage, text: { body } });

    if (!automatic) {
      await send('Hola');
      expect(list).not.toHaveBeenCalled();
      messages.sendTextReply.mockClear();
    }
    await send(opening);
    if (agentMessages) {
      expect(classifyInput).not.toHaveBeenCalled();
      expect(agentMessages.list).toHaveBeenCalledTimes(1);
      const welcomeTexts = messages.sendTextReply.mock.calls.map(([, text]) => text);
      expect(welcomeTexts).toHaveLength(format === 'photo' ? 4 : 3);
      expect(welcomeTexts[0]).toBe('Bienvenido');
      expect(welcomeTexts[1]).toContain('Resultados disponibles: 3. Página 1.');
      expect(welcomeTexts.slice(0, -1).join('\n')).not.toContain('Consulta con «Detalle del 1»');
      expect(welcomeTexts.at(-1)).toContain('Puedes usar estas sugerencias');
      expect(welcomeTexts.at(-1)).toContain('• «Reservar 1, 2» o «Apartar 1, 2»');
      expect(welcomeTexts.at(-1)).toContain('«Foto del 1» (cambia 1 por el número del artículo)');
    } else {
      expect(messages.sendTextReply.mock.lastCall?.[1]).toContain('Consulta con «Detalle del 1»');
    }
    await send('Hola');
    expect(list).toHaveBeenCalledTimes(1);
    expect(list).toHaveBeenCalledWith(expect.objectContaining({ page: 1, pageSize: 20, status: 'available' }));
    if (format === 'photo') {
      const openingMessage = { ...incomingMessage, text: { body: opening } };
      expect(images.download.mock.calls).toEqual([['first.webp']]);
      expect(messages.sendImageReply).toHaveBeenCalledWith(openingMessage, image, `1. ${formatArticleHeading(phone)}`);
      expect(messages.sendTextReply).toHaveBeenCalledWith(openingMessage, `2. ${formatArticleHeading(second)}`);
      messages.sendImageReply.mockRejectedValueOnce(new Error('image failed'));
      messages.sendTextReply.mockImplementationOnce(() => Promise.resolve())
        .mockRejectedValueOnce(new Error('fallback failed'));
      await expect(send('Más opciones')).rejects.toThrow('fallback failed');
      expect(selections.save).toHaveBeenCalledTimes(1);
      messages.sendImageReply.mockRejectedValueOnce(new Error('image failed'));
    } else {
      expect(messages.sendImageReply).not.toHaveBeenCalled();
      expect(messages.sendTextReply.mock.calls[agentMessages ? 1 : 0]?.[1]).toContain(`2. ${formatArticleHeading(second)}`);
    }
    await send('Más opciones');
    const pageTwoText = messages.sendTextReply.mock.calls.map(([, text]) => text);
    expect(pageTwoText.some((text) => text.includes(`1. ${formatArticleHeading(third)}`))).toBe(true);
    await send('Muéstrame más opciones');
    expect(list.mock.calls.map(([query]) => query.page)).toEqual(format === 'photo' ? [1, 2, 2, 3] : [1, 2, 3]);
    expect(selections.save).toHaveBeenCalledTimes(2);
    expect(selections.save.mock.lastCall?.[1].articleIds).toEqual([third.id]);
    await send('Detalle del 1');
    expect(findById).toHaveBeenLastCalledWith(third.id);
    expect(messages.sendTextReply.mock.lastCall?.[1]).toContain('Marca Tres');
    expect(messages.sendTextReply.mock.lastCall?.[1]).not.toContain('Ver foto');
    images.download.mockClear();
    await send('Foto del 1');
    expect(images.download).toHaveBeenCalledExactlyOnceWith('first.webp');
    expect(messages.sendImageReply.mock.lastCall?.[2]).toBe(formatArticleHeading(third));
    const tryKnowledgeReply = vi.spyOn(conversation, 'tryKnowledgeReply').mockResolvedValue('Respuesta FAQ');
    await send('Sí');
    expect(tryKnowledgeReply).toHaveBeenCalledOnce();
    expect(messages.sendTextReply.mock.lastCall?.[1]).toBe('Respuesta FAQ');
    expect(selections.save).toHaveBeenCalledTimes(2);
  });

  it('includes at most two distinct questions per FAQ only in the first greeting', async () => {
    const { messages, images } = dependencies();
    const conversation = await ConversationService.create(
      { apiKey: 'test-key', model: 'test-model', databaseUrl: 'postgresql://test/whatsapp' },
      fakeModel(), undefined, undefined, undefined, undefined,
      {
        classifyInput: vi.fn().mockResolvedValue('greeting'),
        validateOutput: vi.fn(),
        validatePhoto: vi.fn(),
      },
    );
    const listActive = vi.fn().mockResolvedValue([
      { question: '¿Hacen envíos?', alternativeQuestions: ['¿Hacen envíos?', '¿Entregan a domicilio?', '¿Envían a todo el país?'] },
      { question: '¿Aceptan tarjeta?', alternativeQuestions: [] },
    ]);
    const service = new WhatsAppConversationService(conversation, messages, images, undefined, undefined, undefined,
      { listActive });

    await service.handleMessage(incomingMessage);
    await service.handleMessage({ ...incomingMessage, id: `${incomingMessage.id}-2` });

    expect(messages.sendTextReply).toHaveBeenCalledTimes(3);
    const [greeting, first, second] = messages.sendTextReply.mock.calls.map(([, text]) => text);
    expect(greeting).toBe(guardrailReplies.greeting);
    expect(first).toContain('• ¿Hacen envíos?\n• ¿Entregan a domicilio?\n• ¿Aceptan tarjeta?');
    expect(first).not.toContain('¿Envían a todo el país?');
    expect(second).toContain('«Ver catálogo»');
    expect(second).not.toContain('Ejemplos de preguntas frecuentes');
    expect(listActive).toHaveBeenCalledTimes(1);
  });

  it('only checks a FAQ against the new text after the welcome', async () => {
    const { messages, images } = dependencies();
    const conversation = await ConversationService.create(
      { apiKey: 'test-key', model: 'test-model', databaseUrl: 'postgresql://test/whatsapp' },
      fakeModel(),
    );
    const tryKnowledgeReply = vi.spyOn(conversation, 'tryKnowledgeReply').mockResolvedValueOnce(null)
      .mockResolvedValueOnce('Respuesta directa');
    const fallback = vi.spyOn(conversation, 'generateFallbackReplyWithMedia')
      .mockResolvedValue({ text: 'Respuesta al nuevo texto' });
    const listActive = vi.fn().mockResolvedValue([]);
    const service = new WhatsAppConversationService(conversation, messages, images, undefined, undefined, undefined,
      { listActive });
    const first = { ...incomingMessage, text: { body: '¿Hacen envíos?' } };

    await service.handleMessage(first);
    expect(tryKnowledgeReply).not.toHaveBeenCalled();
    await service.handleMessage({ ...first, id: `${first.id}-2`, text: { body: 'Sí, gracias' } });
    expect(tryKnowledgeReply).toHaveBeenLastCalledWith(expect.any(String), 'Sí, gracias');
    expect(fallback).toHaveBeenCalledExactlyOnceWith(expect.any(String), 'Sí, gracias');
    expect(messages.sendTextReply.mock.lastCall?.[1]).toBe('Respuesta al nuevo texto');
    await service.handleMessage({ ...first, id: `${first.id}-3` });
    expect(tryKnowledgeReply).toHaveBeenLastCalledWith(expect.any(String), '¿Hacen envíos?');
    expect(messages.sendTextReply.mock.lastCall?.[1]).toBe('Respuesta directa');
    expect(listActive).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['Hola', 'greeting', guardrailReplies.greeting],
    ['Gracias', 'courtesy', guardrailReplies.courtesy],
    ['Hasta luego', 'courtesy', guardrailReplies.courtesy],
    ['Hola, ¿tienen iPhone 15?', 'article', '¿Qué variante del iPhone 15 buscas?'],
  ] as const)('sends the reply and any guardrail suggestions together for %s', async (body, decision, expected) => {
    const { messages, images } = dependencies();
    const conversation = await ConversationService.create(
      { apiKey: 'test-key', model: 'test-model', databaseUrl: 'postgresql://test/whatsapp' },
      fakeModel().respond(new AIMessage(expected)),
      undefined,
      undefined,
      undefined,
      undefined,
      {
        classifyInput: vi.fn().mockResolvedValue(decision),
        validateOutput: vi.fn().mockResolvedValue('approved'),
        validatePhoto: vi.fn(),
      },
    );
    const service = new WhatsAppConversationService(conversation, messages, images);
    const message = { ...incomingMessage, text: { body } };

    await service.handleMessage(incomingMessage);
    messages.sendTextReply.mockClear();
    await service.handleMessage(message);
    expect(messages.sendTextReply).toHaveBeenCalledExactlyOnceWith(message, decision === 'article'
      ? expected : expect.stringContaining(`${expected}\n\nPuedes usar estas sugerencias`));
    if (decision !== 'article') expect(messages.sendTextReply.mock.lastCall?.[1]).toContain('«Ver catálogo»');
    expect(messages.sendImageReply).not.toHaveBeenCalled();
  });

  it('sends suggestions on consecutive blocked turns without the fixed warning', async () => {
    const { messages, images } = dependencies();
    const conversation = await ConversationService.create(
      { apiKey: 'test-key', model: 'test-model', databaseUrl: 'postgresql://test/whatsapp' },
      fakeModel(), undefined, undefined, undefined, undefined,
      {
        classifyInput: vi.fn().mockResolvedValue('blocked'),
        validateOutput: vi.fn(),
        validatePhoto: vi.fn(),
      },
    );
    const service = new WhatsAppConversationService(conversation, messages, images);
    const first = { ...incomingMessage, text: { body: 'Cuéntame un chiste' } };
    const second = { ...first, id: `${first.id}-2` };

    await service.handleMessage(first);
    await service.handleMessage(second);

    expect(messages.sendTextReply.mock.calls.map(([message]) => message.id)).toEqual([first.id, first.id, second.id]);
    for (const [, text] of messages.sendTextReply.mock.calls.slice(1)) {
      expect(text).toContain('«Ver catálogo»');
      expect(text).not.toContain(guardrailReplies.blocked);
    }
  });

  it.each(['text', 'photo'] as const)('keeps stable %s numbers after filters and requires a recent list', async (catalogFormat) => {
    const iphone: CellPhoneArticle = {
      id: '42', type: 'cell_phone', status: 'available', brand: 'Apple', model: 'iPhone',
      variant: null, description: null, priceMxn: '100.00', productLine: null, generation: null,
      createdAt: '2026-12-16T12:00:00Z', updatedAt: '2026-12-16T12:00:00Z',
      storageGb: null, ramGb: null, carrier: null, simType: null,
      batteryPercentage: null, screenSizeInches: null,
      images: [{
        id: '00000000-0000-4000-8000-000000000042', key: 'phone.webp', url: 'https://example.com/phone.webp',
        width: 100, height: 100,
      }],
    };
    const samsung = { ...iphone, id: '43', brand: 'Samsung', model: 'Galaxy' };
    const pixel = { ...iphone, id: '44', brand: 'Google', model: 'Pixel' };
    const motorola = { ...iphone, id: '45', brand: 'Motorola', model: 'Moto' };
    const list = vi.fn<ArticleRepository['list']>()
      .mockResolvedValue({ articles: [iphone, samsung, pixel], total: 3, page: 1, pageSize: 20 })
      .mockResolvedValueOnce({ articles: [iphone, samsung, pixel], total: 3, page: 1, pageSize: 20 })
      .mockResolvedValueOnce({ articles: [motorola, pixel], total: 2, page: 1, pageSize: 20 });
    const findById = vi.fn<ArticleRepository['findById']>().mockResolvedValue(iphone);
    const catalog = new DailyArticleCatalogService({ list, findById }, () => new Date('2026-12-16T18:00:00Z'));
    const model = fakeModel()
      .respond(new AIMessage({
        content: '', tool_calls: [{ name: 'search_available_articles', args: { model: 'Pixel' }, id: 'filter' }],
      }))
      .respond(new AIMessage('Hay opciones.'));
    const conversation = await ConversationService.create(
      { apiKey: 'test-key', model: 'test-model', databaseUrl: 'postgresql://test/whatsapp' },
      model, {
        findAnswer: vi.fn().mockResolvedValue({ recordId: 'faq', value: 'Respuesta FAQ', version: 1 }),
        findActiveById: vi.fn(),
      }, undefined, catalog, { classify: () => Promise.resolve('inventory') }, {
        classifyInput: () => Promise.resolve('article'),
        validateOutput: () => Promise.resolve('approved'),
        validatePhoto: vi.fn(),
      }, (text) => Promise.resolve(text === '¿Pregunta frecuente?'),
    );
    const { images, messages } = dependencies();
    images.download.mockResolvedValue(Buffer.from('webp'));
    const selections = selectionDependencies();
    const numberedArticleIds: string[] = [];
    const save = selections.save.getMockImplementation();
    selections.save.mockImplementation(async (senderId, selection) => {
      await save?.(senderId, { ...selection, numberedArticleIds: [...numberedArticleIds] });
    });
    const service = new WhatsAppConversationService(conversation, messages, images, {
      ...selections,
      allocateNumbers: (_senderId, _date, ids) => {
        numberedArticleIds.push(...ids.filter((id) => !numberedArticleIds.includes(id)));
        return Promise.resolve(numberedArticleIds);
      },
    }, { catalogFormat, showOnFirstGreet: true }, catalog);
    const send = (body: string) => service.handleMessage({ ...incomingMessage, text: { body } });

    await send('Hola');
    messages.sendImageReply.mockClear();
    messages.sendTextReply.mockClear();
    await send('Solo Pixel o Motorola');
    const headings = catalogFormat === 'photo'
      ? messages.sendImageReply.mock.calls.map(([, , caption]) => caption)
      : messages.sendTextReply.mock.calls.flatMap(([, text]) => text.split('\n').filter((line) => /^\d+\./.test(line)));
    expect(headings).toEqual([`3. ${formatArticleHeading(pixel)}`, `4. ${formatArticleHeading(motorola)}`]);
    await send('Detalle del 1');
    expect(findById).toHaveBeenCalledExactlyOnceWith(iphone.id);

    for (let i = 0; i < 10; i += 1) await send('¿Pregunta frecuente?');
    await send('Detalle del 1');
    expect(messages.sendTextReply.mock.lastCall?.[1]).toContain('vuelve a abrir el catálogo');
    expect(findById).toHaveBeenCalledTimes(1);
    await send('Ver catálogo');
    expect(numberedArticleIds).toEqual([iphone.id, samsung.id, pixel.id, motorola.id]);
    await send('Detalle del 1');
    expect(findById).toHaveBeenCalledTimes(2);
  });

  it('routes a specific product question to numbered options and leaves general FAQs searchable', async () => {
    const model = fakeModel()
      .respond(new AIMessage({
        content: '',
        tool_calls: [{ name: 'search_available_articles', args: { detailsOnly: true }, id: 'detail-search' }],
      }))
      .respond(new AIMessage('El iPhone admite eSIM.'));
    const catalog = {
      list: vi.fn().mockResolvedValue({
        articles: [{ id: '42', model: 'iPhone', images: [] }],
        total: 1, page: 1, pageSize: 20, date: '2026-12-16', timeZone: 'America/Mexico_City',
      }),
    } as unknown as DailyArticleCatalogService;
    const findAnswer = vi.fn().mockResolvedValueOnce(null).mockResolvedValue({
      recordId: 'sim', value: 'Una eSIM es una SIM digital.', version: 1,
    });
    const classify = vi.fn().mockResolvedValue('detail');
    const conversation = await ConversationService.create(
      { apiKey: 'test-key', model: 'test-model', databaseUrl: 'postgresql://test/whatsapp' },
      model, { findAnswer, findActiveById: vi.fn() }, undefined, catalog, { classify },
      {
        classifyInput: () => Promise.resolve('article'),
        validateOutput: () => Promise.resolve('approved'),
        validatePhoto: vi.fn(),
      },
      () => Promise.resolve(true),
    );
    const { images, messages } = dependencies();
    const selections = selectionDependencies();
    const service = new WhatsAppConversationService(conversation, messages, images, selections);
    const send = (body: string) => service.handleMessage({ ...incomingMessage, text: { body } });

    await send('Hola');
    await send('¿El iPhone admite eSIM?');
    expect(messages.sendTextReply.mock.lastCall?.[1]).toContain('1. iPhone');
    expect(messages.sendTextReply.mock.lastCall?.[1]).toContain('dime un solo número válido');
    expect(messages.sendTextReply.mock.lastCall?.[1]).not.toContain('admite eSIM');
    expect(selections.save.mock.lastCall?.[1]).toEqual({
      catalogDate: '2026-12-16', articleIds: ['42'],
    });
    expect(findAnswer).toHaveBeenCalledExactlyOnceWith('¿El iPhone admite eSIM?');
    expect(images.download).not.toHaveBeenCalled();

    await send('¿Qué significa que mi SIM sea digital?');
    expect(findAnswer).toHaveBeenNthCalledWith(2, '¿Qué significa que mi SIM sea digital?');
    expect(messages.sendTextReply.mock.lastCall?.[1]).toBe('Una eSIM es una SIM digital.');
  });

  it('serves the catalog, direct photos and FAQs through createApp', async () => {
    const model = fakeModel()
      .respond(new AIMessage({
        content: '', tool_calls: [{ name: 'search_available_articles', args: {}, id: 'catalog-search' }],
      }))
      .respond(new AIMessage('Aquí tienes las opciones.'));
    const article: CellPhoneArticle = {
      id: '42', type: 'cell_phone', status: 'available', brand: 'Marca', model: 'iPhone',
      variant: null, description: null, priceMxn: '100.00', productLine: null, generation: null,
      createdAt: '2026-12-16T12:00:00Z', updatedAt: '2026-12-16T12:00:00Z',
      storageGb: null, ramGb: null, carrier: null, simType: null,
      batteryPercentage: null, screenSizeInches: null,
      images: [{ id: '1', key: 'phone.webp', url: 'https://example.com/phone.webp', width: 100, height: 100 }],
    };
    const catalog = new DailyArticleCatalogService({
      list: vi.fn().mockResolvedValue({ articles: [article], total: 1, page: 1, pageSize: 20 }),
      findById: vi.fn().mockResolvedValue(article),
    }, () => new Date('2026-12-17T05:59:59Z'));
    const classifyInput = vi.fn().mockResolvedValueOnce('article').mockResolvedValue('blocked');
    const findAnswer = vi.fn().mockImplementation((text: string) => Promise.resolve(
      text === '¿Qué es eSIM?' ? { recordId: 'sim', value: 'Una eSIM es una SIM digital.', version: 1 } : null,
    ));
    const conversation = await ConversationService.create(
      { apiKey: 'test-key', model: 'test-model', databaseUrl: 'postgresql://test/whatsapp' },
      model, { findAnswer, findActiveById: vi.fn() }, undefined, catalog,
      { classify: () => Promise.resolve('inventory') },
      { classifyInput, validateOutput: () => Promise.resolve('approved'), validatePhoto: vi.fn() },
      () => Promise.resolve(true),
    );
    const { images, messages } = dependencies();
    images.download.mockResolvedValue(Buffer.from('webp'));
    const selections = selectionDependencies();
    const appSecret = 'test-app-secret';
    const app = createApp({
      whatsApp: { verifyToken: 'test-verify-token', appSecret },
      whatsAppConversation: { conversation, messages, images, selections, catalog },
    });
    async function send(body: string) {
      await postWhatsAppMessage(app, appSecret, { ...incomingMessage, text: { body } })
        .expect(200, { status: 'received', messagesProcessed: 1 });
    }

    await send('Hola');
    await send('Ver catálogo');
    expect(messages.sendTextReply.mock.lastCall?.[1]).toContain('1. Marca iPhone');
    await send('Detalle del 2');
    expect(messages.sendTextReply.mock.lastCall?.[1]).toContain('un número del 1 al 1');
    await send('Detalle del 1');
    expect(messages.sendTextReply.mock.lastCall?.[1]).toContain('Marca iPhone');
    await send('Foto del 1');
    expect(images.download).toHaveBeenCalledExactlyOnceWith('phone.webp');
    expect(messages.sendImageReply).toHaveBeenCalledTimes(1);

    selections.getCurrent.mockResolvedValue(null);
    await send('1');
    expect(messages.sendTextReply.mock.lastCall?.[1]).toContain('No hay una lista vigente');
    await send('¿Qué es eSIM?');
    expect(messages.sendTextReply.mock.lastCall?.[1]).toBe('Una eSIM es una SIM digital.');
  });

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
    conversation.generateFallbackReplyWithMedia.mockResolvedValue({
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
        tool_calls: [{ name: 'search_available_articles', args: {}, id: 'photo-search' }],
      }))
      .respond(new AIMessage(`${caption}\n[photo:${id}]`));
    const article = {
      id: '42', brand: 'Apple', productLine: 'iPhone', model: '15', variant: 'rojo',
      generation: '15', batteryPercentage: 92, priceMxn: '12500',
    };
    const heading = 'Apple iPhone 15 rojo — Generación: 15 — Batería: 92 % — $12,500.00 MXN';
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

    await service.handleMessage(incomingMessage);
    messages.sendTextReply.mockClear();
    await service.handleMessage(message);

    expect(validateOutput).toHaveBeenCalledExactlyOnceWith({
      request: body,
      candidate: heading,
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
      expect(messages.sendImageReply).toHaveBeenCalledExactlyOnceWith(message, image, heading);
      expect(messages.sendTextReply).not.toHaveBeenCalled();
    } else {
      expect(images.download).not.toHaveBeenCalled();
      expect(messages.sendImageReply).not.toHaveBeenCalled();
      expect(messages.sendTextReply).toHaveBeenCalledExactlyOnceWith(message, expect.stringContaining('«Ver catálogo»'));
      expect(messages.sendTextReply.mock.lastCall?.[1]).not.toContain(guardrailReplies.unavailable);
    }
  });

  it('answers from published knowledge before processing a numbered product question', async () => {
    const model = fakeModel();
    const classifyInput = vi.fn().mockResolvedValue('blocked');
    const validateOutput = vi.fn().mockResolvedValue('blocked');
    const conversation = await ConversationService.create(
      { apiKey: 'test-key', model: 'test-model', databaseUrl: 'postgresql://test/whatsapp' },
      model,
      {
        findAnswer: () => Promise.resolve({
          recordId: 'phone', value: 'El detalle indica si el equipo admite eSIM.', version: 1,
        }),
        findActiveById: () => Promise.resolve(null),
      },
      undefined, undefined, undefined,
      {
        classifyInput,
        validateOutput,
        validatePhoto: vi.fn(),
      },
      () => Promise.resolve(true),
    );
    const { images, messages } = dependencies();
    const service = new WhatsAppConversationService(conversation, messages, images, selectionDependencies());
    const message = { ...incomingMessage, text: { body: '¿Puedes darme el detalle del 2?' } };

    await service.handleMessage(incomingMessage);
    messages.sendTextReply.mockClear();
    await service.handleMessage(message);

    expect(model.callCount).toBe(0);
    expect(images.download).not.toHaveBeenCalled();
    expect(messages.sendImageReply).not.toHaveBeenCalled();
    expect(classifyInput).not.toHaveBeenCalled();
    expect(validateOutput).not.toHaveBeenCalled();
    expect(messages.sendTextReply).toHaveBeenCalledExactlyOnceWith(message, 'El detalle indica si el equipo admite eSIM.');
  });

  it('sends a text fallback when the selected photo cannot be sent', async () => {
    const { conversation, images, messages, service } = dependencies();
    conversation.generateFallbackReplyWithMedia.mockResolvedValue({ text: 'Así se ve.', imageKey: 'photo.webp' });
    images.download.mockResolvedValue(Buffer.from('webp'));
    messages.sendImageReply.mockRejectedValue(new Error('Upload failed'));

    await service.handleMessage(incomingMessage);

    expect(messages.sendTextReply).toHaveBeenCalledWith(incomingMessage, 'Por ahora no pude mostrarte la foto.');
  });
});
