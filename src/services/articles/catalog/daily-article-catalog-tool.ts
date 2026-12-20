import { tool } from 'langchain';
import { z } from 'zod';
import { articleIdSchema, articleTypeSchema } from '../../../models/article.model.js';
import type { DailyArticleCatalogService } from './daily-article-catalog.service.js';

const searchDailyArticlesSchema = z.object({
  type: articleTypeSchema.optional().describe('Optional article type filter'),
  brand: z.string().trim().min(1).optional().describe('Optional case-insensitive brand filter'),
  model: z.string().trim().min(1).optional().describe('Optional case-insensitive model filter'),
  page: z.number().int().min(1).default(1).describe('One-based result page'),
  pageSize: z.number().int().min(1).max(100).default(20)
    .describe('Results per page, between 1 and 100'),
  detailsOnly: z.boolean().optional()
    .describe('Set only when answering a specific question or photo request without listing options'),
});

export const dailyArticleCatalogToolName = 'search_daily_articles';
export const catalogHeadingArticleSchema = z.object({
  id: articleIdSchema,
  brand: z.string().optional(),
  productLine: z.string().nullish(),
  model: z.string(),
  variant: z.string().nullish(),
  generation: z.string().nullish(),
  batteryPercentage: z.number().nullish(),
  batteryMah: z.number().nullish(),
  batteryLifeHours: z.number().nullish(),
  priceMxn: z.string().optional(),
});

const catalogResultSchema = z.discriminatedUnion('status', [
  z.object({
    status: z.literal('ok'),
    date: z.iso.date(),
    articles: z.array(catalogHeadingArticleSchema.extend({
      images: z.array(z.object({ id: z.string() })).optional(),
    })),
    total: z.number(),
    page: z.number(),
    filtered: z.boolean().optional(),
    detailsOnly: z.boolean().optional(),
  }),
  z.object({ status: z.literal('unavailable') }),
]);

export function parseCatalogResult(content: string) {
  try {
    return catalogResultSchema.safeParse(JSON.parse(content)).data;
  } catch {
    return undefined;
  }
}

export const catalogImageReferencesSchema = z.array(z.object({
  id: z.uuid(),
  key: z.string().min(1),
  product: z.string().min(1),
}));

export function createDailyArticleCatalogTool(catalog: DailyArticleCatalogService) {
  return tool(
    async (filters) => {
      try {
        const result = await catalog.list({
          page: filters.page,
          pageSize: filters.pageSize,
          ...(filters.type === undefined ? {} : { type: filters.type }),
          ...(filters.brand === undefined ? {} : { brand: filters.brand }),
          ...(filters.model === undefined ? {} : { model: filters.model }),
        });
        const content = JSON.stringify({
          status: 'ok',
          ...(filters.type !== undefined || filters.brand !== undefined || filters.model !== undefined
            ? { filtered: true } : {}),
          ...(filters.detailsOnly ? { detailsOnly: true } : {}),
          date: result.date,
          timeZone: result.timeZone,
          articles: result.articles.map(({ images, ...article }) => ({
            ...article,
            images: images.map(({ id }) => ({ id })),
          })),
          total: result.total,
          page: result.page,
          pageSize: result.pageSize,
        });
        return [content, result.articles.flatMap(({ images, ...article }) => {
          const product = JSON.stringify(article);
          return images.map(({ id, key }) => ({ id, key, product }));
        })];
      } catch {
        return [JSON.stringify({ status: 'unavailable' }), []];
      }
    },
    {
      name: dailyArticleCatalogToolName,
      description: 'Search only articles available that were created or updated today in America/Mexico_City. Always call this tool for each inventory turn, including follow-ups and pagination. Never answer inventory questions from prior tool results.',
      schema: searchDailyArticlesSchema,
      responseFormat: 'content_and_artifact',
    },
  );
}
