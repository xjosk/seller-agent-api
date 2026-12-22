import {
  createArticleSchema,
  type Article,
  type ArticleStatus,
  type ArticleType,
  type CreateArticleInput,
} from '../../models/article.model.js';
import { storedArticleImagesSchema, type StoredArticleImage } from '../../models/article-image.model.js';
import {
  ArticleIdConflictError,
  ArticleImageLimitError,
  ArticleImageNotFoundError,
  type ArticleImageMutation,
  type ArticleListQuery,
  type ArticlePage,
  type ArticleRepository,
} from './article-repository.js';
import { queryRows, withTransaction, type PostgresPool } from '../database/postgres-database.js';
import { retryTransaction } from '../database/postgres-database.js';
import { effectiveCommitment } from '../reservations/postgres-whatsapp-reservation-repository.js';

export class ArticleReservationConflictError extends Error {}

async function checkReservationCommitment(client: PoolClient, id: string): Promise<void> {
  const [commitment] = await queryRows(client, `
    SELECT 1 FROM whatsapp_reservation_items AS items
    JOIN whatsapp_reservation_orders AS orders USING (folio)
    WHERE items.article_id = $1
      AND (orders.status = 'confirmed' OR ${effectiveCommitment('statement_timestamp()')})
    LIMIT 1
  `, [id]);
  if (commitment) throw new ArticleReservationConflictError('El artículo está apartado o vendido por una reserva');
}
import type { PoolClient } from 'pg';

interface BaseArticleRow {
  readonly id: string;
  readonly type: ArticleType;
  readonly brand: string;
  readonly product_line: string | null;
  readonly generation: string | null;
  readonly model: string;
  readonly variant: string | null;
  readonly description: string | null;
  readonly price_mxn: string;
  readonly status: ArticleStatus;
  readonly effective_status?: ArticleStatus;
  readonly images?: unknown;
  readonly created_at: Date;
  readonly updated_at: Date;
}

interface CellPhoneArticleRow extends BaseArticleRow {
  readonly type: 'cell_phone';
  readonly storage_gb: number | null;
  readonly ram_gb: number | null;
  readonly carrier: 'unlocked' | 'at&t' | 'telcel' | 'movistar' | 'other' | null;
  readonly sim_type: 'esim' | 'sim_tray' | 'both' | null;
  readonly battery_percentage: number | null;
  readonly screen_size_inches: string | null;
}

interface ComputerArticleRow extends BaseArticleRow {
  readonly type: 'computer';
  readonly ram_gb: number | null;
  readonly storage_gb: number | null;
  readonly storage_type: 'ssd' | 'hdd' | 'emmc' | null;
  readonly processor: string | null;
  readonly gpu: string | null;
  readonly screen_size_inches: string | null;
  readonly operating_system: string | null;
  readonly model_year: number | null;
  readonly battery_cycles: number | null;
  readonly battery_percentage: number | null;
}

interface SmartGlassesArticleRow extends BaseArticleRow {
  readonly type: 'smart_glasses';
  readonly connectivity: 'bluetooth' | 'wifi' | 'both' | null;
  readonly camera_resolution: string | null;
  readonly battery_mah: number | null;
  readonly battery_life_hours: string | null;
  readonly storage_gb: number | null;
  readonly has_audio: boolean;
}

type ArticleRow = CellPhoneArticleRow | ComputerArticleRow | SmartGlassesArticleRow;

