import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../src/app.js';
import type { Reservation, ReservationPage, ReservationStatus } from '../../src/models/reservation-admin.model.js';
import type { AdminAuthenticationResult, AdminAuthService } from '../../src/services/auth/admin-auth.service.js';
import { createPostgresPool, queryRows, type PostgresPool } from '../../src/services/database/postgres-database.js';
import { PostgresReservationAdminRepository } from '../../src/services/reservations/postgres-reservation-admin-repository.js';
import {
  ReservationAdministrationService, type ReservationAuditEvent,
} from '../../src/services/reservations/reservation-administration.service.js';

const databaseUrl = process.env['TEST_DATABASE_URL'];
const endpoint = '/api/admin/reservations';
const pending = 'pending_admin_confirmation';
const actor = 'integration-admin@example.com';
const timestamp = '2026-12-20T12:00:00.000Z';

describe.skipIf(!databaseUrl)('reservation administration with PostgreSQL', () => {
  const namespace = `reservation_admin_${randomUUID().replaceAll('-', '')}`;
  const audit = vi.fn<(event: ReservationAuditEvent) => void>();
  let pool: PostgresPool;
  let cleanup: (() => Promise<void>) | undefined;
  let app: ReturnType<typeof createApp>;
  let auth: AdminAuthenticationResult;
  let legacyFolio: string;

  async function migrate(file: string) {
    const sql = await readFile(new URL(`../../migrations/${file}`, import.meta.url), 'utf8');
    await pool.query(sql);
  }

  async function article(status = 'available') {
    const [row] = await queryRows<{ id: string }>(pool, `
      INSERT INTO cell_phone_articles (type, brand, model, price_mxn, status)
      VALUES ('cell_phone', 'Marca', 'Modelo', 100, $1) RETURNING id::text
    `, [status]);
    if (!row) throw new Error('Missing fixture article');
    return row.id;
  }

  async function order(ids: string[], status?: ReservationStatus, sender = 'without-contact') {
    const [row] = await queryRows<{ folio: string }>(pool, `
      INSERT INTO whatsapp_reservation_orders
        (whatsapp_sender_id, article_ids, article_names, confirmation_message_id, created_at)
      VALUES ($1, $2, $3, $4, $5) RETURNING folio::text
    `, [sender, ids, ids.map((id) => `Nombre histórico ${id}`), randomUUID(), timestamp]);
    if (!row) throw new Error('Missing fixture order');
    if (status) await pool.query('UPDATE whatsapp_reservation_orders SET status = $2 WHERE folio = $1', [row.folio, status]);
    return row.folio;
  }

  function patch(folio: string, status: string) {
    return request(app).patch(`${endpoint}/${folio}/status`).send({ status });
  }

  async function detail(folio: string): Promise<Reservation> {
    return (await request(app).get(`${endpoint}/${folio}`).expect(200)).body as Reservation;
  }

  async function inventory(ids: string[]) {
    const rows = await queryRows<{ status: string }>(pool, `
      SELECT status FROM articles WHERE id = ANY($1::bigint[]) ORDER BY id
    `, [ids]);
    return rows.map(({ status }) => status);
  }

  beforeAll(async () => {
    if (!databaseUrl) return;
    const root = createPostgresPool(databaseUrl);
    const isolatedUrl = new URL(databaseUrl);
    isolatedUrl.searchParams.set('options', `-c search_path=${namespace}`);
    pool = createPostgresPool(isolatedUrl.toString());
    cleanup = async () => {
      await pool.end();
      try {
        await root.query(`DROP SCHEMA IF EXISTS ${namespace} CASCADE`);
      } finally {
        await root.end();
      }
    };
    await root.query(`CREATE SCHEMA ${namespace}`);
    await migrate('003_article_inheritance.sql');
    await migrate('006_whatsapp_reservations.sql');
    await migrate('007_whatsapp_sender_profiles.sql');
    await pool.query(`
      INSERT INTO whatsapp_senders (whatsapp_sender_id, display_name, phone_number, meta_user_id)
      VALUES ('without-contact', NULL, NULL, NULL), ('with-contact', 'Cliente', '525598765432', 'internal')
    `);
    legacyFolio = await order([await article()], undefined, 'with-contact');
    await migrate('008_whatsapp_reservation_admin_statuses.sql');
    const authentication = { authenticate: () => Promise.resolve(auth) } as unknown as AdminAuthService;
    app = createApp({
      whatsApp: { verifyToken: 'test', appSecret: 'test' },
      reservationAdmin: {
        authentication,
        administration: new ReservationAdministrationService(
          new PostgresReservationAdminRepository(pool), () => new Date(timestamp), audit,
        ),
      },
    });
  });

  beforeEach(() => {
    auth = { status: 'authenticated', actor };
    audit.mockClear();
  });

  afterAll(() => cleanup?.());

  it('preserves existing orders, returns contact data and paginates filtered results by numeric folio', async () => {
    const id = await article();
    const first = await order([id]);
    await pool.query('ALTER TABLE whatsapp_reservation_orders ALTER COLUMN folio RESTART WITH 10');
    const newest = await order([id]);
    expect(await detail(legacyFolio)).toMatchObject({
      status: pending, displayName: 'Cliente', phoneNumber: '525598765432',
    });
    expect(await detail(first)).toEqual({
      folio: first, status: pending, createdAt: timestamp, articleIds: [id],
      articleNames: [`Nombre histórico ${id}`], displayName: null, phoneNumber: null,
    });
    for (const [page, folios] of [[1, [newest, first]], [2, [legacyFolio]], [3, []]] as const) {
      const result = await request(app).get(endpoint).query({ status: pending, page, pageSize: 2 }).expect(200);
      const body = result.body as ReservationPage;
      expect(body).toMatchObject({ total: 3, page, pageSize: 2 });
      expect(body.reservations.map(({ folio }) => folio)).toEqual(folios);
    }
    await request(app).get(endpoint).query({ status: 'confirmed' }).expect(200, {
      reservations: [], total: 0, page: 1, pageSize: 20,
    });
  });

  it('protects all four routes and validates their contracts', async () => {
    for (const [status, code] of [['unauthenticated', 401], ['forbidden', 403]] as const) {
      auth = { status };
      await request(app).get(endpoint).expect(code);
      await request(app).get(`${endpoint}/statuses`).expect(code);
      await request(app).get(`${endpoint}/${legacyFolio}`).expect(code);
      await patch(legacyFolio, 'confirmed').expect(code);
    }
    auth = { status: 'authenticated', actor };
    const catalog = await request(app).get(`${endpoint}/statuses`).expect(200);
    expect(catalog.body).toEqual({ statuses: [
      { value: pending, label: 'Pendiente de confirmación' },
      { value: 'confirmed', label: 'Confirmada' },
      { value: 'cancelled', label: 'Cancelada' },
      { value: 'unavailable', label: 'No disponible' },
    ] });
    await request(app).get(endpoint).query({ pageSize: 101 }).expect(400);
    await request(app).get(`${endpoint}/9223372036854775808`).expect(400);
    await request(app).get(`${endpoint}/9223372036854775807`).expect(404);
    await patch('9223372036854775807', 'confirmed').expect(404);
    await patch(legacyFolio, 'unavailable').expect(400);
    await request(app).patch(`${endpoint}/${legacyFolio}/status`).send({ status: 'confirmed', extra: true }).expect(400);
    await request(app).post(endpoint).expect(404);
    await request(app).patch(`${endpoint}/${legacyFolio}`).expect(404);
    await request(app).delete(`${endpoint}/${legacyFolio}`).expect(404);
  });

  it('reserves articles and invalidates all affected pending orders only on a successful confirmation', async () => {
    const selected = await article();
    const free = await article();
    const sold = await article('sold');
    const target = await order([selected]);
    const overlapping = await order([selected, free]);
    const previouslySold = await order([sold]);
    const unaffected = await order([free]);
    const resolved = await order([selected], 'cancelled');
    await patch(target, 'confirmed').expect(200);
    expect(await inventory([selected, free, sold])).toEqual(['reserved', 'available', 'sold']);
    expect((await detail(target)).status).toBe('confirmed');
    expect((await detail(overlapping)).status).toBe('unavailable');
    expect((await detail(previouslySold)).status).toBe('unavailable');
    expect((await detail(unaffected)).status).toBe(pending);
    expect((await detail(resolved)).status).toBe('cancelled');

    const later = await order([sold]);
    await patch(target, 'confirmed').expect(200);
    expect((await detail(later)).status).toBe(pending);
    expect(audit.mock.calls.map(([event]) => event)).toEqual([
      { actor, folio: target, action: 'change_status', timestamp, requestedStatus: 'confirmed',
        currentStatus: 'confirmed', result: 'changed' },
      { actor, folio: target, action: 'change_status', timestamp, requestedStatus: 'confirmed',
        currentStatus: 'confirmed', result: 'unchanged' },
    ]);
  });

  it.each(['deleted', 'sold'])('persists only the requested order when an article is %s', async (state) => {
    const available = await article();
    const missing = await article(state === 'sold' ? 'sold' : 'available');
    const target = await order([available, missing]);
    const other = await order([missing]);
    if (state === 'deleted') await pool.query('DELETE FROM articles WHERE id = $1', [missing]);
    const conflict = await patch(target, 'confirmed').expect(409);
    expect(conflict.body).toMatchObject({ currentStatus: 'unavailable' });
    expect((await detail(target)).status).toBe('unavailable');
    expect((await detail(other)).status).toBe(pending);
    expect(await inventory([available])).toEqual(['available']);
    expect(audit).toHaveBeenCalledWith(expect.objectContaining({ result: 'conflict', currentStatus: 'unavailable' }));
  });

  it('cancels without inventory changes and rejects transitions between final states', async () => {
    const id = await article();
    const target = await order([id]);
    const other = await order([id]);
    await patch(target, 'cancelled').expect(200);
    await patch(target, 'cancelled').expect(200);
    const conflict = await patch(target, 'confirmed').expect(409);
    expect(conflict.body).toMatchObject({ currentStatus: 'cancelled' });
    expect((await detail(other)).status).toBe(pending);
    expect(await inventory([id])).toEqual(['available']);
  });

  it('confirms only one of two concurrent orders with a shared article', async () => {
    const id = await article();
    const first = await order([id]);
    const second = await order([id]);
    const responses = await Promise.all([patch(first, 'confirmed'), patch(second, 'confirmed')]);
    expect(responses.map(({ status }) => status).sort()).toEqual([200, 409]);
    expect([(await detail(first)).status, (await detail(second)).status].sort()).toEqual(['confirmed', 'unavailable']);
    expect(await inventory([id])).toEqual(['reserved']);
  });

  it('rolls back inventory and order changes when the global review fails', async () => {
    const id = await article();
    const target = await order([id]);
    const other = await order([id]);
    await pool.query(`
      ALTER TABLE whatsapp_reservation_orders ADD CONSTRAINT force_review_failure
      CHECK (status <> 'unavailable') NOT VALID
    `);
    try {
      await patch(target, 'confirmed').expect(500);
      expect(await inventory([id])).toEqual(['available']);
      expect((await detail(target)).status).toBe(pending);
      expect((await detail(other)).status).toBe(pending);
      expect(audit).toHaveBeenCalledWith(expect.objectContaining({ result: 'failed' }));
    } finally {
      await pool.query('ALTER TABLE whatsapp_reservation_orders DROP CONSTRAINT force_review_failure');
    }
  });
});
