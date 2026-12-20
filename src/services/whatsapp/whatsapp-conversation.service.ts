import type { WhatsAppMessage } from '../../models/whatsapp-webhook.model.js';
import type { Article } from '../../models/article.model.js';
import type { AgentMessageAdministrationService } from '../agent-messages/agent-message-administration.service.js';
import { articleCurrency, formatArticleHeading } from '../articles/article-heading.js';
import { CatalogFeature, type CatalogFeatureOptions } from '../articles/catalog/catalog-feature.js';
import { catalogChoice, normalizeCatalogChoice, normalizeText, reopenCatalogReply, selectionNumber } from '../articles/catalog/catalog-choice.js';
import type { ConversationReply, ConversationService } from '../conversation/conversation.service.js';
import { guardrailReplies } from '../conversation/conversation-guardrail.service.js';
import type { FaqRepository } from '../faq/faq-repository.js';
import type { DailyArticleCatalogService } from '../articles/catalog/daily-article-catalog.service.js';
import { isNumberedOrderRequest, type OrderCatalog, type OrderTurn } from '../orders/orders-feature.js';
import type {
  PostgresWhatsAppCatalogSelectionRepository,
  WhatsAppCatalogSelection,
} from './postgres-whatsapp-catalog-selection-repository.js';
import type { S3ArticleImageStorage } from '../articles/images/s3-article-image-storage.js';
import type { WhatsAppMessageService } from './whatsapp-message.service.js';

const unsupportedContentReply = 'Por ahora solo puedo responder mensajes de texto.';
const newSearchReply = 'Pídeme una nueva búsqueda para ver opciones.';
const staleSelectionReply = 'La lista cambió o ya no está vigente. Consulta las opciones antes de elegir.';
const unavailableArticleReply = 'Ese artículo ya no está disponible. Puedes elegir otro número.';
const continueReply = 'Puedes continuar con otra petición.';
const photoOfferReply = 'Si quieres ver la imagen, puedes escribir «Ver foto». Si prefieres seguir, puedes decir «Continuar».';
const catalogPhotoReply = 'Las fotos disponibles se muestran en el catálogo.';
const maxTextLength = 4096;

type SelectionRepository = Pick<PostgresWhatsAppCatalogSelectionRepository,
  'save' | 'getCurrent' | 'updateFollowUp'> &
  Partial<Pick<PostgresWhatsAppCatalogSelectionRepository, 'allocateNumbers'>>;

export interface WhatsAppConversationDependencies {
  readonly conversation: Pick<ConversationService,
    'tryKnowledgeReply' | 'generateFallbackReplyWithMedia' | 'openWelcomeCatalog' |
    'deleteThread' | 'hasActiveThread' | 'ensureThread'> &
    Partial<Pick<ConversationService, 'hasCatalogReference'>>;
  readonly messages: Pick<WhatsAppMessageService, 'sendTextReply' | 'sendImageReply'>;
  readonly images: Pick<S3ArticleImageStorage, 'download'>;
  readonly selections?: SelectionRepository;
  readonly catalog?: Pick<DailyArticleCatalogService, 'findCurrentById'>;
  readonly faqs?: Pick<FaqRepository, 'listActive'>;
  readonly agentMessages?: Pick<AgentMessageAdministrationService, 'list'>;
}

function catalogRequest(text: string) {
  const input = normalizeCatalogChoice(text);
  const specification = /^(?:cuanto (?:cuesta|vale)|que (?:precio|memoria|almacenamiento|ram|bateria|pantalla|procesador|camara) tiene)\s+/.exec(input);
  const detail = /^(?:(?:quiero|puedo|puedes|podrias)\s+)?(?:(?:ver|dame|muestra(?:me)?|consulta(?:r)?|manda(?:me)?|envia(?:me)?)\s+)?(?:(?:el|la|los|las|una)\s+)?(?:detalles?|ficha|fotos?)\b/.exec(input)
    ?? (specification && selectionNumber(input.slice(specification[0].length)) !== null ? specification : null);
  const prefix = detail?.[0] ?? '';
  return { detail: detail !== null, photo: /\bfotos?$/.test(prefix), ...catalogChoice(input.slice(prefix.length)) };
}

