import { describe, expect, it, vi } from 'vitest';
import type { DailyArticleCatalogService } from '../../../../src/services/articles/catalog/daily-article-catalog.service.js';
import { createDailyArticleCatalogTool } from '../../../../src/services/articles/catalog/daily-article-catalog-tool.js';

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

function searchCall(args: Record<string, unknown> = {}) {
  return { type: 'tool_call' as const, id: 'call-1', name: 'search_available_articles', args };
}

describe('createDailyArticleCatalogTool', () => {
  it('uses page 1 and 20 results by default and returns catalog metadata', async () => {
    const list = vi.fn().mockResolvedValue(emptyPage());
    const search = createDailyArticleCatalogTool(catalogWithList(list));

    const output = await search.invoke(searchCall());

    expect(search.name).toBe('search_available_articles');
    expect(list).toHaveBeenCalledExactlyOnceWith({ page: 1, pageSize: 20 });
    expect(JSON.parse(output.text)).toEqual({ status: 'ok', ...emptyPage() });
  });

  it('passes type, brand, model and pagination filters to the catalog', async () => {
    const list = vi.fn().mockResolvedValue({
      ...emptyPage(), page: 3, pageSize: 100, total: 250,
    });
    const search = createDailyArticleCatalogTool(catalogWithList(list));

    const output = await search.invoke(searchCall({
      type: 'computer', brand: ' Apple ', model: ' MacBook ', page: 3, pageSize: 100,
    }));

    expect(list).toHaveBeenCalledExactlyOnceWith({
      type: 'computer', brand: 'Apple', model: 'MacBook', page: 3, pageSize: 100,
    });
    expect(JSON.parse(output.text)).toMatchObject({ total: 250, page: 3, pageSize: 100 });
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

    const output: unknown = JSON.parse((await search.invoke(searchCall())).text);
    expect(output).toEqual({ status: 'ok', ...emptyPage() });
  });

  it('shows only image IDs to the model and keeps storage keys in the tool artifact', async () => {
    const image = {
      id: '7f58d44d-93f8-45ed-a2a4-e08a8dbd2e52', key: 'articles/42/internal.webp',
      url: 'https://files.example.com/image.webp', width: 1600, height: 1200,
    };
    const article = {
      id: '42', type: 'cell_phone', brand: 'Apple', productLine: null, generation: null,
      model: 'iPhone', variant: null, description: null, priceMxn: '100.00', status: 'available',
      images: [image], createdAt: '2026-12-16T00:00:00.000Z', updatedAt: '2026-12-16T00:00:00.000Z',
      storageGb: null, ramGb: null, carrier: null, simType: null,
      batteryPercentage: null, screenSizeInches: null,
    };
    const list = vi.fn().mockResolvedValue({ ...emptyPage(), articles: [article], total: 1 });
    const search = createDailyArticleCatalogTool(catalogWithList(list));
    const message = await search.invoke(searchCall());
    const output: unknown = JSON.parse(message.text);
    expect(output).toMatchObject({
      articles: [{
        images: [{ id: image.id }],
      }],
    });
    expect(JSON.stringify(output)).not.toContain('"key"');
    expect(JSON.stringify(output)).not.toContain('internal.webp');
    expect(JSON.stringify(output)).not.toContain(image.url);
    expect(message.artifact).toEqual([{
      id: image.id,
      key: image.key,
      product: JSON.stringify({ ...article, images: undefined }),
    }]);
  });

  it('hides repository failures behind an unavailable result', async () => {
    const list = vi.fn().mockRejectedValue(new Error('SQL password and statement'));
    const search = createDailyArticleCatalogTool(catalogWithList(list));

    expect((await search.invoke(searchCall())).text).toBe('{"status":"unavailable"}');
  });
});
