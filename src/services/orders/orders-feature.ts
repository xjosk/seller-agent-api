import type { Article } from '../../models/article.model.js';
import type { Order } from '../../models/order.model.js';
import type { ArticleRepository } from '../articles/article-repository.js';
import { articleCurrency, formatArticleHeading } from '../articles/article-heading.js';
import { catalogChoice, normalizeCatalogChoice, normalizeText, reopenCatalogReply } from '../articles/catalog/catalog-choice.js';
import {
  OrderArticleNotFoundError, OrderArticleUnavailableError, OrderNotFoundError, OrderStateConflictError,
  type OrderSummaryArticle,
} from './order-repository.js';
import type { OrderService } from './order.service.js';

const closeOrderQuestion = '¿Quieres finalizar tu pedido?';
const cancelOrderQuestion = '¿Estás seguro que deseas borrar tu pedido? Esto hará que olvide nuestra conversación.';
const cancelledOrderReply = 'Tu pedido fue cancelado.';
const noOrderToCancelReply = 'No tienes un pedido pendiente para cancelar.';
const noPendingOrderReply = 'No tienes un pedido pendiente con artículos para finalizar.';
const unavailableOrderReply = 'Un artículo de tu pedido ya no está disponible. Tu pedido sigue pendiente para que puedas ajustarlo.';
const oversizedOrderReply = 'El resumen completo no cabe en un solo mensaje. Tu pedido sigue pendiente.';
const forwardOrderLine = 'Reenvia este mensaje al vendedor para la compra';
const staleSelectionReply = 'La lista cambió o ya no está vigente. Consulta las opciones antes de elegir.';
const noCurrentListReply = 'No hay una lista vigente. Pídeme una nueva búsqueda para ver opciones.';
const unavailableArticleReply = 'Ese artículo ya no está disponible. Puedes elegir otro número.';
const addRequest = /^(?:(?:quiero|puedes|podrias)\s+)?(?:agreg(?:a(?:rlo|r|me|lo)?|ue|ues)|anad(?:e(?:me|lo)?|ir|as)|sum(?:a(?:r|me)?|es)|pon(?:me)?|mete(?:r|me)?|me llevo|me quedo con)\b/;
const reserveRequest = /^(?:quiero\s+)?reserv(?:a|ar)\b/;

function orderCatalogChoice(text: string) {
  const input = normalizeCatalogChoice(text);
  const add = addRequest.exec(input);
  const reserve = reserveRequest.exec(input);
  return { add, reserve, ...catalogChoice(input.slice((add ?? reserve)?.[0].length ?? 0)) };
}

export function isNumberedOrderRequest(text: string): boolean {
  const { number, add, reserve } = orderCatalogChoice(text);
  return number !== null && !!(add ?? reserve);
}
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

export type OrderCloseAction = 'confirm' | 'cancel';
export type OrderCloseIntent = 'explicit' | 'brief' | 'affirmative' | 'cancel-affirmative';

export interface OrderCloseAttempt {
  readonly orderId: string | null;
  readonly action: OrderCloseAction;
  readonly ignored: boolean;
  readonly reply: string | null;
  readonly sent: boolean;
}

export interface OrderCloseRepository {
  findOrderCloseAttempt(customerId: string, eventId: string): Promise<OrderCloseAttempt | undefined>;
  expectOrderClose(customerId: string, orderId: string, action?: OrderCloseAction): Promise<void>;
  clearOrderClosePrompt(customerId: string): Promise<void>;
  beginOrderClose(customerId: string, eventId: string, intent: OrderCloseIntent): Promise<{
    attempt: OrderCloseAttempt;
    created: boolean;
  }>;
  getOrderCloseAttempt(customerId: string, eventId: string): Promise<OrderCloseAttempt>;
  saveOrderCloseFailure(customerId: string, eventId: string, reply: string): Promise<void>;
  markOrderCloseSent(customerId: string, eventId: string): Promise<void>;
  needsOrderCloseCleanup(customerId: string): Promise<boolean>;
  finishOrderCloseCleanup(customerId: string): Promise<void>;
}

type OrderCatalogFollowUp = {
  readonly pendingStep?: 'choose_action' | 'choose_add_number';
  readonly selectedArticleId?: string;
};

export interface OrderCatalogSelection {
  readonly articleIds: readonly string[];
  readonly numberedArticleIds?: readonly string[];
  readonly pendingStep?: OrderCatalogFollowUp['pendingStep'] | 'choose_detail_number' | 'offer_photo';
  readonly selectedArticleId?: string;
}

export interface OrderCatalog {
  readonly current: OrderCatalogSelection | null;
  readonly updateFollowUp: (next: OrderCatalogFollowUp) => Promise<boolean>;
}

export interface OrderTurn {
  readonly customerId: string;
  readonly conversationId: string;
  readonly eventId: string;
  readonly maxReplyLength: number;
  readonly sendReply: (text: string) => Promise<void>;
  readonly sendLongReply: (text: string) => Promise<void>;
  readonly clearHistory: (conversationId: string) => Promise<void>;
}

class OrderSummaryTooLongError extends Error {}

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

