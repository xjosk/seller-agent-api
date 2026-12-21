import type {
  Reservation, ReservationListQuery, ReservationPage, ReservationTargetStatus,
} from '../../models/reservation-admin.model.js';

export type ReservationTransition =
  | { readonly kind: 'not_found' }
  | { readonly kind: 'changed' | 'unchanged' | 'conflict'; readonly reservation: Reservation };

export interface ReservationAdminRepository {
  list(query: ReservationListQuery): Promise<ReservationPage>;
  findByFolio(folio: string): Promise<Reservation | undefined>;
  changeStatus(folio: string, status: ReservationTargetStatus, actor: string): Promise<ReservationTransition>;
}
