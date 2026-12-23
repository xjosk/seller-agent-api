import { z } from 'zod';

const bigintMax = '9223372036854775807';
const revision = z.string().regex(/^(0|[1-9]\d{0,18})$/)
  .refine((value) => value.length < 19 || value <= bigintMax);
export const conversationIdSchema = revision.refine((value) => value !== '0');
export const conversationPageQuerySchema = z.object({
  cursor: conversationIdSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
}).strict();
export type ConversationPageQuery = z.infer<typeof conversationPageQuerySchema>;

export const conversationModeSchema = z.enum(['BOT_ACTIVE', 'HUMAN_ACTIVE']);
const timestamp = z.iso.datetime();
export const conversationSummarySchema = z.object({
  id: conversationIdSchema,
  label: z.string().nullable(),
  mode: conversationModeSchema,
  lastActivityAt: timestamp,
  startedSends: z.number().int().nonnegative(),
  uncertainSends: z.number().int().nonnegative(),
});
export const conversationDetailSchema = conversationSummarySchema.extend({
  revision,
  pauseReason: z.string().nullable(),
  pausedAt: timestamp.nullable(),
  lastHumanMessageAt: timestamp.nullable(),
  resumedAt: timestamp.nullable(),
  numberStatus: z.enum(['ENABLED', 'BLOCKED', 'UNVALIDATED']),
  numberReason: z.string().nullable(),
});
export const conversationMessageSchema = z.object({
  id: conversationIdSchema,
  at: timestamp,
  direction: z.enum(['INBOUND', 'OUTBOUND']),
  origin: z.enum(['CUSTOMER', 'BOT', 'BUSINESS_APP', 'ADMIN_NOTIFICATION']),
  type: z.string(),
  text: z.string().nullable(),
  status: z.string(),
});
export const conversationHistorySchema = z.object({
  id: conversationIdSchema,
  previousMode: conversationModeSchema.nullable(),
  newMode: conversationModeSchema,
  revision,
  actor: z.string(),
  reason: z.string().nullable(),
  at: timestamp,
});
export const conversationPageSchema = (item: z.ZodType) => z.object({
  items: z.array(item),
  nextCursor: conversationIdSchema.nullable(),
});

export const conversationCommandSchema = z.object({
  operationId: z.string().trim().min(1).max(128).regex(/^[a-zA-Z0-9_-]+$/),
  expectedRevision: revision,
}).strict();
export const conversationCommandResultSchema = z.object({
  result: conversationDetailSchema.pick({ id: true, mode: true, revision: true }),
  current: conversationDetailSchema,
});
