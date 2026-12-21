import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { PostgresArticleRepository, ArticleReservationConflictError } from '../../../src/services/articles/postgres-article-repository.js';
import { createPostgresPool, queryRows, type PostgresPool } from '../../../src/services/database/postgres-database.js';
import { PostgresWhatsAppReservationRepository } from '../../../src/services/reservations/postgres-whatsapp-reservation-repository.js';
import { processReservationJobs } from '../../../src/services/reservations/whatsapp-reservation-jobs.js';

const databaseUrl = process.env['TEST_DATABASE_URL'];
const profile = { phoneNumber: '525512345678', displayName: null, metaUserId: null };

describe.skipIf(!databaseUrl)('exclusive inventory holds', () => {
  const schema = `holds_${randomUUID().replaceAll('-', '')}`;
  let pool: PostgresPool;
  let cleanup: (() => Promise<void>) | undefined;
  let repository: PostgresWhatsAppReservationRepository;
  let otherRepository: PostgresWhatsAppReservationRepository;

  beforeAll(async () => {
    if (!databaseUrl) return;
    const root = createPostgresPool(databaseUrl);
    const url = new URL(databaseUrl);
    url.searchParams.set('options', `-c search_path=${schema}`);
    pool = createPostgresPool(url.toString());
    const otherPool = createPostgresPool(url.toString());
    cleanup = async () => {
      await Promise.all([pool.end(), otherPool.end()]);
      try {
        await root.query(`DROP SCHEMA ${schema} CASCADE`);
      } finally {
        await root.end();
      }
    };
    await root.query(`CREATE SCHEMA ${schema}`);
    for (const file of [
      '003_article_inheritance', '005_whatsapp_catalog_numbering', '006_whatsapp_reservations', '007_whatsapp_sender_profiles',
      '008_whatsapp_reservation_admin_statuses',
    ]) {
      await pool.query(await readFile(new URL(`../../../migrations/${file}.sql`, import.meta.url), 'utf8'));
    }
    repository = new PostgresWhatsAppReservationRepository(pool);
    otherRepository = new PostgresWhatsAppReservationRepository(otherPool);
  });

  afterAll(() => cleanup?.());

  async function article(): Promise<string> {
    const [row] = await queryRows<{ id: string }>(pool, `
      INSERT INTO cell_phone_articles (type, brand, model, price_mxn)
      VALUES ('cell_phone', 'Marca', 'Modelo', 125.50) RETURNING id::text
    `);
    if (!row) throw new Error('Missing test device');
    return row.id;
  }

  async function confirm(repo: PostgresWhatsAppReservationRepository, sender: string, message = 'confirm') {
    const result = await repo.advance(sender, message, 'confirm', null, profile, true);
    if (result?.kind !== 'confirmed') throw new Error('Missing persisted operation');
    return result.order;
  }

  async function select(repo: PostgresWhatsAppReservationRepository, sender: string, ids: string[]) {
    expect(await repo.advance(sender, 'select', null, ids)).toMatchObject({ kind: 'pending' });
  }

  it('acquires atomically across independent connections and protects sold and held inventory', async () => {
    const shared = await article();
    const spare = await article();
    await Promise.all([select(repository, 'first', [shared]), select(otherRepository, 'second', [shared])]);
    expect(await repository.advance('first', 'payments-disabled', 'confirm', null, profile, false))
      .toEqual({ kind: 'payments_disabled' });
    expect(await repository.availability([shared])).toEqual([shared]);
    const results = await Promise.all([confirm(repository, 'first'), confirm(otherRepository, 'second')]);
    expect(results.map(({ status }) => status).toSorted()).toEqual(['awaiting_payment', 'waitlisted']);
    const winner = results.find(({ status }) => status === 'awaiting_payment');
    if (!winner) throw new Error('Missing winning hold');
    const senderId = results[0].folio === winner.folio ? 'first' : 'second';
    const sending = vi.fn<(notice: unknown) => Promise<void>>().mockResolvedValue(undefined);
    expect(await repository.dispatchPaymentNotice(winner.folio, 'turn', sending, { senderId, messageId: 'confirm' })).toBe(true);
    expect(await repository.dispatchPaymentNotice(winner.folio, 'turn', sending, { senderId, messageId: 'confirm' })).toBe(false);
    expect(sending).toHaveBeenCalledTimes(1);
    expect(sending).toHaveBeenCalledWith(expect.objectContaining({ amount_mxn: '125.50' }));

    await repository.cleanup(senderId, () => Promise.resolve());
    expect(await confirm(repository, senderId)).toEqual(winner);
    await select(repository, 'multi', [spare, shared]);
    const waiter = await confirm(repository, 'multi');
    expect(waiter).toMatchObject({ status: 'waitlisted', expires_at: null, amount_mxn: null });
    expect(await repository.availability([shared, spare])).toEqual([spare]);

    const inventory = new PostgresArticleRepository(pool);
    const current = await inventory.findById(shared);
    if (!current) throw new Error('Missing held device');
    await expect(inventory.update({ ...current, status: 'sold' })).rejects.toBeInstanceOf(ArticleReservationConflictError);
    await expect(inventory.delete(shared)).rejects.toBeInstanceOf(ArticleReservationConflictError);

    await pool.query(`UPDATE whatsapp_reservation_orders SET expires_at = clock_timestamp() WHERE folio = $1`, [winner.folio]);
    expect(await repository.availability([shared])).toEqual([shared]);
    expect(await confirm(repository, senderId)).toMatchObject({ folio: winner.folio, status: 'expired' });
    expect(await repository.expireBatch()).toBe(1);
    await pool.query(`UPDATE whatsapp_reservation_orders SET status = 'confirmed' WHERE folio = $1`, [winner.folio]);
    await pool.query(`UPDATE articles SET status = 'sold' WHERE id = $1`, [shared]);
    await expect(inventory.update(current)).rejects.toBeInstanceOf(ArticleReservationConflictError);
    await expect(inventory.delete(shared)).rejects.toBeInstanceOf(ArticleReservationConflictError);
  });

  it('skips infeasible waiters, requires a delivery channel, and never blindly retries uncertain delivery', async () => {
    const blocked = await article();
    const free = await article();
    await select(repository, 'holder', [blocked, free]);
    const held = await confirm(repository, 'holder');
    await select(repository, 'older', [blocked, free]);
    const older = await confirm(repository, 'older');
    await select(repository, 'younger', [free]);
    const younger = await confirm(repository, 'younger');
    expect(await repository.resolve(held.folio, 'cancelled', 'holder', 'cancel', 'holder')).toBe('changed');
    const inventory = new PostgresArticleRepository(pool);
    await expect(inventory.delete(blocked)).resolves.toBe(true);
    expect(await queryRows(pool, `
      SELECT article_id::text, article_name, cell_phone_id FROM whatsapp_reservation_items
      WHERE folio = $1 AND article_id = $2
    `, [held.folio, blocked])).toEqual([{ article_id: blocked, article_name: 'Marca Modelo', cell_phone_id: null }]);

    const sendTemplate = vi.fn().mockRejectedValueOnce(new Error('unknown delivery'));
    const onFailure = vi.fn();
    await processReservationJobs(repository, { sendTemplate }, onFailure);
    expect(await repository.availability([free])).toEqual([free]);
    const configuration = { bankInstructions: 'Instructions', template: { name: 'apartado', language: 'es_MX' } };
    await processReservationJobs(repository, { sendTemplate }, onFailure, configuration);
    await processReservationJobs(otherRepository, { sendTemplate }, onFailure, configuration);
    expect(sendTemplate).toHaveBeenCalledTimes(1);
    expect(sendTemplate).toHaveBeenCalledWith(
      profile.phoneNumber, 'apartado', 'es_MX', [younger.folio, 'Marca Modelo', '125.50', expect.any(String), 'Instructions'],
    );
    expect(onFailure).toHaveBeenCalledTimes(1);
    expect(onFailure).toHaveBeenCalledWith(younger.folio, expect.any(Error));
    expect(await queryRows(pool, `
      SELECT orders.status, outbox.delivery_state FROM whatsapp_reservation_orders AS orders
      LEFT JOIN whatsapp_reservation_outbox AS outbox USING (folio)
      WHERE orders.folio = ANY($1::bigint[]) ORDER BY orders.folio
    `, [[older.folio, younger.folio]])).toEqual([
      { status: 'waitlisted', delivery_state: null },
      { status: 'awaiting_payment', delivery_state: 'uncertain' },
    ]);
  });

  it('rolls back a failed outbox insert and suppresses a notice at expiration', async () => {
    const id = await article();
    await select(repository, 'rollback', [id]);
    await pool.query(`ALTER TABLE whatsapp_reservation_outbox ADD CONSTRAINT test_failure CHECK (false) NOT VALID`);
    try {
      await expect(confirm(repository, 'rollback')).rejects.toThrow();
      expect(await repository.availability([id])).toEqual([id]);
      expect(await queryRows(pool, `
        SELECT folio FROM whatsapp_reservation_orders WHERE whatsapp_sender_id = 'rollback'
      `)).toEqual([]);
    } finally {
      await pool.query(`ALTER TABLE whatsapp_reservation_outbox DROP CONSTRAINT test_failure`);
    }
    const retried = await confirm(repository, 'rollback');
    await pool.query(`UPDATE whatsapp_reservation_orders SET expires_at = clock_timestamp() WHERE folio = $1`, [retried.folio]);
    const send = vi.fn();
    expect(await repository.dispatchPaymentNotice(retried.folio, 'turn', send, {
      senderId: 'rollback', messageId: 'confirm',
    })).toBe(false);
    expect(send).not.toHaveBeenCalled();
  });

  it('never assigns more holds than physical devices under concurrent load', async () => {
    const ids = await Promise.all([article(), article(), article()]);
    const contenders = ids.flatMap((id, index) => [
      { id, sender: `stock-first-${index.toString()}`, repo: repository },
      { id, sender: `stock-second-${index.toString()}`, repo: otherRepository },
    ]);
    await Promise.all(contenders.map(({ id, sender, repo }) => select(repo, sender, [id])));
    const results = await Promise.all(contenders.map(({ repo, sender }) => confirm(repo, sender)));
    expect(results.filter(({ status }) => status === 'awaiting_payment')).toHaveLength(ids.length);
    expect(await queryRows(pool, `
      SELECT article_id::text AS id, count(*)::int AS holds
      FROM whatsapp_reservation_items
      WHERE article_id = ANY($1::bigint[]) GROUP BY article_id
    `, [ids])).toEqual(expect.arrayContaining(ids.map((id) => ({ id, holds: 1 }))));
  });

  it('can promote in an explicit chat turn but does not retry a failed acquisition for the same message', async () => {
    const id = await article();
    await select(repository, 'turn-holder', [id]);
    const held = await confirm(repository, 'turn-holder');
    await select(otherRepository, 'turn-waiter', [id]);
    const waiter = await confirm(otherRepository, 'turn-waiter');
    const firstTurn = { senderId: 'turn-waiter', messageId: 'try-1' };
    expect(await repository.checkWaitlistedOrder(waiter.folio, firstTurn, true))
      .toMatchObject({ code: 'INSUFFICIENT_STOCK' });
    await repository.resolve(held.folio, 'cancelled', 'turn-holder', 'cancel', 'turn-holder');
    expect(await repository.checkWaitlistedOrder(waiter.folio, firstTurn, true))
      .toMatchObject({ code: 'INSUFFICIENT_STOCK' });
    const nextTurn = { ...firstTurn, messageId: 'try-2' };
    expect(await repository.checkWaitlistedOrder(waiter.folio, nextTurn, true))
      .toMatchObject({ order: { status: 'awaiting_payment', folio: waiter.folio } });
    const sent = vi.fn();
    expect(await repository.dispatchPaymentNotice(waiter.folio, 'turn', sent, firstTurn)).toBe(false);
    expect(await repository.dispatchPaymentNotice(waiter.folio, 'turn', sent, nextTurn)).toBe(true);
    expect(sent).toHaveBeenCalledTimes(1);
  });
});
