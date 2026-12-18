import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createPostgresPool, migratePostgres } from '../../../src/services/database/postgres-database.js';
import { PostgresWhatsAppCatalogSelectionRepository } from '../../../src/services/whatsapp/postgres-whatsapp-catalog-selection-repository.js';

const databaseUrl = process.env['TEST_DATABASE_URL'];
const describePostgres = databaseUrl ? describe : describe.skip;

describePostgres('WhatsApp catalog selection persistence (requires TEST_DATABASE_URL)', () => {
  it('reads a legacy list and protects persisted follow-ups across restarts, replacement, and midnight', async () => {
    if (!databaseUrl) return;
    const pool = createPostgresPool(databaseUrl);
    const sender = randomUUID();
    let now = new Date('2026-12-17T05:59:59Z');
    const clock = () => now;
    const list = { catalogDate: '2026-12-16', articleIds: ['42', '7'] };
    try {
      await migratePostgres(pool);
      await pool.query(`
        INSERT INTO whatsapp_catalog_selections (whatsapp_sender_id, catalog_date, article_ids)
        VALUES ($1, $2, $3)
      `, [sender, list.catalogDate, list.articleIds]);

      const repository = new PostgresWhatsAppCatalogSelectionRepository(pool, clock);
      await expect(repository.getCurrent(sender)).resolves.toEqual(list);
      const offer = { ...list, pendingStep: 'offer_photo', selectedArticleId: '7' } as const;
      await expect(repository.updateFollowUp(sender, list, offer)).resolves.toBe(true);

      const restarted = new PostgresWhatsAppCatalogSelectionRepository(pool, clock);
      await expect(restarted.getCurrent(sender)).resolves.toEqual(offer);
      const consumed = await Promise.all([
        repository.updateFollowUp(sender, offer, {}),
        restarted.updateFollowUp(sender, offer, {}),
      ]);
      expect(consumed.filter(Boolean)).toHaveLength(1);

      await repository.updateFollowUp(sender, list, offer);
      const replacement = { ...list, articleIds: ['7', '42'] };
      await restarted.save(sender, replacement);
      await expect(repository.updateFollowUp(sender, offer, {})).resolves.toBe(false);
      await expect(repository.getCurrent(sender)).resolves.toEqual(replacement);
      await repository.updateFollowUp(sender, replacement, { pendingStep: 'choose_detail_number' });

      now = new Date('2026-12-17T06:00:00Z');
      await expect(restarted.getCurrent(sender)).resolves.toBeNull();
      await expect(restarted.updateFollowUp(sender, replacement, offer)).resolves.toBe(false);
    } finally {
      try {
        await pool.query('DELETE FROM whatsapp_catalog_selections WHERE whatsapp_sender_id = $1', [sender]);
      } finally {
        await pool.end();
      }
    }
  });
});
