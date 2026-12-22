import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../../../src/app.js';
import type { WhatsAppMessage } from '../../../src/models/whatsapp-webhook.model.js';
import { PostgresAgentMessageRepository } from '../../../src/services/agent-messages/postgres-agent-message-repository.js';
import { createPostgresPool, migratePostgres, queryRows } from '../../../src/services/database/postgres-database.js';
import { PostgresWhatsAppReservationRepository } from '../../../src/services/reservations/postgres-whatsapp-reservation-repository.js';
import { WhatsAppReservationService } from '../../../src/services/reservations/whatsapp-reservation.service.js';
import { processReservationJobs, sendReservationNotice } from '../../../src/services/reservations/whatsapp-reservation-jobs.js';
import { PostgresWhatsAppCatalogSelectionRepository } from '../../../src/services/whatsapp/postgres-whatsapp-catalog-selection-repository.js';
import { WhatsAppRequestRejected } from '../../../src/services/whatsapp/whatsapp-message.service.js';
import { postWhatsAppMessage } from '../../helpers/webhook-test.helper.js';

const databaseUrl = process.env['TEST_DATABASE_URL'];

describe.skipIf(!databaseUrl)('WhatsApp reservations with PostgreSQL', () => {
  it('dispatches pending rejection notices once and records skipped and failed deliveries', async () => {
    if (!databaseUrl) return;
    const pool = createPostgresPool(databaseUrl);
    const sender = randomUUID();
    const repository = new PostgresWhatsAppReservationRepository(pool);
    const reason = 'No disponible.\n  Sin sustituto.';
    const messages = {
      sendReservationNotice: vi.fn<(destination: string, body: string) => Promise<void>>()
        .mockResolvedValue(undefined),
    };
    const onSendFailure = vi.fn();
    try {
      await migratePostgres(pool);
      await pool.query('INSERT INTO whatsapp_senders (whatsapp_sender_id) VALUES ($1)', [sender]);
      for (const { destination, hoursAgo, state } of [
        { destination: '525598765432', hoursAgo: 0, state: 'sent' },
        { destination: '525598765432', hoursAgo: 25, state: 'skipped' },
        { destination: 'invalid', hoursAgo: 0, state: 'skipped' },
        { destination: '525598765432', hoursAgo: 0, state: 'failed' },
      ]) {
        messages.sendReservationNotice.mockClear();
        if (state === 'failed') {
          messages.sendReservationNotice.mockRejectedValueOnce(new WhatsAppRequestRejected('Rejected'));
        }
        const [order] = await queryRows<{ folio: string }>(pool, `
          INSERT INTO whatsapp_reservation_orders (
            whatsapp_sender_id, confirmation_message_id, article_ids, article_names,
            delivery_destination, confirmation_received_at
          ) VALUES ($1, $2, ARRAY['1'], ARRAY['Modelo'], $3, clock_timestamp() - make_interval(hours => $4))
          RETURNING folio::text
        `, [sender, randomUUID(), destination, hoursAgo]);
        if (!order) throw new Error('Missing reservation fixture');
        const { folio } = order;
        expect(await repository.decidePayment(folio, 'admin', randomUUID(), { action: 'cancel', reason }))
          .toBe('request_rejected');
        await Promise.all([
          processReservationJobs(repository, messages, onSendFailure),
          sendReservationNotice(repository, messages, folio, 'request_rejected'),
        ]);
        expect(await queryRows(pool, `
          SELECT status, delivery_state FROM whatsapp_reservation_orders
          JOIN whatsapp_reservation_outbox USING (folio) WHERE folio = $1
        `, [folio])).toEqual([{ status: 'cancelled', delivery_state: state }]);
        if (state === 'skipped') {
          expect(messages.sendReservationNotice).not.toHaveBeenCalled();
        } else {
          expect(messages.sendReservationNotice).toHaveBeenCalledExactlyOnceWith(
            destination, `Tu solicitud de apartado #${folio} fue rechazada. Motivo: ${reason}`,
          );
        }
      }
      expect(onSendFailure).not.toHaveBeenCalled();
    } finally {
      try {
        for (const table of ['whatsapp_reservation_outbox', 'whatsapp_reservation_transitions']) {
          await pool.query(`DELETE FROM ${table} WHERE folio IN (
            SELECT folio FROM whatsapp_reservation_orders WHERE whatsapp_sender_id = $1
          )`, [sender]);
        }
        await pool.query('DELETE FROM whatsapp_reservation_orders WHERE whatsapp_sender_id = $1', [sender]);
        await pool.query('DELETE FROM whatsapp_senders WHERE whatsapp_sender_id = $1', [sender]);
      } finally {
        await pool.end();
      }
    }
  });

  it('keeps exact selections and recovers confirmation, cancellation and unavailability', async () => {
    if (!databaseUrl) return;
    const pool = createPostgresPool(databaseUrl);
    const sender = randomUUID();
    const otherSender = randomUUID();
    const senders = [sender, otherSender];
    const articleIds: string[] = [];
    let now = new Date('2026-12-17T05:59:59Z');
    const day = '2026-12-16';
    const nextDay = '2026-12-17';
    const selections = new PostgresWhatsAppCatalogSelectionRepository(pool, () => now);
    const agentMessages = new PostgresAgentMessageRepository(pool);
    const listMessages = vi.spyOn(agentMessages, 'list');
    const reference = vi.fn().mockResolvedValue(true);
    const deleteThread = vi.fn().mockResolvedValue(undefined);
    const tryKnowledgeReply = vi.fn().mockResolvedValue('Respuesta FAQ');
    const hasActiveThread = vi.fn().mockResolvedValue(true);
    const messages = { sendTextReply: vi.fn<(message: WhatsAppMessage, text: string) => Promise<void>>(), sendImageReply: vi.fn() };
    const appSecret = 'test-app-secret';
    const createTestApp = () => createApp({
      whatsApp: { verifyToken: 'test-verify-token', appSecret },
      whatsAppConversation: {
        conversation: {
          tryKnowledgeReply, deleteThread, hasActiveThread, hasCatalogReference: reference,
          generateFallbackReplyWithMedia: vi.fn(),
          ensureThread: vi.fn(), openWelcomeCatalog: vi.fn(),
        },
        messages, selections, agentMessages, images: { download: vi.fn() },
        reservations: new WhatsAppReservationService(new PostgresWhatsAppReservationRepository(pool)),
      },
    });
    let app = createTestApp();
    const event = (body: string, from: string = sender): WhatsAppMessage => ({
      from_user_id: from, id: randomUUID(), type: 'text',
      timestamp: String(Math.floor(Date.now() / 1000)), text: { body },
    });
    const post = (message: WhatsAppMessage, status = 200) =>
      postWhatsAppMessage(app, appSecret, message).expect(status);
    const send = (body: string, from?: string) => post(event(body, from));
    const lastReply = () => messages.sendTextReply.mock.lastCall?.[1];
    const sentTexts = () => messages.sendTextReply.mock.calls.map(([, text]) => text);
    const orders = () => queryRows<{
      folio: string; article_ids: string[]; status: string; expires_at: Date | null; delivery_destination: string;
    }>(pool, `
      SELECT folio, article_ids, status, expires_at, delivery_destination FROM whatsapp_reservation_orders
      WHERE whatsapp_sender_id = ANY($1::text[]) ORDER BY folio
    `, [senders]);

    try {
      await migratePostgres(pool);
      const articles = await queryRows<{ id: string }>(pool, `
        INSERT INTO cell_phone_articles (type, brand, model, price_mxn)
        VALUES ('cell_phone', 'Marca', 'Uno', 100), ('cell_phone', 'Marca', 'Dos', 100)
        RETURNING id
      `);
      articleIds.push(...articles.map(({ id }) => id));
      const [first, second] = articleIds;
      if (!first || !second) throw new Error('Missing test articles');

      hasActiveThread.mockResolvedValueOnce(false);
      await postWhatsAppMessage(app, appSecret, event('Hola'), [
        { user_id: otherSender, profile: { name: 'Otro cliente' } },
        { user_id: sender, wa_id: '525598765432', profile: { name: 'Nombre de saludo' } },
      ]).expect(200);
      expect(await queryRows(pool, `
        SELECT 1 FROM whatsapp_senders WHERE whatsapp_sender_id = ANY($1::text[])
      `, [senders])).toEqual([]);
      expect(lastReply()).toMatch(/Ver catálogo.*\n• «Reservar 1, 2» o «Apartar 1, 2»/);
      listMessages.mockClear();
      await send('Sí');
      expect(await orders()).toEqual([]);
      await send('Reservar 1');
      expect(lastReply()).toContain('vuelve a abrir el catálogo');

      await selections.allocateNumbers(sender, day, articleIds);
      await selections.save(sender, { catalogDate: day, articleIds: [second] });
      reference.mockResolvedValueOnce(false);
      await send('Reservar uno');
      expect(lastReply()).toContain('vuelve a abrir el catálogo');
      await send('Reservar 1,99');
      expect(lastReply()).toContain('números no son válidos');
      expect(deleteThread).not.toHaveBeenCalled();

      for (const request of ['Reservar 1', 'Reservar uno', 'Reservar el primero']) {
        await send(request);
        expect(lastReply()).toContain('Dispositivos seleccionados: Marca Uno.');
        await send('No');
        expect(lastReply()).toContain('Cancelé');
        await expect(selections.getCurrent(sender)).resolves.toBeNull();
        await expect(selections.allocateNumbers(sender, day, [second])).resolves.toEqual(articleIds);
        await selections.save(sender, { catalogDate: day, articleIds: [second] });
      }
      expect(await queryRows(pool, `
        SELECT display_name, phone_number, meta_user_id FROM whatsapp_senders WHERE whatsapp_sender_id = $1
      `, [sender])).toEqual([{ display_name: null, phone_number: null, meta_user_id: null }]);
      await send('Quiero reservar el segundo y uno');
      expect(lastReply()).toContain('Marca Dos, Marca Uno');

      now = new Date('2026-12-17T06:00:00Z');
      app = createTestApp();
      tryKnowledgeReply.mockClear();
      for (const text of ['¿Hacen envíos?', 'Ver catálogo', 'Reservar 1']) {
        await send(text);
        expect(lastReply()).toContain('Marca Dos, Marca Uno');
      }
      expect(tryKnowledgeReply).not.toHaveBeenCalled();
      expect(listMessages).not.toHaveBeenCalled();

      const confirmation = event('Sí');
      deleteThread.mockRejectedValueOnce(new Error('Interrupted cleanup'));
      await postWhatsAppMessage(app, appSecret, confirmation, [
        { user_id: otherSender, profile: { name: 'Otro cliente' } },
        { user_id: sender, wa_id: '525512345678', profile: { name: 'Cliente de WhatsApp' } },
      ]).expect(500);
      const [order] = await orders();
      expect(order).toMatchObject({
        article_ids: [second, first], status: 'pending', expires_at: null, delivery_destination: sender,
      });
      expect(listMessages).not.toHaveBeenCalled();
      app = createTestApp();
      messages.sendTextReply.mockClear();
      await post(confirmation);
      expect(sentTexts()).toEqual([expect.stringContaining(`Folio ${order?.folio ?? ''}: Pendiente de aprobación.`)]);
      expect(deleteThread).toHaveBeenLastCalledWith(`whatsapp:${sender}`);
      messages.sendTextReply.mockClear();
      await post(confirmation);
      expect(sentTexts()).toEqual([expect.stringContaining('no transfieras dinero todavía.')]);
      expect(await orders()).toHaveLength(1);
      await postWhatsAppMessage(app, appSecret, event('¿Hacen envíos?'), [
        { user_id: sender, wa_id: '525598765432', profile: { name: 'Nombre de consulta' } },
      ]).expect(200);
      await send('Reservar 1');
      expect(lastReply()).toContain('vuelve a abrir el catálogo');
      for (const from of senders) {
        await selections.allocateNumbers(from, nextDay, articleIds);
        await selections.save(from, { catalogDate: nextDay, articleIds });
        await send('Reservar 1,2', from);
      }
      messages.sendTextReply.mockClear();
      await send('Confirmar', otherSender);
      const confirmed = await orders();
      expect(confirmed).toHaveLength(2);
      expect(confirmed[1]?.status).toBe('pending');
      expect(sentTexts()).toEqual([expect.stringContaining(`Folio ${confirmed[1]?.folio ?? ''}: Pendiente de aprobación.`)]);
      expect(await queryRows(pool, `
        SELECT sender.display_name, sender.phone_number, sender.meta_user_id
        FROM whatsapp_reservation_orders AS reservation
        JOIN whatsapp_senders AS sender USING (whatsapp_sender_id)
        WHERE reservation.whatsapp_sender_id = ANY($1::text[])
        ORDER BY reservation.folio
      `, [senders])).toEqual([
        { display_name: 'Cliente de WhatsApp', phone_number: '525512345678', meta_user_id: sender },
        { display_name: null, phone_number: null, meta_user_id: otherSender },
      ]);
      expect(await queryRows(pool, 'SELECT status FROM articles WHERE id = ANY($1::bigint[])', [articleIds]))
        .toEqual([{ status: 'available' }, { status: 'available' }]);

      listMessages.mockClear();
      await send('No');
      expect(lastReply()).toContain('Cancelé');
      await expect(selections.getCurrent(sender)).resolves.toBeNull();
      expect(await orders()).toHaveLength(2);

      await send(`Cancelar folio ${order?.folio ?? ''}`);
      await send(`Confirmar folio ${confirmed[1]?.folio ?? ''}`, otherSender);
      expect(lastReply()).toContain(`Folio ${confirmed[1]?.folio ?? ''}: Pendiente de aprobación.`);
      await send(`Cancelar folio ${confirmed[1]?.folio ?? ''}`, otherSender);

      await selections.save(sender, { catalogDate: nextDay, articleIds });
      await send('Reservar 1,2');
      expect(lastReply()).toContain('Marca Uno, Marca Dos');
      await pool.query("UPDATE articles SET status = 'reserved' WHERE id = $1", [second]);
      await send('Sí');
      expect(lastReply()).toContain('Vuelve a abrir el catálogo');
      await expect(selections.getCurrent(sender)).resolves.toBeNull();
      expect(await orders()).toHaveLength(2);

      await pool.query(`DELETE FROM cell_phone_articles WHERE id = $1`, [second]);
      await selections.save(sender, { catalogDate: nextDay, articleIds: [first] });
      await send('Reservar 1,2');
      expect(lastReply()).toContain('ya no están disponibles');
      await expect(selections.getCurrent(sender)).resolves.toBeNull();
      expect(await orders()).toHaveLength(2);
      expect(listMessages).not.toHaveBeenCalled();
    } finally {
      try {
        for (const table of [
          'whatsapp_reservation_outbox', 'whatsapp_reservation_transitions',
          'whatsapp_reservation_items',
        ]) {
          await pool.query(`DELETE FROM ${table} WHERE folio IN (
            SELECT folio FROM whatsapp_reservation_orders WHERE whatsapp_sender_id = ANY($1::text[])
          )`, [senders]);
        }
        for (const table of [
          'whatsapp_reservation_confirmations', 'whatsapp_reservation_orders', 'whatsapp_senders',
          'whatsapp_catalog_pages', 'whatsapp_catalog_numbering',
        ]) {
          await pool.query(`DELETE FROM ${table} WHERE whatsapp_sender_id = ANY($1::text[])`, [senders]);
        }
        await pool.query('DELETE FROM cell_phone_articles WHERE id = ANY($1::bigint[])', [articleIds]);
      } finally {
        await pool.end();
      }
    }
  });
});
