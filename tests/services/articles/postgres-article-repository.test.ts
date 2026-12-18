import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ArticleIdConflictError,
  ArticleImageLimitError,
  ArticleImageNotFoundError,
} from '../../../src/services/articles/article-repository.js';
import {
  createPostgresPool,
  migratePostgres,
  withTransaction,
  type PostgresPool,
} from '../../../src/services/database/postgres-database.js';
import {
  mapArticleRow,
  PostgresArticleRepository,
} from '../../../src/services/articles/postgres-article-repository.js';

const databaseUrl = process.env['TEST_DATABASE_URL'];
const describePostgres = databaseUrl ? describe : describe.skip;
let pool: PostgresPool;
let repository: PostgresArticleRepository;

beforeAll(async () => {
  if (!databaseUrl) return;
  pool = createPostgresPool(databaseUrl);
  await migratePostgres(pool);
  repository = new PostgresArticleRepository(pool);
});

afterAll(async () => {
  if (!databaseUrl) return;
  await pool.end();
});

describe('ArticleRepository contracts', () => {
  it('identifies an ambiguous article ID with a domain error', () => {
    const error = new ArticleIdConflictError('42');

    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe('ArticleIdConflictError');
    expect(error.articleId).toBe('42');
    expect(error.message).toBe('Article ID conflict: 42');
  });

  it('maps SQL rows to precise strings, ISO dates and subtype numbers', () => {
    const common = {
      id: '9007199254740993',
      brand: 'Brand',
      product_line: null,
      generation: null,
      model: 'Model',
      variant: null,
      description: null,
      price_mxn: '25999.00',
      status: 'available',
      created_at: new Date('2026-12-15T10:00:00.000Z'),
      updated_at: new Date('2026-12-15T11:00:00.000Z'),
    } as const;

    const cellPhone = mapArticleRow({
      ...common,
      type: 'cell_phone',
      storage_gb: 256,
      ram_gb: 12,
      carrier: 'unlocked',
      sim_type: 'both',
      battery_percentage: 98,
      screen_size_inches: '6.3',
    });
    const computer = mapArticleRow({
      ...common,
      type: 'computer',
      ram_gb: 16,
      storage_gb: 512,
      storage_type: 'ssd',
      processor: 'M4',
      gpu: null,
      screen_size_inches: '13.6',
      operating_system: 'macOS',
      model_year: 2025,
      battery_cycles: 24,
      battery_percentage: 100,
    });
    const smartGlasses = mapArticleRow({
      ...common,
      type: 'smart_glasses',
      connectivity: 'both',
      camera_resolution: null,
      battery_mah: 300,
      battery_life_hours: '4.5',
      storage_gb: 32,
      has_audio: true,
    });

    expect(cellPhone).toMatchObject({
      id: '9007199254740993', priceMxn: '25999.00', screenSizeInches: 6.3,
      createdAt: '2026-12-15T10:00:00.000Z', updatedAt: '2026-12-15T11:00:00.000Z',
    });
    expect(computer).toMatchObject({ type: 'computer', screenSizeInches: 13.6, processor: 'M4' });
    expect(smartGlasses).toMatchObject({ type: 'smart_glasses', batteryLifeHours: 4.5, hasAudio: true });
  });
});

