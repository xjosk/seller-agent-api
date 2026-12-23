import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import sharp from 'sharp';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../src/app.js';
import type { ConfirmedCustomer, Reservation, ReservationPage, ReservationStatus } from '../../src/models/reservation-admin.model.js';
import { ArticleAdministrationService } from '../../src/services/articles/article-administration.service.js';
import { PostgresArticleRepository } from '../../src/services/articles/postgres-article-repository.js';
import type { AdminAuthenticationResult, AdminAuthService } from '../../src/services/auth/admin-auth.service.js';
import { PostgresCustomerAdminRepository } from '../../src/services/customers/postgres-customer-admin-repository.js';
import { createPostgresPool, queryRows, type PostgresPool } from '../../src/services/database/postgres-database.js';
import { PostgresReservationAdminRepository } from '../../src/services/reservations/postgres-reservation-admin-repository.js';
import { PostgresWhatsAppReservationRepository } from '../../src/services/reservations/postgres-whatsapp-reservation-repository.js';
import { S3PaymentEvidence } from '../../src/services/reservations/s3-payment-evidence.js';
import {
  processReservationConflicts, processReservationJobs, sendReservationNotice,
} from '../../src/services/reservations/whatsapp-reservation-jobs.js';
import { WhatsAppMessageService, WhatsAppRequestRejected } from '../../src/services/whatsapp/whatsapp-message.service.js';
import { WhatsAppPaymentReportService } from '../../src/services/whatsapp/whatsapp-payment-report.service.js';
import { postWhatsAppMessage } from '../helpers/webhook-test.helper.js';

const databaseUrl = process.env['TEST_DATABASE_URL'];
const endpoint = '/api/admin/reservations';
const customersEndpoint = '/api/admin/customers';
const pending = 'pending';
const actor = 'integration-admin@example.com';
const timestamp = '2026-12-20T12:00:00.000Z';
const evidenceBucket = process.env['TEST_S3_BUCKET'];

