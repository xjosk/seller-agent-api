import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../src/app.js';
import type { Article } from '../../src/models/article.model.js';
import type { ArticlePage } from '../../src/services/articles/article-repository.js';
import type {
  AdminAuthenticationResult,
  AdminAuthService,
} from '../../src/services/auth/admin-auth.service.js';
import {
  ArticleAdministrationService,
  type ArticleAuditEvent,
} from '../../src/services/articles/article-administration.service.js';
import { PostgresArticleRepository } from '../../src/services/articles/postgres-article-repository.js';
import {
  createPostgresPool,
  migratePostgres,
  type PostgresPool,
} from '../../src/services/database/postgres-database.js';

const databaseUrl = process.env['TEST_DATABASE_URL'];
const describePostgres = databaseUrl ? describe : describe.skip;
const fixture = randomUUID();
const brand = `IT ${fixture}`;
const createdIds = new Set<string>();
let authenticationResult: AdminAuthenticationResult = {
  status: 'authenticated', actor: 'integration-admin@example.com',
};
let pool: PostgresPool;
let audit: ReturnType<typeof vi.fn<(event: ArticleAuditEvent) => void>>;
let app: ReturnType<typeof createApp>;

beforeAll(async () => {
  if (!databaseUrl) return;
  pool = createPostgresPool(databaseUrl);
  await migratePostgres(pool);
  const repository = new PostgresArticleRepository(pool);
  audit = vi.fn<(event: ArticleAuditEvent) => void>();
  const administration = new ArticleAdministrationService(repository, () => new Date(), audit);
  const authentication = {
    authenticate: () => Promise.resolve(authenticationResult),
  } as unknown as AdminAuthService;
  app = createApp({
    whatsApp: { verifyToken: 'test', appSecret: 'test' },
    articleAdmin: { administration, authentication },
  });
});

beforeEach(() => {
  authenticationResult = { status: 'authenticated', actor: 'integration-admin@example.com' };
  audit.mockClear();
});

afterEach(async () => {
  if (!databaseUrl) return;
  const ids = [...createdIds];
  if (ids.length > 0) {
    await pool.query('DELETE FROM cell_phone_articles WHERE id = ANY($1::BIGINT[])', [ids]);
    await pool.query('DELETE FROM computer_articles WHERE id = ANY($1::BIGINT[])', [ids]);
    await pool.query('DELETE FROM smart_glasses_articles WHERE id = ANY($1::BIGINT[])', [ids]);
  }
  createdIds.clear();
});

afterAll(async () => {
  if (!databaseUrl) return;
  await pool.end();
});

function remember(article: Article): Article {
  createdIds.add(article.id);
  return article;
}

