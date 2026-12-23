import type { WhatsAppContact, WhatsAppMessage } from '../../models/whatsapp-webhook.model.js';
import type { Article } from '../../models/article.model.js';
import type { AgentMessageAdministrationService } from '../agent-messages/agent-message-administration.service.js';
import { articleCurrency, formatArticleHeading } from '../articles/article-heading.js';
import { CatalogFeature, type CatalogFeatureOptions } from '../articles/catalog/catalog-feature.js';
import { catalogChoice, normalizeCatalogChoice, reopenCatalogReply, selectionNumber } from '../articles/catalog/catalog-choice.js';
import type { ConversationReply, ConversationService } from '../conversation/conversation.service.js';
import { guardrailReplies } from '../conversation/conversation-guardrail.service.js';
import type { FaqRepository } from '../faq/faq-repository.js';
import type { DailyArticleCatalogService } from '../articles/catalog/daily-article-catalog.service.js';
import type { WhatsAppReservationService } from '../reservations/whatsapp-reservation.service.js';
import type {
  PostgresWhatsAppCatalogSelectionRepository,
  WhatsAppCatalogSelection,
} from './postgres-whatsapp-catalog-selection-repository.js';
import type { S3ArticleImageStorage } from '../articles/images/s3-article-image-storage.js';
import type { WhatsAppMessageService } from './whatsapp-message.service.js';
import {
  currentWhatsAppAgentTurn, WhatsAppAgentTurnCancelled, WhatsAppDispatchUncertain, type WhatsAppAgentTurn,
} from './whatsapp-agent-jobs.js';

const unsupportedContentReply = 'Por ahora solo puedo responder mensajes de texto.';
const newSearchReply = 'Pídeme una nueva búsqueda para ver opciones.';
const unavailableArticleReply = 'Ese artículo ya no está disponible. Puedes elegir otro número.';
const continueReply = 'Puedes continuar con otra petición.';
const reservationSuggestion = '«Reservar 1, 2» o «Apartar 1, 2» (usa los números de los artículos que quieres apartar)';
const reservationCatalogFollowUp = `Consulta con «Detalle del 1» o «Foto del 1» usando el número del artículo.\n${reservationSuggestion}`;

type SelectionRepository = Pick<PostgresWhatsAppCatalogSelectionRepository,
  'save' | 'getCurrent'> &
  Partial<Pick<PostgresWhatsAppCatalogSelectionRepository, 'allocateNumbers'>>;

export interface WhatsAppConversationDependencies {
  readonly conversation: Pick<ConversationService,
    'tryKnowledgeReply' | 'generateFallbackReplyWithMedia' | 'openWelcomeCatalog' |
    'deleteThread' | 'hasActiveThread' | 'ensureThread'> &
    Partial<Pick<ConversationService, 'hasCatalogReference' | 'allowsManagedText' | 'recordDeliveredKnowledge'>>;
  readonly messages: Pick<WhatsAppMessageService, 'sendTextReply' | 'sendImageReply'>;
  readonly images: Pick<S3ArticleImageStorage, 'download'>;
  readonly selections?: SelectionRepository;
  readonly catalog?: Pick<DailyArticleCatalogService, 'findCurrentById'>;
  readonly faqs?: Pick<FaqRepository, 'listActive'>;
  readonly agentMessages?: Pick<AgentMessageAdministrationService, 'list'>;
  readonly reservations?: Pick<WhatsAppReservationService, 'handleTurn'>;
}

function catalogRequest(text: string) {
  const input = normalizeCatalogChoice(text);
  const specification = /^(?:cuanto (?:cuesta|vale)|que (?:precio|memoria|almacenamiento|ram|bateria|pantalla|procesador|camara) tiene)\s+/.exec(input);
  const detail = /^(?:(?:quiero|puedo|puedes|podrias)\s+)?(?:(?:ver|dame|muestra(?:me)?|consulta(?:r)?|manda(?:me)?|envia(?:me)?)\s+)?(?:(?:el|la|los|las|una)\s+)?(?:detalles?|ficha|fotos?)\b/.exec(input)
    ?? (specification && selectionNumber(input.slice(specification[0].length)) !== null ? specification : null);
  const prefix = detail?.[0] ?? '';
  return { detail: detail !== null, photo: /\bfotos?$/.test(prefix), ...catalogChoice(input.slice(prefix.length)) };
}