describePostgres('article inheritance migration (requires TEST_DATABASE_URL)', () => {
  it('creates the initial catalog, shared sequence and parent table', async () => {
    const types = await pool.query<{ code: string }>('SELECT code FROM article_types ORDER BY code');
    expect(types.rows.map(({ code }) => code)).toEqual(['cell_phone', 'computer', 'smart_glasses']);

    const sequence = await pool.query<{ data_type: string }>(`
      SELECT data_type FROM information_schema.sequences WHERE sequence_name = 'article_id_seq'
    `);
    expect(sequence.rows[0]?.data_type).toBe('bigint');

    const columns = await pool.query<{ column_name: string }>(`
      SELECT column_name FROM information_schema.columns WHERE table_name = 'articles' ORDER BY ordinal_position
    `);
    expect(columns.rows.map(({ column_name }) => column_name)).toEqual([
      'id', 'type', 'brand', 'product_line', 'generation', 'model', 'variant', 'description',
      'price_mxn', 'status', 'images', 'created_at', 'updated_at',
    ]);

    const removedColumns = await pool.query(`
      SELECT column_name FROM information_schema.columns
      WHERE (table_name, column_name) IN (
        ('cell_phone_articles', 'is_factory_unlocked'),
        ('smart_glasses_articles', 'has_integrated_camera')
      )
    `);
    expect(removedColumns.rows).toEqual([]);
  });

  it('rejects direct parent inserts and accepts only the cell phone type in its child', async () => {
    await expect(pool.query(`
      INSERT INTO articles (type, brand, model, price_mxn) VALUES ('cell_phone', 'Apple', 'iPhone', 100)
    `)).rejects.toMatchObject({ code: '45000' });

    const inserted = await pool.query<{ id: string; carrier: string | null }>(`
      INSERT INTO cell_phone_articles (type, brand, model, price_mxn)
      VALUES ('cell_phone', 'Apple', 'iPhone 17 Pro', 25999)
      RETURNING id::text, carrier
    `);
    expect(inserted.rows[0]?.id).toMatch(/^\d+$/);
    expect(inserted.rows[0]?.carrier).toBeNull();

    await expect(pool.query(`
      INSERT INTO cell_phone_articles (type, brand, model, price_mxn)
      VALUES ('computer', 'Apple', 'MacBook', 28999)
    `)).rejects.toMatchObject({ code: '45000' });
  });

  it('keeps cell phone type immutable and refreshes updated_at in PostgreSQL', async () => {
    const inserted = await pool.query<{ id: string }>(`
      INSERT INTO cell_phone_articles (type, brand, model, price_mxn)
      VALUES ('cell_phone', 'Apple', 'iPhone 17', 19999) RETURNING id::text
    `);
    const id = inserted.rows[0]?.id;

    await expect(pool.query('UPDATE cell_phone_articles SET type = $1 WHERE id = $2', ['computer', id]))
      .rejects.toMatchObject({ code: '45000' });

    const updated = await pool.query<{ updated_at: Date }>(`
      UPDATE cell_phone_articles SET brand = 'Apple Inc.', updated_at = '2000-01-01T00:00:00Z'
      WHERE id = $1 RETURNING updated_at
    `, [id]);
    expect(updated.rows[0]?.updated_at.getUTCFullYear()).toBeGreaterThan(2000);
  });

  it('exposes child rows through articles but not ONLY articles', async () => {
    const model = `Inherited iPhone ${randomUUID()}`;
    await pool.query(`
      INSERT INTO cell_phone_articles (type, brand, model, price_mxn)
      VALUES ('cell_phone', 'Apple', $1, 19999)
    `, [model]);

    const inherited = await pool.query('SELECT 1 FROM articles WHERE model = $1', [model]);
    const parentOnly = await pool.query('SELECT 1 FROM ONLY articles WHERE model = $1', [model]);
    expect(inherited.rowCount).toBe(1);
    expect(parentOnly.rowCount).toBe(0);
  });

  it('declares cell phone PK, FK, indexes and battery bounds explicitly', async () => {
    const constraints = await pool.query<{ constraint_type: string }>(`
      SELECT constraint_type FROM information_schema.table_constraints
      WHERE table_name = 'cell_phone_articles' AND constraint_type IN ('PRIMARY KEY', 'FOREIGN KEY')
    `);
    expect(constraints.rows.map(({ constraint_type }) => constraint_type).sort())
      .toEqual(['FOREIGN KEY', 'PRIMARY KEY']);

    const indexes = await pool.query<{ indexname: string }>(`
      SELECT indexname FROM pg_indexes WHERE tablename = 'cell_phone_articles'
    `);
    expect(indexes.rows.map(({ indexname }) => indexname)).toEqual(expect.arrayContaining([
      'cell_phone_articles_status_idx',
      'cell_phone_articles_brand_model_idx',
      'cell_phone_articles_created_at_id_idx',
    ]));

    await expect(pool.query(`
      INSERT INTO cell_phone_articles (type, brand, model, price_mxn, battery_percentage)
      VALUES ('cell_phone', 'Apple', 'Invalid battery', 19999, 101)
    `)).rejects.toMatchObject({ code: '23514' });
  });

  it('enforces computer type, constraints, indexes and triggers', async () => {
    const inserted = await pool.query<{ id: string }>(`
      INSERT INTO computer_articles (type, brand, model, price_mxn, storage_gb, storage_type)
      VALUES ('computer', 'Apple', 'MacBook Air 13 M4', 28999, 512, 'ssd') RETURNING id::text
    `);
    const id = inserted.rows[0]?.id;
    expect(id).toMatch(/^\d+$/);

    await expect(pool.query(`
      INSERT INTO computer_articles (type, brand, model, price_mxn)
      VALUES ('cell_phone', 'Apple', 'Wrong computer type', 1000)
    `)).rejects.toMatchObject({ code: '45000' });
    await expect(pool.query('UPDATE computer_articles SET type = $1 WHERE id = $2', ['cell_phone', id]))
      .rejects.toMatchObject({ code: '45000' });

    const updated = await pool.query<{ updated_at: Date }>(`
      UPDATE computer_articles SET updated_at = '2000-01-01T00:00:00Z'
      WHERE id = $1 RETURNING updated_at
    `, [id]);
    expect(updated.rows[0]?.updated_at.getUTCFullYear()).toBeGreaterThan(2000);

    const constraints = await pool.query<{ constraint_type: string }>(`
      SELECT constraint_type FROM information_schema.table_constraints
      WHERE table_name = 'computer_articles' AND constraint_type IN ('PRIMARY KEY', 'FOREIGN KEY')
    `);
    expect(constraints.rows.map(({ constraint_type }) => constraint_type).sort())
      .toEqual(['FOREIGN KEY', 'PRIMARY KEY']);

    const indexes = await pool.query<{ indexname: string }>(`
      SELECT indexname FROM pg_indexes WHERE tablename = 'computer_articles'
    `);
    expect(indexes.rows.map(({ indexname }) => indexname)).toEqual(expect.arrayContaining([
      'computer_articles_status_idx',
      'computer_articles_brand_model_idx',
      'computer_articles_created_at_id_idx',
    ]));

    await expect(pool.query(`
      INSERT INTO computer_articles (type, brand, model, price_mxn, battery_percentage)
      VALUES ('computer', 'Apple', 'Invalid computer battery', 19999, -1)
    `)).rejects.toMatchObject({ code: '23514' });
  });

  it('draws identifiers for different child tables from the shared sequence', async () => {
    const cellPhone = await pool.query<{ id: string }>(`
      INSERT INTO cell_phone_articles (type, brand, model, price_mxn)
      VALUES ('cell_phone', 'Apple', 'Sequence phone', 100) RETURNING id::text
    `);
    const computer = await pool.query<{ id: string }>(`
      INSERT INTO computer_articles (type, brand, model, price_mxn)
      VALUES ('computer', 'Apple', 'Sequence computer', 100) RETURNING id::text
    `);
    const cellPhoneId = BigInt(cellPhone.rows[0]?.id ?? '0');
    const computerId = BigInt(computer.rows[0]?.id ?? '0');

    expect(computerId).toBeGreaterThan(cellPhoneId);
    expect(computerId - cellPhoneId).toBe(1n);
  });

  it('enforces smart glasses defaults, constraints, indexes and triggers', async () => {
    const inserted = await pool.query<{
      id: string;
      camera_resolution: string | null;
      has_audio: boolean;
    }>(`
      INSERT INTO smart_glasses_articles (type, brand, model, price_mxn, connectivity)
      VALUES ('smart_glasses', 'Ray-Ban', 'Ray-Ban Meta Wayfarer', 8999, 'both')
      RETURNING id::text, camera_resolution, has_audio
    `);
    const id = inserted.rows[0]?.id;
    expect(inserted.rows[0]).toMatchObject({ camera_resolution: null, has_audio: true });

    await expect(pool.query(`
      INSERT INTO smart_glasses_articles (type, brand, model, price_mxn)
      VALUES ('computer', 'Ray-Ban', 'Wrong glasses type', 1000)
    `)).rejects.toMatchObject({ code: '45000' });
    await expect(pool.query('UPDATE smart_glasses_articles SET type = $1 WHERE id = $2', ['computer', id]))
      .rejects.toMatchObject({ code: '45000' });

    const updated = await pool.query<{ updated_at: Date }>(`
      UPDATE smart_glasses_articles SET updated_at = '2000-01-01T00:00:00Z'
      WHERE id = $1 RETURNING updated_at
    `, [id]);
    expect(updated.rows[0]?.updated_at.getUTCFullYear()).toBeGreaterThan(2000);

    const constraints = await pool.query<{ constraint_type: string }>(`
      SELECT constraint_type FROM information_schema.table_constraints
      WHERE table_name = 'smart_glasses_articles' AND constraint_type IN ('PRIMARY KEY', 'FOREIGN KEY')
    `);
    expect(constraints.rows.map(({ constraint_type }) => constraint_type).sort())
      .toEqual(['FOREIGN KEY', 'PRIMARY KEY']);

    const indexes = await pool.query<{ indexname: string }>(`
      SELECT indexname FROM pg_indexes WHERE tablename = 'smart_glasses_articles'
    `);
    expect(indexes.rows.map(({ indexname }) => indexname)).toEqual(expect.arrayContaining([
      'smart_glasses_articles_status_idx',
      'smart_glasses_articles_brand_model_idx',
      'smart_glasses_articles_created_at_id_idx',
    ]));
  });
});

