import { z } from 'zod';

export const managedKnowledgeMetadataSchema = z.object({
  source: z.literal('database'),
  record_id: z.string().min(1),
  retrieved_at: z.iso.datetime(),
  record_version: z.number().int().min(1).nullable(),
  current_value: z.string().nullable(),
  previous_value: z.string().nullable(),
  status: z.enum(['active', 'unavailable']),
}).strict();

export type ManagedKnowledgeMetadata = z.infer<typeof managedKnowledgeMetadataSchema>;

export function parseManagedKnowledgeMetadata(value: unknown): ManagedKnowledgeMetadata | null {
  const parsed = managedKnowledgeMetadataSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}
