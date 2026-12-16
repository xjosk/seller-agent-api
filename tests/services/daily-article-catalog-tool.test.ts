import { describe, expect, it, vi } from 'vitest';
import type { DailyArticleCatalogService } from '../../src/services/daily-article-catalog.service.js';
import { createDailyArticleCatalogTool } from '../../src/services/daily-article-catalog-tool.js';

function catalogWithList(list: ReturnType<typeof vi.fn>): DailyArticleCatalogService {
  return { list } as unknown as DailyArticleCatalogService;
}

function emptyPage() {
  return {
    articles: [],
    total: 0,
    page: 1,
    pageSize: 20,
    date: '2026-12-16',
    timeZone: 'America/Mexico_City' as const,
  };
}

describe('createDailyArticleCatalogTool', () => {
  it('uses page 1 and 20 results by default and returns catalog metadata', async () => {
    const list = vi.fn().mockResolvedValue(emptyPage());
    const search = createDailyArticleCatalogTool(catalogWithList(list));

    const output = await search.invoke({});

    expect(search.name).toBe('search_daily_articles');
    expect(list).toHaveBeenCalledExactlyOnceWith({ page: 1, pageSize: 20 });
    expect(JSON.parse(output)).toEqual({ status: 'ok', ...emptyPage() });
  });

  it('passes type, brand, model and pagination filters to the catalog', async () => {
    const list = vi.fn().mockResolvedValue({
      ...emptyPage(), page: 3, pageSize: 100, total: 250,
    });
    const search = createDailyArticleCatalogTool(catalogWithList(list));

    const output = await search.invoke({
      type: 'computer', brand: ' Apple ', model: ' MacBook ', page: 3, pageSize: 100,
    });

    expect(list).toHaveBeenCalledExactlyOnceWith({
      type: 'computer', brand: 'Apple', model: 'MacBook', page: 3, pageSize: 100,
    });
    expect(JSON.parse(output)).toMatchObject({ total: 250, page: 3, pageSize: 100 });
  });

  it('rejects pages larger than 100 results', async () => {
    const list = vi.fn();
    const search = createDailyArticleCatalogTool(catalogWithList(list));

    await expect(search.invoke({ pageSize: 101 })).rejects.toThrow();
    expect(list).not.toHaveBeenCalled();
  });

  it('serializes an empty result without adding historical articles', async () => {
    const list = vi.fn().mockResolvedValue(emptyPage());
    const search = createDailyArticleCatalogTool(catalogWithList(list));

    const output: unknown = JSON.parse(await search.invoke({}));
    expect(output).toEqual({ status: 'ok', ...emptyPage() });
  });

  it('hides repository failures behind an unavailable result', async () => {
    const list = vi.fn().mockRejectedValue(new Error('SQL password and statement'));
    const search = createDailyArticleCatalogTool(catalogWithList(list));

    await expect(search.invoke({})).resolves.toBe('{"status":"unavailable"}');
  });
});
