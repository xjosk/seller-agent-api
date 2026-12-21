import express, { Router } from 'express';
import {
  reservationFolioSchema, reservationListQuerySchema, reservationStatusPatchSchema, reservationStatusSchema,
  type ReservationStatus,
} from '../models/reservation-admin.model.js';
import type { AdminAuthService } from '../services/auth/admin-auth.service.js';
import type { ReservationAdministrationService } from '../services/reservations/reservation-administration.service.js';

const reservationStatusLabels: Record<ReservationStatus, string> = {
  pending: 'Pendiente',
  waitlisted: 'En lista de espera',
  awaiting_payment: 'Pendiente de pago',
  payment_review: 'Pago en revisión',
  confirmed: 'Confirmada',
  expired: 'Vencida',
  cancelled: 'Cancelada',
};

export function createReservationAdminRouter(
  administration: ReservationAdministrationService,
  authentication: AdminAuthService,
): Router {
  const router = Router();
  router.use(async (request, response, next) => {
    const result = await authentication.authenticate(request.headers);
    if (result.status === 'unauthenticated') {
      response.status(401).json({ error: 'Unauthorized' });
      return;
    }
    if (result.status === 'forbidden') {
      response.status(403).json({ error: 'Forbidden' });
      return;
    }
    response.locals['actor'] = result.actor;
    next();
  });

  router.get('/', async (request, response) => {
    const query = reservationListQuerySchema.safeParse(request.query);
    if (!query.success) {
      response.status(400).json({ error: 'Invalid reservation query' });
      return;
    }
    response.json(await administration.list(query.data));
  });

  router.get('/statuses', (_request, response) => {
    response.json({
      statuses: reservationStatusSchema.options.map((value) => ({ value, label: reservationStatusLabels[value] })),
    });
  });

  router.get('/:folio', async (request, response) => {
    const folio = reservationFolioSchema.safeParse(request.params['folio']);
    if (!folio.success) {
      response.status(400).json({ error: 'Invalid reservation folio' });
      return;
    }
    const reservation = await administration.findByFolio(folio.data);
    if (!reservation) {
      response.status(404).json({ error: 'Reservation not found' });
      return;
    }
    response.json(reservation);
  });

  router.patch('/:folio/status', express.json({ limit: '64kb', strict: true }), async (request, response) => {
    const folio = reservationFolioSchema.safeParse(request.params['folio']);
    const patch = reservationStatusPatchSchema.safeParse(request.body as unknown);
    if (!folio.success || !patch.success) {
      response.status(400).json({ error: 'Invalid reservation folio or status payload' });
      return;
    }
    const result = await administration.changeStatus(response.locals['actor'] as string, folio.data, patch.data.status);
    if (result.kind === 'not_found') {
      response.status(404).json({ error: 'Reservation not found' });
      return;
    }
    if (result.kind === 'conflict') {
      response.status(409).json({ error: 'Reservation status cannot be changed', currentStatus: result.reservation.status });
      return;
    }
    response.json(result.reservation);
  });

  return router;
}
