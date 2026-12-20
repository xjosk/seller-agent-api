import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createPostgresPool, migratePostgres } from '../../../src/services/database/postgres-database.js';
import { PostgresWhatsAppCatalogSelectionRepository } from '../../../src/services/whatsapp/postgres-whatsapp-catalog-selection-repository.js';

const databaseUrl = process.env['TEST_DATABASE_URL'];
const describePostgres = databaseUrl ? describe : describe.skip;

describePostgres('WhatsApp catalog selection persistence (requires TEST_DATABASE_URL)', () => {
  it('stores the latest page separately from numbers across restarts, replacement, and midnight', async () => {
    if (!databaseUrl) return;
    const pool = createPostgresPool(databaseUrl);
    const sender = randomUUID();
    let now = new Date('2026-12-17T05:59:59Z');
    const clock = () => now;
    const list = { catalogDate: '2026-12-16', articleIds: ['42', '7'], numberedArticleIds: ['42', '7'] };
    try {
      await migratePostgres(pool);
      const repository = new PostgresWhatsAppCatalogSelectionRepository(pool, clock);
      await repository.allocateNumbers(sender, list.catalogDate, list.articleIds);
      await expect(repository.getCurrent(sender)).resolves.toBeNull();
      await repository.save(sender, list);

      const restarted = new PostgresWhatsAppCatalogSelectionRepository(pool, clock);
      await expect(restarted.getCurrent(sender)).resolves.toEqual(list);

      const replacement = { ...list, articleIds: ['7', '42'] };
      await restarted.save(sender, replacement);
      await expect(repository.getCurrent(sender)).resolves.toEqual(replacement);
      await Promise.all([
        repository.allocateNumbers(sender, list.catalogDate, ['8', '8', '42']),
        restarted.allocateNumbers(sender, list.catalogDate, ['9', '7']),
      ]);
      const numbered = await restarted.getCurrent(sender);
      expect(numbered?.articleIds).toEqual(replacement.articleIds);
      expect(numbered?.numberedArticleIds?.slice(0, 2)).toEqual(['42', '7']);
      expect(numbered?.numberedArticleIds?.slice(2).sort()).toEqual(['8', '9']);
      await expect(repository.allocateNumbers(sender, list.catalogDate, ['7', '8'])).resolves.toEqual(numbered?.numberedArticleIds);

      now = new Date('2026-12-17T06:00:00Z');
      await expect(restarted.getCurrent(sender)).resolves.toBeNull();
      await expect(restarted.allocateNumbers(sender, '2026-12-17', ['7'])).resolves.toEqual(['7']);
    } finally {
      try {
        await pool.query('DELETE FROM whatsapp_catalog_pages WHERE whatsapp_sender_id = $1', [sender]);
        await pool.query('DELETE FROM whatsapp_catalog_numbering WHERE whatsapp_sender_id = $1', [sender]);
      } finally {
        await pool.end();
      }
    }
  });
});
