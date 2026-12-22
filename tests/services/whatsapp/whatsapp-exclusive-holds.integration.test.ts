import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { PostgresArticleRepository, ArticleReservationConflictError } from '../../../src/services/articles/postgres-article-repository.js';
import { createPostgresPool, queryRows, type PostgresPool } from '../../../src/services/database/postgres-database.js';
import { PostgresWhatsAppReservationRepository } from '../../../src/services/reservations/postgres-whatsapp-reservation-repository.js';
import { processReservationJobs } from '../../../src/services/reservations/whatsapp-reservation-jobs.js';
import { WhatsAppRequestRejected } from '../../../src/services/whatsapp/whatsapp-message.service.js';

const databaseUrl = process.env['TEST_DATABASE_URL'];
const profile = { phoneNumber: '525512345678', displayName: null, metaUserId: null };
const bankInstructions = 'Bank\n\tinstructions';
const configuration = {
  loadMessages: () => Promise.resolve(bankInstructions),
};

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
    repository = new PostgresWhatsAppReservationRepository(pool, 15, 1);
    otherRepository = new PostgresWhatsAppReservationRepository(otherPool, 15, 1);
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
    const result = await repo.advance(sender, message, 'confirm', null, profile);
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
    expect(await repository.availability([shared])).toEqual([shared]);
    const results = await Promise.all([confirm(repository, 'first'), confirm(otherRepository, 'second')]);
    expect(results.map(({ status }) => status)).toEqual(['pending', 'pending']);
    expect(await repository.approve(results[0].folio, 'admin', 'disabled')).toBe('PAYMENTS_DISABLED');
    await select(repository, 'multi', [spare, shared]);
    const waiter = await confirm(repository, 'multi');
    const approvals = await Promise.all([
      repository.approve(results[0].folio, 'admin', 'first-approval', configuration),
      otherRepository.approve(results[1].folio, 'admin', 'second-approval', configuration),
    ]);
    expect(approvals.toSorted()).toEqual(['INSUFFICIENT_STOCK', 'ok']);
    const firstWon = approvals[0] === 'ok';
    const winner = results[firstWon ? 0 : 1];
    const senderId = firstWon ? 'first' : 'second';
    const sending = vi.fn<() => Promise<'sent'>>().mockResolvedValue('sent');
    expect(await repository.dispatchPaymentNotice(winner.folio, sending)).toBe(true);
    expect(await repository.dispatchPaymentNotice(winner.folio, sending)).toBe(false);
    expect(sending).toHaveBeenCalledTimes(1);
    expect(sending).toHaveBeenCalledWith(expect.objectContaining({ amount_mxn: '125.50' }));

    await repository.cleanup(senderId, () => Promise.resolve());
    const approved = await confirm(repository, senderId);
    expect(approved).toMatchObject({ folio: winner.folio, status: 'awaiting_payment', amount_mxn: '125.50' });
    expect(await repository.approve(winner.folio, 'admin', `${senderId}-approval`)).toBe('ok');
    expect(await confirm(repository, senderId)).toEqual(approved);
    expect(await repository.approve(waiter.folio, 'admin', 'multi', configuration)).toBe('INSUFFICIENT_STOCK');
    expect(await confirm(repository, 'multi')).toMatchObject({ status: 'pending', expires_at: null, amount_mxn: null });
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

  it('never blindly retries uncertain delivery', async () => {
    const blocked = await article();
    const free = await article();
    await select(repository, 'holder', [blocked, free]);
    const held = await confirm(repository, 'holder');
    await select(repository, 'older', [blocked, free]);
    const older = await confirm(repository, 'older');
    await select(repository, 'younger', [free]);
    const younger = await confirm(repository, 'younger');
    expect(await repository.approve(held.folio, 'admin', 'holder', configuration)).toBe('ok');
    expect(await repository.resolve(held.folio, 'cancelled', 'holder', 'cancel', 'holder')).toBe('changed');
    const inventory = new PostgresArticleRepository(pool);
    await expect(inventory.delete(blocked)).resolves.toBe(true);
    expect(await queryRows(pool, `
      SELECT article_id::text, article_name, cell_phone_id FROM whatsapp_reservation_items
      WHERE folio = $1 AND article_id = $2
    `, [held.folio, blocked])).toEqual([{ article_id: blocked, article_name: 'Marca Modelo', cell_phone_id: null }]);

    const sendReservationNotice = vi.fn().mockRejectedValueOnce(new Error('unknown delivery'));
    const messages = { sendReservationNotice };
    const onFailure = vi.fn();
    expect(await repository.approve(older.folio, 'admin', 'older', configuration)).toBe('INSUFFICIENT_STOCK');
    await processReservationJobs(repository, messages, onFailure);
    expect(sendReservationNotice).not.toHaveBeenCalled();
    expect(await repository.availability([free])).toEqual([free]);
    await pool.query(`
      UPDATE whatsapp_reservation_orders SET delivery_destination = $2,
        confirmation_received_at = clock_timestamp() WHERE folio = $1
    `, [younger.folio, profile.phoneNumber]);
    expect(await repository.approve(younger.folio, 'admin', 'younger', configuration)).toBe('ok');
    await processReservationJobs(repository, messages, onFailure);
    await processReservationJobs(otherRepository, messages, onFailure);
    expect(sendReservationNotice).toHaveBeenCalledExactlyOnceWith(
      profile.phoneNumber, expect.stringContaining(bankInstructions),
    );
    expect(onFailure).toHaveBeenCalledTimes(1);
    expect(onFailure).toHaveBeenCalledWith(younger.folio);
    expect(await queryRows(pool, `
      SELECT orders.status, outbox.delivery_state FROM whatsapp_reservation_orders AS orders
      LEFT JOIN whatsapp_reservation_outbox AS outbox USING (folio)
      WHERE orders.folio = ANY($1::bigint[]) ORDER BY orders.folio
    `, [[older.folio, younger.folio]])).toEqual([
      { status: 'cancelled', delivery_state: 'skipped' },
      { status: 'awaiting_payment', delivery_state: 'uncertain' },
    ]);
  });

  it('rolls back a failed outbox insert and suppresses a notice at expiration', async () => {
    const id = await article();
    await select(repository, 'rollback', [id]);
    const request = await confirm(repository, 'rollback');
    await pool.query(`ALTER TABLE whatsapp_reservation_outbox ADD CONSTRAINT test_failure CHECK (false) NOT VALID`);
    try {
      await expect(repository.approve(request.folio, 'admin', 'rollback', configuration)).rejects.toThrow();
      expect(await repository.availability([id])).toEqual([id]);
      expect(await new PostgresArticleRepository(pool).findById(id)).toMatchObject({ status: 'available' });
      expect(await queryRows(pool, `
        SELECT status, expires_at FROM whatsapp_reservation_orders WHERE whatsapp_sender_id = 'rollback'
      `)).toEqual([{ status: 'pending', expires_at: null }]);
    } finally {
      await pool.query(`ALTER TABLE whatsapp_reservation_outbox DROP CONSTRAINT test_failure`);
    }
    expect(await repository.approve(request.folio, 'admin', 'rollback', configuration)).toBe('ok');
    await pool.query(`UPDATE whatsapp_reservation_orders SET expires_at = clock_timestamp() WHERE folio = $1`, [request.folio]);
    const send = vi.fn();
    expect(await repository.dispatchPaymentNotice(request.folio, send)).toBe(false);
    expect(send).not.toHaveBeenCalled();
    expect(await queryRows(pool, 'SELECT delivery_state FROM whatsapp_reservation_outbox WHERE folio = $1',
      [request.folio])).toEqual([{ delivery_state: 'skipped' }]);
  });

  it('never assigns more holds than physical devices under concurrent load', async () => {
    const ids = await Promise.all([article(), article(), article()]);
    const contenders = ids.flatMap((id, index) => [
      { id, sender: `stock-first-${index.toString()}`, repo: repository },
      { id, sender: `stock-second-${index.toString()}`, repo: otherRepository },
    ]);
    await Promise.all(contenders.map(({ id, sender, repo }) => select(repo, sender, [id])));
    const results = await Promise.all(contenders.map(async ({ repo, sender }) => {
      const request = await confirm(repo, sender);
      return repo.approve(request.folio, 'admin', sender, configuration);
    }));
    expect(results.filter((result) => result === 'ok')).toHaveLength(ids.length);
    expect(await queryRows(pool, `
      SELECT article_id::text AS id, count(*)::int AS holds
      FROM whatsapp_reservation_items
      WHERE article_id = ANY($1::bigint[]) GROUP BY article_id
    `, [ids])).toEqual(expect.arrayContaining(ids.map((id) => ({ id, holds: 1 }))));
  });

  it('serializes the per-sender limit only at approval, including reports under review', async () => {
    const sender = 'limited-sender';
    await select(repository, sender, [await article()]);
    const first = await confirm(repository, sender, 'first-request');
    await repository.cleanup(sender, () => Promise.resolve());
    await select(repository, sender, [await article()]);
    const second = await confirm(repository, sender, 'second-request');
    const results = await Promise.all([
      repository.approve(first.folio, 'admin', 'first', configuration),
      otherRepository.approve(second.folio, 'admin', 'second', configuration),
    ]);
    expect(results.toSorted()).toEqual(['ACTIVE_LIMIT_REACHED', 'ok']);
    const [winner, pending] = results[0] === 'ok' ? [first, second] : [second, first];
    await pool.query(`
      UPDATE whatsapp_reservation_orders SET status = 'payment_review', expires_at = clock_timestamp()
      WHERE folio = $1
    `, [winner.folio]);
    expect(await repository.approve(pending.folio, 'admin', 'retry', configuration)).toBe('ACTIVE_LIMIT_REACHED');
  });

  it.each([false, true])('only consults an owned folio and records provider rejection (%s)', async (reject) => {
    const id = await article();
    const sender = `turn-holder-${String(reject)}`;
    await select(repository, sender, [id]);
    const outcome = await repository.advance(sender, 'chat-confirm', 'confirm', null, {
      ...profile, deliveryDestination: '525522334455', receivedAt: new Date(),
    });
    if (outcome?.kind !== 'confirmed') throw new Error('Missing request');
    const { folio } = outcome.order;
    expect(await repository.checkOrder(folio, 'turn-outsider')).toBeNull();
    expect(await repository.checkOrder(folio, sender)).toMatchObject({ order: { status: 'pending' } });
    expect(await repository.approve(folio, 'admin', 'chat', configuration)).toBe('ok');
    const messages = { sendReservationNotice: vi.fn() };
    if (reject) messages.sendReservationNotice.mockRejectedValueOnce(new WhatsAppRequestRejected());
    const onFailure = vi.fn();
    await processReservationJobs(repository, messages, onFailure);
    expect(onFailure).not.toHaveBeenCalled();
    expect(messages.sendReservationNotice).toHaveBeenCalledWith('525522334455',
      expect.stringContaining(`Folio ${folio}» en el pie.\n${bankInstructions}`));
    expect(await queryRows(pool, 'SELECT delivery_state FROM whatsapp_reservation_outbox WHERE folio = $1', [folio]))
      .toEqual([{ delivery_state: reject ? 'failed' : 'sent' }]);
  });
});
