import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../../../src/app.js';
import type { WhatsAppMessage } from '../../../src/models/whatsapp-webhook.model.js';
import type { ConversationService } from '../../../src/services/conversation/conversation.service.js';
import { OrderService } from '../../../src/services/orders/order.service.js';
import { OrdersFeature } from '../../../src/services/orders/orders-feature.js';
import { PostgresArticleRepository } from '../../../src/services/articles/postgres-article-repository.js';
import { createPostgresPool, migratePostgres, queryRows } from '../../../src/services/database/postgres-database.js';
import { PostgresOrderRepository } from '../../../src/services/orders/postgres-order-repository.js';
import { PostgresWhatsAppCatalogSelectionRepository } from '../../../src/services/whatsapp/postgres-whatsapp-catalog-selection-repository.js';
import { PostgresWhatsAppOrderCloseRepository } from '../../../src/services/whatsapp/postgres-whatsapp-order-close-repository.js';
import { postWhatsAppMessage } from '../../helpers/webhook-test.helper.js';

const databaseUrl = process.env['TEST_DATABASE_URL'];

describe.skipIf(!databaseUrl)('WhatsApp order close with PostgreSQL', () => {
  it('binds confirmation and the complete summary to the inbound event across retries and later orders', async () => {
    if (!databaseUrl) return;
    const pool = createPostgresPool(databaseUrl);
    const sender = randomUUID();
    const otherSender = randomUUID();
    const articleIds: string[] = [];
    try {
      await migratePostgres(pool);
      async function addArticle(model: string): Promise<string> {
        const [row] = await queryRows<{ id: string }>(pool, `
          INSERT INTO cell_phone_articles (type, brand, model, price_mxn)
          VALUES ('cell_phone', 'Marca', $1, 100) RETURNING id
        `, [model]);
        if (!row) throw new Error('Expected inserted article');
        articleIds.push(row.id);
        return row.id;
      }
      const first = await addArticle('Uno');
      const second = await addArticle('Dos');
      const articles = new PostgresArticleRepository(pool);
      const orderClose = new PostgresWhatsAppOrderCloseRepository(pool);
      const orders = new OrderService(new PostgresOrderRepository(pool, orderClose));
      const selections = new PostgresWhatsAppCatalogSelectionRepository(pool, () => new Date('2026-12-17T00:00:00Z'));
      const conversation = {
        tryKnowledgeReply: vi.fn<ConversationService['tryKnowledgeReply']>().mockResolvedValue(null),
        generateFallbackReplyWithMedia: vi.fn<ConversationService['generateFallbackReplyWithMedia']>()
          .mockResolvedValue({ text: 'Otra consulta' }),
        openWelcomeCatalog: vi.fn<ConversationService['openWelcomeCatalog']>(),
        deleteThread: vi.fn<ConversationService['deleteThread']>().mockRejectedValueOnce(new Error('Interrupted')),
        hasActiveThread: vi.fn<ConversationService['hasActiveThread']>().mockResolvedValue(true),
        hasCatalogReference: vi.fn<ConversationService['hasCatalogReference']>().mockResolvedValue(true),
        ensureThread: vi.fn<ConversationService['ensureThread']>(),
      };
      const messages = { sendTextReply: vi.fn(), sendImageReply: vi.fn() };
      const appSecret = 'test-app-secret';
      const createTestApp = () => createApp({
        whatsApp: { verifyToken: 'test-verify-token', appSecret },
        catalog: { orders: new OrdersFeature(orders, articles, orderClose) },
        whatsAppConversation: {
          conversation, messages, selections,
          images: { download: vi.fn().mockResolvedValue(Buffer.from('webp')) },
          catalog: {
            findCurrentById: async (id) => {
              const article = await articles.findById(id);
              return article && { ...article, images: [
                { id: '1', key: 'photo.webp', url: 'https://example.com/photo.webp', width: 100, height: 100 },
              ] };
            },
          },
          faqs: { listActive: vi.fn().mockResolvedValue([]) },
        },
      });
      let app = createTestApp();
      const event = (body: string): WhatsAppMessage => ({
        from_user_id: sender, id: randomUUID(), type: 'text',
        timestamp: String(Math.floor(Date.now() / 1000)), text: { body },
      });
      const post = (message: WhatsAppMessage, status = 200) => postWhatsAppMessage(app, appSecret, message).expect(status);
      const send = (body: string) => post(event(body));
      const selection = {
        catalogDate: '2026-12-16', articleIds: [first, second],
        numberedArticleIds: [first, second],
        pendingStep: 'offer_photo', selectedArticleId: first,
      } as const;
      await selections.save(sender, selection);
      await selections.save(otherSender, selection);
      await send('Agrega el 1');
      expect(messages.sendTextReply.mock.lastCall?.[1]).toMatch(/¿Quieres finalizar tu pedido\?$/);
      await send('2');
      const order = await orders.getPending(sender);
      if (!order) throw new Error('Expected pending order');
      expect(order.items.map(({ articleId }) => articleId)).toEqual([first, second]);
      expect(await articles.findById(first)).toMatchObject({ status: 'available' });

      await send('¿Cómo puedo finalizar mi pedido?');
      await send('Mi pedido');
      expect(messages.sendTextReply.mock.lastCall?.[1]).toMatch(/¿Quieres finalizar tu pedido\?$/);
      await send('¿Cuántos artículos tengo?');
      await send('Quiero concluir');
      expect(await orders.getPending(sender)).toMatchObject({ id: order.id });
      await send('Mi pedido');
      await send('Detalle del 1');
      await send('Sí');
      expect(messages.sendImageReply).toHaveBeenCalledTimes(1);
      expect(await orders.getPending(sender)).toMatchObject({ id: order.id });
      await send('Mi pedido');
      messages.sendTextReply.mockClear();
      const confirmation = event('Sí');
      conversation.tryKnowledgeReply.mockClear().mockResolvedValueOnce('Respuesta FAQ');
      await post(confirmation, 500);
      expect(messages.sendTextReply).not.toHaveBeenCalled();
      expect(await orders.getById(sender, order.id)).toMatchObject({
        status: 'confirmed', items: [{ articleId: first }, { articleId: second }],
      });
      expect(await articles.findById(first)).toMatchObject({ status: 'reserved' });
      expect(await articles.findById(second)).toMatchObject({ status: 'reserved' });

      app = createTestApp();
      conversation.hasActiveThread.mockResolvedValueOnce(false);
      await post(confirmation);
      expect(messages.sendTextReply).toHaveBeenCalledExactlyOnceWith(confirmation,
        `Pedido #${order.id} confirmado\n• Marca Uno — $100.00 MXN\n• Marca Dos — $100.00 MXN\n` +
        'Total: $200.00 MXN\n\nReenvia este mensaje al vendedor para la compra');
      expect(await selections.getCurrent(sender)).toBeNull();
      await expect(selections.allocateNumbers(sender, selection.catalogDate, [second])).resolves.toEqual([first, second]);
      expect(await selections.getCurrent(otherSender)).toEqual(selection);
      expect(conversation.deleteThread.mock.calls).toEqual([[`whatsapp:${sender}`], [`whatsapp:${sender}`]]);
      expect(conversation.ensureThread).not.toHaveBeenCalled();
      expect(conversation.tryKnowledgeReply).not.toHaveBeenCalled();
      conversation.tryKnowledgeReply.mockReset().mockResolvedValue(null);

      const next = await orders.addToPending(sender, await addArticle('Siguiente'));
      await selections.save(sender, selection);
      await post(confirmation);
      expect(messages.sendTextReply).toHaveBeenCalledTimes(1);
      expect(await selections.getCurrent(sender)).toEqual(selection);
      expect(await orders.getPending(sender)).toMatchObject({ id: next.order.id });

      for (const phrase of [
        'Deseo finalizar mi pedido', 'Deseo continuar con mi pedido', 'Hagamos mi pedido',
        'Pasemos a concluir mi pedido', 'Quiero concluir mi pedido',
      ]) {
        const pending = await orders.addToPending(sender, await addArticle(phrase));
        await send(phrase);
        expect(await orders.getById(sender, pending.order.id)).toMatchObject({ status: 'confirmed' });
      }

      const oversized = await addArticle('X'.repeat(100));
      let large = await orders.addToPending(sender, oversized);
      for (let article = 1; article < 36; article += 1) {
        large = await orders.addToPending(sender, await addArticle(`${'X'.repeat(98)}${String(article).padStart(2, '0')}`));
      }
      await send('Deseo finalizar mi pedido');
      expect(messages.sendTextReply.mock.lastCall?.[1]).toContain('no cabe en un solo mensaje');
      expect(await orders.getPending(sender)).toEqual(large.order);
      await pool.query(`UPDATE cell_phone_articles SET status = 'sold' WHERE id = $1`, [oversized]);
      await selections.save(sender, selection);
      await send('Deseo finalizar mi pedido');
      expect(messages.sendTextReply.mock.lastCall?.[1]).toContain('ya no está disponible');
      expect(await selections.getCurrent(sender)).toEqual(selection);
      expect(await orders.getPending(sender)).toEqual(large.order);

      conversation.deleteThread.mockClear();
      await send('Mi pedido');
      await send('Estoy de acuerdo');
      await send('Cancela mi pedido');
      await send('No');
      await send('Sí, estoy seguro');
      expect(await orders.getPending(sender)).toEqual(large.order);
      await send('Cancela mi pedido');
      await send('¿Cuántos artículos tengo?');
      const expiredCancellation = event('Sí, estoy seguro');
      await post(expiredCancellation);
      await send('Cancela mi pedido');
      await post(expiredCancellation);
      expect(await orders.getPending(sender)).toEqual(large.order);
      expect(conversation.deleteThread).not.toHaveBeenCalled();

      app = createTestApp();
      const cancellation = event('Estoy de acuerdo');
      conversation.deleteThread.mockRejectedValueOnce(new Error('Interrupted cancellation'));
      await post(cancellation, 500);
      expect(await orders.getById(sender, large.order.id)).toMatchObject({
        status: 'cancelled', items: large.order.items,
      });
      await post(cancellation);
      expect(messages.sendTextReply.mock.lastCall).toEqual([cancellation, 'Tu pedido fue cancelado.']);
      expect(await selections.getCurrent(sender)).toBeNull();
      expect(await selections.getCurrent(otherSender)).toEqual(selection);
      expect(conversation.deleteThread.mock.calls).toEqual([[`whatsapp:${sender}`], [`whatsapp:${sender}`]]);

      await send('Cancela mi pedido');
      expect(messages.sendTextReply.mock.lastCall?.[1]).toBe('No tienes un pedido pendiente para cancelar.');
      const shared = await addArticle('Compartido');
      const replacement = await orders.addToPending(sender, shared);
      await post(cancellation);
      expect(await orders.getPending(sender)).toEqual(replacement.order);

      const extra = await addArticle('Exclusivo');
      const competing = await orders.addToPending(otherSender, extra);
      await orders.addToPending(otherSender, shared);
      const results = await Promise.allSettled([
        orders.confirm(sender, replacement.order.id),
        orders.confirm(otherSender, competing.order.id),
      ]);
      expect(results.filter(({ status }) => status === 'fulfilled')).toHaveLength(1);
      expect(await articles.findById(shared)).toMatchObject({ status: 'reserved' });
      if (results[1].status === 'rejected') {
        expect(await orders.getPending(otherSender)).toMatchObject({ id: competing.order.id });
        expect(await articles.findById(extra)).toMatchObject({ status: 'available' });
      } else {
        expect(await orders.getPending(sender)).toMatchObject({ id: replacement.order.id });
        expect(await articles.findById(extra)).toMatchObject({ status: 'reserved' });
      }
    } finally {
      try {
        for (const table of ['whatsapp_order_close_attempts', 'whatsapp_order_close_prompts', 'whatsapp_catalog_selections', 'orders']) {
          await pool.query(`DELETE FROM ${table} WHERE whatsapp_sender_id = ANY($1::text[])`, [[sender, otherSender]]);
        }
        await pool.query('DELETE FROM cell_phone_articles WHERE id = ANY($1::bigint[])', [articleIds]);
      } finally {
        await pool.end();
      }
    }
  });
});
