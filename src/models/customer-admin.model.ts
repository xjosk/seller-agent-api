import { z } from 'zod';
import { articleListQuerySchema } from './article.model.js';
import { reservationFolioSchema } from './reservation-admin.model.js';

export const customerIdSchema = reservationFolioSchema;
export const customerListQuerySchema = articleListQuerySchema.pick({ page: true, pageSize: true });
export const customerNameSchema = z.object({
  name: z.string().trim().min(1).nullable(),
}).strict();
export const customerSchema = z.object({
  id: customerIdSchema,
  customName: z.string().nullable(),
  displayName: z.string(),
  phoneNumber: z.string().nullable(),
});
export const customerPageSchema = z.object({
  customers: z.array(customerSchema),
  total: z.number().int().nonnegative(),
  page: z.number().int().positive(),
  pageSize: z.number().int().min(1).max(100),
});

export type Customer = z.infer<typeof customerSchema>;
export type CustomerListQuery = z.infer<typeof customerListQuerySchema>;
export type CustomerPage = z.infer<typeof customerPageSchema>;
