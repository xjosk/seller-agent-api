import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../../../src/app.js';
import type { WhatsAppMessage } from '../../../src/models/whatsapp-webhook.model.js';
import { PostgresAgentMessageRepository } from '../../../src/services/agent-messages/postgres-agent-message-repository.js';
import { createPostgresPool, migratePostgres, queryRows } from '../../../src/services/database/postgres-database.js';
import { PostgresWhatsAppReservationRepository } from '../../../src/services/reservations/postgres-whatsapp-reservation-repository.js';
import { WhatsAppReservationService } from '../../../src/services/reservations/whatsapp-reservation.service.js';
import { PostgresWhatsAppCatalogSelectionRepository } from '../../../src/services/whatsapp/postgres-whatsapp-catalog-selection-repository.js';
import { postWhatsAppMessage } from '../../helpers/webhook-test.helper.js';

const databaseUrl = process.env['TEST_DATABASE_URL'];

describe.skipIf(!databaseUrl)('WhatsApp reservations with PostgreSQL', () => {
  it('keeps exact selections and recovers confirmation, cancellation and unavailability', async () => {
    if (!databaseUrl) return;
    const pool = createPostgresPool(databaseUrl);
    const sender = randomUUID();
    const otherSender = randomUUID();
    const senders = [sender, otherSender];
    const articleIds: string[] = [];
    const messageIds: string[] = [];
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
    const orders = () => queryRows<{ folio: string; article_ids: string[]; status: string }>(pool, `
      SELECT folio, article_ids, status FROM whatsapp_reservation_orders
      WHERE whatsapp_sender_id = ANY($1::text[]) ORDER BY folio
    `, [senders]);

    try {
      await migratePostgres(pool);
      const reserved = await agentMessages.createBatch([
        { showWhen: 'reserved', position: 2, text: 'Recibirás instrucciones.' },
        { showWhen: 'reserved', position: 1, text: 'Gracias por tu solicitud.' },
        { showWhen: 'reserved', position: 1, text: 'La revisaremos pronto.' },
      ]);
      messageIds.push(...reserved.map(({ id }) => id));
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
      expect(lastReply()).toMatch(/Ver catálogo.*\n.*Reserva con ‘Quiero reservar’ o ‘Reservar’ 1,2,3,4/);
      for (const { text } of reserved) expect(sentTexts()).not.toContain(text);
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
        expect(lastReply()).toContain('Quieres reservar: Marca Uno.');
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
      expect(order).toMatchObject({ article_ids: [second, first], status: 'pending_admin_confirmation' });
      expect(listMessages).not.toHaveBeenCalled();
      app = createTestApp();
      messages.sendTextReply.mockClear();
      listMessages.mockResolvedValueOnce([]);
      await post(confirmation);
      const summary = `Recibimos tu solicitud de reserva con folio ${order?.folio ?? ''} para Marca Dos, Marca Uno. Está pendiente de confirmación por un administrador.`;
      expect(sentTexts()).toEqual([summary]);
      expect(deleteThread).toHaveBeenLastCalledWith(`whatsapp:${sender}`);
      messages.sendTextReply.mockClear();
      listMessages.mockRejectedValueOnce(new Error('No se pudo leer la configuración'));
      await post(confirmation);
      expect(sentTexts()).toEqual([summary]);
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
      expect(sentTexts()).toEqual([
        `Recibimos tu solicitud de reserva con folio ${confirmed[1]?.folio ?? ''} para Marca Uno, Marca Dos. Está pendiente de confirmación por un administrador.`,
        ...reserved.toSorted((a, b) => a.position - b.position || a.id.localeCompare(b.id)).map(({ text }) => text),
      ]);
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

      await pool.query(`UPDATE cell_phone_articles SET status = 'unavailable' WHERE id = $1`, [second]);
      listMessages.mockClear();
      await send('¿Hacen envíos?');
      expect(lastReply()).toContain('ya no están disponibles');
      await expect(selections.getCurrent(sender)).resolves.toBeNull();
      expect(await orders()).toHaveLength(2);

      await selections.save(sender, { catalogDate: nextDay, articleIds: [first] });
      await send('Reservar 1,2');
      expect(lastReply()).toContain('ya no están disponibles');
      await expect(selections.getCurrent(sender)).resolves.toBeNull();
      expect(await orders()).toHaveLength(2);
      expect(listMessages).not.toHaveBeenCalled();
    } finally {
      try {
        await pool.query('DELETE FROM agent_messages WHERE id = ANY($1::uuid[])', [messageIds]);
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