function cartSummary(current: readonly (OrderSummaryArticle | null)[]): string {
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

export class OrdersFeature {
  readonly catalogListFollowUp =
    '¿Quieres consultar más artículos, agregar uno o ver su detalle? Para agregarlo o ver su detalle, dime su número.';
  readonly catalogSearchMiss = 'Todavía puedes agregar un artículo o ver su detalle indicando su número en la lista anterior.';

  constructor(
    private readonly orders: Pick<OrderService, 'addToPending' | 'getPending' | 'confirm' | 'cancel'>,
    private readonly articles: Pick<ArticleRepository, 'findById'>,
    private readonly closeRepository: OrderCloseRepository,
  ) {}

  async cleanClosedOrder(turn: OrderTurn): Promise<void> {
    if (await this.closeRepository.needsOrderCloseCleanup(turn.customerId)) {
      await turn.clearHistory(turn.conversationId);
      await this.closeRepository.finishOrderCloseCleanup(turn.customerId);
    }
  }

  async handleClose(turn: OrderTurn, text: string | undefined): Promise<'closed' | 'handled' | undefined> {
    const repository = this.closeRepository;
    const intent = text ? orderCloseIntent(text) : null;
    if (intent && await this.closeOrder(turn, intent, repository)) return 'closed';

    await repository.clearOrderClosePrompt(turn.customerId);
    if (!text || !cancelOrderRequest.test(normalizeText(text).replace(/^[¡¿]+|[.!?]+$/g, '').trim())) return;

    const order = await this.orders.getPending(turn.customerId);
    await turn.sendReply(order
      ? `${cancelOrderQuestion}\nResponde «Sí» para cancelar o «No» para conservar el pedido.`
      : noOrderToCancelReply);
    if (order) await repository.expectOrderClose(turn.customerId, order.id, 'cancel');
    return 'handled';
  }

  async resumeClose(turn: OrderTurn): Promise<boolean> {
    const attempt = await this.closeRepository.findOrderCloseAttempt(turn.customerId, turn.eventId);
    return attempt ? this.completeClose(turn, attempt, this.closeRepository) : false;
  }

  async handleCartQuery(turn: OrderTurn, text: string): Promise<boolean> {
    const query = cartQuery(text);
    if (!query) return false;
    if (query === 'clarify') {
      await turn.sendReply('¿Quieres ver los artículos de tu pedido o los disponibles en el catálogo?');
    } else {
      await this.showCart(turn, query);
    }
    return true;
  }

  async handleSelection(turn: OrderTurn, text: string, catalog: OrderCatalog): Promise<boolean> {
    const { add, reserve, choice, number } = orderCatalogChoice(text);
    const { current, updateFollowUp } = catalog;
    if (reserve) {
      if (number === null) return false;
      await turn.sendReply(current
        ? 'Para apartar un artículo, agrégalo al pedido por su número y luego confirma el pedido.'
        : reopenCatalogReply);
      return true;
    }
    if (!add && (number === null || current?.pendingStep === 'choose_detail_number')) return false;
    if (!current) {
      await turn.sendReply(number === null ? noCurrentListReply : `No hay una lista vigente. ${reopenCatalogReply}`);
      return true;
    }

    const numbers = current.numberedArticleIds ?? current.articleIds;
    const articleId = number !== null ? numbers[number - 1]
      : !choice && current.pendingStep === 'choose_action' ? current.selectedArticleId : undefined;
    if (!articleId) {
      const updated = !add || await updateFollowUp({ pendingStep: 'choose_add_number' });
      await turn.sendReply(updated
        ? `Indícame un solo número válido de la lista (del 1 al ${String(numbers.length)}).`
        : staleSelectionReply);
    } else if (!add && current.pendingStep !== 'choose_add_number') {
      const updated = await updateFollowUp({ pendingStep: 'choose_action', selectedArticleId: articleId });
      await turn.sendReply(updated ? `¿Quieres ver el detalle del ${String(number)} o agregarlo?` : staleSelectionReply);
    } else if (await updateFollowUp({ pendingStep: 'choose_add_number' })) {
      await this.addArticle(turn, articleId);
    } else {
      await turn.sendReply(staleSelectionReply);
    }
    return true;
  }

  async handleDecline(turn: OrderTurn, text: string, catalog: OrderCatalog): Promise<boolean> {
    if (!/^no(?:[,\s]+(?:gracias|por ahora|quiero agregar (?:otro|mas|más)))?[.!]?\s*$/i.test(text.trim()) ||
      !await this.orders.getPending(turn.customerId)) return false;

    if (catalog.current?.pendingStep === 'choose_add_number') await catalog.updateFollowUp({});
    await turn.sendReply('Va, tu pedido queda pendiente.');
    return true;
  }

  catalogSuggestions(current: OrderCatalogSelection): string[] {
    return [
      '«Agregar el 1» (cambia 1 por el número del artículo)',
      ...(current.pendingStep === 'choose_action' ? ['«Detalle»', '«Agregar»'] : []),
      ...(current.pendingStep === 'choose_add_number'
        ? [`Un solo número del 1 al ${String((current.numberedArticleIds ?? current.articleIds).length)}`] : []),
    ];
  }

  async cartSuggestions(customerId: string): Promise<string[]> {
    return await this.orders.getPending(customerId)
      ? ['«Ver mi pedido»', '«Quiero finalizar mi pedido»', '«Cancelar mi pedido»']
      : [];
  }

  private async closeOrder(turn: OrderTurn, intent: OrderCloseIntent, repository: OrderCloseRepository): Promise<boolean> {
    const { customerId, eventId } = turn;
    const { attempt, created } = await repository.beginOrderClose(customerId, eventId, intent);
    if (attempt.ignored) return !created;
    return this.completeClose(turn, attempt, repository);
  }

  private async completeClose(turn: OrderTurn, attempt: OrderCloseAttempt, repository: OrderCloseRepository): Promise<boolean> {
    const { customerId, eventId } = turn;
    if (attempt.ignored) return true;
    if (attempt.sent) return true;

    let outcome = attempt;
    if (attempt.reply === null) {
      const failure = attempt.action === 'cancel'
        ? await this.tryCancelOrder(turn, attempt.orderId)
        : await this.tryConfirmOrder(turn, attempt.orderId);
      if (failure) await repository.saveOrderCloseFailure(customerId, eventId, failure);
      outcome = await repository.getOrderCloseAttempt(customerId, eventId);
    }
    await this.cleanClosedOrder(turn);
    if (!outcome.sent && outcome.reply !== null) {
      await turn.sendReply(outcome.reply);
      await repository.markOrderCloseSent(customerId, eventId);
    }
    return true;
  }

  private async tryCancelOrder({ customerId, eventId }: OrderTurn, orderId: string | null): Promise<string | null> {
    if (!orderId) return noOrderToCancelReply;
    try {
      await this.orders.cancel(customerId, orderId, { eventId, reply: cancelledOrderReply });
      return null;
    } catch (error) {
      if (error instanceof OrderNotFoundError || error instanceof OrderStateConflictError) return noOrderToCancelReply;
      throw error;
    }
  }

  private async tryConfirmOrder(turn: OrderTurn, orderId: string | null): Promise<string | null> {
    if (!orderId) return noPendingOrderReply;
    try {
      await this.orders.confirm(turn.customerId, orderId, {
        eventId: turn.eventId,
        summarize: (order, articles) => {
          const summary = `Pedido #${order.id} confirmado\n${cartSummary(articles)}\n\n${forwardOrderLine}`;
          if (summary.length > turn.maxReplyLength) throw new OrderSummaryTooLongError();
          return summary;
        },
      });
      return null;
    } catch (error) {
      if (error instanceof OrderSummaryTooLongError) return oversizedOrderReply;
      if (error instanceof OrderArticleNotFoundError || error instanceof OrderArticleUnavailableError) {
        return unavailableOrderReply;
      }
      if (error instanceof OrderNotFoundError || error instanceof OrderStateConflictError) return noPendingOrderReply;
      throw error;
    }
  }

  private async addArticle(turn: OrderTurn, articleId: string): Promise<void> {
    try {
      const { order, added } = await this.orders.addToPending(turn.customerId, articleId);
      const summary = cartSummary(await this.currentCartArticles(order));
      const heading = added ? 'Agregué el artículo a tu pedido pendiente.' : 'Ese artículo ya está en tu pedido.';
      await this.sendCartList(turn, order.id, `${heading}\n${summary}\nPara agregar otro artículo, dime su número.`);
    } catch (error) {
      if (!(error instanceof OrderArticleUnavailableError || error instanceof OrderArticleNotFoundError)) throw error;
      await turn.sendReply(unavailableArticleReply);
    }
  }

  private async showCart(turn: OrderTurn, query: 'count' | 'detail'): Promise<void> {
    const order = await this.orders.getPending(turn.customerId);
    if (!order?.items.length) {
      await turn.sendReply('Todavía no tienes artículos agregados. ¿Quieres ver el catálogo?');
      return;
    }

    const articles = await this.currentCartArticles(order);
    if (query === 'detail') {
      await this.sendCartList(turn, order.id, `Estos son los artículos de tu pedido pendiente:\n${cartSummary(articles)}`);
      return;
    }

    const quantity = articles.length;
    const unavailable = articles.filter((article) => article?.status !== 'available').length;
    const items = quantity === 1 ? '1 artículo agregado' : `${String(quantity)} artículos agregados`;
    const availability = unavailable === 0 ? '.' : unavailable === 1
      ? '; 1 ya no está disponible.'
      : `; ${String(unavailable)} ya no están disponibles.`;
    await turn.sendReply(`Tienes ${items}${availability}`);
  }

  private async sendCartList(turn: OrderTurn, orderId: string, text: string): Promise<void> {
    await turn.sendLongReply(`${text}\n${closeOrderQuestion}`);
    await this.closeRepository.expectOrderClose(turn.customerId, orderId);
  }

  private currentCartArticles(order: Order): Promise<(Article | null)[]> {
    return Promise.all(order.items.map(({ articleId }) => this.articles.findById(articleId)));
  }
}