function articleName(article: Article): string {
  return `${article.brand} ${article.model}`.replace(/\s+/g, ' ').trim();
}

function articleDetail(article: Article): string {
  const fields: [label: string, value: string | number | null, unit?: string][] = [
    ['Variante', article.variant],
    ['Precio', articleCurrency.format(Number(article.priceMxn)), ' MXN'],
    ['Línea', article.productLine],
    ['Generación', article.generation],
    ['Descripción', article.description],
    ['Almacenamiento', article.storageGb, ' GB'],
  ];
  if (article.type === 'smart_glasses') {
    const connectivity = { bluetooth: 'Bluetooth', wifi: 'Wi-Fi', both: 'Bluetooth y Wi-Fi' };
    fields.push(
      ['Conectividad', article.connectivity && connectivity[article.connectivity]],
      ['Cámara', article.cameraResolution],
      ['Capacidad de batería', article.batteryMah, ' mAh'],
      ['Autonomía', article.batteryLifeHours, ' h'],
      ['Audio', article.hasAudio ? 'Sí' : 'No'],
    );
  } else {
    fields.push(
      ['RAM', article.ramGb, ' GB'],
      ['Pantalla', article.screenSizeInches, ' pulgadas'],
      ['Batería', article.batteryPercentage, '%'],
    );
    if (article.type === 'cell_phone') {
      const carriers = { unlocked: 'Desbloqueado', 'at&t': 'AT&T', telcel: 'Telcel', movistar: 'Movistar', other: 'Otro' };
      const simTypes = { esim: 'eSIM', sim_tray: 'SIM física', both: 'SIM física y eSIM' };
      fields.push(
        ['Operador', article.carrier && carriers[article.carrier]],
        ['SIM', article.simType && simTypes[article.simType]],
      );
    } else {
      fields.push(
        ['Tipo de almacenamiento', article.storageType?.toUpperCase() ?? null],
        ['Procesador', article.processor],
        ['GPU', article.gpu],
        ['Sistema operativo', article.operatingSystem],
        ['Año del modelo', article.modelYear],
        ['Ciclos de batería', article.batteryCycles],
      );
    }
  }
  const lines = fields.flatMap(([label, value, unit = '']) => {
    const text = typeof value === 'number' ? String(value) : value?.trim();
    return text ? [`${label}: ${text}${unit}`] : [];
  });
  return [articleName(article), ...lines].join('\n');
}

export class WhatsAppConversationService {
  private readonly queues = new Map<string, Promise<void>>();
  private readonly catalogFeature: CatalogFeature;

  constructor(
    private readonly conversation: WhatsAppConversationDependencies['conversation'],
    private readonly messages: WhatsAppConversationDependencies['messages'],
    private readonly images: WhatsAppConversationDependencies['images'],
    private readonly selections?: SelectionRepository,
    catalogOptions?: CatalogFeatureOptions,
    private readonly catalog?: WhatsAppConversationDependencies['catalog'],
    private readonly faqs?: WhatsAppConversationDependencies['faqs'],
    private readonly agentMessages?: WhatsAppConversationDependencies['agentMessages'],
    private readonly reservations?: WhatsAppConversationDependencies['reservations'],
  ) {
    this.catalogFeature = new CatalogFeature(catalogOptions);
  }

  get activeThreadCount(): number {
    return this.queues.size;
  }

