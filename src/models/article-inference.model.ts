import { z } from 'zod';
import {
  articleDecimalMaximum,
  articleStatusSchema,
  articleTypeSchema,
  baseArticleSchema,
  cellPhoneArticleSchema,
  computerArticleSchema,
  smartGlassesArticleSchema,
} from './article.model.js';

const descriptionSchema = baseArticleSchema.shape.description.unwrap().regex(/\S/);

export const articleInferenceInputSchema = z.object({
  type: articleTypeSchema,
  description: descriptionSchema,
}).strict();

const excludedFields = {
  type: true,
  description: true,
  id: true,
  images: true,
  createdAt: true,
  updatedAt: true,
} as const;

const nullableCommonFields = {
  brand: baseArticleSchema.shape.brand.nullable(),
  model: baseArticleSchema.shape.model.nullable(),
  priceMxn: baseArticleSchema.shape.priceMxn.nullable(),
  status: articleStatusSchema.nullable(),
};

const nullableDecimal = z.number().positive().max(articleDecimalMaximum).nullable();

export const articleInferenceFields = {
  cell_phone: cellPhoneArticleSchema.omit(excludedFields).extend({
    ...nullableCommonFields,
    screenSizeInches: nullableDecimal,
  }),
  computer: computerArticleSchema.omit(excludedFields).extend({
    ...nullableCommonFields,
    screenSizeInches: nullableDecimal,
  }),
  smart_glasses: smartGlassesArticleSchema.omit(excludedFields).extend({
    ...nullableCommonFields,
    batteryLifeHours: nullableDecimal,
    hasAudio: smartGlassesArticleSchema.shape.hasAudio.nullable(),
  }),
};

export const articleInferenceSchema = z.discriminatedUnion('type', [
  articleInferenceFields.cell_phone.extend({ type: cellPhoneArticleSchema.shape.type, description: descriptionSchema }),
  articleInferenceFields.computer.extend({ type: computerArticleSchema.shape.type, description: descriptionSchema }),
  articleInferenceFields.smart_glasses.extend({ type: smartGlassesArticleSchema.shape.type, description: descriptionSchema }),
]);

export type ArticleInferenceInput = z.infer<typeof articleInferenceInputSchema>;
export type ArticleInference = z.infer<typeof articleInferenceSchema>;
