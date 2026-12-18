import { describe, expect, it, vi } from 'vitest';
import { ArticleImageDeletionService } from '../../../../src/services/articles/images/article-image-deletion.service.js';
import type { PostgresPool } from '../../../../src/services/database/postgres-database.js';

describe('ArticleImageDeletionService', () => {
  it('closes queue entries after successful idempotent deletes', async () => {
    const query = vi.fn().mockResolvedValue({ rows: [] });
    const storage = { delete: vi.fn().mockResolvedValue(undefined), upload: vi.fn(), publicUrl: vi.fn() };
    const service = new ArticleImageDeletionService({ query } as unknown as PostgresPool, storage);
    await service.delete(['articles/42/missing.webp']);
    expect(storage.delete).toHaveBeenCalledWith('articles/42/missing.webp');
    expect(query).toHaveBeenCalledWith('DELETE FROM article_image_deletions WHERE storage_key = $1',
      ['articles/42/missing.webp']);
  });

  it('retains failed keys, increments attempts and logs only safe error names', async () => {
    const query = vi.fn().mockResolvedValue({ rows: [] });
    const storage = { delete: vi.fn().mockRejectedValue(new Error('secret endpoint')), upload: vi.fn(), publicUrl: vi.fn() };
    const log = vi.fn();
    const service = new ArticleImageDeletionService({ query } as unknown as PostgresPool, storage, log);
    await service.delete(['articles/42/failure.webp']);
    expect(query).toHaveBeenCalledWith(expect.stringContaining('SET attempts = attempts + 1'),
      ['articles/42/failure.webp', 'Error']);
    expect(log).toHaveBeenCalledWith({ storageKey: 'articles/42/failure.webp', errorName: 'Error' });
  });

  it('retries all pending entries after a restart', async () => {
    const query = vi.fn()
      .mockResolvedValueOnce({ rows: [{ storage_key: 'articles/1/a.webp' }, { storage_key: 'articles/2/b.webp' }] })
      .mockResolvedValue({ rows: [] });
    const storage = { delete: vi.fn().mockResolvedValue(undefined), upload: vi.fn(), publicUrl: vi.fn() };
    const service = new ArticleImageDeletionService({ query } as unknown as PostgresPool, storage);
    await service.retryPending();
    expect(storage.delete).toHaveBeenCalledTimes(2);
  });

  it('enqueues compensation failures without storing secret error messages', async () => {
    const query = vi.fn().mockResolvedValue({ rows: [] });
    const storage = { delete: vi.fn(), upload: vi.fn(), publicUrl: vi.fn() };
    const service = new ArticleImageDeletionService({ query } as unknown as PostgresPool, storage);
    await service.enqueue('articles/42/new.webp', new Error('credentials must not be stored'));
    expect(query).toHaveBeenCalledWith(expect.stringContaining('ON CONFLICT'), ['articles/42/new.webp', 'Error']);
  });
});
