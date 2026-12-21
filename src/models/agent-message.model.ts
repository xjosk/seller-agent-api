import { z } from 'zod';

export const agentMessageIdSchema = z.uuid();

const showWhenSchema = z.enum(['greeting', 'reservation_bank_instructions', 'reservation_waitlist_promotion']);
const showWhenLabels: Record<z.infer<typeof showWhenSchema>, string> = {
  greeting: 'Saludando',
  reservation_bank_instructions: 'Instrucciones bancarias del apartado',
  reservation_waitlist_promotion: 'Aviso de apartado aprobado',
};
export const agentMessageShowWhenCatalog = showWhenSchema.options.map((value) => ({
  value,
  label: showWhenLabels[value],
}));

export const createAgentMessageSchema = z.object({
  text: z.string().refine((text) => text.trim().length > 0 && !text.includes('\0')),
  showWhen: showWhenSchema,
  position: z.number().int().min(0).max(2_147_483_647),
}).strict();

export const agentMessageSchema = createAgentMessageSchema.extend({
  id: agentMessageIdSchema,
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});

export const agentMessageListSchema = z.object({
  messages: z.array(agentMessageSchema),
  showWhen: z.array(z.object({ value: showWhenSchema, label: z.string() })),
});

const updateFields = createAgentMessageSchema.partial();

function hasUpdate({ text, showWhen, position }: z.infer<typeof updateFields>): boolean {
  return text !== undefined || showWhen !== undefined || position !== undefined;
}

export const updateAgentMessageSchema = updateFields.refine(hasUpdate);
export const createAgentMessageBatchSchema = z.array(createAgentMessageSchema).min(1);
export const updateAgentMessageBatchSchema = z.array(
  updateFields.extend({ id: agentMessageIdSchema }).refine(hasUpdate),
).min(1).refine((updates) => new Set(updates.map(({ id }) => id.toLowerCase())).size === updates.length);

export type AgentMessage = z.infer<typeof agentMessageSchema>;
export type CreateAgentMessageInput = z.infer<typeof createAgentMessageSchema>;
export type UpdateAgentMessageInput = z.infer<typeof updateAgentMessageSchema>;
export type UpdateAgentMessageBatchItem = z.infer<typeof updateAgentMessageBatchSchema>[number];
