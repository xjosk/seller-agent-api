import express, { Router } from 'express';
import {
  paymentConfirmationSchema, paymentRejectionSchema, paymentResolutionSchema, reservationCancellationSchema,
  reservationApprovalSchema, reservationFolioSchema, reservationListQuerySchema, reservationStatusSchema,
  type ReservationStatus,
} from '../models/reservation-admin.model.js';
import type { AdminAuthService } from '../services/auth/admin-auth.service.js';
import type { ReservationAdminRepository } from '../services/reservations/reservation-admin-repository.js';
import type { PostgresReservationAdminRepository } from '../services/reservations/postgres-reservation-admin-repository.js';
import type {
  PaymentDecision, PostgresWhatsAppReservationRepository, ReservationApprovalConfiguration,
} from '../services/reservations/postgres-whatsapp-reservation-repository.js';
import type { S3PaymentEvidence } from '../services/reservations/s3-payment-evidence.js';

export interface ReservationPaymentAdministration {
  repository: Pick<PostgresWhatsAppReservationRepository, 'decidePayment'>;
  approve?: PostgresWhatsAppReservationRepository['approve'];
  approvalConfiguration?: ReservationApprovalConfiguration;
  onApproved?: (folio: string) => void;
  onPaymentConfirmed?: (folio: string) => void;
  onRequestRejected?: (folio: string) => void;
  evidenceMetadata: Pick<PostgresReservationAdminRepository, 'evidence'>;
  evidenceStorage?: Pick<S3PaymentEvidence, 'download'>;
}

const reservationStatusLabels: Record<ReservationStatus, string> = {
  pending: 'Pendiente de aprobación',
  awaiting_payment: 'Esperando comprobante',
  payment_review: 'Pago en revisión',
  confirmed: 'Venta confirmada',
  expired: 'Vencida',
  cancelled: 'Cancelada',
};

export function createReservationAdminRouter(
  administration: ReservationAdminRepository,
  authentication: AdminAuthService,
  payments?: ReservationPaymentAdministration,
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

  router.get('/:folio/payments/:paymentId/evidence', async (request, response) => {
    const folio = reservationFolioSchema.safeParse(request.params['folio']);
    const paymentId = reservationFolioSchema.safeParse(request.params['paymentId']);
    if (!folio.success || !paymentId.success) {
      response.status(400).json({ error: 'Invalid reservation or payment' });
      return;
    }
    const evidence = await payments?.evidenceMetadata.evidence(folio.data, paymentId.data);
    if (!evidence) {
      response.status(404).json({ error: 'Payment evidence not found' });
      return;
    }
    if (!payments?.evidenceStorage) {
      response.status(503).json({ error: 'Payment evidence unavailable' });
      return;
    }
    const file = await payments.evidenceStorage.download(evidence.key).catch(() => undefined);
    if (!file) {
      response.status(503).json({ error: 'Payment evidence unavailable' });
      return;
    }
    const extension = evidence.mediaType === 'application/pdf' ? 'pdf' : evidence.mediaType === 'image/png' ? 'png' : 'jpg';
    response.set({
      'Cache-Control': 'private, no-store',
      'Content-Type': evidence.mediaType,
      'Content-Disposition': `attachment; filename="comprobante-${paymentId.data}.${extension}"`,
      'X-Content-Type-Options': 'nosniff',
    }).send(file);
  });

  router.post('/:folio/approve', express.json({ limit: '64kb', strict: true }), async (request, response) => {
    const folio = reservationFolioSchema.safeParse(request.params['folio']);
    const payload = reservationApprovalSchema.safeParse(request.body as unknown);
    if (!folio.success || !payload.success) {
      response.status(400).json({ error: 'Invalid reservation or operation payload' });
      return;
    }
    const result = await payments?.approve?.(
      folio.data, response.locals['actor'] as string, payload.data.operationId, payments.approvalConfiguration,
    ) ?? 'PAYMENTS_DISABLED';
    if (result === 'not_found') {
      response.status(404).json({ error: 'Reservation not found' });
    } else if (result !== 'ok') {
      response.status(409).json({ error: result });
    } else {
      payments?.onApproved?.(folio.data);
      response.json(await administration.findByFolio(folio.data));
    }
  });

  const actions = {
    confirm: paymentConfirmationSchema,
    reject: paymentRejectionSchema,
    reconcile: paymentResolutionSchema,
    cancel: reservationCancellationSchema,
  } as const;
  for (const action of ['confirm', 'reject', 'reconcile', 'cancel'] as const) {
    router.post(`/:folio/${action}`, express.json({ limit: '64kb', strict: true }), async (request, response) => {
      const folio = reservationFolioSchema.safeParse(request.params['folio']);
      const payload = actions[action].safeParse(request.body as unknown);
      if (!folio.success || !payload.success) {
        response.status(400).json({ error: 'Invalid reservation or operation payload' });
        return;
      }
      if (!payments) {
        response.status(503).json({ error: 'Payment administration unavailable' });
        return;
      }
      const data = payload.data;
      let decision: PaymentDecision;
      if ('paymentId' in data) {
        if (action === 'confirm') {
          decision = { action, paymentId: data.paymentId };
        } else if ((action === 'reject' || action === 'reconcile') && 'reason' in data && typeof data.reason === 'string') {
          decision = { action, paymentId: data.paymentId, reason: data.reason };
        } else {
          response.status(400).json({ error: 'Invalid reservation or operation payload' });
          return;
        }
      } else {
        decision = { action: 'cancel', reason: data.reason };
      }
      const result = await payments.repository.decidePayment(
        folio.data, response.locals['actor'] as string, data.operationId, decision,
      );
      if (result === 'not_found') {
        response.status(404).json({ error: 'Reservation or payment not found' });
      } else if (typeof result === 'string' && result !== 'ok' && result !== 'request_rejected') {
        response.status(409).json({ error: result });
      } else {
        if (decision.action === 'confirm') payments.onPaymentConfirmed?.(folio.data);
        if (result === 'request_rejected') payments.onRequestRejected?.(folio.data);
        const reservation = await administration.findByFolio(folio.data);
        response.json(typeof result === 'string' ? reservation : { ...reservation, customer: result });
      }
    });
  }

  return router;
}
