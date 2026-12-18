import type { WhatsAppMessage } from '../../models/whatsapp-webhook.model.js';
import type { Article } from '../../models/article.model.js';
import type { Order } from '../../models/order.model.js';
import type { ArticleRepository } from '../articles/article-repository.js';
import { articleCurrency, formatArticleHeading } from '../articles/article-heading.js';
import type { ConversationService } from '../conversation/conversation.service.js';
import { guardrailReplies } from '../conversation/conversation-guardrail.service.js';
import type { FaqRepository } from '../faq/faq-repository.js';
import type { DailyArticleCatalogService } from '../articles/catalog/daily-article-catalog.service.js';
import {
  OrderArticleNotFoundError, OrderArticleUnavailableError, OrderNotFoundError, OrderStateConflictError,
  type OrderSummaryArticle,
} from '../orders/order-repository.js';
import type { OrderService } from '../orders/order.service.js';
import type {
  OrderCloseIntent,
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
const closeOrderQuestion = '¿Quieres finalizar tu pedido?';
const cancelOrderQuestion = '¿Estás seguro que deseas borrar tu pedido? Esto hará que olvide nuestra conversación.';
const cancelledOrderReply = 'Tu pedido fue cancelado.';
const noOrderToCancelReply = 'No tienes un pedido pendiente para cancelar.';
const noPendingOrderReply = 'No tienes un pedido pendiente con artículos para finalizar.';
const unavailableOrderReply = 'Un artículo de tu pedido ya no está disponible. Tu pedido sigue pendiente para que puedas ajustarlo.';
const oversizedOrderReply = 'El resumen completo no cabe en un solo mensaje de WhatsApp. Tu pedido sigue pendiente.';
const forwardOrderLine = 'Reenvia este mensaje al vendedor para la compra';
const maxTextLength = 4096;
const numberWords = [
  'cero', 'uno', 'dos', 'tres', 'cuatro', 'cinco', 'seis', 'siete', 'ocho', 'nueve',
  'diez', 'once', 'doce', 'trece', 'catorce', 'quince', 'dieciseis', 'diecisiete',
  'dieciocho', 'diecinueve', 'veinte',
];
const ordinals = [
  '', 'primer', 'segund', 'tercer', 'cuart', 'quint', 'sext', 'septim', 'octav', 'noven', 'decim',
];
const numberToken = `(?:\\d+|${numberWords.join('|')}|${ordinals.slice(1).map((word) => `${word}[oa]?`).join('|')})`;
const multipleChoices = new RegExp(
  `^${numberToken}\\b.*(?:\\by\\b|\\bo\\b|[.,/;+-]|\\s)\\s*(?:(?:el|la|numero|opcion)\\s+)*${numberToken}\\b`,
);
const ownOrderTarget = '(?:(?:mi|el) pedido|(?:mi|la) orden)';
const briefOrderClose = new RegExp([
  '^(?:si,? )?',
  '(?:(?:(?:quiero|deseo|quisiera|me gustaria|vamos a) )?',
  '(?:finalizar|concluir|terminar|cerrar|confirmar)(?:lo)?',
  '|finaliz(?:a(?:lo)?|amos|emos)|conclu(?:ye(?:lo)?|yamos)',
  '|termin(?:a(?:lo)?|emos)|cierr(?:a(?:lo)?|emos)|confirm(?:a(?:lo)?|o|emos)|hagamoslo)',
  `(?: ${ownOrderTarget})?(?:,? por favor)?$`,
].join(''));
const explicitOrderClose = new RegExp([
  '^(?:si,? )?',
  '(?:(?:deseo|quiero|quisiera|me gustaria) (?:finalizar|concluir|confirmar|terminar|continuar con)',
  '|(?:pasemos a (?:concluir|finalizar)|hagamos|finalicemos|confirmo)) ',
  `${ownOrderTarget}(?:,? por favor)?$`,
].join(''));
const cancelOrderRequest = new RegExp([
  '^(?:',
  '(?:(?:quiero|deseo|quisiera|necesito|puedes|podrias) cancelar|cancela|cancelar|cancelemos)',
  ` ${ownOrderTarget}`,
  `|(?:ya no (?:requiero|necesito|quiero)(?: mas)?|no quiero(?: mas)?) ${ownOrderTarget}`,
  `|(?:no (?:quiero|deseo)(?: seguir| continuar)|no (?:estoy|me encuentro) interesad[oa] en continuar) con ${ownOrderTarget}`,
  ')(?:,? por favor)?$',
].join(''));

class OrderSummaryTooLongError extends Error {}

interface WhatsAppCart {
  readonly orders: Pick<OrderService, 'addToPending' | 'getPending' | 'confirm' | 'cancel'>;
  readonly articles: Pick<ArticleRepository, 'findById'>;
}

type SelectionRepository = Pick<PostgresWhatsAppCatalogSelectionRepository,
  'save' | 'getCurrent' | 'updateFollowUp' | 'expectOrderClose' | 'clearOrderClosePrompt' |
  'beginOrderClose' | 'getOrderCloseAttempt' | 'saveOrderCloseFailure' | 'markOrderCloseSent' |
  'needsOrderCloseCleanup' | 'finishOrderCloseCleanup'>;

function normalizeText(text: string): string {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim()
    .replace(/\s+/g, ' ');
}

function orderCloseIntent(text: string): OrderCloseIntent | null {
  const input = normalizeText(text).replace(/^¡+|[.!]+$/g, '').trim();
  if (explicitOrderClose.test(input)) return 'explicit';
  if (/^(?:si|adelante|dale|va|de acuerdo)(?:,? por favor)?$/.test(input)) return 'affirmative';
  if (/^(?:si[,\s]+)?(?:estoy segur[oa]|estoy de acuerdo)(?:,? por favor)?$/.test(input)) {
    return 'cancel-affirmative';
  }
  if (briefOrderClose.test(input)) return 'brief';
  return null;
}

function cartQuery(text: string): 'count' | 'detail' | 'clarify' | null {
  const input = normalizeText(text);
  // Leave requests to change the order, and questions about the general catalog, in their own flows.
  if (/\b(?:agregar|anadir|quitar|eliminar|reemplazar|cancelar|confirmar|pagar|agrega|anade|quita|elimina|reemplaza|cancela|confirma|paga)\b/.test(input) ||
    /\b(?:catalogo|mas opciones|disponibles hoy|en stock|fotos?|envio|entrega|rastreo|cuando llega)\b/.test(input)) return null;

  const ownOrder = /\b(?:mi (?:pedido|carrito|orden|(?:lista|listado) (?:actual|de (?:articulos|dispositivos|equipos)))|mis (?:articulos|dispositivos|equipos|productos))\b/.test(input);
  const added = /\b(?:(?:tengo|llevo) (?:\w+ ){0,3}(?:agregad[oa]s?|anadid[oa]s?)|he (?:estado )?(?:agregando|agregado|anadiendo|anadido)|(?:tengo|hay|llevo) en (?:el|mi) (?:pedido|carrito|orden))\b/.test(input);
  const count = /\b(?:cuantos?|cuantas?|que tanto|cantidad|numero de)\b/.test(input);
  const request = /\b(?:muestrame|muestra|ensename|dime|dame|lista|ver|saber|revisar|consultar|que|cuales|(?:resumen|detalle) de)\b/.test(input);
  const ownItemCount = /\bcuant[oa]s?\s+(?:articulos|dispositivos|equipos|productos)\s+(?:tengo|llevo)\b/.test(input);
  if (count && (ownOrder || added || ownItemCount)) return 'count';
  if ((ownOrder || added) && (request || /^[¿¡]?(?:mi|mis|los de mi|las de mi)\b/.test(input))) return 'detail';
  if (request && /\b(?:el|la) (?:listado|lista) actual\b/.test(input)) return 'clarify';
  return null;
}

function selectionNumber(text: string): number | null {
  const choice = text
    .replace(/^(?:quiero|dame|me das|elijo|selecciona|selecciono)\s+/, '')
    .replace(/^(?:el|la)\s+/, '').replace(/^(?:opcion|numero|n[.°º])\s+/, '')
    .replace(/^#\s*/, '').replace(/\s+(?:opcion|articulo)$/, '');
  const digits = /^(\d+)(?:[.°ºª]|(?:er|ro|ra|do|da|to|ta|mo|ma|vo|va))?$/.exec(choice);
  if (digits) return Number(digits[1]);
  const cardinal = choice === 'un' || choice === 'una' ? 1 : numberWords.indexOf(choice);
  if (cardinal >= 0) return cardinal;
  const ordinal = ordinals.indexOf(choice.replace(/[oa]$/, ''));
  if (ordinal > 0) return ordinal;

  const explicitSelection = /^(?:(?:el|la|los)\s+)?(?:opcion|numeros?)\b|^#/.test(text);
  return explicitSelection || multipleChoices.test(choice) ? NaN : null;
}

function catalogRequest(text: string) {
  const input = normalizeText(text)
    .replace(/^[¡¿]+|[.!?]+$/g, '').trim()
    .replace(/^(?:(?:si|va|ok)[,\s]+|no,\s*)/, '')
    .replace(/(?:,\s*|\s+)por favor$/, '');
  const add = /^(?:(?:quiero|puedes|podrias)\s+)?(?:agreg(?:a(?:rlo|r|me|lo)?|ue|ues)|anad(?:e(?:me|lo)?|ir|as)|sum(?:a(?:r|me)?|es)|pon(?:me)?|mete(?:r|me)?|me llevo|me quedo con)\b/.exec(input);
  const specification = /^(?:cuanto (?:cuesta|vale)|que (?:precio|memoria|almacenamiento|ram|bateria|pantalla|procesador|camara) tiene)\s+/.exec(input);
  const detail = /^(?:(?:quiero|puedo|puedes|podrias)\s+)?(?:(?:ver|dame|muestra(?:me)?|consulta(?:r)?|manda(?:me)?|envia(?:me)?)\s+)?(?:(?:el|la|los|las|una)\s+)?(?:detalles?|ficha|fotos?)\b/.exec(input)
    ?? (specification && selectionNumber(input.slice(specification[0].length)) !== null ? specification : null);
  const explicit = add ?? detail;
  const choice = input.slice(explicit?.[0].length ?? 0).trim()
    .replace(/^(?:de|del)(?:\s+|$)/, '');
  const action = add ? 'add' : detail ? 'detail' : null;
  return { action, choice, number: selectionNumber(choice) } as const;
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

  constructor(
    private readonly conversation: Pick<ConversationService,
      'tryKnowledgeReply' | 'generateFallbackReplyWithMedia' | 'deleteThread' | 'hasActiveThread' | 'ensureThread'>,
    private readonly messages: Pick<WhatsAppMessageService, 'sendTextReply' | 'sendImageReply'>,
    private readonly images: Pick<S3ArticleImageStorage, 'download'>,
    private readonly selections?: SelectionRepository,
    private readonly cart?: WhatsAppCart,
    private readonly catalog?: Pick<DailyArticleCatalogService, 'findCurrentById'>,
    private readonly faqs?: Pick<FaqRepository, 'listActive'>,
  ) {}

  get activeThreadCount(): number {
    return this.queues.size;
  }

  async handleMessage(message: WhatsAppMessage): Promise<void> {
    const senderId = message.from_user_id ?? message.from;
    if (!senderId) throw new Error('Incoming WhatsApp message has no sender identifier');
    const threadId = `whatsapp:${senderId}`;
    const previousTurn = this.queues.get(threadId) ?? Promise.resolve();
    const currentTurn = previousTurn
      .catch(() => undefined)
      .then(async () => {
        if (this.cart && this.selections) await this.cleanClosedOrder(threadId, senderId, this.selections);
        const firstTurn = this.faqs !== undefined && !await this.conversation.hasActiveThread(threadId);
        const outcome = await this.processMessage(message, threadId, senderId, firstTurn);
        if (firstTurn && outcome !== 'orderClose') {
          if (outcome !== 'suggestions') {
            const current = await this.selections?.getCurrent(senderId);
            await this.sendSuggestions(message, senderId, current, guardrailReplies.greeting, true);
          }
          await this.conversation.ensureThread(threadId);
        }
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

  private async processMessage(
    message: WhatsAppMessage,
    threadId: string,
    senderId: string,
    firstTurn: boolean,
  ): Promise<'suggestions' | 'orderClose' | undefined> {
    const text = message.text?.body;
    if (this.cart && this.selections) {
      const intent = message.type === 'text' && text ? orderCloseIntent(text) : null;
      if (intent) {
        const close = await this.closeOrder(message, threadId, senderId, intent, this.cart.orders, this.selections);
        if (close) return close === 'sent' ? undefined : 'orderClose';
      }
    }
    await this.selections?.clearOrderClosePrompt(senderId);
    if (message.type !== 'text' || !text?.trim()) {
      await this.messages.sendTextReply(message, unsupportedContentReply);
      return;
    }

    if (this.cart && this.selections &&
      cancelOrderRequest.test(normalizeText(text).replace(/^[¡¿]+|[.!?]+$/g, '').trim())) {
      const order = await this.cart.orders.getPending(senderId);
      await this.messages.sendTextReply(message, order
        ? `${cancelOrderQuestion}\nResponde «Sí» para cancelar o «No» para conservar el pedido.`
        : noOrderToCancelReply);
      if (order) await this.selections.expectOrderClose(senderId, order.id, 'cancel');
      return;
    }

    let current = await this.selections?.getCurrent(senderId);
    const photoAnswer = current?.pendingStep === 'offer_photo' ? photoOfferAnswer(text) : null;
    const knowledgeReply = photoAnswer ? null : await this.conversation.tryKnowledgeReply(threadId, text);
    if (current?.pendingStep === 'offer_photo' && this.selections) {
      const { catalogDate, articleIds, selectedArticleId } = current;
      const consumed = await this.selections.updateFollowUp(senderId, current, {});
      if (photoAnswer) {
        if (!consumed) await this.messages.sendTextReply(message, staleSelectionReply);
        else if (photoAnswer === 'photo' && selectedArticleId) {
          await this.sendCatalogPhoto(message, senderId, { catalogDate, articleIds }, selectedArticleId, this.selections);
        } else await this.messages.sendTextReply(message, continueReply);
        return;
      }
      current = consumed ? { catalogDate, articleIds } : await this.selections.getCurrent(senderId);
    }

    if (knowledgeReply !== null) {
      await this.sendLongReply(message, knowledgeReply);
      return;
    }

    if (this.cart) {
      const query = cartQuery(text);
      if (query === 'clarify') {
        await this.messages.sendTextReply(message, '¿Quieres ver los artículos de tu pedido o los disponibles en el catálogo?');
        return;
      }
      if (query) {
        await this.showCart(message, senderId, query, this.cart);
        return;
      }
    }

    const request = catalogRequest(text);
    if (this.selections) {
      if (await this.handleCatalogSelection(message, senderId, current, request, this.selections)) return;
      if (this.cart && /^no(?:[,\s]+(?:gracias|por ahora|quiero agregar (?:otro|mas|más)))?[.!]?\s*$/i.test(text.trim()) &&
        await this.cart.orders.getPending(senderId)) {
        if (current?.pendingStep === 'choose_add_number') {
          await this.selections.updateFollowUp(senderId, current, {});
        }
        await this.messages.sendTextReply(message, 'Va, tu pedido queda pendiente.');
        return;
      }
    }

    const reply = this.selections
      ? await this.conversation.generateFallbackReplyWithMedia(threadId, text, {
        numberedCatalog: current ? 'current' : 'missing',
        catalogDetailRequested: request.action === 'detail',
      })
      : await this.conversation.generateFallbackReplyWithMedia(threadId, text);
    if (reply.guardrailDecision) {
      const intro = reply.guardrailDecision === 'blocked' || reply.guardrailDecision === 'unavailable'
        ? undefined : reply.text;
      const welcome = firstTurn && reply.guardrailDecision !== 'greeting'
        ? [guardrailReplies.greeting, intro].filter(Boolean).join('\n\n')
        : intro;
      await this.sendSuggestions(message, senderId, current, welcome, firstTurn);
      return 'suggestions';
    }
    if (!reply.imageKey) {
      if (reply.catalogSelection) {
        await this.sendLongReply(message, reply.text);
        await this.selections?.save(senderId, reply.catalogSelection);
      } else if (reply.catalogDetailRequested && current && this.selections) {
        const updated = await this.selections.updateFollowUp(senderId, current, { pendingStep: 'choose_detail_number' });
        await this.messages.sendTextReply(message, updated ? reply.text : staleSelectionReply);
      } else if (reply.catalogSearchMiss && this.selections) {
        const next = current
          ? 'Todavía puedes agregar un artículo o ver su detalle indicando su número en la lista anterior.'
          : newSearchReply;
        await this.messages.sendTextReply(message, `${reply.text}\n\n${next}`);
      } else {
        await this.messages.sendTextReply(message, reply.text);
      }
      return;
    }

    await this.sendPhoto(message, reply.imageKey, reply.text, 'Por ahora no pude mostrarte la foto.');
    return undefined;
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
      if (this.cart) commands.push('«Agregar el 1» (cambia 1 por el número del artículo)');
      if (current.pendingStep === 'choose_action' && this.cart) commands.push('«Detalle»', '«Agregar»');
      if (current.pendingStep === 'choose_detail_number' || current.pendingStep === 'choose_add_number') {
        commands.push(`Un solo número del 1 al ${String(current.articleIds.length)}`);
      }
    }
    if (await this.cart?.orders.getPending(senderId)) {
      commands.push('«Ver mi pedido»', '«Quiero finalizar mi pedido»', '«Cancelar mi pedido»');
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

  private async closeOrder(
    message: WhatsAppMessage,
    threadId: string,
    senderId: string,
    intent: OrderCloseIntent,
    orders: Pick<OrderService, 'confirm' | 'cancel'>,
    selections: SelectionRepository,
  ): Promise<'sent' | 'handled' | false> {
    const { attempt, created } = await selections.beginOrderClose(senderId, message.id, intent);
    if (attempt.ignored) return created ? false : 'handled';
    if (attempt.sent) return 'handled';
    let outcome = attempt;
    if (attempt.reply === null) {
      const failure = attempt.action === 'cancel'
        ? await this.tryCancelOrder(message.id, senderId, attempt.order_id, orders)
        : await this.tryConfirmOrder(message.id, senderId, attempt.order_id, orders);
      if (failure) await selections.saveOrderCloseFailure(senderId, message.id, failure);
      outcome = await selections.getOrderCloseAttempt(senderId, message.id);
    }
    await this.cleanClosedOrder(threadId, senderId, selections);
    if (!outcome.sent && outcome.reply !== null) {
      await this.messages.sendTextReply(message, outcome.reply);
      await selections.markOrderCloseSent(senderId, message.id);
      return 'sent';
    }
    return 'handled';
  }

  private async tryCancelOrder(
    messageId: string,
    senderId: string,
    orderId: string | null,
    orders: Pick<OrderService, 'cancel'>,
  ): Promise<string | null> {
    if (!orderId) return noOrderToCancelReply;
    try {
      await orders.cancel(senderId, orderId, { messageId, reply: cancelledOrderReply });
      return null;
    } catch (error) {
      if (error instanceof OrderNotFoundError || error instanceof OrderStateConflictError) {
        return noOrderToCancelReply;
      }
      throw error;
    }
  }

  private async tryConfirmOrder(
    messageId: string,
    senderId: string,
    orderId: string | null,
    checkout: Pick<OrderService, 'confirm'>,
  ): Promise<string | null> {
    if (!orderId) return noPendingOrderReply;
    try {
      await checkout.confirm(senderId, orderId, {
        messageId,
        summarize: (order, articles) => {
          const summary = `Pedido #${order.id} confirmado\n${this.cartSummary(articles)}\n\n${forwardOrderLine}`;
          if (summary.length > maxTextLength) throw new OrderSummaryTooLongError();
          return summary;
        },
      });
      return null;
    } catch (error) {
      if (error instanceof OrderSummaryTooLongError) return oversizedOrderReply;
      if (error instanceof OrderArticleNotFoundError || error instanceof OrderArticleUnavailableError) {
        return unavailableOrderReply;
      }
      if (error instanceof OrderNotFoundError || error instanceof OrderStateConflictError) {
        return noPendingOrderReply;
      }
      throw error;
    }
  }

  private async cleanClosedOrder(threadId: string, senderId: string, selections: SelectionRepository): Promise<void> {
    if (await selections.needsOrderCloseCleanup(senderId)) {
      await this.conversation.deleteThread(threadId);
      await selections.finishOrderCloseCleanup(senderId);
    }
  }

  private async handleCatalogSelection(
    message: WhatsAppMessage,
    senderId: string,
    current: WhatsAppCatalogSelection | null | undefined,
    { action, choice, number }: ReturnType<typeof catalogRequest>,
    selections: SelectionRepository,
  ): Promise<boolean> {
    if (number === null && action !== 'add' && (action !== 'detail' || !current)) return false;
    if (!current) {
      await this.messages.sendTextReply(message, `No hay una lista vigente. ${newSearchReply}`);
      return true;
    }
    const resolvedAction = action ?? (current.pendingStep === 'choose_add_number' ? 'add'
      : current.pendingStep === 'choose_detail_number' ? 'detail' : null);
    const articleId = number !== null ? current.articleIds[number - 1]
      : !choice && current.pendingStep === 'choose_action' ? current.selectedArticleId : undefined;
    if (articleId === undefined) {
      const updated = !action || await selections.updateFollowUp(senderId, current, {
        pendingStep: action === 'add' ? 'choose_add_number' : 'choose_detail_number',
      });
      await this.messages.sendTextReply(
        message,
        updated ? `Indícame un solo número válido de la lista (del 1 al ${String(current.articleIds.length)}).`
          : staleSelectionReply,
      );
    } else if (!resolvedAction) {
      const updated = await selections.updateFollowUp(senderId, current, {
        pendingStep: 'choose_action', selectedArticleId: articleId,
      });
      await this.messages.sendTextReply(message, updated
        ? `¿Quieres ver el detalle del ${String(number)} o agregarlo?` : staleSelectionReply);
    } else if (resolvedAction === 'detail') {
      await this.showArticleDetail(message, senderId, current, articleId, selections);
    } else if (this.cart) {
      const updated = await selections.updateFollowUp(senderId, current, { pendingStep: 'choose_add_number' });
      if (updated) await this.addArticle(message, senderId, articleId, this.cart);
      else await this.messages.sendTextReply(message, staleSelectionReply);
    } else {
      return false;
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

    const hasPhoto = article.images.length > 0;
    const updated = await selections.updateFollowUp(senderId, current, {});
    if (!updated) {
      await this.messages.sendTextReply(message, staleSelectionReply);
      return;
    }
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

  private async addArticle(
    message: WhatsAppMessage,
    senderId: string,
    articleId: string,
    cart: WhatsAppCart,
  ): Promise<void> {
    try {
      const { order, added } = await cart.orders.addToPending(senderId, articleId);
      const summary = this.cartSummary(await this.currentCartArticles(order, cart.articles));
      const heading = added ? 'Agregué el artículo a tu pedido pendiente.' : 'Ese artículo ya está en tu pedido.';
      await this.sendCartList(message, senderId, order.id,
        `${heading}\n${summary}\nPara agregar otro artículo, dime su número.`);
    } catch (error) {
      if (!(error instanceof OrderArticleUnavailableError || error instanceof OrderArticleNotFoundError)) throw error;
      await this.messages.sendTextReply(message, unavailableArticleReply);
    }
  }

  private async showCart(
    message: WhatsAppMessage,
    senderId: string,
    query: 'count' | 'detail',
    cart: WhatsAppCart,
  ): Promise<void> {
    const order = await cart.orders.getPending(senderId);
    if (!order?.items.length) {
      await this.messages.sendTextReply(message, 'Todavía no tienes artículos agregados. ¿Quieres ver el catálogo?');
      return;
    }

    const articles = await this.currentCartArticles(order, cart.articles);
    if (query === 'detail') {
      await this.sendCartList(message, senderId, order.id,
        `Estos son los artículos de tu pedido pendiente:\n${this.cartSummary(articles)}`);
      return;
    }

    const quantity = articles.length;
    const unavailable = articles.filter((article) => article?.status !== 'available').length;
    const items = quantity === 1 ? '1 artículo agregado' : `${String(quantity)} artículos agregados`;
    const availability = unavailable === 0 ? '.' : unavailable === 1
      ? '; 1 ya no está disponible.'
      : `; ${String(unavailable)} ya no están disponibles.`;
    await this.messages.sendTextReply(message, `Tienes ${items}${availability}`);
  }

  private async sendCartList(message: WhatsAppMessage, senderId: string, orderId: string, text: string): Promise<void> {
    await this.sendLongReply(message, `${text}\n${closeOrderQuestion}`);
    await this.selections?.expectOrderClose(senderId, orderId);
  }

  private currentCartArticles(order: Order, articles: WhatsAppCart['articles']): Promise<(Article | null)[]> {
    return Promise.all(order.items.map(({ articleId }) => articles.findById(articleId)));
  }

  private cartSummary(current: readonly (OrderSummaryArticle | null)[]): string {
    let totalCents = 0;
    const lines = current.map((article) => {
      if (!article) return '• Artículo no disponible';
      if (article.status !== 'available') {
        return `• ${formatArticleHeading({ ...article, priceMxn: undefined })} — no disponible`;
      }
      totalCents += Math.round(Number(article.priceMxn) * 100);
      return `• ${formatArticleHeading(article)}`;
    });
    return [...lines, `Total: ${articleCurrency.format(totalCents / 100)} MXN`].join('\n');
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