function mapCommonFields(row: BaseArticleRow) {
  return {
    id: row.id,
    brand: row.brand,
    productLine: row.product_line,
    generation: row.generation,
    model: row.model,
    variant: row.variant,
    description: row.description,
    priceMxn: row.price_mxn,
    status: row.effective_status ?? row.status,
    images: storedArticleImagesSchema.parse(row.images ?? []),
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

function mapNumber(value: string | null): number | null {
  return value === null ? null : Number(value);
}

export function mapArticleRow(row: ArticleRow): Article {
  const common = mapCommonFields(row);
  switch (row.type) {
    case 'cell_phone':
      return {
        ...common,
        type: row.type,
        storageGb: row.storage_gb,
        ramGb: row.ram_gb,
        carrier: row.carrier,
        simType: row.sim_type,
        batteryPercentage: row.battery_percentage,
        screenSizeInches: mapNumber(row.screen_size_inches),
      };
    case 'computer':
      return {
        ...common,
        type: row.type,
        ramGb: row.ram_gb,
        storageGb: row.storage_gb,
        storageType: row.storage_type,
        processor: row.processor,
        gpu: row.gpu,
        screenSizeInches: mapNumber(row.screen_size_inches),
        operatingSystem: row.operating_system,
        modelYear: row.model_year,
        batteryCycles: row.battery_cycles,
        batteryPercentage: row.battery_percentage,
      };
    case 'smart_glasses':
      return {
        ...common,
        type: row.type,
        connectivity: row.connectivity,
        cameraResolution: row.camera_resolution,
        batteryMah: row.battery_mah,
        batteryLifeHours: mapNumber(row.battery_life_hours),
        storageGb: row.storage_gb,
        hasAudio: row.has_audio,
      };
  }
}

const uncommitted = (id: string) => `NOT EXISTS (
  SELECT 1 FROM whatsapp_reservation_items AS items
  JOIN whatsapp_reservation_orders AS orders USING (folio)
  WHERE items.article_id = ${id} AND ${effectiveCommitment('statement_timestamp()')}
)`;

const effectiveArticleStatus = (table: string) => `
  CASE WHEN ${table}.status = 'available' AND NOT ${uncommitted(`${table}.id`)}
    THEN 'reserved'::article_status ELSE ${table}.status END AS effective_status
`;

const filteredArticlesCte = (catalogOnly: boolean) => `
  WITH all_articles AS (
    SELECT id, type, brand, product_line, generation, model, variant, description,
      price_mxn, status, images, created_at, updated_at,
      storage_gb, ram_gb, carrier, sim_type, battery_percentage, screen_size_inches,
      NULL::storage_type AS storage_type, NULL::VARCHAR AS processor, NULL::VARCHAR AS gpu,
      NULL::VARCHAR AS operating_system, NULL::SMALLINT AS model_year, NULL::SMALLINT AS battery_cycles,
      NULL::connectivity_type AS connectivity,
      NULL::VARCHAR AS camera_resolution, NULL::SMALLINT AS battery_mah,
      NULL::NUMERIC AS battery_life_hours, NULL::BOOLEAN AS has_audio
    FROM cell_phone_articles
    UNION ALL
    SELECT id, type, brand, product_line, generation, model, variant, description,
      price_mxn, status, images, created_at, updated_at,
      storage_gb, ram_gb, NULL::mobile_carrier AS carrier,
      NULL::sim_type AS sim_type, battery_percentage, screen_size_inches,
      storage_type, processor, gpu, operating_system, model_year, battery_cycles,
      NULL::connectivity_type AS connectivity,
      NULL::VARCHAR AS camera_resolution, NULL::SMALLINT AS battery_mah,
      NULL::NUMERIC AS battery_life_hours, NULL::BOOLEAN AS has_audio
    FROM computer_articles
    UNION ALL
    SELECT id, type, brand, product_line, generation, model, variant, description,
      price_mxn, status, images, created_at, updated_at,
      storage_gb, NULL::SMALLINT AS ram_gb, NULL::mobile_carrier AS carrier,
      NULL::sim_type AS sim_type,
      NULL::SMALLINT AS battery_percentage, NULL::NUMERIC AS screen_size_inches,
      NULL::storage_type AS storage_type, NULL::VARCHAR AS processor, NULL::VARCHAR AS gpu,
      NULL::VARCHAR AS operating_system, NULL::SMALLINT AS model_year, NULL::SMALLINT AS battery_cycles,
      connectivity, camera_resolution, battery_mah, battery_life_hours, has_audio
    FROM smart_glasses_articles
  )${catalogOnly ? '' : `, administrative_articles AS (
    SELECT all_articles.*, ${effectiveArticleStatus('all_articles')} FROM all_articles
  )`}, filtered_articles AS (
    SELECT * FROM ${catalogOnly ? 'all_articles' : 'administrative_articles'}
    WHERE ($1::TEXT IS NULL OR type = $1)
      AND ($2::article_status IS NULL OR ${catalogOnly ? 'status' : 'effective_status'} = $2)
      AND ($3::TEXT IS NULL OR brand ILIKE '%' || $3 || '%')
      AND ($4::TEXT IS NULL OR model ILIKE '%' || $4 || '%')
      ${catalogOnly ? `AND status = 'available' AND ${uncommitted('all_articles.id')}` : ''}
  )
`;

export const articleTables = {
  cell_phone: 'cell_phone_articles',
  computer: 'computer_articles',
  smart_glasses: 'smart_glasses_articles',
} as const satisfies Record<ArticleType, string>;

export async function findLockedArticle(
  client: PoolClient,
  id: string,
  lock: 'UPDATE' | 'NO KEY UPDATE' | 'SHARE',
): Promise<ArticleRow | null> {
  const rows: ArticleRow[] = [];
  const cellPhones = await client.query<CellPhoneArticleRow>(
    `SELECT *, ${effectiveArticleStatus('cell_phone_articles')} FROM cell_phone_articles WHERE id = $1 FOR ${lock}`,
    [id],
  );
  rows.push(...cellPhones.rows);
  const computers = await client.query<ComputerArticleRow>(
    `SELECT *, ${effectiveArticleStatus('computer_articles')} FROM computer_articles WHERE id = $1 FOR ${lock}`,
    [id],
  );
  rows.push(...computers.rows);
  const smartGlasses = await client.query<SmartGlassesArticleRow>(
    `SELECT *, ${effectiveArticleStatus('smart_glasses_articles')} FROM smart_glasses_articles WHERE id = $1 FOR ${lock}`,
    [id],
  );
  rows.push(...smartGlasses.rows);
  if (rows.length > 1) throw new ArticleIdConflictError(id);
  return rows[0] ?? null;
}

async function enqueueDeletions(client: PoolClient, keys: readonly string[]): Promise<void> {
  for (const key of keys) {
    await client.query(`
      INSERT INTO article_image_deletions (storage_key) VALUES ($1)
      ON CONFLICT (storage_key) DO UPDATE SET updated_at = NOW(), last_error = NULL
    `, [key]);
  }
}

export class PostgresArticleRepository implements ArticleRepository {
  constructor(private readonly pool: PostgresPool) {}

  async create(input: CreateArticleInput): Promise<Article> {
    const article = createArticleSchema.parse(input);
    switch (article.type) {
      case 'cell_phone': {
        const rows = await queryRows<CellPhoneArticleRow>(this.pool, `
          INSERT INTO cell_phone_articles (
            type, brand, product_line, generation, model, variant, description, price_mxn, status,
            storage_gb, ram_gb, carrier, sim_type, battery_percentage, screen_size_inches
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
          RETURNING *
        `, [
          article.type, article.brand, article.productLine ?? null, article.generation ?? null,
          article.model, article.variant ?? null, article.description ?? null, article.priceMxn,
          article.status, article.storageGb ?? null, article.ramGb ?? null, article.carrier ?? null,
          article.simType ?? null, article.batteryPercentage ?? null,
          article.screenSizeInches ?? null,
        ]);
        const row = rows[0];
        if (!row) throw new Error('PostgreSQL did not return the created article');
        return mapArticleRow(row);
      }
      case 'computer': {
        const rows = await queryRows<ComputerArticleRow>(this.pool, `
          INSERT INTO computer_articles (
            type, brand, product_line, generation, model, variant, description, price_mxn, status,
            ram_gb, storage_gb, storage_type, processor, gpu, screen_size_inches, operating_system,
            model_year, battery_cycles, battery_percentage
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19)
          RETURNING *
        `, [
          article.type, article.brand, article.productLine ?? null, article.generation ?? null,
          article.model, article.variant ?? null, article.description ?? null, article.priceMxn,
          article.status, article.ramGb ?? null, article.storageGb ?? null, article.storageType ?? null,
          article.processor ?? null, article.gpu ?? null, article.screenSizeInches ?? null,
          article.operatingSystem ?? null, article.modelYear ?? null, article.batteryCycles ?? null,
          article.batteryPercentage ?? null,
        ]);
        const row = rows[0];
        if (!row) throw new Error('PostgreSQL did not return the created article');
        return mapArticleRow(row);
      }
      case 'smart_glasses': {
        const rows = await queryRows<SmartGlassesArticleRow>(this.pool, `
          INSERT INTO smart_glasses_articles (
            type, brand, product_line, generation, model, variant, description, price_mxn, status,
            connectivity, camera_resolution, battery_mah,
            battery_life_hours, storage_gb, has_audio
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
          RETURNING *
        `, [
          article.type, article.brand, article.productLine ?? null, article.generation ?? null,
          article.model, article.variant ?? null, article.description ?? null, article.priceMxn,
          article.status, article.connectivity ?? null,
          article.cameraResolution ?? null, article.batteryMah ?? null, article.batteryLifeHours ?? null,
          article.storageGb ?? null, article.hasAudio,
        ]);
        const row = rows[0];
        if (!row) throw new Error('PostgreSQL did not return the created article');
        return mapArticleRow(row);
      }
    }
  }

  async findById(id: string, catalogOnly = false): Promise<Article | null> {
    const filter = (table: string) => catalogOnly ? `AND status = 'available' AND ${uncommitted(`${table}.id`)}` : '';
    const select = (table: string) => catalogOnly ? '*' : `*, ${effectiveArticleStatus(table)}`;
    const [cellPhones, computers, smartGlasses] = await Promise.all([
      queryRows<CellPhoneArticleRow>(this.pool, `SELECT ${select('cell_phone_articles')} FROM cell_phone_articles WHERE id = $1 ${filter('cell_phone_articles')}`, [id]),
      queryRows<ComputerArticleRow>(this.pool, `SELECT ${select('computer_articles')} FROM computer_articles WHERE id = $1 ${filter('computer_articles')}`, [id]),
      queryRows<SmartGlassesArticleRow>(this.pool, `SELECT ${select('smart_glasses_articles')} FROM smart_glasses_articles WHERE id = $1 ${filter('smart_glasses_articles')}`, [id]),
    ]);
    const rows: ArticleRow[] = [...cellPhones, ...computers, ...smartGlasses];
    if (rows.length > 1) throw new ArticleIdConflictError(id);
    const row = rows[0];
    return row ? mapArticleRow(row) : null;
  }

  async list(query: ArticleListQuery, catalogOnly = false): Promise<ArticlePage> {
    const page = Math.max(1, Math.trunc(query.page));
    const pageSize = Number.isFinite(query.pageSize)
      ? Math.min(100, Math.max(1, Math.trunc(query.pageSize)))
      : 20;
    const filterValues = [
      query.type ?? null,
      query.status ?? null,
      query.brand ?? null,
      query.model ?? null,
    ];
    const [countRows, rows] = await Promise.all([
      queryRows<{ total: number }>(this.pool,
        `${filteredArticlesCte(catalogOnly)} SELECT COUNT(*)::INT AS total FROM filtered_articles`, filterValues),
      queryRows<ArticleRow>(this.pool, `
        ${filteredArticlesCte(catalogOnly)}
        SELECT * FROM filtered_articles
        ORDER BY created_at DESC, id DESC
        LIMIT $5 OFFSET $6
      `, [...filterValues, pageSize, (page - 1) * pageSize]),
    ]);

    return {
      articles: rows.map(mapArticleRow),
      total: countRows[0]?.total ?? 0,
      page,
      pageSize,
    };
  }

  update(article: Article, options?: { preserveStatus: boolean }): Promise<Article | null> {
    return retryTransaction(this.pool, async (client) => {
      const current = await findLockedArticle(client, article.id, 'UPDATE');
      if (!current || current.type !== article.type) return null;
      // A temporary reservation shown in the panel must not become a manual inventory status.
      const changesStatus = !options?.preserveStatus && article.status !== (current.effective_status ?? current.status);
      if (changesStatus) await checkReservationCommitment(client, article.id);
      const status = changesStatus ? article.status : current.status;
      return this.updateLocked(client, { ...article, status });
    });
  }

  private async updateLocked(client: PoolClient, article: Article): Promise<Article | null> {
    switch (article.type) {
      case 'cell_phone': {
        const rows = await queryRows<CellPhoneArticleRow>(client, `
          UPDATE cell_phone_articles SET
            brand = $2, product_line = $3, generation = $4, model = $5, variant = $6,
            description = $7, price_mxn = $8, status = $9, storage_gb = $10, ram_gb = $11,
            carrier = $12, sim_type = $13, battery_percentage = $14, screen_size_inches = $15
          WHERE id = $1 RETURNING *, ${effectiveArticleStatus('cell_phone_articles')}
        `, [
          article.id, article.brand, article.productLine, article.generation, article.model,
          article.variant, article.description, article.priceMxn, article.status, article.storageGb,
          article.ramGb, article.carrier, article.simType,
          article.batteryPercentage, article.screenSizeInches,
        ]);
        const row = rows[0];
        return row ? mapArticleRow(row) : null;
      }
      case 'computer': {
        const rows = await queryRows<ComputerArticleRow>(client, `
          UPDATE computer_articles SET
            brand = $2, product_line = $3, generation = $4, model = $5, variant = $6,
            description = $7, price_mxn = $8, status = $9, ram_gb = $10, storage_gb = $11,
            storage_type = $12, processor = $13, gpu = $14, screen_size_inches = $15,
            operating_system = $16, model_year = $17, battery_cycles = $18, battery_percentage = $19
          WHERE id = $1 RETURNING *, ${effectiveArticleStatus('computer_articles')}
        `, [
          article.id, article.brand, article.productLine, article.generation, article.model,
          article.variant, article.description, article.priceMxn, article.status, article.ramGb,
          article.storageGb, article.storageType, article.processor, article.gpu, article.screenSizeInches,
          article.operatingSystem, article.modelYear, article.batteryCycles, article.batteryPercentage,
        ]);
        const row = rows[0];
        return row ? mapArticleRow(row) : null;
      }
      case 'smart_glasses': {
        const rows = await queryRows<SmartGlassesArticleRow>(client, `
          UPDATE smart_glasses_articles SET
            brand = $2, product_line = $3, generation = $4, model = $5, variant = $6,
            description = $7, price_mxn = $8, status = $9, connectivity = $10,
            camera_resolution = $11, battery_mah = $12, battery_life_hours = $13,
            storage_gb = $14, has_audio = $15
          WHERE id = $1 RETURNING *, ${effectiveArticleStatus('smart_glasses_articles')}
        `, [
          article.id, article.brand, article.productLine, article.generation, article.model,
          article.variant, article.description, article.priceMxn, article.status, article.connectivity,
          article.cameraResolution, article.batteryMah,
          article.batteryLifeHours, article.storageGb, article.hasAudio,
        ]);
        const row = rows[0];
        return row ? mapArticleRow(row) : null;
      }
    }
  }

  async delete(id: string): Promise<boolean> {
    return (await this.deleteWithImages(id)) !== null;
  }

  async deleteWithImages(id: string): Promise<readonly string[] | null> {
    return retryTransaction(this.pool, async (client) => {
      const row = await findLockedArticle(client, id, 'UPDATE');
      if (!row) return null;
      await checkReservationCommitment(client, id);
      const article = mapArticleRow(row);
      const result = await client.query(`DELETE FROM ${articleTables[article.type]} WHERE id = $1`, [id]);
      if (result.rowCount !== 1) throw new Error('PostgreSQL did not delete the article');
      const keys = article.images.map(({ key }) => key);
      await enqueueDeletions(client, keys);
      return keys;
    });
  }

  async addImage(id: string, image: StoredArticleImage): Promise<Article | null> {
    return withTransaction(this.pool, async (client) => {
      const row = await findLockedArticle(client, id, 'UPDATE');
      if (!row) return null;
      const article = mapArticleRow(row);
      if (article.images.length >= 10) throw new ArticleImageLimitError(id);
      const images = storedArticleImagesSchema.parse([...article.images, image]);
      const updated = await client.query<ArticleRow>(`
        UPDATE ${articleTables[article.type]} SET images = $2::jsonb WHERE id = $1
        RETURNING *, ${effectiveArticleStatus(articleTables[article.type])}
      `, [id, JSON.stringify(images)]);
      const updatedRow = updated.rows[0];
      if (!updatedRow) throw new Error('PostgreSQL did not return the updated article');
      return mapArticleRow(updatedRow);
    });
  }

  async replaceImage(id: string, imageId: string, image: StoredArticleImage): Promise<ArticleImageMutation | null> {
    return withTransaction(this.pool, async (client) => {
      const row = await findLockedArticle(client, id, 'UPDATE');
      if (!row) return null;
      const article = mapArticleRow(row);
      const index = article.images.findIndex(({ id: currentId }) => currentId === imageId);
      const previous = article.images[index];
      if (!previous) throw new ArticleImageNotFoundError(id, imageId);
      const images = storedArticleImagesSchema.parse(article.images.map((current, currentIndex) =>
        currentIndex === index ? image : current));
      const updated = await client.query<ArticleRow>(`
        UPDATE ${articleTables[article.type]} SET images = $2::jsonb WHERE id = $1
        RETURNING *, ${effectiveArticleStatus(articleTables[article.type])}
      `, [id, JSON.stringify(images)]);
      const updatedRow = updated.rows[0];
      if (!updatedRow) throw new Error('PostgreSQL did not return the updated article');
      await enqueueDeletions(client, [previous.key]);
      return { article: mapArticleRow(updatedRow), deletedKeys: [previous.key] };
    });
  }

  async removeImage(id: string, imageId: string): Promise<ArticleImageMutation | null> {
    return withTransaction(this.pool, async (client) => {
      const row = await findLockedArticle(client, id, 'UPDATE');
      if (!row) return null;
      const article = mapArticleRow(row);
      const image = article.images.find(({ id: currentId }) => currentId === imageId);
      if (!image) throw new ArticleImageNotFoundError(id, imageId);
      const images = article.images.filter(({ id: currentId }) => currentId !== imageId);
      const updated = await client.query<ArticleRow>(`
        UPDATE ${articleTables[article.type]} SET images = $2::jsonb WHERE id = $1
        RETURNING *, ${effectiveArticleStatus(articleTables[article.type])}
      `, [id, JSON.stringify(images)]);
      const updatedRow = updated.rows[0];
      if (!updatedRow) throw new Error('PostgreSQL did not return the updated article');
      await enqueueDeletions(client, [image.key]);
      return { article: mapArticleRow(updatedRow), deletedKeys: [image.key] };
    });
  }
}