describePostgres('article image migration (requires TEST_DATABASE_URL)', () => {
  it('inherits the images column, default and checks in every subtype', async () => {
    const tables = ['articles', 'cell_phone_articles', 'computer_articles', 'smart_glasses_articles'];
    for (const table of tables) {
      const column = await pool.query<{ data_type: string; is_nullable: string; column_default: string }>(`
        SELECT data_type, is_nullable, column_default FROM information_schema.columns
        WHERE table_name = $1 AND column_name = 'images'
      `, [table]);
      expect(column.rows[0]).toMatchObject({ data_type: 'jsonb', is_nullable: 'NO' });
      expect(column.rows[0]?.column_default).toContain("'[]'::jsonb");
    }

    const inserted = await pool.query<{ images: unknown[] }>(`
      INSERT INTO computer_articles (type, brand, model, price_mxn)
      VALUES ('computer', 'Image', 'Default images', 100) RETURNING images
    `);
    expect(inserted.rows[0]?.images).toEqual([]);

    for (const images of ['{}', 'null', JSON.stringify(Array.from({ length: 11 }, () => ({})))]) {
      await expect(pool.query(`
        INSERT INTO smart_glasses_articles (type, brand, model, price_mxn, images)
        VALUES ('smart_glasses', 'Image', 'Invalid images', 100, $1::jsonb)
      `, [images])).rejects.toMatchObject({ code: '23514' });
    }
  });

  it('creates an idempotent persistent deletion queue', async () => {
    await pool.query(`
      INSERT INTO article_image_deletions (storage_key) VALUES ('articles/1/pending.webp')
    `);
    await expect(pool.query(`
      INSERT INTO article_image_deletions (storage_key) VALUES ('articles/1/pending.webp')
    `)).rejects.toMatchObject({ code: '23505' });

    const queued = await pool.query<{
      storage_key: string;
      attempts: number;
      last_error: string | null;
      created_at: Date;
      updated_at: Date;
    }>(`SELECT * FROM article_image_deletions WHERE storage_key = 'articles/1/pending.webp'`);
    expect(queued.rows[0]).toMatchObject({
      storage_key: 'articles/1/pending.webp', attempts: 0, last_error: null,
    });
    expect(queued.rows[0]?.created_at).toBeInstanceOf(Date);
    expect(queued.rows[0]?.updated_at).toBeInstanceOf(Date);
    await pool.query(`DELETE FROM article_image_deletions WHERE storage_key = 'articles/1/pending.webp'`);
  });
});

