import type { WhatsAppMessage } from '../models/whatsapp-webhook.model.js';
import type { Article } from '../models/article.model.js';
import type { Order } from '../models/order.model.js';
import type { ArticleRepository } from './article-repository.js';
import type { ConversationService } from './conversation.service.js';
import { OrderArticleNotFoundError, OrderArticleUnavailableError } from './order-repository.js';
import type { OrderService } from './order.service.js';
import type {
  PostgresWhatsAppCatalogSelectionRepository,
  WhatsAppCatalogSelection,
} from './postgres-whatsapp-catalog-selection-repository.js';
import type { S3ArticleImageStorage } from './s3-article-image-storage.js';
import type { WhatsAppMessageService } from './whatsapp-message.service.js';

const unsupportedContentReply = 'Por ahora solo puedo responder mensajes de texto.';
const newSearchReply = 'Pídeme una nueva búsqueda para ver opciones.';
const currency = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' });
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

interface WhatsAppCart {
  readonly orders: Pick<OrderService, 'addToPending' | 'getPending'>;
  readonly articles: Pick<ArticleRepository, 'findById'>;
}

function normalizeText(text: string): string {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim()
    .replace(/\s+/g, ' ');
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
    .replace(/^(?:si|va|ok)[,\s]+/, '')
    .replace(/(?:,\s*|\s+)por favor$/, '');
  const add = /^(?:(?:quiero|puedes|podrias)\s+)?(?:agreg(?:a(?:rlo|r|me|lo)?|ue|ues)|anad(?:e(?:me|lo)?|ir|as)|sum(?:a(?:r|me)?|es)|pon(?:me)?|mete(?:r|me)?|me llevo|me quedo con)\b/.exec(input);
  const detail = /^(?:(?:quiero|puedo|puedes|podrias)\s+)?(?:(?:ver|dame|muestra(?:me)?|consulta(?:r)?|manda(?:me)?|envia(?:me)?)\s+)?(?:(?:el|la|los|las|una)\s+)?(?:detalles?|ficha|fotos?)\b/.exec(input);
  const explicit = add ?? detail;
  const choice = input.slice(explicit?.[0].length ?? 0).trim()
    .replace(/^(?:de|del)(?:\s+|$)/, '');
  const action = add ? 'add' : detail ? 'detail' : null;
  return { action, choice, number: selectionNumber(choice) } as const;
}

export class WhatsAppConversationService {
  private readonly queues = new Map<string, Promise<void>>();

  constructor(
    private readonly conversation: Pick<ConversationService, 'generateReplyWithMedia'>,
    private readonly messages: Pick<WhatsAppMessageService, 'sendTextReply' | 'sendImageReply'>,
    private readonly images: Pick<S3ArticleImageStorage, 'download'>,
    private readonly selections?: Pick<PostgresWhatsAppCatalogSelectionRepository, 'save' | 'getCurrent'>,
    private readonly cart?: WhatsAppCart,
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
      .then(() => this.processMessage(message, threadId, senderId));
    this.queues.set(threadId, currentTurn);

    try {
      await currentTurn;
    } finally {
      if (this.queues.get(threadId) === currentTurn) {
        this.queues.delete(threadId);
      }
    }
  }

