import type {
  Reservation, ReservationListQuery, ReservationPage,
} from '../../models/reservation-admin.model.js';

export interface ReservationAdminRepository {
  list(query: ReservationListQuery): Promise<ReservationPage>;
  findByFolio(folio: string): Promise<Reservation | undefined>;
}
