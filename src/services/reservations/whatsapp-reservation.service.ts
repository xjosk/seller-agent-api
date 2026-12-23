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
      'advance' | 'cleanup' | 'resolve' | 'checkOrder'>,
  ) {}

  async handleTurn(turn: ReservationTurn): Promise<{ text: string } | null> {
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
      const outcome = await this.repository.checkOrder(folio, turn.senderId);
      return outcome ? this.reply(outcome)
        : { text: 'No encontré una solicitud con ese folio.' };
    }
    const decision = decisionFor(turn.text);
    const numbers = reservationNumbers(turn.text);
    let outcome = await this.repository.advance(
      turn.senderId, turn.messageId, decision, numbers === null ? null : undefined,
      decision === 'confirm' ? turn.profile : undefined,
    );
    if (outcome?.kind === 'resolve_selection' && numbers !== null) {
      const selection = await resolveSelection(turn, numbers);
      outcome = await this.repository.advance(turn.senderId, turn.messageId, decision, selection);
    }
    if (!outcome) return null;
    if ('cleanup' in outcome && outcome.cleanup) await this.repository.cleanup(turn.senderId, turn.deleteThread);
    return this.reply(outcome);
  }

  private reply(outcome: ReservationOutcome): { text: string } {
    switch (outcome.kind) {
      case 'confirmed': {
        const { folio, status } = outcome.order;
        const descriptions: Record<string, string> = {
          pending: 'Pendiente de aprobación. Espera el aviso del administrador y no transfieras dinero todavía.',
          awaiting_payment: `Esperando comprobante. Envíalo como foto y escribe «Folio ${folio}» en el pie de foto.`,
          payment_review: 'Pago en revisión. No hagas otra transferencia.',
          confirmed: 'Venta confirmada.',
          expired: `Vencida. No transfieras. Si ya transferiste, envía el comprobante como foto con «Folio ${folio}» en el pie de foto para conciliación.`,
          cancelled: 'Cancelada. No transfieras dinero.',
        };
        return { text: `Folio ${folio}: ${descriptions[status] ?? 'No transfieras dinero.'}` };
      }
      case 'pending':
        return { text: `Dispositivos seleccionados: ${outcome.names.join(', ')}.\n`
          + 'Responde «Sí» o «Confirmar» para solicitar la aprobación del apartado, '
          + 'o «No» o «Cancelar» para descartarlo. No transfieras dinero todavía.' };
      case 'cancelled':
        return { text: 'Cancelé tu solicitud de reserva. Puedes volver a abrir el catálogo para iniciar otra.' };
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
