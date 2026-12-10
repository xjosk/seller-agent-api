import { z } from 'zod';

export const faqSchema = z.object({
  id: z.string().min(1),
  question: z.string().min(1),
  answer: z.string().min(1),
  alternativeQuestions: z.array(z.string().min(1)),
  uploadedAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  enabled: z.boolean(),
  recordVersion: z.number().int().min(1),
});

export const faqCollectionSchema = z
  .object({ faqs: z.array(faqSchema) })
  .superRefine(({ faqs }, context) => {
    const ids = new Set<string>();
    for (const [index, faq] of faqs.entries()) {
      if (ids.has(faq.id)) {
        context.addIssue({
          code: 'custom',
          message: `Duplicate FAQ ID: ${faq.id}`,
          path: ['faqs', index, 'id'],
        });
      }
      ids.add(faq.id);
    }
  });

export type Faq = z.infer<typeof faqSchema>;

const nonEmptyString = z.string().refine((value) => value.trim().length > 0);
const alternativeQuestionsSchema = z
  .array(nonEmptyString)
  .refine((questions) => new Set(questions).size === questions.length);

export const createFaqSchema = z
  .object({
    id: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).max(100),
    question: nonEmptyString,
    answer: nonEmptyString,
    alternativeQuestions: alternativeQuestionsSchema.default([]),
    enabled: z.boolean().default(true),
  })
  .strict();

export const updateFaqSchema = z
  .object({
    question: nonEmptyString.optional(),
    answer: nonEmptyString.optional(),
    alternativeQuestions: alternativeQuestionsSchema.optional(),
    enabled: z.boolean().optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0);

export type CreateFaqInput = z.input<typeof createFaqSchema>;
export type UpdateFaqInput = z.infer<typeof updateFaqSchema>;
