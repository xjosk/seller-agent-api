import { z } from 'zod';

export const faqSchema = z.object({
  id: z.string().min(1),
  question: z.string().min(1),
  answer: z.string().min(1),
  alternativeQuestions: z.array(z.string().min(1)),
  uploadedAt: z.iso.datetime(),
  enabled: z.boolean(),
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
