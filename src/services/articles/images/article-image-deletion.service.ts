import type { ArticleImageDeletionHandler } from '../article-administration.service.js';
import type { ArticleImageStorage } from './article-image-storage.js';
import type { PostgresPool } from '../../database/postgres-database.js';

interface PendingDeletionRow {
  readonly storage_key: string;
}

export class ArticleImageDeletionService implements ArticleImageDeletionHandler {
  constructor(
    private readonly pool: PostgresPool,
    private readonly storage: ArticleImageStorage,
    private readonly log: (event: { readonly storageKey: string; readonly errorName: string }) => void = () => undefined,
  ) {}

  async delete(keys: readonly string[]): Promise<void> {
    for (const key of keys) {
      try {
        await this.storage.delete(key);
        await this.pool.query('DELETE FROM article_image_deletions WHERE storage_key = $1', [key]);
      } catch (error) {
        await this.recordFailure(key, error);
      }
    }
  }

  async enqueue(key: string, cause?: unknown): Promise<void> {
    await this.pool.query(`
      INSERT INTO article_image_deletions (storage_key, last_error)
      VALUES ($1, $2)
      ON CONFLICT (storage_key) DO UPDATE SET updated_at = NOW(), last_error = EXCLUDED.last_error
    `, [key, this.errorName(cause)]);
  }

  async retryPending(): Promise<void> {
    const result = await this.pool.query<PendingDeletionRow>(`
      SELECT storage_key FROM article_image_deletions ORDER BY created_at, storage_key
    `);
    await this.delete(result.rows.map(({ storage_key }) => storage_key));
  }

  start(intervalMs = 30_000): () => void {
    void this.retryPending().catch(() => undefined);
    const timer = setInterval(() => {
      void this.retryPending().catch(() => undefined);
    }, intervalMs);
    timer.unref();
    return () => {
      clearInterval(timer);
    };
  }

  private async recordFailure(key: string, error: unknown): Promise<void> {
    const errorName = this.errorName(error);
    this.log({ storageKey: key, errorName });
    await this.pool.query(`
      UPDATE article_image_deletions
      SET attempts = attempts + 1, last_error = $2, updated_at = NOW()
      WHERE storage_key = $1
    `, [key, errorName]);
  }

  private errorName(error: unknown): string {
    return error instanceof Error ? error.name : 'UnknownStorageError';
  }
}