describe.skipIf(!databaseUrl)('reservation administration with PostgreSQL', () => {
  const namespace = `reservation_admin_${randomUUID().replaceAll('-', '')}`;
  let pool: PostgresPool;
  let cleanup: (() => Promise<void>) | undefined;
  let app: ReturnType<typeof createApp>;
  let auth: AdminAuthenticationResult;
  let legacyFolio: string;
  const onRequestRejected = vi.fn<(folio: string) => void>();
  const onApproved = vi.fn<(folio: string) => void>();

  function rejectionNotices(folio: string) {
    return queryRows(pool, `
      SELECT amount_mxn, custom_text FROM whatsapp_reservation_outbox
      WHERE folio = $1 AND event_type = 'request_rejected'
    `, [folio]);
  }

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

  function cancel(folio: string, operationId = randomUUID()) {
    return request(app).post(`${endpoint}/${folio}/cancel`).send({ operationId, reason: 'Pedido cancelado' });
  }

  function confirm(folio: string, paymentId: string, operationId = randomUUID()) {
    return request(app).post(`${endpoint}/${folio}/confirm`).send({ operationId, paymentId });
  }

  async function payable(articleId: string, sender?: string) {
    const folio = await order([articleId], undefined, sender);
    await pool.query(`
      UPDATE whatsapp_reservation_orders SET status = 'awaiting_payment',
        expires_at = clock_timestamp() + interval '5 minutes' WHERE folio = $1
    `, [folio]);
    await pool.query(`
      INSERT INTO whatsapp_reservation_items (folio, article_id, article_name, unit_price_mxn, cell_phone_id)
      VALUES ($1, $2, 'Modelo', 100, $2)
    `, [folio, articleId]);
    return folio;
  }

  async function report(folio: string, messageId = randomUUID(), key = randomUUID(), senderId = 'without-contact') {
    const repository = new PostgresWhatsAppReservationRepository(pool);
    const result = await repository.record({ folio, messageId, senderId }, key, 'image/png', new Date());
    const [payment] = await queryRows<{ id: string }>(pool, `
      SELECT id::text FROM whatsapp_reservation_payments WHERE message_id = $1
    `, [messageId]);
    if (!result || !payment) throw new Error('Missing report');
    return { ...result, id: payment.id };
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
    await migrate('008_whatsapp_reservation_admin_statuses.sql');
    await migrate('010_whatsapp_reservation_payments.sql');
    await migrate('012_customers.sql');
    await pool.query(`
      INSERT INTO whatsapp_senders (whatsapp_sender_id, display_name, phone_number, meta_user_id)
      VALUES ('without-contact', NULL, NULL, NULL), ('with-contact', 'Cliente', '525598765432', 'internal')
    `);
    legacyFolio = await order([await article()], undefined, 'with-contact');
    const authentication = { authenticate: () => Promise.resolve(auth) } as unknown as AdminAuthService;
    const repository = new PostgresReservationAdminRepository(pool);
    const operations = new PostgresWhatsAppReservationRepository(pool);
    app = createApp({
      whatsApp: { verifyToken: 'test', appSecret: 'test' },
      customerAdmin: { authentication, administration: new PostgresCustomerAdminRepository(pool) },
      reservationAdmin: {
        authentication,
        administration: repository,
        payments: {
          repository: operations,
          approve: operations.approve.bind(operations),
          approvalConfiguration: {},
          onApproved,
          onRequestRejected,
          evidenceMetadata: repository,
          evidenceStorage: { download: () => Promise.resolve(Buffer.from('private evidence')) },
        },
      },
    });
  });

  beforeEach(() => {
    auth = { status: 'authenticated', actor };
  });

  afterAll(() => cleanup?.());

  it('enforces outbox amounts by event', async () => {
    const folio = legacyFolio;
    const enqueue = (event: string, amount: number | null) => pool.query(`
      INSERT INTO whatsapp_reservation_outbox (folio, event_type, amount_mxn) VALUES ($1, $2, $3)
    `, [folio, event, amount]);
    for (const event of ['payment_authorized', 'payment_confirmed']) {
      await expect(enqueue(event, null)).rejects.toMatchObject({ code: '23514' });
      await expect(enqueue(event, 0)).rejects.toMatchObject({ code: '23514' });
      await enqueue(event, 100);
    }
    await expect(enqueue('request_rejected', 100)).rejects.toMatchObject({ code: '23514' });
    await enqueue('request_rejected', null);
    await pool.query('DELETE FROM whatsapp_reservation_outbox WHERE folio = $1', [folio]);
  });

  it('requires a reason for both rejection routes and only queues a cancellation from pending', async () => {
    const pendingFolio = await order([await article()]);
    const approvedFolio = await payable(await article());
    const reviewFolio = await payable(await article());
    const payment = await report(reviewFolio);
    for (const reason of [undefined, ' \n ', 'x'.repeat(501)]) {
      await request(app).post(`${endpoint}/${pendingFolio}/cancel`)
        .send({ operationId: randomUUID(), reason }).expect(400);
      await request(app).post(`${endpoint}/${reviewFolio}/reject`)
        .send({ operationId: randomUUID(), paymentId: payment.id, reason }).expect(400);
    }
    expect(onRequestRejected).not.toHaveBeenCalled();
    expect(await rejectionNotices(reviewFolio)).toEqual([]);
    expect(await rejectionNotices(pendingFolio)).toEqual([]);

    const operationId = randomUUID();
    const reason = 'No disponible.\n  Sin sustituto.';
    for (let attempt = 0; attempt < 2; attempt++) {
      await request(app).post(`${endpoint}/${pendingFolio}/cancel`)
        .send({ operationId, reason: `  ${reason} \n` }).expect(200);
    }
    await cancel(approvedFolio).expect(200);
    expect(onRequestRejected).toHaveBeenCalledExactlyOnceWith(pendingFolio);
    expect(await rejectionNotices(pendingFolio)).toEqual([{ amount_mxn: null, custom_text: reason }]);
    expect(await rejectionNotices(approvedFolio)).toEqual([]);
  });

  it('preserves existing orders, returns contact data and paginates filtered results by numeric folio', async () => {
    const id = await article();
    const first = await order([id]);
    await pool.query('ALTER TABLE whatsapp_reservation_orders ALTER COLUMN folio RESTART WITH 10');
    const newest = await order([id]);
    expect(await detail(legacyFolio)).toMatchObject({
      status: pending, displayName: 'Cliente', phoneNumber: '525598765432',
    });
    expect(await detail(first)).toMatchObject({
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
      await confirm(legacyFolio, '1').expect(code);
      await cancel(legacyFolio).expect(code);
      await request(app).get(`${endpoint}/${legacyFolio}/payments/1/evidence`).expect(code);
      for (const action of ['approve', 'reject', 'reconcile']) {
        await request(app).post(`${endpoint}/${legacyFolio}/${action}`).expect(code);
      }
    }
    auth = { status: 'authenticated', actor };
    const catalog = await request(app).get(`${endpoint}/statuses`).expect(200);
    expect(catalog.body).toEqual({ statuses: [
      { value: pending, label: 'Pendiente de aprobación' },
      { value: 'awaiting_payment', label: 'Esperando comprobante' },
      { value: 'payment_review', label: 'Pago en revisión' },
      { value: 'confirmed', label: 'Venta confirmada' },
      { value: 'expired', label: 'Vencida' },
      { value: 'cancelled', label: 'Cancelada' },
    ] });
    await request(app).get(endpoint).query({ pageSize: 101 }).expect(400);
    await request(app).get(`${endpoint}/9223372036854775808`).expect(400);
    await request(app).get(`${endpoint}/9223372036854775807`).expect(404);
    await confirm('9223372036854775807', '1').expect(404);
    await confirm(legacyFolio, '0').expect(400);
    await request(app).patch(`${endpoint}/${legacyFolio}/status`).send({ status: 'confirmed' }).expect(404);
    await request(app).post(endpoint).expect(404);
    await request(app).patch(`${endpoint}/${legacyFolio}`).expect(404);
    await request(app).delete(`${endpoint}/${legacyFolio}`).expect(404);
  });

  it('rejects sale confirmation without payment review and does not modify inventory or other orders', async () => {
    const selected = await article();
    const target = await order([selected]);
    const overlapping = await order([selected]);
    await confirm(target, '1').expect(404);
    expect(await inventory([selected])).toEqual(['available']);
    expect((await detail(target)).status).toBe(pending);
    expect((await detail(overlapping)).status).toBe(pending);
  });

  it('approves through the administrative route and returns the queued notice and frozen amount', async () => {
    const id = await article();
    const target = await order([id]);
    const operationId = randomUUID();
    const approve = () => request(app).post(`${endpoint}/${target}/approve`).send({ operationId });
    await pool.query(`
      UPDATE whatsapp_reservation_orders SET delivery_destination = '525512345678',
        confirmation_received_at = clock_timestamp() WHERE folio = $1
    `, [target]);
    const first = await approve().expect(200);
    expect(typeof (first.body as Reservation).expiresAt).toBe('string');
    expect(first.body).toMatchObject({
      status: 'awaiting_payment', noticeStatus: 'pending', amount: '100.00',
    });
    await approve().expect(200, first.body as object);
    const operations = new PostgresWhatsAppReservationRepository(pool);
    const messages = { sendReservationNotice: vi.fn<(destination: string, body: string) => Promise<void>>() };
    await Promise.all([
      sendReservationNotice(operations, messages, target, 'payment_authorized'),
      sendReservationNotice(operations, messages, target, 'payment_authorized'),
    ]);
    expect(messages.sendReservationNotice).toHaveBeenCalledExactlyOnceWith('525512345678', expect.any(String));
    const [, body] = messages.sendReservationNotice.mock.calls[0] ?? [];
    expect(body).toMatch(new RegExp(`^Apartado ${target}: .+\\.\\nTotal: \\$100\\.00 MXN\\.\\nPaga antes de .+`));
    expect(body).toContain(`escribe «Folio ${target}» en el pie de foto.`);
    expect(await detail(target)).toMatchObject({ noticeStatus: 'sent' });
    await operations.processConflictBatch();
  });

  it('returns approval while payment is sending and resumes an uncertain attempt without resending', async () => {
    const ids = [await article(), await article()];
    const unrelated = await article();
    const target = await order(ids);
    const sameSender = await order(ids);
    const affected = await order([...ids, unrelated], undefined, 'with-contact');
    const noOverlap = await order([unrelated], undefined, 'with-contact');
    const closed = await order(ids, 'confirmed', 'with-contact');
    const noDestination = await order(ids, undefined, 'with-contact');
    const closedWindow = await order(ids, undefined, 'with-contact');
    await pool.query(`
      UPDATE whatsapp_reservation_orders SET delivery_destination = '525512345678',
        confirmation_received_at = CASE WHEN folio = $2 THEN clock_timestamp() - interval '25 hours'
          ELSE clock_timestamp() END WHERE folio = ANY($1::bigint[])
    `, [[target, affected, closedWindow], closedWindow]);
    await pool.query(`
      INSERT INTO whatsapp_reservation_confirmations (whatsapp_sender_id, article_ids, article_names)
      VALUES ('with-contact', $1, ARRAY['Uno', 'Dos'])
    `, [ids]);

    const operations = new PostgresWhatsAppReservationRepository(pool);
    let signalStarted: (() => void) | undefined;
    let finishSend: (() => void) | undefined;
    const started = new Promise<void>((resolve) => { signalStarted = resolve; });
    const interrupted = new Promise<void>((resolve) => { finishSend = resolve; });
    const messages = { sendReservationNotice: vi.fn<(destination: string, body: string) => Promise<void>>()
      .mockImplementationOnce(async () => {
        signalStarted?.();
        await interrupted;
        throw new Error('Interrupted send');
      })
      .mockResolvedValue(undefined) };
    const onFailure = vi.fn();
    let attempt: Promise<void> | undefined;
    onApproved.mockImplementationOnce((folio) => {
      attempt = sendReservationNotice(operations, messages, folio, 'payment_authorized').catch(onFailure);
      void attempt;
    });
    const operationId = randomUUID();
    try {
      const approval = await request(app).post(`${endpoint}/${target}/approve`).send({ operationId }).expect(200);
      expect(approval.body).toMatchObject({ status: 'awaiting_payment' });
      await started;
      const late = await order(ids, undefined, 'with-contact');
      await pool.query(`
        UPDATE whatsapp_reservation_orders SET created_at = clock_timestamp() WHERE folio = $1
      `, [late]);
      const restarted = new PostgresWhatsAppReservationRepository(pool);
      await restarted.processConflictBatch();
      expect((await detail(affected)).status).toBe(pending);
      finishSend?.();
      await attempt;
      expect(onFailure).toHaveBeenCalledOnce();
      await request(app).post(`${endpoint}/${target}/approve`).send({ operationId }).expect(200);

      await restarted.processConflictBatch(1);
      await Promise.all([
        processReservationConflicts(restarted, messages, onFailure),
        processReservationConflicts(operations, messages, onFailure),
      ]);
      await processReservationJobs(restarted, messages, onFailure);
      expect((await detail(target)).noticeStatus).toBe('uncertain');
      expect(messages.sendReservationNotice.mock.calls.slice(1)).toEqual([[
        '525512345678',
        `No pudimos completar tu solicitud de apartado #${affected}. Ya no están disponibles: `
        + `${ids.map((id) => `Nombre histórico ${id}`).join(', ')}. Vuelve a consultar el catálogo para hacer una nueva solicitud`,
      ]]);
      for (const folio of [sameSender, noOverlap, late]) expect((await detail(folio)).status).toBe(pending);
      expect((await detail(closed)).status).toBe('confirmed');
      for (const [folio, deliveryState] of [[affected, 'sent'], [noDestination, 'skipped'], [closedWindow, 'skipped']]) {
        expect(await queryRows(pool, `
          SELECT orders.status, transitions.reason, outbox.delivery_state
          FROM whatsapp_reservation_orders AS orders
          JOIN whatsapp_reservation_transitions AS transitions USING (folio)
          JOIN whatsapp_reservation_outbox AS outbox USING (folio)
          WHERE orders.folio = $1 AND transitions.to_status = 'cancelled'
        `, [folio])).toEqual([{ status: 'cancelled', reason: 'article_unavailable', delivery_state: deliveryState }]);
      }
      expect(await queryRows(pool, 'SELECT article_ids FROM whatsapp_reservation_confirmations')).toEqual([{ article_ids: ids }]);
    } finally {
      finishSend?.();
      await attempt;
      await pool.query("DELETE FROM whatsapp_reservation_confirmations WHERE whatsapp_sender_id = 'with-contact'");
    }
  });

  it.each(['failed', 'skipped', 'released'])('processes conflicts after payment notice outcome: %s', async (outcome) => {
    const ids = [await article()];
    const target = await order(ids);
    const affected = await order(ids, undefined, 'with-contact');
    if (outcome === 'failed') {
      await pool.query(`
        UPDATE whatsapp_reservation_orders SET delivery_destination = '525512345678',
          confirmation_received_at = clock_timestamp() WHERE folio = $1
      `, [target]);
    }
    const operations = new PostgresWhatsAppReservationRepository(pool);
    const messages = { sendReservationNotice: vi.fn<(destination: string, body: string) => Promise<void>>()
      .mockRejectedValueOnce(new WhatsAppRequestRejected('Rejected')) };
    await request(app).post(`${endpoint}/${target}/approve`).send({ operationId: randomUUID() }).expect(200);
    await operations.processConflictBatch();
    expect((await detail(affected)).status).toBe(pending);
    await sendReservationNotice(operations, messages, target, 'payment_authorized');
    expect((await detail(target)).noticeStatus).toBe(outcome === 'failed' ? 'failed' : 'skipped');
    if (outcome === 'released') await cancel(target).expect(200);
    await processReservationConflicts(operations, messages, vi.fn());
    expect((await detail(affected)).status).toBe(outcome === 'released' ? pending : 'cancelled');
    if (outcome === 'released') {
      expect(await queryRows(pool, 'SELECT event_type FROM whatsapp_reservation_outbox WHERE folio = $1', [affected])).toEqual([]);
    }
  });

  it('shows approved items as reserved in inventory without changing catalog availability rules', async () => {
    const articles = new PostgresArticleRepository(pool);
    const administration = new ArticleAdministrationService(articles);
    const first = await article();
    const ids = [first, await article()];
    const spare = await article();
    const manual = await article('reserved');
    const folio = await order(ids);
    const query = { page: 1, pageSize: 100 } as const;
    const reservedBefore = await articles.list({ ...query, status: 'reserved' });
    expect(await articles.findById(first)).toMatchObject({ status: 'available' });

    await request(app).post(`${endpoint}/${folio}/approve`).send({ operationId: randomUUID() }).expect(200);
    for (const id of ids) {
      expect(await administration.findById(id)).toMatchObject({ status: 'reserved' });
      expect(await articles.findById(id, true)).toBeNull();
    }
    const reserved = await articles.list({ ...query, status: 'reserved' });
    expect(reserved.total).toBe(reservedBefore.total + ids.length);
    expect(reserved.articles.map(({ id }) => id)).toEqual(expect.arrayContaining([...ids, manual]));
    for (const catalogOnly of [false, true]) {
      const available = await articles.list({ ...query, status: 'available' }, catalogOnly);
      expect(available.articles.map(({ id }) => id)).toContain(spare);
      for (const id of ids) expect(available.articles.map((item) => item.id)).not.toContain(id);
    }
    expect(await administration.update(actor, first, { type: 'cell_phone', description: 'Editado' }))
      .toMatchObject({ status: 'reserved', description: 'Editado' });
    expect(await inventory(ids)).toEqual(['available', 'available']);

    await cancel(folio).expect(200);
    for (const id of ids) {
      expect(await administration.findById(id)).toMatchObject({ status: 'available' });
      expect(await articles.findById(id, true)).toMatchObject({ status: 'available' });
    }
  });

  it.each([null, '525512345678'])('approves and skips an undeliverable notice (destination %s)', async (destination) => {
    const folio = await order([await article()]);
    await pool.query(`
      UPDATE whatsapp_reservation_orders SET delivery_destination = $2,
        confirmation_received_at = CASE WHEN $2::text IS NULL THEN clock_timestamp()
          ELSE clock_timestamp() - interval '2 days' END WHERE folio = $1
    `, [folio, destination]);
    await request(app).post(`${endpoint}/${folio}/approve`).send({ operationId: randomUUID() }).expect(200);
    const messages = { sendReservationNotice: vi.fn() };
    await sendReservationNotice(new PostgresWhatsAppReservationRepository(pool), messages, folio, 'payment_authorized');
    expect(messages.sendReservationNotice).not.toHaveBeenCalled();
    expect(await detail(folio)).toMatchObject({ status: 'awaiting_payment', noticeStatus: 'skipped' });
  });

  it('cancels without inventory changes and rejects transitions between final states', async () => {
    const id = await article();
    const target = await order([id]);
    const other = await order([id]);
    const operationId = randomUUID();
    await cancel(target, operationId).expect(200);
    await cancel(target, operationId).expect(200);
    await cancel(target).expect(409, { error: 'INVALID_TRANSITION' });
    expect((await detail(other)).status).toBe(pending);
    expect(await inventory([id])).toEqual(['available']);
  });

  it('rolls back cancellation if its audit transition fails', async () => {
    const id = await article();
    const target = await order([id]);
    const other = await order([id]);
    await pool.query(`
      ALTER TABLE whatsapp_reservation_transitions ADD CONSTRAINT force_review_failure
      CHECK (to_status <> 'cancelled') NOT VALID
    `);
    try {
      await cancel(target).expect(500);
      expect(await inventory([id])).toEqual(['available']);
      expect((await detail(target)).status).toBe(pending);
      expect((await detail(other)).status).toBe(pending);
    } finally {
      await pool.query('ALTER TABLE whatsapp_reservation_transitions DROP CONSTRAINT force_review_failure');
    }
  });

  it('deduplicates reports, preserves review after expiration and serializes concurrent confirmations', async () => {
    const id = await article();
    const folio = await payable(id);
    await pool.query(`
      UPDATE whatsapp_reservation_orders SET delivery_destination = '525598765432',
        confirmation_received_at = clock_timestamp() - interval '2 days' WHERE folio = $1
    `, [folio]);
    const messageId = randomUUID();
    const first = await report(folio, messageId);
    expect(first.outcome).toBe('payment_review');
    expect(await report(folio, messageId)).toEqual(first);
    await pool.query('UPDATE whatsapp_reservation_orders SET expires_at = clock_timestamp() WHERE folio = $1', [folio]);
    await new PostgresWhatsAppReservationRepository(pool).expireBatch();
    const articles = new PostgresArticleRepository(pool);
    expect(await articles.findById(id)).toMatchObject({ status: 'reserved' });
    await cancel(folio).expect(409);
    const additional = await report(folio);
    expect(additional.outcome).toBe('reconciliation_required');
    await confirm(folio, additional.id).expect(409, { error: 'INVALID_TRANSITION' });
    await request(app).post(`${endpoint}/${folio}/reconcile`).send({
      operationId: randomUUID(), paymentId: additional.id, reason: 'Reporte adicional',
    }).expect(200);
    await request(app).post(`${endpoint}/${folio}/confirm`)
      .send({ operationId: randomUUID(), paymentId: first.id, amount: '99.99' }).expect(400);
    expect((await detail(folio)).status).toBe('payment_review');
    await request(app).get(`${endpoint}/${folio}/payments/${first.id}/evidence`)
      .expect(200).expect('Cache-Control', 'private, no-store');
    const operationId = randomUUID();
    const [confirmed, replay] = await Promise.all([
      confirm(folio, first.id, operationId).expect(200), confirm(folio, first.id, operationId).expect(200),
    ]);
    expect(replay.body).toEqual(confirmed.body);
    expect(confirmed.body).toMatchObject({
      amount: '100.00',
      customer: { customName: null },
      payments: [{ amount: null, currency: null, bankTransactionId: null }, { status: 'rejected' }],
    });
    expect(await inventory([id])).toEqual(['sold']);
    expect(await articles.findById(id)).toMatchObject({ status: 'sold' });
    expect((await detail(folio)).payments?.[0]?.status).toBe('verified');
    const operations = new PostgresWhatsAppReservationRepository(pool);
    expect(await queryRows(pool, `
      SELECT amount_mxn::text FROM whatsapp_reservation_outbox
      WHERE folio = $1 AND event_type = 'payment_confirmed'
    `, [folio])).toEqual([{ amount_mxn: '100.00' }]);
    const messages = { sendReservationNotice: vi.fn() };
    await Promise.all([
      sendReservationNotice(operations, messages, folio, 'payment_confirmed'),
      sendReservationNotice(operations, messages, folio, 'payment_confirmed'),
    ]);
    expect(messages.sendReservationNotice).toHaveBeenCalledExactlyOnceWith('525598765432',
      expect.stringContaining(`Tu compra con folio ${folio} quedó confirmada`));
    const otherId = await article();
    const other = await payable(otherId);
    const second = await report(other);
    const next = await confirm(other, second.id).expect(200);
    expect((next.body as { customer: ConfirmedCustomer }).customer)
      .toEqual((confirmed.body as { customer: ConfirmedCustomer }).customer);
    expect(await inventory([otherId])).toEqual(['sold']);
  });

  it('records a report racing expiration without taking inventory', async () => {
    const id = await article();
    const folio = await payable(id);
    await pool.query('UPDATE whatsapp_reservation_orders SET expires_at = clock_timestamp() WHERE folio = $1', [folio]);
    expect(await new PostgresArticleRepository(pool).findById(id)).toMatchObject({ status: 'available' });
    const [entry] = await Promise.all([report(folio), new PostgresWhatsAppReservationRepository(pool).expireBatch()]);
    expect(entry.outcome).toBe('reconciliation_required');
    expect((await detail(folio)).status).toBe('expired');
    expect(await inventory([id])).toEqual(['available']);
    await confirm(folio, entry.id).expect(409, { error: 'RESERVATION_EXPIRED' });
    const queue = await request(app).get(endpoint).query({ queue: 'reconciliation' }).expect(200);
    expect(queue.body).toMatchObject({ reservations: [expect.objectContaining({ folio })] });
  });

  it.each([true, false])('persists custom confirmation text and sends only with an open chat (%s)', async (chatOpen) => {
    const folio = await payable(await article());
    const payment = await report(folio);
    await pool.query(`
      UPDATE whatsapp_reservation_orders SET delivery_destination = '525598765432' WHERE folio = $1
    `, [folio]);
    if (!chatOpen) {
      await pool.query(`
        UPDATE whatsapp_reservation_payments SET message_received_at = clock_timestamp() - interval '2 days' WHERE id = $1
      `, [payment.id]);
    }
    const customText = 'Recoge tu compra mañana.\nTrae el folio.';
    const operations = new PostgresWhatsAppReservationRepository(pool, 15, 1, () => Promise.resolve(customText));
    expect(await operations.decidePayment(folio, actor, randomUUID(), {
      action: 'confirm', paymentId: payment.id,
    })).toMatchObject({ customName: null });

    const messages = { sendReservationNotice: vi.fn() };
    await sendReservationNotice(new PostgresWhatsAppReservationRepository(pool), messages, folio, 'payment_confirmed');
    expect(await detail(folio)).toMatchObject({ status: 'confirmed' });
    if (chatOpen) {
      expect(messages.sendReservationNotice).toHaveBeenCalledExactlyOnceWith('525598765432',
        expect.stringContaining(`Gracias por tu compra.\n${customText}`));
    } else {
      expect(messages.sendReservationNotice).not.toHaveBeenCalled();
    }
    expect(await queryRows(pool, `
      SELECT custom_text, delivery_state FROM whatsapp_reservation_outbox
      WHERE folio = $1 AND event_type = 'payment_confirmed'
    `, [folio])).toEqual([{ custom_text: customText, delivery_state: chatOpen ? 'sent' : 'skipped' }]);
  });

  it.skipIf(!evidenceBucket)('sends the approval and stores webhook evidence privately in MinIO', async () => {
    const storageEndpoint = process.env['TEST_S3_ENDPOINT'];
    const accessKeyId = process.env['TEST_S3_ACCESS_KEY_ID'];
    const secretAccessKey = process.env['TEST_S3_SECRET_ACCESS_KEY'];
    if (!evidenceBucket || !storageEndpoint || !accessKeyId || !secretAccessKey) {
      throw new Error('Private evidence integration requires the TEST_S3 endpoint and application credentials');
    }
    const evidence = new S3PaymentEvidence({
      bucket: evidenceBucket, endpoint: storageEndpoint, accessKeyId, secretAccessKey,
      region: process.env['TEST_S3_REGION'] ?? 'us-east-1',
    });
    const bytes = await sharp({ create: { width: 1, height: 1, channels: 3, background: '#000000' } }).png().toBuffer();
    const transport = vi.fn<typeof fetch>((input) => {
      const url = input instanceof URL ? input : new URL(typeof input === 'string' ? input : input.url);
      if (url.pathname.endsWith('/123')) {
        return Promise.resolve(Response.json({ url: 'https://lookaside.fbsbx.com/payment-test' }));
      }
      if (url.hostname === 'lookaside.fbsbx.com') return Promise.resolve(new Response(new Uint8Array(bytes)));
      if (url.pathname.endsWith('/messages')) return Promise.resolve(Response.json({ messages: [{ id: 'test-reply' }] }));
      throw new Error('Unexpected WhatsApp request');
    });
    const messages = new WhatsAppMessageService({
      accessToken: 'test-token', phoneNumberId: 'test-sender', graphApiVersion: 'v27.0',
    }, transport);
    const operations = new PostgresWhatsAppReservationRepository(pool);
    const administration = new PostgresReservationAdminRepository(pool);
    const integrationApp = createApp({
      whatsApp: { verifyToken: 'test', appSecret: 'test' },
      whatsAppPaymentReports: new WhatsAppPaymentReportService(messages, operations, evidence),
      reservationAdmin: {
        administration,
        authentication: { authenticate: () => Promise.resolve(auth) } as unknown as AdminAuthService,
        payments: {
          repository: operations, approve: operations.approve.bind(operations),
          approvalConfiguration: {},
          evidenceMetadata: administration, evidenceStorage: evidence,
        },
      },
    });
    const id = await article();
    const sender = 'MX.123456789';
    await operations.advance(sender, 'test-selection', null, [id]);
    const outcome = await operations.advance(sender, 'test-confirmation', 'confirm', null, {
      displayName: null, metaUserId: sender, phoneNumber: null, deliveryDestination: sender, receivedAt: new Date(),
    });
    if (outcome?.kind !== 'confirmed') throw new Error('Missing request');
    const { folio } = outcome.order;
    await request(integrationApp).post(`${endpoint}/${folio}/approve`).send({ operationId: randomUUID() }).expect(200);
    await sendReservationNotice(operations, messages, folio, 'payment_authorized');
    const notice = transport.mock.calls[0]?.[1]?.body;
    if (typeof notice !== 'string') throw new Error('Missing WhatsApp payload');
    const sent = JSON.parse(notice) as { recipient: string; type: string; text: { body: string } };
    expect(sent).toMatchObject({ recipient: sender, type: 'text' });
    expect(sent.text.body).toContain(`Folio ${folio}»`);

    const receipt = {
      id: randomUUID(), type: 'image', from_user_id: sender, timestamp: String(Math.floor(Date.now() / 1000)),
      image: { id: '123', caption: `Folio ${folio}` },
    };
    let stored: Awaited<ReturnType<typeof administration.evidence>>;
    try {
      await postWhatsAppMessage(integrationApp, 'test', receipt).expect(200);
      await postWhatsAppMessage(integrationApp, 'test', receipt).expect(200);
      const reservation = await administration.findByFolio(folio);
      const payment = reservation?.payments?.[0];
      expect(reservation).toMatchObject({ status: 'payment_review', noticeStatus: 'sent' });
      expect(reservation?.payments).toHaveLength(1);
      if (!payment) throw new Error('Missing test payment');
      stored = await administration.evidence(folio, payment.id);
      if (!stored) throw new Error('Missing test evidence');
      expect(stored.key).toMatch(/^payments\/[a-f0-9-]{36}$/);
      await expect(evidence.download(`articles/1/${randomUUID()}.webp`)).rejects.toThrow();
      const anonymous = await fetch(`${storageEndpoint}/${evidenceBucket}/${stored.key}`);
      expect(anonymous.status).toBe(403);
      const path = `${endpoint}/${folio}/payments/${payment.id}/evidence`;
      auth = { status: 'forbidden' };
      await request(integrationApp).get(path).expect(403);
      auth = { status: 'authenticated', actor };
      const downloaded = await request(integrationApp).get(path).expect(200).expect('Content-Type', 'image/png');
      expect(downloaded.body).toEqual(bytes);
    } finally {
      if (stored) {
        await evidence.delete(stored.key);
        await expect(evidence.download(stored.key)).rejects.toThrow();
      }
    }
  });

  it('only suggests an unambiguous folio for the sender and preserves historical PDFs', async () => {
    const sender = 'receipt-suggestion';
    await pool.query('INSERT INTO whatsapp_senders (whatsapp_sender_id) VALUES ($1)', [sender]);
    const operations = new PostgresWhatsAppReservationRepository(pool);
    expect(await operations.suggestFolio(sender)).toBeUndefined();
    const first = await payable(await article(), sender);
    expect(await operations.suggestFolio(sender)).toBe(first);
    const second = await payable(await article(), sender);
    expect(await operations.suggestFolio(sender)).toBeUndefined();
    expect(await operations.lookup({ senderId: 'with-contact', folio: first, messageId: randomUUID() }))
      .toBeUndefined();

    const payment = await report(first, randomUUID(), randomUUID(), sender);
    await pool.query(`UPDATE whatsapp_reservation_payments SET evidence_media_type = 'application/pdf' WHERE id = $1`,
      [payment.id]);
    await request(app).get(`${endpoint}/${first}/payments/${payment.id}/evidence`)
      .expect(200)
      .expect('Content-Type', 'application/pdf')
      .expect('Content-Disposition', `attachment; filename="comprobante-${payment.id}.pdf"`)
      .expect('Cache-Control', 'private, no-store');
    await request(app).get(`${endpoint}/${second}/payments/${payment.id}/evidence`).expect(404);
  });

  it('rolls back a verified payment and inventory update if sale auditing fails', async () => {
    const id = await article();
    const sender = 'with-contact';
    const folio = await payable(id, sender);
    await pool.query(`UPDATE whatsapp_reservation_orders SET delivery_destination = '525598765432' WHERE folio = $1`, [folio]);
    const payment = await report(folio, randomUUID(), randomUUID(), sender);
    await pool.query(`
      ALTER TABLE whatsapp_reservation_transitions ADD CONSTRAINT force_sale_audit_failure
      CHECK (to_status <> 'confirmed') NOT VALID
    `);
    try {
      await confirm(folio, payment.id).expect(500);
      expect(await detail(folio)).toMatchObject({
        status: 'payment_review', payments: [{ status: 'reported', bankTransactionId: null }],
      });
      expect(await inventory([id])).toEqual(['available']);
    } finally {
      await pool.query('ALTER TABLE whatsapp_reservation_transitions DROP CONSTRAINT force_sale_audit_failure');
    }
    const additional = await report(folio, randomUUID(), randomUUID(), sender);
    await request(app).post(`${endpoint}/${folio}/reconcile`).send({
      operationId: randomUUID(), paymentId: additional.id, reason: 'Reporte adicional',
    }).expect(200);
    const repository = new PostgresWhatsAppReservationRepository(pool);
    expect(await repository.availability([id])).toEqual([]);
    expect(await rejectionNotices(folio)).toEqual([]);
    expect(onRequestRejected).not.toHaveBeenCalled();
    const rejection = { operationId: randomUUID(), paymentId: payment.id, reason: '  Comprobante ilegible.  ' };
    await pool.query(`
      ALTER TABLE whatsapp_reservation_transitions ADD CONSTRAINT force_rejection_audit_failure
      CHECK (to_status <> 'cancelled') NOT VALID
    `);
    try {
      await request(app).post(`${endpoint}/${folio}/reject`).send(rejection).expect(500);
      expect(await rejectionNotices(folio)).toEqual([]);
      expect(onRequestRejected).not.toHaveBeenCalled();
      expect(await detail(folio)).toMatchObject({ status: 'payment_review', payments: [
        { status: 'reported' }, { status: 'rejected' },
      ] });
      expect(await repository.availability([id])).toEqual([]);
    } finally {
      await pool.query('ALTER TABLE whatsapp_reservation_transitions DROP CONSTRAINT force_rejection_audit_failure');
    }
    await request(app).post(`${endpoint}/${folio}/reject`).send(rejection).expect(200);
    await request(app).post(`${endpoint}/${folio}/reject`).send(rejection).expect(200);
    expect(await detail(folio)).toMatchObject({ status: 'cancelled', payments: [
      { status: 'rejected', reason: 'Comprobante ilegible.' }, { status: 'rejected' },
    ] });
    expect(onRequestRejected).toHaveBeenCalledExactlyOnceWith(folio);
    expect(await rejectionNotices(folio)).toEqual([{ amount_mxn: null, custom_text: 'Comprobante ilegible.' }]);
    const messages = { sendReservationNotice: vi.fn() };
    await sendReservationNotice(repository, messages, folio, 'request_rejected');
    expect(messages.sendReservationNotice).toHaveBeenCalledExactlyOnceWith(
      '525598765432', `Tu solicitud de apartado #${folio} fue rechazada. Motivo: Comprobante ilegible.`,
    );
    expect(await repository.availability([id])).toEqual([id]);
    expect(await new PostgresArticleRepository(pool).findById(id)).toMatchObject({ status: 'available' });
  });

  it('creates a single customer only on confirmation, archives it and reactivates it with its name', async () => {
    const sender = 'with-contact';
    const initiallyRejected = await payable(await article(), sender);
    const initialReceipt = await report(initiallyRejected, randomUUID(), randomUUID(), sender);
    await request(app).post(`${endpoint}/${initiallyRejected}/reject`)
      .send({ operationId: randomUUID(), paymentId: initialReceipt.id, reason: 'Comprobante ilegible' }).expect(200);
    const first = await payable(await article(), sender);
    const second = await payable(await article(), sender);
    const receipt = await report(first, randomUUID(), randomUUID(), sender);
    const additionalPurchase = await report(second, randomUUID(), randomUUID(), sender);
    expect(await queryRows(pool, 'SELECT id FROM customers WHERE whatsapp_sender_id = $1', [sender])).toEqual([]);
    expect((await detail(first)).history).toContainEqual(expect.objectContaining({
      actor: sender, toStatus: 'reported', paymentAction: 'report',
      actorInfo: { kind: 'whatsapp', name: 'Cliente', phoneNumber: '525598765432' },
    }));

    const operationId = randomUUID();
    const [sale, otherSale] = await Promise.all([
      confirm(first, receipt.id, operationId).expect(200),
      confirm(second, additionalPurchase.id).expect(200),
    ]);
    const { customer } = sale.body as { customer: ConfirmedCustomer };
    expect(otherSale.body).toMatchObject({ customer });
    const path = `${customersEndpoint}/${customer.id}`;
    auth = { status: 'forbidden' };
    await request(app).get(path).expect(403);
    auth = { status: 'authenticated', actor };
    await request(app).get(path).expect(200, {
      ...customer, displayName: 'Cliente', phoneNumber: '525598765432',
    });
    await request(app).patch(`${path}/name`).send({ name: '\t  ' }).expect(400);
    await request(app).patch(`${path}/name`).send({ name: '  Ana  ' }).expect(200, {
      ...customer, customName: 'Ana', displayName: 'Ana', phoneNumber: '525598765432',
    });
    await request(app).patch(`${path}/name`).send({ name: null }).expect(200, {
      ...customer, customName: null, displayName: 'Cliente', phoneNumber: '525598765432',
    });
    await request(app).patch(`${path}/name`).send({ name: 'Ana' }).expect(200);
    const updated = await detail(first);
    expect(updated.customer).toEqual({ id: customer.id, customName: 'Ana' });
    expect(updated.history).toEqual(expect.arrayContaining([
      expect.objectContaining({
        actor: sender, toStatus: 'reported', paymentAction: 'report',
        actorInfo: { kind: 'customer', name: 'Ana', phoneNumber: '525598765432' },
      }),
      expect.objectContaining({
        actor, toStatus: 'verified', paymentAction: 'confirm',
        actorInfo: { kind: 'administrator', name: null, phoneNumber: null },
      }),
    ]));
    expect((await request(app).get(customersEndpoint).query({ pageSize: 1 }).expect(200)).body)
      .toMatchObject({ page: 1, pageSize: 1, customers: [{ id: customer.id, customName: 'Ana' }] });
    expect((await request(app).get(customersEndpoint).query({ page: 3, pageSize: 1 }).expect(200)).body)
      .toMatchObject({ total: 2, customers: [] });
    await request(app).delete(path).expect(204);
    await request(app).get(path).expect(404);
    expect((await request(app).get(customersEndpoint).expect(200)).body).toMatchObject({ total: 1 });

    await confirm(first, receipt.id, operationId).expect(200);
    const rejected = await payable(await article(), sender);
    const rejectedReceipt = await report(rejected, randomUUID(), randomUUID(), sender);
    await request(app).post(`${endpoint}/${rejected}/reject`)
      .send({ operationId: randomUUID(), paymentId: rejectedReceipt.id, reason: 'Comprobante ilegible' }).expect(200);
    await request(app).get(path).expect(404);
    const archived = await detail(first);
    expect(archived).toMatchObject({ status: 'confirmed', payments: [{ id: receipt.id }] });
    expect(archived.customer).toBeUndefined();
    expect(archived.history).toContainEqual(expect.objectContaining({
      actor: sender,
      actorInfo: { kind: 'whatsapp', name: 'Cliente', phoneNumber: '525598765432' },
    }));

    const newPurchase = await payable(await article(), sender);
    const newReceipt = await report(newPurchase, randomUUID(), randomUUID(), sender);
    expect((await confirm(newPurchase, newReceipt.id).expect(200)).body)
      .toMatchObject({ customer: { id: customer.id, customName: 'Ana' } });
    await request(app).get(path).expect(200, {
      ...customer, customName: 'Ana', displayName: 'Ana', phoneNumber: '525598765432',
    });
  });
});
