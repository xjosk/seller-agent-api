import { z } from 'zod';
import { storedArticleImagesSchema } from './article-image.model.js';

export const articleTypeSchema = z.enum(['cell_phone', 'computer', 'smart_glasses']);
export const articleStatusSchema = z.enum(['available', 'reserved', 'sold']);

export const articleIdSchema = z.string()
  .regex(/^[1-9]\d*$/)
  .refine(
  (value) => !/^[1-9]\d*$/.test(value) || BigInt(value) <= 9_223_372_036_854_775_807n,
  'Article ID exceeds BIGINT range',
);
const priceMxnSchema = z.string()
  .regex(/^\d{1,8}(?:\.\d{1,2})?$/)
  .refine((value) => Number(value) > 0, 'Price must be greater than zero');
const productLineSchema = z.string().min(1).max(50);
const generationSchema = z.string().min(1).max(20);
const variantSchema = z.string().min(1).max(50);
const descriptionSchema = z.string().min(1);

export const baseArticleSchema = z.object({
  id: articleIdSchema,
  type: articleTypeSchema,
  brand: z.string().min(1).max(50),
  productLine: productLineSchema.nullable(),
  generation: generationSchema.nullable(),
  model: z.string().min(1).max(100),
  variant: variantSchema.nullable(),
  description: descriptionSchema.nullable(),
  priceMxn: priceMxnSchema,
  status: articleStatusSchema,
  images: storedArticleImagesSchema.default([]),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
}).strict();

export const baseUpdateArticleSchema = baseArticleSchema.omit({
  id: true,
  createdAt: true,
  updatedAt: true,
  images: true,
}).partial().extend({
  type: articleTypeSchema,
}).strict();

export const baseCreateArticleSchema = baseArticleSchema.omit({
  id: true,
  createdAt: true,
  updatedAt: true,
  images: true,
}).extend({
  productLine: productLineSchema.nullish(),
  generation: generationSchema.nullish(),
  variant: variantSchema.nullish(),
  description: descriptionSchema.nullish(),
  status: articleStatusSchema.default('available'),
}).strict();

const mobileCarrierSchema = z.enum(['unlocked', 'at&t', 'telcel', 'movistar', 'other']);
const simTypeSchema = z.enum(['esim', 'sim_tray', 'both']);
const smallIntegerSchema = z.number().int();
const batteryPercentageSchema = smallIntegerSchema.min(0).max(100);
const screenSizeInchesSchema = z.coerce.number().positive().max(99.9);

export const cellPhoneArticleSchema = baseArticleSchema.extend({
  type: z.literal('cell_phone'),
  storageGb: smallIntegerSchema.nullable(),
  ramGb: smallIntegerSchema.nullable(),
  carrier: mobileCarrierSchema.nullable(),
  isFactoryUnlocked: z.boolean(),
  simType: simTypeSchema.nullable(),
  batteryPercentage: batteryPercentageSchema.nullable(),
  screenSizeInches: screenSizeInchesSchema.nullable(),
}).strict();

export const updateCellPhoneArticleSchema = cellPhoneArticleSchema.omit({
  id: true,
  createdAt: true,
  updatedAt: true,
  images: true,
}).partial().extend({
  type: z.literal('cell_phone'),
}).strict();

export const createCellPhoneArticleSchema = baseCreateArticleSchema.extend({
  type: z.literal('cell_phone'),
  storageGb: smallIntegerSchema.nullish(),
  ramGb: smallIntegerSchema.nullish(),
  carrier: mobileCarrierSchema.nullish(),
  isFactoryUnlocked: z.boolean().default(false),
  simType: simTypeSchema.nullish(),
  batteryPercentage: batteryPercentageSchema.nullish(),
  screenSizeInches: screenSizeInchesSchema.nullish(),
}).strict();

const storageTypeSchema = z.enum(['ssd', 'hdd', 'emmc']);
const connectivityTypeSchema = z.enum(['bluetooth', 'wifi', 'both']);
const batteryLifeHoursSchema = z.coerce.number().positive().max(99.9);

export const computerArticleSchema = baseArticleSchema.extend({
  type: z.literal('computer'),
  ramGb: smallIntegerSchema.nullable(),
  storageGb: z.number().int().nullable(),
  storageType: storageTypeSchema.nullable(),
  processor: z.string().min(1).max(100).nullable(),
  gpu: z.string().min(1).max(100).nullable(),
  screenSizeInches: screenSizeInchesSchema.nullable(),
  operatingSystem: z.string().min(1).max(50).nullable(),
  modelYear: smallIntegerSchema.nullable(),
  batteryCycles: smallIntegerSchema.nullable(),
  batteryPercentage: batteryPercentageSchema.nullable(),
}).strict();