  async handleMessage(message: WhatsAppMessage, contact?: WhatsAppContact, turn?: WhatsAppAgentTurn): Promise<void> {
    const senderId = turn
      ? turn.legacySenderId ?? `conversation:${turn.conversationId}`
      : message.from_user_id ?? message.from;
    if (!senderId) throw new Error('Incoming WhatsApp message has no sender identifier');
    const threadId = `whatsapp:${senderId}`;
    const previousTurn = this.queues.get(threadId) ?? Promise.resolve();
    const currentTurn = previousTurn
      .catch(() => undefined)
      .then(async () => {
        await turn?.check();
        const text = message.type === 'text' ? message.text?.body : undefined;
        const sentAt = new Date(Number(message.timestamp) * 1000);
        const reservationReply = await this.reservations?.handleTurn({
          senderId,
          profile: {
            displayName: contact?.profile?.name?.trim() || null,
            phoneNumber: message.from ?? contact?.wa_id ?? null,
            metaUserId: message.from_user_id ?? contact?.user_id ?? null,
            deliveryDestination: message.from || message.from_user_id || null,
            receivedAt: Number.isFinite(sentAt.getTime()) ? sentAt : null,
          },
          messageId: message.id,
          text: text ?? '',
          currentCatalog: () => this.currentCatalog(senderId, threadId),
          deleteThread: () => turn ? Promise.resolve() : this.conversation.deleteThread(threadId),
        });
        if (reservationReply) {
          await this.sendLongReply(message, reservationReply.text);
          return;
        }
        if (text?.trim() && !await this.conversation.hasActiveThread(threadId)) {
          if (this.selections?.allocateNumbers && catalogRequest(text).number !== null) {
            await this.messages.sendTextReply(message, reopenCatalogReply);
            await this.conversation.ensureThread(threadId);
            return;
          }
          await this.sendGreetings(message);
          if (this.catalogFeature.showOnFirstGreet) {
            await turn?.check();
            await this.conversation.openWelcomeCatalog(threadId, {
              catalogFormat: this.catalogFeature.catalogFormat,
              ...(this.selections?.allocateNumbers ? { deferCatalogDelivery: true } : {}),
              catalogListFollowUp: '',
            }, async (reply) => {
              if (reply.catalogSelection) {
                await this.sendCatalogPage(message, senderId, reply, reply.catalogSelection);
              } else {
                await this.sendLongReply(message, reply.text);
              }
            });
          }
          await this.sendSuggestions(message, await this.currentCatalog(senderId, threadId), undefined, true);
          await this.conversation.ensureThread(threadId);
          return;
        }
        await this.processMessage(message, senderId, threadId, text, turn);
      });
    this.queues.set(threadId, currentTurn);

    try {
      await currentTurn;
    } finally {
      if (this.queues.get(threadId) === currentTurn) {
        this.queues.delete(threadId);
      }
    }
  }

  private async currentCatalog(senderId: string, threadId: string): Promise<WhatsAppCatalogSelection | null> {
    const current = await this.selections?.getCurrent(senderId);
    if (!current) return null;
    if ((this.selections?.allocateNumbers || this.reservations) &&
      !await this.conversation.hasCatalogReference?.(threadId, current)) {
      return null;
    }
    return current;
  }

  private async sendGreetings(message: WhatsAppMessage): Promise<void> {
    const records = await this.agentMessages?.list().catch(() => []) ?? [];
    const greetings: string[] = [];
    for (const { text, showWhen } of records) {
      if (showWhen === 'greeting' && await this.conversation.allowsManagedText?.(text) !== false) greetings.push(text);
    }
    for (const text of greetings.length ? greetings : [guardrailReplies.greeting]) {
      await this.sendLongReply(message, text);
    }
  }

