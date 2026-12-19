import { articleCatalogDate } from '../articles/catalog/daily-article-catalog.service.js';
import { queryRows, type PostgresPool } from '../database/postgres-database.js';

export type WhatsAppCatalogPendingStep =
  | 'choose_action'
  | 'choose_detail_number'
  | 'choose_add_number'
  | 'offer_photo';

export interface WhatsAppCatalogSelection {
  readonly catalogDate: string;
  readonly articleIds: readonly string[];
  readonly pendingStep?: WhatsAppCatalogPendingStep;
  readonly selectedArticleId?: string;
}

export type WhatsAppCatalogFollowUp = Pick<WhatsAppCatalogSelection, 'pendingStep' | 'selectedArticleId'>;

interface WhatsAppCatalogSelectionRow {
  article_ids: string[];
  pending_step: WhatsAppCatalogPendingStep | null;
  selected_article_id: string | null;
}

export class PostgresWhatsAppCatalogSelectionRepository {
  constructor(
    private readonly pool: PostgresPool,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async save(senderId: string, selection: WhatsAppCatalogSelection): Promise<void> {
    await this.pool.query(`
      INSERT INTO whatsapp_catalog_selections (
        whatsapp_sender_id, catalog_date, article_ids, pending_step, selected_article_id
      )
      VALUES ($1, $2, $3, $4, $5)
      ON CONFLICT (whatsapp_sender_id) DO UPDATE
      SET catalog_date = EXCLUDED.catalog_date,
          article_ids = EXCLUDED.article_ids,
          pending_step = EXCLUDED.pending_step,
          selected_article_id = EXCLUDED.selected_article_id
      WHERE whatsapp_catalog_selections.catalog_date <= EXCLUDED.catalog_date
    `, [
      senderId,
      selection.catalogDate,
      selection.articleIds,
      selection.pendingStep ?? null,
      selection.selectedArticleId ?? null,
    ]);
  }

  async getCurrent(senderId: string): Promise<WhatsAppCatalogSelection | null> {
    const catalogDate = articleCatalogDate(this.now());
    const [row] = await queryRows<WhatsAppCatalogSelectionRow>(this.pool, `
      SELECT article_ids, pending_step, selected_article_id FROM whatsapp_catalog_selections
      WHERE whatsapp_sender_id = $1 AND catalog_date = $2
    `, [senderId, catalogDate]);
    if (!row) return null;

    return {
      catalogDate,
      articleIds: row.article_ids,
      ...(row.pending_step !== null ? { pendingStep: row.pending_step } : {}),
      ...(row.selected_article_id !== null ? { selectedArticleId: row.selected_article_id } : {}),
    };
  }

  async updateFollowUp(
    senderId: string,
    current: WhatsAppCatalogSelection,
    next: WhatsAppCatalogFollowUp,
  ): Promise<boolean> {
    if (current.catalogDate !== articleCatalogDate(this.now())) return false;

    const [row] = await queryRows<{ whatsapp_sender_id: string }>(this.pool, `
      UPDATE whatsapp_catalog_selections
      SET pending_step = $6, selected_article_id = $7
      WHERE whatsapp_sender_id = $1 AND catalog_date = $2 AND article_ids = $3
        AND pending_step IS NOT DISTINCT FROM $4
        AND selected_article_id IS NOT DISTINCT FROM $5
      RETURNING whatsapp_sender_id
    `, [
      senderId,
      current.catalogDate,
      current.articleIds,
      current.pendingStep ?? null,
      current.selectedArticleId ?? null,
      next.pendingStep ?? null,
      next.selectedArticleId ?? null,
    ]);
    return row !== undefined;
  }
}
