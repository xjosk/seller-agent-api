import type {
  ReservationListQuery, ReservationStatus, ReservationTargetStatus,
} from '../../models/reservation-admin.model.js';
import type { ReservationAdminRepository, ReservationTransition } from './reservation-admin-repository.js';

export interface ReservationAuditEvent {
  readonly actor: string;
  readonly action: 'change_status';
  readonly folio: string;
  readonly timestamp: string;
  readonly requestedStatus: ReservationTargetStatus;
  readonly currentStatus: ReservationStatus | null;
  readonly result: ReservationTransition['kind'] | 'failed';
}

export class ReservationAdministrationService {
  constructor(
    private readonly repository: ReservationAdminRepository,
    private readonly now: () => Date = () => new Date(),
    private readonly audit: (event: ReservationAuditEvent) => void = () => undefined,
  ) {}

  list(query: ReservationListQuery) {
    return this.repository.list(query);
  }

  findByFolio(folio: string) {
    return this.repository.findByFolio(folio);
  }

  async changeStatus(actor: string, folio: string, requestedStatus: ReservationTargetStatus) {
    let transition: ReservationTransition | undefined;
    try {
      transition = await this.repository.changeStatus(folio, requestedStatus, actor);
      return transition;
    } finally {
      this.audit({
        actor,
        action: 'change_status',
        folio,
        timestamp: this.now().toISOString(),
        requestedStatus,
        currentStatus: transition && 'reservation' in transition ? transition.reservation.status : null,
        result: transition?.kind ?? 'failed',
      });
    }
  }
}