function photoOfferAnswer(text: string): 'photo' | 'decline' | null {
  const input = normalizeText(text).replace(/^[¡¿]+|[.!?]+$/g, '').trim();
  if (/^(?:si|(?:(?:si|va|ok)[,\s]+)?(?:(?:(?:quiero )?ver )?(?:la )?foto|muestramela|mandamela|enviamela|quiero verla))(?:[,\s]+por favor)?$/.test(input)) {
    return 'photo';
  }
  if (/^(?:no(?:[,\s]+(?:gracias|por ahora))?|continuar(?: con otra peticion)?)$/.test(input)) return 'decline';
  return null;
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
  ) {
    this.catalogFeature = new CatalogFeature(catalogOptions);
  }

  private get orders() {
    return this.catalogFeature.orders;
  }

  get activeThreadCount(): number {
    return this.queues.size;
  }

  async handleMessage(message: WhatsAppMessage): Promise<void> {
    const senderId = message.from_user_id ?? message.from;
    if (!senderId) throw new Error('Incoming WhatsApp message has no sender identifier');
    const threadId = `whatsapp:${senderId}`;
    const turn: OrderTurn = {
      customerId: senderId,
      conversationId: threadId,
      eventId: message.id,
      maxReplyLength: maxTextLength,
      sendReply: (text) => this.messages.sendTextReply(message, text),
      sendLongReply: (text) => this.sendLongReply(message, text),
      clearHistory: (id) => this.conversation.deleteThread(id),
    };
    const previousTurn = this.queues.get(threadId) ?? Promise.resolve();
    const currentTurn = previousTurn
      .catch(() => undefined)
      .then(async () => {
        await this.orders?.cleanClosedOrder(turn);
        const text = message.type === 'text' ? message.text?.body : undefined;
        if (text?.trim() && !await this.conversation.hasActiveThread(threadId)) {
          if (await this.orders?.resumeClose(turn)) return;
          if (this.selections?.allocateNumbers &&
            (catalogRequest(text).number !== null || isNumberedOrderRequest(text))) {
            await turn.sendReply(reopenCatalogReply);
            await this.conversation.ensureThread(threadId);
            return;
          }
          await this.sendGreetings(message);
          const suggest = async () => {
            const current = await this.selections?.getCurrent(senderId);
            await this.sendSuggestions(message, senderId, current, undefined, true);
          };
          if (this.catalogFeature.showOnFirstGreet) {
            await this.conversation.openWelcomeCatalog(threadId, {
              catalogFormat: this.catalogFeature.catalogFormat,
              ...(this.selections?.allocateNumbers ? { deferCatalogDelivery: true } : {}),
              ...(this.orders ? { catalogListFollowUp: this.orders.catalogListFollowUp } : {}),
            }, async (reply) => {
              if (reply.catalogSelection) {
                await this.sendCatalogPage(message, senderId, reply, reply.catalogSelection);
              } else {
                await this.sendLongReply(message, reply.text);
              }
              await suggest();
            });
          } else {
            await suggest();
          }
          await this.conversation.ensureThread(threadId);
          return;
        }
        await this.processMessage(message, turn, text);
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

  private async sendGreetings(message: WhatsAppMessage): Promise<void> {
    const records = await this.agentMessages?.list().catch(() => []) ?? [];
    // WhatsApp only handles greeting records, even if the administration service gains other events.
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
    const greetings = records.filter(({ showWhen }) => showWhen === 'greeting');
    for (const { text } of greetings.length ? greetings : [{ text: guardrailReplies.greeting }]) {
      await this.sendLongReply(message, text);
    }
  }

  private async processMessage(
    message: WhatsAppMessage,
    turn: OrderTurn,
    text: string | undefined,
  ): Promise<void> {
    const { customerId: senderId, conversationId: threadId } = turn;
    const close = await this.orders?.handleClose(turn, text);
    if (close) return;
    if (!text?.trim()) {
      await this.messages.sendTextReply(message, unsupportedContentReply);
      return;
    }

    const lastList = await this.selections?.getCurrent(senderId);
    let current = lastList;
    if (this.selections?.allocateNumbers && current &&
      !await this.conversation.hasCatalogReference?.(threadId, current)) current = null;
    const photoCatalog = this.catalogFeature.catalogFormat === 'photo';
    const photoAnswer = current?.pendingStep === 'offer_photo' ? photoOfferAnswer(text) : null;
    const knowledgeReply = photoAnswer ? null : await this.conversation.tryKnowledgeReply(threadId, text);
    if (current?.pendingStep === 'offer_photo' && this.selections) {
      const { catalogDate, articleIds, numberedArticleIds, selectedArticleId } = current;
      const list = { catalogDate, articleIds, ...(numberedArticleIds ? { numberedArticleIds } : {}) };
      const consumed = await this.selections.updateFollowUp(senderId, current, {});
      if (photoAnswer) {
        if (!consumed) await this.messages.sendTextReply(message, staleSelectionReply);
        else if (photoAnswer === 'photo' && photoCatalog) await this.messages.sendTextReply(message, catalogPhotoReply);
        else if (photoAnswer === 'photo' && selectedArticleId) {
          await this.sendCatalogPhoto(message, senderId, list, selectedArticleId, this.selections);
        } else await this.messages.sendTextReply(message, continueReply);
        return;
      }
      current = consumed ? list : await this.selections.getCurrent(senderId);
    }

    if (knowledgeReply !== null) {
      await this.sendLongReply(message, knowledgeReply);
      return;
    }

    if (await this.orders?.handleCartQuery(turn, text)) return;

    const request = catalogRequest(text);
    if (!current && this.selections?.allocateNumbers && isNumberedOrderRequest(text)) {
      await turn.sendReply(reopenCatalogReply);
      return;
    }
    if (current && photoCatalog && request.photo && (request.number === null || !this.selections?.allocateNumbers)) {
      await this.messages.sendTextReply(message, catalogPhotoReply);
      return;
    }
    const selections = this.selections;
    if (selections) {
      const selection = current ?? null;
      const catalog: OrderCatalog = {
        current: selection,
        updateFollowUp: (next) => selection
          ? selections.updateFollowUp(senderId, selection, next)
          : Promise.resolve(false),
      };
      if (!request.detail && await this.orders?.handleSelection(turn, text, catalog)) return;
      if (await this.handleCatalogSelection(message, senderId, current, request, selections)) return;
      if (await this.orders?.handleDecline(turn, text, catalog)) return;
    }

    const paginate = /^(?:muestrame )?mas opciones$/.test(normalizeCatalogChoice(text));
    const openCatalog = this.catalogFeature.matchesOpenCommand(text);
    const reply = this.selections || openCatalog || photoCatalog
      ? await this.conversation.generateFallbackReplyWithMedia(threadId, text, {
        ...(this.selections ? {
          numberedCatalog: current ? 'current' : 'missing',
          catalogDetailRequested: request.detail,
          ...(this.selections.allocateNumbers ? { deferCatalogDelivery: true } : {}),
        } : {}),
        ...(openCatalog ? { openCatalog: 'request' } : {}),
        ...(photoCatalog ? { catalogFormat: 'photo' } : {}),
        ...(paginate && lastList?.articleIds.length
          ? { catalogPageSelection: { catalogDate: lastList.catalogDate, articleIds: [...lastList.articleIds] } }
          : {}),
        ...(this.orders ? { catalogListFollowUp: this.orders.catalogListFollowUp } : {}),
      })
      : await this.conversation.generateFallbackReplyWithMedia(threadId, text);
    if (reply.guardrailDecision) {
      const intro = reply.guardrailDecision === 'blocked' || reply.guardrailDecision === 'unavailable'
        ? undefined : reply.text;
      await this.sendSuggestions(message, senderId, current, intro);
      return;
    }
    if (!reply.imageKey) {
      if (reply.catalogSelection) {
        await this.sendCatalogPage(message, senderId, reply, reply.catalogSelection);
      } else if (reply.catalogDetailRequested && current && this.selections) {
        const updated = await this.selections.updateFollowUp(senderId, current, { pendingStep: 'choose_detail_number' });
        await this.messages.sendTextReply(message, updated ? reply.text : staleSelectionReply);
      } else if (reply.catalogSearchMiss && this.selections) {
        const next = current
          ? this.orders?.catalogSearchMiss ?? 'Todavía puedes ver el detalle de un artículo indicando su número en la lista anterior.'
          : newSearchReply;
        await this.messages.sendTextReply(message, `${reply.text}\n\n${next}`);
      } else {
        await this.messages.sendTextReply(message, reply.text);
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
      await this.messages.sendTextReply(message, followUp);
    } else {
      await this.sendLongReply(message, reply.text);
    }
    await this.selections?.save(senderId, selection);
  }

  private async sendSuggestions(
    message: WhatsAppMessage,
    senderId: string,
    current: WhatsAppCatalogSelection | null | undefined,
    intro?: string,
    includeFaqs = false,
  ): Promise<void> {
    const commands = ['«Ver catálogo» (o indica el modelo que buscas)'];
    if (current) {
      commands.push('«Detalle del 1» (cambia 1 por el número del artículo)');
      if (this.orders) commands.push(...this.orders.catalogSuggestions(current));
      if (current.pendingStep === 'choose_detail_number') {
        commands.push(`Un solo número del 1 al ${String((current.numberedArticleIds ?? current.articleIds).length)}`);
      }
    }
    if (this.orders) commands.push(...await this.orders.cartSuggestions(senderId));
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
    senderId: string,
    current: WhatsAppCatalogSelection | null | undefined,
    { detail, photo, choice, number }: ReturnType<typeof catalogRequest>,
    selections: SelectionRepository,
  ): Promise<boolean> {
    if (number === null && (!detail || !current)) return false;
    if (!current) {
      await this.messages.sendTextReply(message, selections.allocateNumbers
        ? reopenCatalogReply : `No hay una lista vigente. ${newSearchReply}`);
      return true;
    }
    const numbers = current.numberedArticleIds ?? current.articleIds;
    const articleId = number !== null ? numbers[number - 1]
      : !choice && current.pendingStep === 'choose_action' ? current.selectedArticleId : undefined;
    if (articleId === undefined) {
      const updated = !detail || await selections.updateFollowUp(senderId, current, {
        pendingStep: 'choose_detail_number',
      });
      await this.messages.sendTextReply(
        message,
        updated ? `Indícame un solo número válido de la lista (del 1 al ${String(numbers.length)}).`
          : staleSelectionReply,
      );
    } else if (photo && selections.allocateNumbers) {
      if (await selections.updateFollowUp(senderId, current, {})) {
        const { catalogDate, articleIds } = current;
        await this.sendCatalogPhoto(message, senderId, { catalogDate, articleIds }, articleId, selections);
      } else {
        await this.messages.sendTextReply(message, staleSelectionReply);
      }
    } else {
      await this.showArticleDetail(message, senderId, current, articleId, selections);
    }
    return true;
  }

  private async showArticleDetail(
    message: WhatsAppMessage,
    senderId: string,
    current: WhatsAppCatalogSelection,
    articleId: string,
    selections: SelectionRepository,
  ): Promise<void> {
    const article = await this.catalog?.findCurrentById(articleId, current.catalogDate).catch(() => undefined);
    if (article === undefined) {
      await this.messages.sendTextReply(message, `Por ahora no pude mostrarte el detalle. ${continueReply}`);
      return;
    }
    if (article === null) {
      const updated = await selections.updateFollowUp(senderId, current, { pendingStep: 'choose_detail_number' });
      await this.messages.sendTextReply(message, updated ? unavailableArticleReply : staleSelectionReply);
      return;
    }

    const updated = await selections.updateFollowUp(senderId, current, {});
    if (!updated) {
      await this.messages.sendTextReply(message, staleSelectionReply);
      return;
    }
    if (this.catalogFeature.catalogFormat === 'photo') {
      await this.sendLongReply(message, articleDetail(article));
      return;
    }
    const hasPhoto = article.images.length > 0;
    const next = hasPhoto ? photoOfferReply : `Este artículo no tiene foto. ${continueReply}`;
    await this.sendLongReply(message, `${articleDetail(article)}\n\n${next}`);
    if (hasPhoto) {
      await selections.updateFollowUp(senderId, { catalogDate: current.catalogDate, articleIds: current.articleIds }, {
        pendingStep: 'offer_photo', selectedArticleId: articleId,
      });
    }
  }

  private async sendCatalogPhoto(
    message: WhatsAppMessage,
    senderId: string,
    list: WhatsAppCatalogSelection,
    articleId: string,
    selections: SelectionRepository,
  ): Promise<void> {
    const failure = `Por ahora no pude mostrarte la foto. ${continueReply}`;
    const article = await this.catalog?.findCurrentById(articleId, list.catalogDate).catch(() => undefined);
    if (article === undefined) {
      await this.messages.sendTextReply(message, failure);
    } else if (article === null) {
      const updated = await selections.updateFollowUp(senderId, list, { pendingStep: 'choose_detail_number' });
      await this.messages.sendTextReply(message, updated ? unavailableArticleReply : staleSelectionReply);
    } else {
      const [image] = article.images;
      if (image) await this.sendPhoto(message, image.key, formatArticleHeading(article), failure);
      else await this.messages.sendTextReply(message, `Este artículo ya no tiene foto. ${continueReply}`);
    }
  }

  private async sendPhoto(message: WhatsAppMessage, key: string, caption: string, failure: string): Promise<void> {
    try {
      const image = await this.images.download(key);
      await this.messages.sendImageReply(message, image, caption);
    } catch {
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
