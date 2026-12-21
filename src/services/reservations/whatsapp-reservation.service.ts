import { normalizeText, reopenCatalogReply, reservationNumbers } from '../articles/catalog/catalog-choice.js';
import type { WhatsAppCatalogSelection } from '../whatsapp/postgres-whatsapp-catalog-selection-repository.js';
import type {
  PostgresWhatsAppReservationRepository, ReservationDecision, ReservationOutcome, ReservationSelection, ReservationSenderProfile,
  PaymentNotice,
} from './postgres-whatsapp-reservation-repository.js';

interface ReservationTurn {
  readonly senderId: string;
  readonly profile: ReservationSenderProfile;
  readonly messageId: string;
  readonly text: string;
  readonly currentCatalog: () => Promise<WhatsAppCatalogSelection | null>;
  readonly deleteThread: () => Promise<void>;
}

interface ReservationReply {
  readonly text: string;
  readonly deliverPayment?: (send: (text: string) => Promise<void>) => Promise<boolean>;
}

export function paymentNoticeParameters(notice: PaymentNotice): readonly [string, string, string, string] {
  return [notice.folio, notice.article_names.join(', '), notice.amount_mxn,
    new Intl.DateTimeFormat('es-MX', {
      dateStyle: 'short', timeStyle: 'medium', timeZone: 'America/Mexico_City',
    }).format(notice.expires_at)];
}

function decisionFor(text: string): ReservationDecision {
  const answer = normalizeText(text).replace(/^[¡¿]+|[.!?]+$/g, '').trim();
  if (answer === 'si' || answer === 'confirmar') return 'confirm';
  if (answer === 'no' || answer === 'cancelar') return 'cancel';
  return null;
}

async function resolveSelection(turn: ReservationTurn, numbers: readonly number[]): Promise<ReservationSelection> {
  const catalog = await turn.currentCatalog();
  if (!catalog) return 'reopen';
  const numbering = catalog.numberedArticleIds ?? [];
  const ids = numbers.map((number) => numbering[number - 1]);
  return ids.length > 0 && ids.every((id) => id !== undefined) ? ids : 'unassigned';
}

export class WhatsAppReservationService {
  constructor(
    private readonly repository: Pick<PostgresWhatsAppReservationRepository,
      'advance' | 'cleanup' | 'resolve' | 'dispatchPaymentNotice' | 'checkWaitlistedOrder'>,
    private readonly bankInstructions?: string,
  ) {}

  async handleTurn(turn: ReservationTurn): Promise<ReservationReply | null> {
    const command = normalizeText(turn.text).trim().match(/^(cancelar|confirmar) folio ([1-9]\d{0,18})$/);
    const folio = command?.[2];
    if (folio && BigInt(folio) <= 9223372036854775807n) {
      const action = command[1];
      if (action === 'cancelar') {
        const result = await this.repository.resolve(folio, 'cancelled', turn.senderId, turn.messageId, turn.senderId);
        return { text: result === 'changed' || result === 'unchanged'
          ? `Cancelé la solicitud ${folio}. No transfieras dinero para ese folio.`
          : 'No encontré una solicitud cancelable con ese folio.' };
      }
      const outcome = await this.repository.checkWaitlistedOrder(folio, turn, !!this.bankInstructions);
      return outcome ? this.reply(outcome, turn) : { text: 'No encontré una solicitud con ese folio.' };
    }
    const decision = decisionFor(turn.text);
    const numbers = reservationNumbers(turn.text);
    let outcome = await this.repository.advance(
      turn.senderId, turn.messageId, decision, numbers === null ? null : undefined,
      decision === 'confirm' ? turn.profile : undefined,
      !!this.bankInstructions,
    );
    if (outcome?.kind === 'resolve_selection' && numbers !== null) {
      const selection = await resolveSelection(turn, numbers);
      outcome = await this.repository.advance(turn.senderId, turn.messageId, decision, selection);
    }
    if (!outcome) return null;
    if ('cleanup' in outcome && outcome.cleanup) await this.repository.cleanup(turn.senderId, turn.deleteThread);
    return this.reply(outcome, turn);
  }

  private reply(outcome: ReservationOutcome, turn: ReservationTurn): ReservationReply {
    switch (outcome.kind) {
      case 'confirmed': {
        if (outcome.code === 'INSUFFICIENT_STOCK') {
          const retry = this.bankInstructions
            ? ` Para volver a solicitar un plazo para pagar, responde «Confirmar folio ${outcome.order.folio}».`
            : '';
          return { text: `Tu solicitud ${outcome.order.folio} está en lista de espera. No transfieras dinero.${retry}` };
        }
        if (outcome.order.status === 'expired') {
          return { text: `El apartado ${outcome.order.folio} venció. Solicita un nuevo apartado antes de transferir. Si ya transferiste, contacta al vendedor.` };
        }
        const bankInstructions = this.bankInstructions;
        if (outcome.order.status !== 'awaiting_payment' || !bankInstructions) {
          return { text: `La solicitud ${outcome.order.folio} no autoriza una transferencia. No transfieras dinero.` };
        }
        return {
          text: `Consulta el aviso del apartado ${outcome.order.folio}. Si no recibiste una autorización vigente, no transfieras dinero.`,
          deliverPayment: (send) => this.repository.dispatchPaymentNotice(
            outcome.order.folio, 'turn', async (notice) => {
              const [folio, articles, amount, deadline] = paymentNoticeParameters(notice);
              await send(`Apartado ${folio}: ${articles}.\nTotal: $${amount} MXN.\n`
                + `Paga antes de ${deadline} (hora de Ciudad de México).\n`
                + `${bankInstructions}\nEnvía el comprobante en este chat junto con tu folio antes del vencimiento.`);
            }, turn,
          ),
        };
      }
      case 'pending':
        return { text: `Dispositivos seleccionados: ${outcome.names.join(', ')}.\n`
          + 'Responde «Sí» o «Confirmar» para solicitar un apartado con plazo para pagar, '
          + 'o «No» o «Cancelar» para descartarlo. No transfieras hasta recibir una autorización con folio e importe.' };
      case 'cancelled':
        return { text: 'Cancelé tu solicitud de reserva. Puedes volver a abrir el catálogo para iniciar otra.' };
      case 'payments_disabled':
        return { text: 'Por ahora no podemos habilitar un plazo para pagar desde este chat. No transfieras dinero.' };
      case 'unavailable':
        return { text: 'Uno o más artículos ya no están disponibles. Vuelve a abrir el catálogo e inicia una nueva solicitud de reserva.' };
      case 'reopen':
        return { text: reopenCatalogReply };
      case 'unassigned':
        return { text: 'Uno o más números no son válidos. Corrige la lista usando los números asignados en el catálogo.' };
      case 'resolve_selection':
        throw new Error('Missing resolved reservation selection');
    }
  }
}
