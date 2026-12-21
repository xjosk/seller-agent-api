import { z } from 'zod';
import { articleListQuerySchema } from './article.model.js';

export const reservationStatusSchema = z.enum([
  'pending', 'waitlisted', 'awaiting_payment', 'payment_review', 'confirmed', 'expired', 'cancelled',
]);
export const reservationStatusPatchSchema = z.object({
  status: z.enum(['confirmed', 'cancelled']),
}).strict();
export const reservationFolioSchema = z.string().regex(/^[1-9]\d{0,18}$/)
  .refine((folio) => folio.length < 19 || folio <= '9223372036854775807');
export const reservationListQuerySchema = articleListQuerySchema.pick({ page: true, pageSize: true })
  .extend({ status: reservationStatusSchema.optional() });

export const reservationSchema = z.object({
  folio: reservationFolioSchema,
  createdAt: z.iso.datetime(),
  status: reservationStatusSchema,
  articleIds: z.array(z.string()),
  articleNames: z.array(z.string()),
  displayName: z.string().nullable(),
  phoneNumber: z.string().nullable(),
});
export const reservationPageSchema = z.object({
  reservations: z.array(reservationSchema),
  total: z.number().int().nonnegative(),
  page: z.number().int().positive(),
  pageSize: z.number().int().min(1).max(100),
});

export type ReservationStatus = z.infer<typeof reservationStatusSchema>;
export type ReservationTargetStatus = z.infer<typeof reservationStatusPatchSchema>['status'];
export type ReservationListQuery = z.infer<typeof reservationListQuerySchema>;
export type Reservation = z.infer<typeof reservationSchema>;
export type ReservationPage = z.infer<typeof reservationPageSchema>;
