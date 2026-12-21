import { normalizeText, reopenCatalogReply, reservationNumbers } from '../articles/catalog/catalog-choice.js';
import type { WhatsAppCatalogSelection } from '../whatsapp/postgres-whatsapp-catalog-selection-repository.js';
import type {
  PostgresWhatsAppReservationRepository, ReservationDecision, ReservationSelection, ReservationSenderProfile,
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
  readonly confirmed?: true;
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
  constructor(private readonly repository: Pick<PostgresWhatsAppReservationRepository, 'advance' | 'cleanup'>) {}

  async handleTurn(turn: ReservationTurn): Promise<ReservationReply | null> {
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

    switch (outcome.kind) {
      case 'confirmed':
        return {
          confirmed: true,
          text: `Recibimos tu solicitud de reserva con folio ${outcome.order.folio} para ${outcome.order.article_names.join(', ')}. Está pendiente de confirmación por un administrador.`,
        };
      case 'pending':
        return { text: `Quieres reservar: ${outcome.names.join(', ')}.\nResponde «Sí» o «Confirmar» para solicitar la reserva, o «No» o «Cancelar» para descartarla.` };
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