describePostgres('PostgresArticleRepository cell phones (requires TEST_DATABASE_URL)', () => {
  it('creates and finds a complete cell phone with database defaults and timestamps', async () => {
    const created = await repository.create({
      type: 'cell_phone',
      brand: `Apple ${randomUUID()}`,
      productLine: 'iPhone',
      generation: '17',
      model: 'iPhone 17 Pro',
      variant: null,
      description: null,
      priceMxn: '25999.00',
      storageGb: 256,
      ramGb: 12,
      carrier: 'unlocked',
      simType: 'both',
      batteryPercentage: 98,
      screenSizeInches: 6.3,
    });

    expect(created).toMatchObject({
      type: 'cell_phone',
      productLine: 'iPhone',
      variant: null,
      description: null,
      priceMxn: '25999.00',
      status: 'available',
      storageGb: 256,
      ramGb: 12,
      carrier: 'unlocked',
      simType: 'both',
      batteryPercentage: 98,
      screenSizeInches: 6.3,
      images: [],
    });
    expect(created.id).toMatch(/^\d+$/);
    expect(created.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(created.updatedAt).toBe(created.createdAt);
    await expect(repository.findById(created.id)).resolves.toEqual(created);
  });

  it('returns null when the cell phone ID does not exist', async () => {
    await expect(repository.findById('9223372036854775806')).resolves.toBeNull();
  });

  it('creates and finds complete computers and smart glasses', async () => {
    const computer = await repository.create({
      type: 'computer',
      brand: `Apple ${randomUUID()}`,
      productLine: 'MacBook',
      generation: 'M4',
      model: 'MacBook Air 13 M4',
      priceMxn: '28999.00',
      status: 'reserved',
      ramGb: 16,
      storageGb: 512,
      storageType: 'ssd',
      processor: 'Apple M4',
      gpu: 'Apple 10-core GPU',
      screenSizeInches: 13.6,
      operatingSystem: 'macOS',
      modelYear: 2025,
      batteryCycles: 24,
      batteryPercentage: 100,
    });
    const smartGlasses = await repository.create({
      type: 'smart_glasses',
      brand: `Ray-Ban ${randomUUID()}`,
      productLine: 'Ray-Ban Meta',
      model: 'Ray-Ban Meta Wayfarer',
      priceMxn: '8999.00',
      connectivity: 'both',
      cameraResolution: '12MP',
      batteryMah: 300,
      batteryLifeHours: 4.5,
      storageGb: 32,
    });

    expect(computer).toMatchObject({
      type: 'computer', status: 'reserved', processor: 'Apple M4', storageGb: 512,
      screenSizeInches: 13.6, batteryPercentage: 100,
    });
    expect(smartGlasses).toMatchObject({
      type: 'smart_glasses', status: 'available', cameraResolution: '12MP',
      hasAudio: true, batteryLifeHours: 4.5, connectivity: 'both',
    });
    await expect(repository.findById(computer.id)).resolves.toEqual(computer);
    await expect(repository.findById(smartGlasses.id)).resolves.toEqual(smartGlasses);
  });
});

describePostgres('PostgresArticleRepository listing (requires TEST_DATABASE_URL)', () => {
  it('unifies, filters, orders, counts and paginates all child tables', async () => {
    const token = randomUUID();
    const brand = `AcMe-${token}`;
    const first = await repository.create({
      type: 'cell_phone', brand, model: `Phone-${token}`, priceMxn: '100.00',
    });
    const second = await repository.create({
      type: 'cell_phone', brand, model: `Phone-${token}`, priceMxn: '200.00', status: 'sold',
    });
    const third = await repository.create({
      type: 'computer', brand, model: `Computer-${token}`, priceMxn: '300.00',
    });
    await pool.query(`UPDATE articles SET created_at = '2026-12-15T10:00:00Z' WHERE brand = $1`, [brand]);

    const firstPage = await repository.list({ page: 1, pageSize: 2, brand: brand.toUpperCase() });
    expect(firstPage.total).toBe(3);
    expect(firstPage.articles.map(({ id }) => id)).toEqual(
      [first.id, second.id, third.id].sort((left, right) => left < right ? 1 : left > right ? -1 : 0).slice(0, 2),
    );
    expect(firstPage.articles.map(({ type }) => type)).toEqual(expect.arrayContaining(['cell_phone', 'computer']));

    const lastPage = await repository.list({ page: 2, pageSize: 2, brand });
    expect(lastPage.total).toBe(3);
    expect(lastPage.articles).toHaveLength(1);

    const outside = await repository.list({ page: 3, pageSize: 2, brand });
    expect(outside).toEqual({ articles: [], total: 3, page: 3, pageSize: 2 });

    const soldPhones = await repository.list({
      page: 1, pageSize: 20, brand, type: 'cell_phone', status: 'sold',
    });
    expect(soldPhones.total).toBe(1);
    expect(soldPhones.articles[0]?.id).toBe(second.id);

    const modelMatches = await repository.list({
      page: 1, pageSize: 500, model: `computer-${token}`.toUpperCase(),
    });
    expect(modelMatches.total).toBe(1);
    expect(modelMatches.articles[0]?.id).toBe(third.id);
    expect(modelMatches.pageSize).toBe(100);
  });

  it('filters activity by the local day, including creations, updates and midnight boundaries', async () => {
    const brand = `Daily-${randomUUID()}`;
    const articles = await Promise.all([
      repository.create({ type: 'cell_phone', brand, model: 'Created today', priceMxn: '100.00' }),
      repository.create({ type: 'computer', brand, model: 'Updated today', priceMxn: '200.00' }),
      repository.create({ type: 'smart_glasses', brand, model: 'Other day', priceMxn: '300.00' }),
      repository.create({ type: 'cell_phone', brand, model: 'Local midnight', priceMxn: '400.00' }),
      repository.create({ type: 'cell_phone', brand, model: 'Before midnight', priceMxn: '500.00' }),
      repository.create({ type: 'cell_phone', brand, model: 'Next midnight', priceMxn: '600.00' }),
      repository.create({
        type: 'cell_phone', brand, model: 'Reserved today', priceMxn: '700.00', status: 'reserved',
      }),
    ]);
    const timestamps = [
      ['2026-12-01T12:00:00Z', '2026-12-16T12:00:00Z'],
      ['2026-12-01T12:00:00Z', '2026-12-16T18:00:00Z'],
      ['2026-12-15T12:00:00Z', '2026-12-15T18:00:00Z'],
      ['2026-12-16T06:00:00Z', '2026-12-16T06:00:00Z'],
      ['2026-12-16T05:59:59Z', '2026-12-16T05:59:59Z'],
      ['2026-12-17T06:00:00Z', '2026-12-17T06:00:00Z'],
      ['2026-12-16T12:00:00Z', '2026-12-16T12:00:00Z'],
    ];
    await withTransaction(pool, async (client) => {
      await client.query("SET LOCAL session_replication_role = 'replica'");
      for (const [index, article] of articles.entries()) {
        await client.query(
          'UPDATE articles SET created_at = $1, updated_at = $2 WHERE id = $3',
          [...(timestamps[index] ?? []), article.id],
        );
      }
    });

    const result = await repository.list({
      page: 1,
      pageSize: 20,
      brand,
      status: 'available',
      activityDay: { date: '2026-12-16', timeZone: 'America/Mexico_City' },
    });

    expect(result.total).toBe(3);
    expect(result.articles.map(({ id }) => id)).toEqual(expect.arrayContaining([
      articles[0].id, articles[1].id, articles[3].id,
    ]));
    expect(result.articles.map(({ id }) => id)).not.toEqual(expect.arrayContaining([
      articles[2].id, articles[4].id, articles[5].id,
    ]));

    const updatedComputers = await repository.list({
      page: 1,
      pageSize: 20,
      brand,
      status: 'available',
      type: 'computer',
      model: 'updated',
      activityDay: { date: '2026-12-16', timeZone: 'America/Mexico_City' },
    });
    expect(updatedComputers.total).toBe(1);
    expect(updatedComputers.articles[0]?.id).toBe(articles[1].id);
  });
});

describePostgres('PostgresArticleRepository mutations (requires TEST_DATABASE_URL)', () => {
  it('updates a complete cell phone while preserving immutable fields', async () => {
    const original = await repository.create({
      type: 'cell_phone', brand: `Update ${randomUUID()}`, model: 'iPhone 17', priceMxn: '1000.00',
      storageGb: 128,
    });
    const updated = await repository.update({
      ...original,
      brand: 'Updated brand',
      description: 'Updated description',
      priceMxn: '900.00',
      status: 'reserved',
      storageGb: 256,
      createdAt: '2000-01-01T00:00:00.000Z',
      updatedAt: '2000-01-01T00:00:00.000Z',
    });

    expect(updated).toMatchObject({
      id: original.id,
      type: original.type,
      createdAt: original.createdAt,
      brand: 'Updated brand',
      description: 'Updated description',
      priceMxn: '900.00',
      status: 'reserved',
      storageGb: 256,
    });
    expect(updated?.updatedAt).not.toBe(original.updatedAt);
    expect(updated?.images).toEqual([]);
    expect(updated?.updatedAt.startsWith('2000-')).toBe(false);
    await expect(repository.findById(original.id)).resolves.toEqual(updated);
  });

  it('updates computer and smart-glasses-specific fields', async () => {
    const computer = await repository.create({
      type: 'computer', brand: `Update ${randomUUID()}`, model: 'MacBook', priceMxn: '1000.00',
    });
    const glasses = await repository.create({
      type: 'smart_glasses', brand: `Update ${randomUUID()}`, model: 'Glasses', priceMxn: '1000.00',
    });

    assert(computer.type === 'computer');
    assert(glasses.type === 'smart_glasses');
    await expect(repository.update({ ...computer, processor: 'M4', batteryPercentage: 88 }))
      .resolves.toMatchObject({ processor: 'M4', batteryPercentage: 88 });
    await expect(repository.update({ ...glasses, cameraResolution: 'unknown', hasAudio: false, batteryLifeHours: 5 }))
      .resolves.toMatchObject({ cameraResolution: 'unknown', hasAudio: false, batteryLifeHours: 5 });
  });

  it('returns null when updating an article that does not exist', async () => {
    const original = await repository.create({
      type: 'cell_phone', brand: `Missing ${randomUUID()}`, model: 'Missing', priceMxn: '100.00',
    });

    await expect(repository.update({ ...original, id: '9223372036854775806' })).resolves.toBeNull();
  });

  it('deletes only one child row and reports subsequent deletes as false', async () => {
    const original = await repository.create({
      type: 'smart_glasses', brand: `Delete ${randomUUID()}`, model: 'Delete me', priceMxn: '100.00',
    });

    await expect(repository.delete(original.id)).resolves.toBe(true);
    await expect(repository.findById(original.id)).resolves.toBeNull();
    await expect(repository.delete(original.id)).resolves.toBe(false);
  });
});

describePostgres('PostgresArticleRepository image transactions (requires TEST_DATABASE_URL)', () => {
  const makeImage = (articleId: string, id = randomUUID()) => ({
    id,
    key: `articles/${articleId}/${id}.webp`,
    url: `http://localhost:9000/seller-agent-articles/articles/${articleId}/${id}.webp`,
    width: 1600,
    height: 1200,
  });

  it('adds images atomically and serializes concurrent appends with row locks', async () => {
    const created = await repository.create({
      type: 'cell_phone', brand: `Images ${randomUUID()}`, model: 'Concurrent', priceMxn: '100.00',
    });
    const first = makeImage(created.id);
    const second = makeImage(created.id);
    await Promise.all([repository.addImage(created.id, first), repository.addImage(created.id, second)]);
    const found = await repository.findById(created.id);
    expect(found?.images).toHaveLength(2);
    expect(found?.images.map(({ id }) => id)).toEqual(expect.arrayContaining([first.id, second.id]));
  });

  it('replaces and removes only the requested image and queues old keys in the same transaction', async () => {
    const created = await repository.create({
      type: 'computer', brand: `Images ${randomUUID()}`, model: 'Lifecycle', priceMxn: '100.00',
    });
    const first = makeImage(created.id);
    const second = makeImage(created.id);
    await repository.addImage(created.id, first);
    await repository.addImage(created.id, second);
    const replacement = makeImage(created.id);

    const replaced = await repository.replaceImage(created.id, first.id, replacement);
    expect(replaced?.article.images.map(({ id }) => id)).toEqual([replacement.id, second.id]);
    expect(replaced?.deletedKeys).toEqual([first.key]);

    const removed = await repository.removeImage(created.id, second.id);
    expect(removed?.article.images.map(({ id }) => id)).toEqual([replacement.id]);
    expect(removed?.deletedKeys).toEqual([second.key]);
    const pending = await pool.query<{ storage_key: string }>(`
      SELECT storage_key FROM article_image_deletions WHERE storage_key = ANY($1) ORDER BY storage_key
    `, [[first.key, second.key]]);
    expect(pending.rows.map(({ storage_key }) => storage_key)).toEqual([first.key, second.key].sort());

    await expect(repository.removeImage(created.id, second.id)).rejects.toBeInstanceOf(ArticleImageNotFoundError);
    await pool.query('DELETE FROM article_image_deletions WHERE storage_key = ANY($1)', [[first.key, second.key]]);
  });

  it('enforces ten images and queues every key when deleting an article', async () => {
    const created = await repository.create({
      type: 'smart_glasses', brand: `Images ${randomUUID()}`, model: 'Limit', priceMxn: '100.00',
    });
    const images = Array.from({ length: 10 }, () => makeImage(created.id));
    for (const image of images) await repository.addImage(created.id, image);
    await expect(repository.addImage(created.id, makeImage(created.id)))
      .rejects.toBeInstanceOf(ArticleImageLimitError);

    await expect(repository.deleteWithImages(created.id)).resolves.toEqual(images.map(({ key }) => key));
    expect(await repository.findById(created.id)).toBeNull();
    const pending = await pool.query('SELECT storage_key FROM article_image_deletions WHERE storage_key = ANY($1)',
      [images.map(({ key }) => key)]);
    expect(pending.rowCount).toBe(10);
    await pool.query('DELETE FROM article_image_deletions WHERE storage_key = ANY($1)', [images.map(({ key }) => key)]);
  });
});

describePostgres('article database edge cases (requires TEST_DATABASE_URL)', () => {
  it('rejects ambiguous IDs without selecting, updating or deleting multiple rows', async () => {
    const original = await repository.create({
      type: 'cell_phone', brand: `Conflict ${randomUUID()}`, model: 'Conflict phone', priceMxn: '100.00',
    });
    await pool.query(`
      INSERT INTO computer_articles (id, type, brand, model, price_mxn)
      VALUES ($1, 'computer', 'Conflict', 'Conflict computer', 200)
    `, [original.id]);

    await expect(repository.findById(original.id)).rejects.toBeInstanceOf(ArticleIdConflictError);
    await expect(repository.update({ ...original, description: 'Must not update' }))
      .rejects.toBeInstanceOf(ArticleIdConflictError);
    await expect(repository.delete(original.id)).rejects.toBeInstanceOf(ArticleIdConflictError);

    const cellPhones = await pool.query<{ description: string | null }>(
      'SELECT description FROM cell_phone_articles WHERE id = $1', [original.id],
    );
    const computers = await pool.query('SELECT 1 FROM computer_articles WHERE id = $1', [original.id]);
    expect(cellPhones.rows[0]?.description).toBeNull();
    expect(computers.rowCount).toBe(1);

    await pool.query('DELETE FROM cell_phone_articles WHERE id = $1', [original.id]);
    await pool.query('DELETE FROM computer_articles WHERE id = $1', [original.id]);
  });

  it('enforces positive prices and NUMERIC precision in PostgreSQL', async () => {
    for (const price of [0, -1]) {
      await expect(pool.query(`
        INSERT INTO cell_phone_articles (type, brand, model, price_mxn)
        VALUES ('cell_phone', 'Invalid', 'Invalid price', $1)
      `, [price])).rejects.toMatchObject({ code: '23514' });
    }

    await expect(pool.query(`
      INSERT INTO cell_phone_articles (type, brand, model, price_mxn)
      VALUES ('cell_phone', 'Invalid', 'Excessive price', 100000000)
    `)).rejects.toMatchObject({ code: '22003' });
  });

  it('returns every subtype through the parent and none through ONLY the parent', async () => {
    const brand = `Hierarchy ${randomUUID()}`;
    await repository.create({ type: 'cell_phone', brand, model: 'Phone', priceMxn: '100.00' });
    await repository.create({ type: 'computer', brand, model: 'Computer', priceMxn: '200.00' });
    await repository.create({ type: 'smart_glasses', brand, model: 'Glasses', priceMxn: '300.00' });

    const inherited = await pool.query<{ type: string }>(
      'SELECT type FROM articles WHERE brand = $1 ORDER BY type', [brand],
    );
    const parentOnly = await pool.query('SELECT 1 FROM ONLY articles WHERE brand = $1', [brand]);
    expect(inherited.rows.map(({ type }) => type)).toEqual(['cell_phone', 'computer', 'smart_glasses']);
    expect(parentOnly.rowCount).toBe(0);
  });
});
