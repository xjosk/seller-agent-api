import { tool } from 'langchain';
import { z } from 'zod';
import { articleTypeSchema } from '../models/article.model.js';
import { toPublicArticle } from '../models/article-public.model.js';
import type { DailyArticleCatalogService } from './daily-article-catalog.service.js';

const searchDailyArticlesSchema = z.object({
  type: articleTypeSchema.optional().describe('Optional article type filter'),
  brand: z.string().trim().min(1).optional().describe('Optional case-insensitive brand filter'),
  model: z.string().trim().min(1).optional().describe('Optional case-insensitive model filter'),
  page: z.number().int().min(1).default(1).describe('One-based result page'),
  pageSize: z.number().int().min(1).max(100).default(20)
    .describe('Results per page, between 1 and 100'),
});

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
        return JSON.stringify({
          status: 'ok',
          date: result.date,
          timeZone: result.timeZone,
          articles: result.articles.map(toPublicArticle),
          total: result.total,
          page: result.page,
          pageSize: result.pageSize,
        });
      } catch {
        return JSON.stringify({ status: 'unavailable' });
      }
    },
    {
      name: 'search_daily_articles',
      description: 'Search only articles available that were created or updated today in America/Mexico_City. Always call this tool for each inventory turn, including follow-ups and pagination. Never answer inventory questions from prior tool results.',
      schema: searchDailyArticlesSchema,
    },
  );
}