  private async processMessage(
    message: WhatsAppMessage,
    senderId: string,
    threadId: string,
    text: string | undefined,
    turn?: WhatsAppAgentTurn,
  ): Promise<void> {
    if (!text?.trim()) {
      await this.messages.sendTextReply(message, unsupportedContentReply);
      return;
    }

    const current = await this.currentCatalog(senderId, threadId);
    const photoCatalog = this.catalogFeature.catalogFormat === 'photo';
    await turn?.check();
    const knowledgeReply = await this.conversation.tryKnowledgeReply(threadId, text);

    if (knowledgeReply !== null) {
      await this.sendLongReply(message, knowledgeReply);
      if (turn) await this.conversation.recordDeliveredKnowledge?.();
      return;
    }

    const request = catalogRequest(text);
    if (this.selections && await this.handleCatalogSelection(message, current, request)) return;

    const paginate = /^(?:muestrame )?mas opciones$/.test(normalizeCatalogChoice(text));
    const openCatalog = this.catalogFeature.matchesOpenCommand(text);
    await turn?.check();
    const reply = this.selections || openCatalog || photoCatalog
      ? await this.conversation.generateFallbackReplyWithMedia(threadId, text, {
        ...(this.selections ? {
          numberedCatalog: current ? 'current' : 'missing',
          catalogDetailRequested: request.detail,
          ...(this.selections.allocateNumbers ? { deferCatalogDelivery: true } : {}),
        } : {}),
        ...(openCatalog ? { openCatalog: 'request' } : {}),
        ...(photoCatalog ? { catalogFormat: 'photo' } : {}),
        ...(this.reservations ? { catalogListFollowUp: reservationCatalogFollowUp } : {}),
        ...(paginate && current?.articleIds.length
          ? { catalogPageSelection: { catalogDate: current.catalogDate, articleIds: [...current.articleIds] } }
          : {}),
      })
      : await this.conversation.generateFallbackReplyWithMedia(threadId, text);
    if (reply.guardrailDecision) {
      const intro = reply.guardrailDecision === 'blocked' || reply.guardrailDecision === 'unavailable'
        ? undefined : reply.text;
      await this.sendSuggestions(message, current, intro);
      return;
    }
    if (!reply.imageKey) {
      if (reply.catalogSelection) {
        await this.sendCatalogPage(message, senderId, reply, reply.catalogSelection);
      } else if (reply.catalogSearchMiss && this.selections) {
        const next = current
          ? 'Todavía puedes ver el detalle de un artículo indicando su número en la lista anterior.'
          : newSearchReply;
        await this.messages.sendTextReply(message, `${reply.text}\n\n${next}`);
      } else {
        await this.messages.sendTextReply(message, reply.text);
        if (turn) await this.conversation.recordDeliveredKnowledge?.();
      }
      return;
    }

    await this.sendPhoto(message, reply.imageKey, reply.text, 'Por ahora no pude mostrarte la foto.');
  }

  private async sendCatalogPage(
    message: WhatsAppMessage,
    senderId: string,
    reply: ConversationReply,
    selection: WhatsAppCatalogSelection,
  ): Promise<void> {
    if (reply.publishCatalog && this.selections?.allocateNumbers) {
      const numbers = await this.selections.allocateNumbers(senderId, selection.catalogDate, selection.articleIds);
      await reply.publishCatalog(numbers, async (published) => {
        if (!published.catalogSelection) throw new Error('Missing published catalog selection');
        await this.sendCatalogPage(message, senderId, published, published.catalogSelection);
      });
      return;
    }
    if (reply.catalogPhotos) {
      const { header, entries, followUp } = reply.catalogPhotos;
      await this.messages.sendTextReply(message, header);
      for (const { caption, imageKey } of entries) {
        if (imageKey) await this.sendPhoto(message, imageKey, caption, caption);
        else await this.messages.sendTextReply(message, caption);
      }
      if (followUp) await this.messages.sendTextReply(message, followUp);
    } else {
      await this.sendLongReply(message, reply.text);
    }
    await this.selections?.save(senderId, selection);
  }

  private async sendSuggestions(
    message: WhatsAppMessage,
    current: WhatsAppCatalogSelection | null | undefined,
    intro?: string,
    includeFaqs = false,
  ): Promise<void> {
    const commands = ['«Ver catálogo» (o indica el modelo que buscas)'];
    if (this.reservations) commands.push(reservationSuggestion);
    if (current) {
      commands.push('«Detalle del 1» (cambia 1 por el número del artículo)');
      commands.push('«Foto del 1» (cambia 1 por el número del artículo)');
    }
    const faqs = includeFaqs ? await this.faqs?.listActive().catch(() => []) : undefined;
    const questions = [...new Set(faqs?.flatMap(({ question, alternativeQuestions }) =>
      [...new Set([question, ...alternativeQuestions].map((text) => text.trim()).filter(Boolean))].slice(0, 2),
    ))];
    await this.sendLongReply(message, [
      ...(intro ? [intro, ''] : []),
      'Puedes usar estas sugerencias o escribir con tus propias palabras:',
      ...commands.map((command) => `• ${command}`),
      ...(questions.length ? ['', 'Ejemplos de preguntas frecuentes:', ...questions.map((question) => `• ${question}`)] : []),
    ].join('\n'));
  }

