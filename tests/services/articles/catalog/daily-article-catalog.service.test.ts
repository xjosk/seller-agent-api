import { describe, expect, it, vi } from 'vitest';
import type {
  ArticleListQuery,
  ArticlePage,
  ArticleRepository,
} from '../../../../src/services/articles/article-repository.js';
import {
  DailyArticleCatalogService,
} from '../../../../src/services/articles/catalog/daily-article-catalog.service.js';

function repositoryWithList(list: ReturnType<typeof vi.fn>): ArticleRepository {
  return { list } as unknown as ArticleRepository;
}

describe('DailyArticleCatalogService', () => {
  it('queries only available articles and returns the Mexico City selection date', async () => {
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
    });
  });

  it('changes the selection date at local midnight without changing the inventory query', async () => {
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
    expect(list.mock.calls).toEqual([
      [{ page: 1, pageSize: 20, status: 'available' }],
      [{ page: 1, pageSize: 20, status: 'available' }],
    ]);
  });
});