  private async processMessage(message: WhatsAppMessage, threadId: string, senderId: string): Promise<void> {
    const text = message.text?.body;
    if (message.type !== 'text' || !text?.trim()) {
      await this.messages.sendTextReply(message, unsupportedContentReply);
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

    const current = await this.selections?.getCurrent(senderId);
    const request = catalogRequest(text);
    if (this.selections) {
      if (await this.handleCatalogSelection(message, senderId, current, request, this.selections)) return;
      if (this.cart && /^no(?:[,\s]+(?:gracias|por ahora|quiero agregar (?:otro|mas|más)))?[.!]?\s*$/i.test(text.trim()) &&
        await this.cart.orders.getPending(senderId)) {
        if (current?.pendingStep === 'choose_add_number') {
          await this.selections.save(senderId, { catalogDate: current.catalogDate, articleIds: current.articleIds });
        }
        await this.messages.sendTextReply(message, 'Va, tu pedido queda pendiente.');
        return;
      }
    }

    const reply = this.selections
      ? await this.conversation.generateReplyWithMedia(threadId, text, {
        numberedCatalog: current ? 'current' : 'missing',
        catalogDetailRequested: request.action === 'detail',
      })
      : await this.conversation.generateReplyWithMedia(threadId, text);
    if (!reply.imageKey) {
      if (reply.catalogSelection) {
        await this.sendLongReply(message, reply.text);
        await this.selections?.save(senderId, reply.catalogSelection);
      } else if (reply.catalogDetailRequested && current && this.selections) {
        await this.selections.save(senderId, {
          catalogDate: current.catalogDate, articleIds: current.articleIds, pendingStep: 'choose_detail_number',
        });
        await this.messages.sendTextReply(message, reply.text);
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

    try {
      const image = await this.images.download(reply.imageKey);
      await this.messages.sendImageReply(message, image, reply.text);
    } catch {
      await this.messages.sendTextReply(message, 'Por ahora no pude mostrarte la foto.');
    }
  }

  private async handleCatalogSelection(
    message: WhatsAppMessage,
    senderId: string,
    current: WhatsAppCatalogSelection | null | undefined,
    { action, choice, number }: ReturnType<typeof catalogRequest>,
    selections: Pick<PostgresWhatsAppCatalogSelectionRepository, 'save'>,
  ): Promise<boolean> {
    if (number === null && action !== 'add' && (action !== 'detail' || !current)) return false;
    if (!current) {
      await this.messages.sendTextReply(message, `No hay una lista vigente. ${newSearchReply}`);
      return true;
    }
    const list = { catalogDate: current.catalogDate, articleIds: current.articleIds };
    const resolvedAction = action ?? (current.pendingStep === 'choose_add_number' ? 'add'
      : current.pendingStep === 'choose_detail_number' ? 'detail' : null);
    const articleId = number !== null ? list.articleIds[number - 1]
      : !choice && current.pendingStep === 'choose_action' ? current.selectedArticleId : undefined;
    if (articleId === undefined) {
      if (action) {
        await selections.save(senderId, {
          ...list, pendingStep: action === 'add' ? 'choose_add_number' : 'choose_detail_number',
        });
      }
      await this.messages.sendTextReply(
        message,
        `Indícame un solo número válido de la lista (del 1 al ${String(current.articleIds.length)}).`,
      );
    } else if (!resolvedAction) {
      await selections.save(senderId, { ...list, pendingStep: 'choose_action', selectedArticleId: articleId });
      await this.messages.sendTextReply(message, `¿Quieres ver el detalle del ${String(number)} o agregarlo?`);
    } else if (resolvedAction === 'detail') {
      await selections.save(senderId, list);
      await this.messages.sendTextReply(message, 'Por ahora no pude mostrarte el detalle.');
    } else if (this.cart) {
      await this.addArticle(message, senderId, articleId, this.cart, selections, list);
    } else {
      return false;
    }
    return true;
  }

  private async addArticle(
    message: WhatsAppMessage,
    senderId: string,
    articleId: string,
    cart: WhatsAppCart,
    selections: Pick<PostgresWhatsAppCatalogSelectionRepository, 'save'>,
    list: WhatsAppCatalogSelection,
  ): Promise<void> {
    await selections.save(senderId, { ...list, pendingStep: 'choose_add_number' });
    try {
      const { order, added } = await cart.orders.addToPending(senderId, articleId);
      const summary = this.cartSummary(await this.currentCartArticles(order, cart.articles));
      const heading = added ? 'Agregué el artículo a tu pedido pendiente.' : 'Ese artículo ya está en tu pedido.';
      await this.sendLongReply(message, `${heading}\n${summary}\n¿Quieres agregar otro artículo? Dime su número.`);
    } catch (error) {
      if (!(error instanceof OrderArticleUnavailableError || error instanceof OrderArticleNotFoundError)) throw error;
      await this.messages.sendTextReply(message, 'Ese artículo ya no está disponible. Puedes elegir otro número.');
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
      await this.sendLongReply(message, `Estos son los artículos de tu pedido pendiente:\n${this.cartSummary(articles)}`);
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

  private currentCartArticles(order: Order, articles: WhatsAppCart['articles']): Promise<(Article | null)[]> {
    return Promise.all(order.items.map(({ articleId }) => articles.findById(articleId)));
  }

  private cartSummary(current: readonly (Article | null)[]): string {
    let totalCents = 0;
    const lines = current.map((article) => {
      if (!article) return '• Artículo no disponible';
      const name = [article.brand, article.model, article.variant].filter(Boolean)
        .join(' ').replace(/\s+/g, ' ').trim();
      if (article.status !== 'available') return `• ${name} — no disponible`;
      const price = Number(article.priceMxn);
      totalCents += Math.round(price * 100);
      return `• ${name} — ${currency.format(price)} MXN`;
    });
    return [...lines, `Total: ${currency.format(totalCents / 100)} MXN`].join('\n');
  }

  private async sendLongReply(message: WhatsAppMessage, text: string): Promise<void> {
    const maxLength = 3500;
    let chunk = '';
    for (const line of text.split('\n')) {
      if (chunk && chunk.length + line.length + 1 > maxLength) {
        await this.messages.sendTextReply(message, chunk);
        chunk = '';
      }
      chunk = chunk ? `${chunk}\n${line}` : line;
    }
    if (chunk) await this.messages.sendTextReply(message, chunk);
  }
}