  private async handleCatalogSelection(
    message: WhatsAppMessage,
    current: WhatsAppCatalogSelection | null | undefined,
    { detail, photo, number }: ReturnType<typeof catalogRequest>,
  ): Promise<boolean> {
    if (number === null && (!detail || !current)) return false;
    if (!current) {
      await this.messages.sendTextReply(message, this.selections?.allocateNumbers
        ? reopenCatalogReply : `No hay una lista vigente. ${newSearchReply}`);
      return true;
    }
    const numbers = current.numberedArticleIds ?? current.articleIds;
    const articleId = number === null ? undefined : numbers[number - 1];
    if (articleId === undefined) {
      await this.messages.sendTextReply(
        message,
        `Escribe «${photo ? 'Foto' : 'Detalle'} del N» con un número del 1 al ${String(numbers.length)}.`,
      );
    } else if (photo) {
      await this.sendCatalogPhoto(message, current, articleId);
    } else {
      await this.showArticleDetail(message, current, articleId);
    }
    return true;
  }

  private async showArticleDetail(
    message: WhatsAppMessage,
    current: WhatsAppCatalogSelection,
    articleId: string,
  ): Promise<void> {
    const article = await this.catalog?.findCurrentById(articleId, current.catalogDate).catch(() => undefined);
    if (article === undefined) {
      await this.messages.sendTextReply(message, `Por ahora no pude mostrarte el detalle. ${continueReply}`);
      return;
    }
    if (article === null) {
      await this.messages.sendTextReply(message, unavailableArticleReply);
      return;
    }

    await this.sendLongReply(message, articleDetail(article));
  }

  private async sendCatalogPhoto(
    message: WhatsAppMessage,
    list: WhatsAppCatalogSelection,
    articleId: string,
  ): Promise<void> {
    const failure = `Por ahora no pude mostrarte la foto. ${continueReply}`;
    const article = await this.catalog?.findCurrentById(articleId, list.catalogDate).catch(() => undefined);
    if (article === undefined) {
      await this.messages.sendTextReply(message, failure);
    } else if (article === null) {
      await this.messages.sendTextReply(message, unavailableArticleReply);
    } else {
      const [image] = article.images;
      if (image) await this.sendPhoto(message, image.key, formatArticleHeading(article), failure);
      else await this.messages.sendTextReply(message, `Este artículo ya no tiene foto. ${continueReply}`);
    }
  }

  private async sendPhoto(message: WhatsAppMessage, key: string, caption: string, failure: string): Promise<void> {
    try {
      await currentWhatsAppAgentTurn()?.check();
      const image = await this.images.download(key);
      await this.messages.sendImageReply(message, image, caption);
    } catch (error) {
      if (error instanceof WhatsAppAgentTurnCancelled || error instanceof WhatsAppDispatchUncertain) throw error;
      await this.messages.sendTextReply(message, failure);
    }
  }

  private async sendLongReply(message: WhatsAppMessage, text: string): Promise<void> {
    const maxLength = 3500;
    let chunk = '';
    const lines = text.split('\n').flatMap((line) => line.length > maxLength
      ? (line.match(/.{1,1750}/gsu) ?? [])
      : [line]);
    for (const line of lines) {
      if (chunk && chunk.length + line.length + 1 > maxLength) {
        await this.messages.sendTextReply(message, chunk);
        chunk = '';
      }
      chunk = chunk ? `${chunk}\n${line}` : line;
    }
    if (chunk) await this.messages.sendTextReply(message, chunk);
  }
}
