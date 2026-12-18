import { describe, expect, it, vi } from 'vitest';
import type {
  ArticleListQuery,
  ArticlePage,
  ArticleRepository,
} from '../../../../src/services/articles/article-repository.js';
import {
  ARTICLE_CATALOG_TIME_ZONE,
  DailyArticleCatalogService,
} from '../../../../src/services/articles/catalog/daily-article-catalog.service.js';

function repositoryWithList(list: ReturnType<typeof vi.fn>): ArticleRepository {
  return { list } as unknown as ArticleRepository;
}

describe('DailyArticleCatalogService', () => {
  it('queries only available articles with activity on the Mexico City date', async () => {
    const list = vi.fn().mockResolvedValue({ articles: [], total: 0, page: 2, pageSize: 20 });
    const service = new DailyArticleCatalogService(
      repositoryWithList(list),
      () => new Date('2026-12-17T05:59:59.999Z'),
    );

    await expect(service.list({
      page: 2,
      pageSize: 20,
      type: 'cell_phone',
      brand: 'Apple',
      model: 'iPhone',
    })).resolves.toEqual({
      articles: [],
      total: 0,
      page: 2,
      pageSize: 20,
      date: '2026-12-16',
      timeZone: 'America/Mexico_City',
    });
    expect(list).toHaveBeenCalledExactlyOnceWith({
      page: 2,
      pageSize: 20,
      type: 'cell_phone',
      brand: 'Apple',
      model: 'iPhone',
      status: 'available',
      activityDay: { date: '2026-12-16', timeZone: ARTICLE_CATALOG_TIME_ZONE },
    });
  });

  it('changes the activity date at local midnight independently of the process timezone', async () => {
    const list = vi.fn((query: ArticleListQuery): Promise<ArticlePage> => Promise.resolve({
      articles: [], total: 0, page: query.page, pageSize: query.pageSize,
    }));
    let currentTime = '2026-12-17T05:59:59.999Z';
    const service = new DailyArticleCatalogService(repositoryWithList(list), () => new Date(currentTime));

    const beforeMidnight = await service.list({ page: 1, pageSize: 20 });
    currentTime = '2026-12-17T06:00:00.000Z';
    const atMidnight = await service.list({ page: 1, pageSize: 20 });

    expect(beforeMidnight.date).toBe('2026-12-16');
    expect(atMidnight.date).toBe('2026-12-17');
    expect(list.mock.calls.map(([query]) => query.activityDay?.date)).toEqual([
      '2026-12-16', '2026-12-17',
    ]);
  });
});