export const updateComputerArticleSchema = computerArticleSchema.omit({
  id: true,
  createdAt: true,
  updatedAt: true,
  images: true,
}).partial().extend({
  type: z.literal('computer'),
}).strict();

export const createComputerArticleSchema = baseCreateArticleSchema.extend({
  type: z.literal('computer'),
  ramGb: smallIntegerSchema.nullish(),
  storageGb: z.number().int().nullish(),
  storageType: storageTypeSchema.nullish(),
  processor: z.string().min(1).max(100).nullish(),
  gpu: z.string().min(1).max(100).nullish(),
  screenSizeInches: screenSizeInchesSchema.nullish(),
  operatingSystem: z.string().min(1).max(50).nullish(),
  modelYear: smallIntegerSchema.nullish(),
  batteryCycles: smallIntegerSchema.nullish(),
  batteryPercentage: batteryPercentageSchema.nullish(),
}).strict();

export const smartGlassesArticleSchema = baseArticleSchema.extend({
  type: z.literal('smart_glasses'),
  connectivity: connectivityTypeSchema.nullable(),
  hasIntegratedCamera: z.boolean(),
  cameraResolution: z.string().min(1).max(20).nullable(),
  batteryMah: smallIntegerSchema.nullable(),
  batteryLifeHours: batteryLifeHoursSchema.nullable(),
  storageGb: smallIntegerSchema.nullable(),
  hasAudio: z.boolean(),
}).strict();

export const updateSmartGlassesArticleSchema = smartGlassesArticleSchema.omit({
  id: true,
  createdAt: true,
  updatedAt: true,
  images: true,
}).partial().extend({
  type: z.literal('smart_glasses'),
}).strict();

export const createSmartGlassesArticleSchema = baseCreateArticleSchema.extend({
  type: z.literal('smart_glasses'),
  connectivity: connectivityTypeSchema.nullish(),
  hasIntegratedCamera: z.boolean().default(false),
  cameraResolution: z.string().min(1).max(20).nullish(),
  batteryMah: smallIntegerSchema.nullish(),
  batteryLifeHours: batteryLifeHoursSchema.nullish(),
  storageGb: smallIntegerSchema.nullish(),
  hasAudio: z.boolean().default(true),
}).strict();

export const articleSchema = z.discriminatedUnion('type', [
  cellPhoneArticleSchema,
  computerArticleSchema,
  smartGlassesArticleSchema,
]);

export const createArticleSchema = z.discriminatedUnion('type', [
  createCellPhoneArticleSchema,
  createComputerArticleSchema,
  createSmartGlassesArticleSchema,
]);

export const updateArticleSchema = z.discriminatedUnion('type', [
  updateCellPhoneArticleSchema,
  updateComputerArticleSchema,
  updateSmartGlassesArticleSchema,
]).refine(
  (patch) => Object.entries(patch).some(([key, value]) => key !== 'type' && value !== undefined),
  'At least one mutable article field is required',
);

const pageQuerySchema = z.string().regex(/^\d+$/).transform(Number)
  .pipe(z.number().int().min(1)).prefault('1');
const pageSizeQuerySchema = z.string().regex(/^\d+$/).transform(Number)
  .pipe(z.number().int().min(1).max(100)).prefault('20');

export const articleListQuerySchema = z.object({
  page: pageQuerySchema,
  pageSize: pageSizeQuerySchema,
  type: articleTypeSchema.optional(),
  status: articleStatusSchema.optional(),
  brand: z.string().trim().min(1).optional(),
  model: z.string().trim().min(1).optional(),
}).strict();

export type ArticleType = z.infer<typeof articleTypeSchema>;
export type ArticleStatus = z.infer<typeof articleStatusSchema>;
export type BaseArticle = z.infer<typeof baseArticleSchema>;
export type BaseCreateArticleInput = z.input<typeof baseCreateArticleSchema>;
export type CellPhoneArticle = z.infer<typeof cellPhoneArticleSchema>;
export type CreateCellPhoneArticleInput = z.input<typeof createCellPhoneArticleSchema>;
export type ComputerArticle = z.infer<typeof computerArticleSchema>;
export type CreateComputerArticleInput = z.input<typeof createComputerArticleSchema>;
export type SmartGlassesArticle = z.infer<typeof smartGlassesArticleSchema>;
export type CreateSmartGlassesArticleInput = z.input<typeof createSmartGlassesArticleSchema>;
export type Article = z.infer<typeof articleSchema>;
export type CreateArticleInput = z.input<typeof createArticleSchema>;
export type UpdateArticleInput = z.input<typeof updateArticleSchema>;
