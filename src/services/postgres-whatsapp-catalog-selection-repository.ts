import { articleCatalogDate } from './daily-article-catalog.service.js';
import { queryRows, type PostgresPool } from './postgres-database.js';

export interface WhatsAppCatalogSelection {
  readonly catalogDate: string;
  readonly articleIds: readonly string[];
}

export class PostgresWhatsAppCatalogSelectionRepository {
  constructor(
    private readonly pool: PostgresPool,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async save(senderId: string, selection: WhatsAppCatalogSelection): Promise<void> {
    await this.pool.query(`
      INSERT INTO whatsapp_catalog_selections (whatsapp_sender_id, catalog_date, article_ids)
      VALUES ($1, $2, $3)
      ON CONFLICT (whatsapp_sender_id) DO UPDATE
      SET catalog_date = EXCLUDED.catalog_date, article_ids = EXCLUDED.article_ids
      WHERE whatsapp_catalog_selections.catalog_date <= EXCLUDED.catalog_date
    `, [senderId, selection.catalogDate, selection.articleIds]);
  }

  async getCurrent(senderId: string): Promise<WhatsAppCatalogSelection | null> {
    const catalogDate = articleCatalogDate(this.now());
    const [row] = await queryRows<{ article_ids: string[] }>(this.pool, `
      SELECT article_ids FROM whatsapp_catalog_selections
      WHERE whatsapp_sender_id = $1 AND catalog_date = $2
    `, [senderId, catalogDate]);
    return row ? { catalogDate, articleIds: row.article_ids } : null;
  }
}
