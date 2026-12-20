import { articleCatalogDate } from '../articles/catalog/daily-article-catalog.service.js';
import { queryRows, type PostgresPool } from '../database/postgres-database.js';

export interface WhatsAppCatalogSelection {
  readonly catalogDate: string;
  readonly articleIds: readonly string[];
  readonly numberedArticleIds?: readonly string[];
}

interface WhatsAppCatalogSelectionRow {
  article_ids: string[];
  numbered_article_ids: string[];
}

export class PostgresWhatsAppCatalogSelectionRepository {
  constructor(
    private readonly pool: PostgresPool,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async allocateNumbers(senderId: string, catalogDate: string, articleIds: readonly string[]): Promise<readonly string[]> {
    const [row] = await queryRows<Pick<WhatsAppCatalogSelectionRow, 'numbered_article_ids'>>(this.pool, `
      INSERT INTO whatsapp_catalog_numbering (whatsapp_sender_id, catalog_date, numbered_article_ids)
      VALUES ($1, $2, ARRAY(
        SELECT id FROM unnest($3::text[]) WITH ORDINALITY AS candidate(id, position)
        GROUP BY id ORDER BY min(position)
      ))
      ON CONFLICT (whatsapp_sender_id, catalog_date) DO UPDATE
      SET numbered_article_ids = whatsapp_catalog_numbering.numbered_article_ids || ARRAY(
        SELECT id FROM unnest(EXCLUDED.numbered_article_ids) WITH ORDINALITY AS candidate(id, position)
        WHERE id <> ALL(whatsapp_catalog_numbering.numbered_article_ids)
        ORDER BY position
      )
      RETURNING numbered_article_ids
    `, [senderId, catalogDate, articleIds]);
    if (!row) throw new Error('PostgreSQL did not return the catalog numbering');
    return row.numbered_article_ids;
  }

  async save(senderId: string, selection: WhatsAppCatalogSelection): Promise<void> {
    await this.pool.query(`
      INSERT INTO whatsapp_catalog_pages (whatsapp_sender_id, catalog_date, article_ids)
      VALUES ($1, $2, $3)
      ON CONFLICT (whatsapp_sender_id) DO UPDATE
      SET catalog_date = EXCLUDED.catalog_date,
          article_ids = EXCLUDED.article_ids
    `, [senderId, selection.catalogDate, selection.articleIds]);
  }

  async getCurrent(senderId: string): Promise<WhatsAppCatalogSelection | null> {
    const catalogDate = articleCatalogDate(this.now());
    const [row] = await queryRows<WhatsAppCatalogSelectionRow>(this.pool, `
      SELECT article_ids, numbered_article_ids
      FROM whatsapp_catalog_pages
      JOIN whatsapp_catalog_numbering USING (whatsapp_sender_id, catalog_date)
      WHERE whatsapp_sender_id = $1 AND catalog_date = $2
    `, [senderId, catalogDate]);
    if (!row) return null;

    return {
      catalogDate,
      articleIds: row.article_ids,
      numberedArticleIds: row.numbered_article_ids,
    };
  }
}
