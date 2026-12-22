import { z } from 'zod';
import { articleListQuerySchema } from './article.model.js';

export const reservationStatusSchema = z.enum([
  'pending', 'awaiting_payment', 'payment_review', 'confirmed', 'expired', 'cancelled',
]);
export const reservationFolioSchema = z.string().regex(/^[1-9]\d{0,18}$/)
  .refine((folio) => folio.length < 19 || folio <= '9223372036854775807');
export const reservationListQuerySchema = articleListQuerySchema.pick({ page: true, pageSize: true })
  .extend({ status: reservationStatusSchema.optional(), queue: z.literal('reconciliation').optional() });

const operation = z.object({ operationId: z.uuid() });
const paymentOperation = operation.extend({ paymentId: reservationFolioSchema });
const reason = z.string().trim().min(1).max(500);
export const paymentConfirmationSchema = paymentOperation.strict();
export const paymentRejectionSchema = paymentOperation.extend({ reason }).strict();
export const paymentResolutionSchema = paymentOperation.extend({ reason }).strict();
export const reservationCancellationSchema = operation.extend({ reason }).strict();
export const reservationApprovalSchema = operation.strict();
export const paymentErrorSchema = z.enum([
  'INVALID_TRANSITION', 'RESERVATION_EXPIRED', 'INSUFFICIENT_STOCK',
  'ACTIVE_LIMIT_REACHED', 'PAYMENTS_DISABLED',
  'RECEIVING_ACCOUNT_UNAVAILABLE', 'EVIDENCE_STORAGE_UNAVAILABLE',
]);

export const reservationPaymentSchema = z.object({
  id: reservationFolioSchema,
  status: z.enum(['reported', 'verified', 'rejected', 'reconciliation_required', 'refund_pending', 'refunded']),
  reportedAt: z.iso.datetime(),
  reviewedAt: z.iso.datetime().nullable(),
  amount: z.string().nullable(),
  currency: z.string().nullable(),
  bankTransactionId: z.string().nullable(),
  evidenceMediaType: z.string(),
  reason: z.string().nullable(),
});
export const reservationHistorySchema = z.object({
  actor: z.string(), occurredAt: z.iso.datetime(), operationId: z.string(),
  fromStatus: z.string().nullable(), toStatus: z.string(), reason: z.string(),
  paymentAction: z.enum(['report', 'confirm', 'reject', 'cancel', 'reconcile']).nullable().optional(),
  actorInfo: z.object({
    kind: z.enum(['customer', 'whatsapp', 'administrator', 'system', 'unknown']),
    name: z.string().nullable(),
    phoneNumber: z.string().nullable(),
  }).optional(),
});

const reservationCustomerSchema = z.object({ id: reservationFolioSchema, customName: z.string().nullable() });

export const reservationSchema = z.object({
  folio: reservationFolioSchema,
  createdAt: z.iso.datetime(),
  status: reservationStatusSchema,
  articleIds: z.array(z.string()),
  articleNames: z.array(z.string()),
  displayName: z.string().nullable(),
  phoneNumber: z.string().nullable(),
  senderId: z.string().optional(),
  noticeStatus: z.enum(['pending', 'uncertain', 'sent', 'skipped', 'failed']).nullable().optional(),
  expiresAt: z.iso.datetime().nullable().optional(),
  paymentReportedAt: z.iso.datetime().nullable().optional(),
  confirmedAt: z.iso.datetime().nullable().optional(),
  amount: z.string().nullable().optional(),
  needsReconciliation: z.boolean().optional(),
  payments: z.array(reservationPaymentSchema).optional(),
  history: z.array(reservationHistorySchema).optional(),
  customer: reservationCustomerSchema.optional(),
});
export const reservationPageSchema = z.object({
  reservations: z.array(reservationSchema),
  total: z.number().int().nonnegative(),
  page: z.number().int().positive(),
  pageSize: z.number().int().min(1).max(100),
});
export const reservationConfirmationSchema = reservationSchema.extend({
  customer: reservationCustomerSchema,
});

export type ReservationStatus = z.infer<typeof reservationStatusSchema>;
export type ReservationListQuery = z.infer<typeof reservationListQuerySchema>;
export type Reservation = z.infer<typeof reservationSchema>;
export type ReservationPage = z.infer<typeof reservationPageSchema>;
export type ConfirmedCustomer = z.infer<typeof reservationConfirmationSchema>['customer'];