describePostgres('article administration PostgreSQL integration (requires TEST_DATABASE_URL)', () => {
  it('supports polymorphic CRUD, exact and partial filters, pagination and audit events', async () => {
    const cellPhoneResponse = await request(app).post('/api/admin/articles').send({
      type: 'cell_phone', brand, productLine: 'iPhone', generation: '17',
      model: `iPhone ${fixture}`, variant: 'PRO', description: 'Equipo liberado', priceMxn: '25999.00',
      storageGb: 256, ramGb: 12, carrier: 'unlocked',
      simType: 'both', batteryPercentage: 98, screenSizeInches: 6.3,
    }).expect(201);
    const cellPhone = remember(cellPhoneResponse.body as Article);
    expect(cellPhone).toMatchObject({
      type: 'cell_phone', status: 'available', priceMxn: '25999.00', carrier: 'unlocked',
    });
    expect(cellPhone).not.toHaveProperty('isFactoryUnlocked');
    expect(cellPhone.id).toMatch(/^[1-9]\d*$/);
    expect(cellPhone.createdAt).toEqual(expect.any(String));
    expect(cellPhone.updatedAt).toEqual(expect.any(String));

    const computer = remember((await request(app).post('/api/admin/articles').send({
      type: 'computer', brand, productLine: 'MacBook', generation: 'M4',
      model: `MacBook ${fixture}`, variant: 'Air', priceMxn: '28999.00', status: 'sold',
      ramGb: 16, storageGb: 512, storageType: 'ssd', processor: 'Apple M4',
      gpu: 'Apple 10-core GPU', screenSizeInches: 13.6, operatingSystem: 'macOS',
      modelYear: 2025, batteryCycles: 24, batteryPercentage: 100,
    }).expect(201)).body as Article);
    const smartGlasses = remember((await request(app).post('/api/admin/articles').send({
      type: 'smart_glasses', brand, productLine: 'Ray-Ban Meta', generation: '2nd gen',
      model: `Wayfarer ${fixture}`, priceMxn: '8999.00', connectivity: 'both',
      cameraResolution: '12MP', batteryMah: 300,
      batteryLifeHours: 4, storageGb: 32, hasAudio: true,
    }).expect(201)).body as Article);

    await request(app).get(`/api/admin/articles/${cellPhone.id}`).expect(200, cellPhone);
    await request(app).get(`/api/admin/articles/${computer.id}`).expect(200, computer);
    await request(app).get(`/api/admin/articles/${smartGlasses.id}`).expect(200, smartGlasses);
    await request(app).get('/api/admin/articles/9223372036854775807')
      .expect(404, { error: 'Article not found' });

    const all = await request(app).get('/api/admin/articles').query({ brand: brand.toLowerCase() }).expect(200);
    expect(all.body).toMatchObject({ total: 3, page: 1, pageSize: 20 });
    expect((all.body as ArticlePage).articles).toHaveLength(3);
    const byType = await request(app).get('/api/admin/articles')
      .query({ brand, type: 'cell_phone' }).expect(200);
    const byTypePage = byType.body as ArticlePage;
    expect(byTypePage.total).toBe(1);
    expect(byTypePage.articles[0]?.id).toBe(cellPhone.id);
    const byStatus = await request(app).get('/api/admin/articles')
      .query({ brand, status: 'available' }).expect(200);
    expect((byStatus.body as ArticlePage).total).toBe(2);
    const byModel = await request(app).get('/api/admin/articles')
      .query({ brand, model: 'macbook' }).expect(200);
    const byModelPage = byModel.body as ArticlePage;
    expect(byModelPage.total).toBe(1);
    expect(byModelPage.articles[0]?.id).toBe(computer.id);
    const secondPage = await request(app).get('/api/admin/articles')
      .query({ brand, page: 2, pageSize: 2 }).expect(200);
    expect(secondPage.body).toMatchObject({ total: 3, page: 2, pageSize: 2 });
    expect((secondPage.body as ArticlePage).articles).toHaveLength(1);
    const outside = await request(app).get('/api/admin/articles')
      .query({ brand, page: 9, pageSize: 2 }).expect(200);
    expect(outside.body).toMatchObject({ articles: [], total: 3, page: 9, pageSize: 2 });

    const updatedResponse = await request(app).patch(`/api/admin/articles/${cellPhone.id}`).send({
      type: 'cell_phone', status: 'unavailable', priceMxn: '24999.00', description: null, carrier: null,
    }).expect(200);
    const updated = updatedResponse.body as Article;
    expect(updated).toMatchObject({
      id: cellPhone.id, type: 'cell_phone', createdAt: cellPhone.createdAt,
      status: 'unavailable', priceMxn: '24999.00', description: null, carrier: null,
    });
    expect(updated.updatedAt).not.toBe(cellPhone.updatedAt);
    const unavailable = await request(app).get('/api/admin/articles')
      .query({ brand, status: 'unavailable' }).expect(200);
    expect(unavailable.body).toMatchObject({ articles: [updated], total: 1 });
    await request(app).patch(`/api/admin/articles/${cellPhone.id}`)
      .send({ type: 'computer', status: 'sold' })
      .expect(409, { error: 'Article type cannot be changed' });
    await request(app).get(`/api/admin/articles/${cellPhone.id}`).expect(200, updated);

    await request(app).delete(`/api/admin/articles/${cellPhone.id}`).expect(204);
    await request(app).delete(`/api/admin/articles/${cellPhone.id}`)
      .expect(404, { error: 'Article not found' });

    expect(audit).toHaveBeenCalledTimes(5);
    expect(audit.mock.calls.map(([event]) => event)).toEqual(expect.arrayContaining([
      expect.objectContaining({ action: 'create', articleType: 'cell_phone', result: 'success' }),
      expect.objectContaining({ action: 'create', articleType: 'computer', result: 'success' }),
      expect.objectContaining({ action: 'create', articleType: 'smart_glasses', result: 'success' }),
      expect.objectContaining({ action: 'update', articleId: cellPhone.id, result: 'success' }),
      expect.objectContaining({ action: 'delete', articleId: cellPhone.id, result: 'success' }),
    ]));
    for (const [event] of audit.mock.calls) {
      expect(event.actor).toBe('integration-admin@example.com');
      expect(typeof event.timestamp).toBe('string');
      expect(event.result).toBe('success');
    }
  });

  it.each([undefined, null, 'unknown', '12MP'])('persists and partially edits camera resolution %s', async (resolution) => {
    const created = remember((await request(app).post('/api/admin/articles').send({
      type: 'smart_glasses', brand, model: `Camera ${fixture}`, priceMxn: '8999.00',
      cameraResolution: resolution,
    }).expect(201)).body as Article);
    const path = `/api/admin/articles/${created.id}`;
    expect(created).toMatchObject({ cameraResolution: resolution ?? null });
    expect(created).not.toHaveProperty('hasIntegratedCamera');
    await request(app).get(path).expect(200, created);

    const unchanged = await request(app).patch(path)
      .send({ type: 'smart_glasses', hasAudio: false }).expect(200);
    expect(unchanged.body).toMatchObject({ cameraResolution: resolution ?? null, hasAudio: false });

    const newResolution = resolution === '12MP' ? null : '12MP';
    const updated = await request(app).patch(path)
      .send({ type: 'smart_glasses', cameraResolution: newResolution }).expect(200);
    expect(updated.body).toMatchObject({ cameraResolution: newResolution });
    await request(app).get(path).expect(200, updated.body);
  });

  it.each([
    ['cell_phone', 'isFactoryUnlocked'],
    ['smart_glasses', 'hasIntegratedCamera'],
  ])('rejects the removed %s field %s on create and update', async (type, field) => {
    const input = { type, brand, model: `Strict ${fixture}`, priceMxn: '100.00' };
    await request(app).post('/api/admin/articles').send({ ...input, [field]: false })
      .expect(400, { error: 'Invalid article payload' });
    const created = remember((await request(app).post('/api/admin/articles').send(input).expect(201)).body as Article);
    await request(app).patch(`/api/admin/articles/${created.id}`)
      .send({ type, status: 'reserved', [field]: false }).expect(400, { error: 'Invalid article payload' });
  });

  it('enforces authentication and the admin role before touching PostgreSQL', async () => {
    authenticationResult = { status: 'unauthenticated' };
    await request(app).get('/api/admin/articles').expect(401, { error: 'Unauthorized' });
    await request(app).post('/api/admin/articles').send({}).expect(401);
    authenticationResult = { status: 'forbidden' };
    await request(app).get('/api/admin/articles').expect(403, { error: 'Forbidden' });
    await request(app).delete('/api/admin/articles/1').expect(403);
    expect(audit).not.toHaveBeenCalled();
  });

  it('returns 409 for ambiguous IDs without deleting either row', async () => {
    const result = await pool.query<{ id: string }>("SELECT nextval('article_id_seq')::text AS id");
    const id = result.rows[0]?.id;
    if (!id) throw new Error('PostgreSQL did not allocate an integration ID');
    createdIds.add(id);
    await pool.query(`
      INSERT INTO cell_phone_articles (id, type, brand, model, price_mxn)
      VALUES ($1, 'cell_phone', $2, $3, 100)
    `, [id, brand, `Cell conflict ${fixture}`]);
    await pool.query(`
      INSERT INTO computer_articles (id, type, brand, model, price_mxn)
      VALUES ($1, 'computer', $2, $3, 100)
    `, [id, brand, `Computer conflict ${fixture}`]);

    await request(app).get(`/api/admin/articles/${id}`).expect(409, { error: 'Article ID conflict' });
    await request(app).delete(`/api/admin/articles/${id}`).expect(409, { error: 'Article ID conflict' });
    const remaining = await pool.query<{ count: number }>(
      'SELECT COUNT(*)::INT AS count FROM articles WHERE id = $1', [id],
    );
    expect(remaining.rows[0]?.count).toBe(2);
    expect(audit).not.toHaveBeenCalled();
  });
});
