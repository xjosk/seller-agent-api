import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { WhatsAppMessage } from '../../../src/models/whatsapp-webhook.model.js';
import type { ConversationService } from '../../../src/services/conversation/conversation.service.js';
import { OrderService } from '../../../src/services/orders/order.service.js';
import { PostgresArticleRepository } from '../../../src/services/articles/postgres-article-repository.js';
import { createPostgresPool, migratePostgres, queryRows } from '../../../src/services/database/postgres-database.js';
import { PostgresOrderRepository } from '../../../src/services/orders/postgres-order-repository.js';
import { PostgresWhatsAppCatalogSelectionRepository } from '../../../src/services/whatsapp/postgres-whatsapp-catalog-selection-repository.js';
import { WhatsAppConversationService } from '../../../src/services/whatsapp/whatsapp-conversation.service.js';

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
      const orders = new OrderService(new PostgresOrderRepository(pool));
      const selections = new PostgresWhatsAppCatalogSelectionRepository(pool, () => new Date('2026-12-17T00:00:00Z'));
      const conversation = {
        tryKnowledgeReply: vi.fn<ConversationService['tryKnowledgeReply']>().mockResolvedValue(null),
        generateFallbackReplyWithMedia: vi.fn<ConversationService['generateFallbackReplyWithMedia']>()
          .mockResolvedValue({ text: 'Otra consulta' }),
        deleteThread: vi.fn<ConversationService['deleteThread']>().mockRejectedValueOnce(new Error('Interrupted')),
        hasActiveThread: vi.fn<ConversationService['hasActiveThread']>(),
        ensureThread: vi.fn<ConversationService['ensureThread']>(),
      };
      const messages = { sendTextReply: vi.fn(), sendImageReply: vi.fn() };
      const createService = () => new WhatsAppConversationService(
        conversation, messages, { download: vi.fn() }, selections, { orders, articles },
      );
      let service = createService();
      const event = (body: string): WhatsAppMessage => ({
        from_user_id: sender, id: randomUUID(), type: 'text', timestamp: '1749416383', text: { body },
      });
      const send = (body: string) => service.handleMessage(event(body));
      const selection = {
        catalogDate: '2026-12-16', articleIds: [first, second],
        pendingStep: 'offer_photo', selectedArticleId: first,
      } as const;
      await selections.save(sender, selection);
      await selections.save(otherSender, selection);
      const { order } = await orders.addToPending(sender, first);
      await orders.addToPending(sender, second);

      await send('¿Cómo puedo finalizar mi pedido?');
      await send('Mi pedido');
      expect(messages.sendTextReply.mock.lastCall?.[1]).toMatch(/¿Quieres finalizar tu pedido\?$/);
      await send('¿Cuántos artículos tengo?');
      await send('Quiero concluir');
      expect(await orders.getPending(sender)).toMatchObject({ id: order.id });
      await send('Mi pedido');
      messages.sendTextReply.mockClear();
      const confirmation = event('¡Finaliza!');
      await expect(service.handleMessage(confirmation)).rejects.toThrow('Interrupted');
      expect(messages.sendTextReply).not.toHaveBeenCalled();
      expect(await orders.getById(sender, order.id)).toMatchObject({
        status: 'confirmed', items: [{ articleId: first }, { articleId: second }],
      });

      service = createService();
      await service.handleMessage(confirmation);
      expect(messages.sendTextReply).toHaveBeenCalledExactlyOnceWith(confirmation,
        `Pedido #${order.id} confirmado\n• Marca Uno — $100.00 MXN\n• Marca Dos — $100.00 MXN\n` +
        'Total: $200.00 MXN\n\nReenvia este mensaje al vendedor para la compra');
      expect(await selections.getCurrent(sender)).toBeNull();
      expect(await selections.getCurrent(otherSender)).toEqual(selection);
      expect(conversation.deleteThread.mock.calls).toEqual([[`whatsapp:${sender}`], [`whatsapp:${sender}`]]);

      const next = await orders.addToPending(sender, first);
      await selections.save(sender, selection);
      await service.handleMessage(confirmation);
      expect(messages.sendTextReply).toHaveBeenCalledTimes(1);
      expect(await selections.getCurrent(sender)).toEqual(selection);
      expect(await orders.getPending(sender)).toMatchObject({ id: next.order.id });

      for (const phrase of [
        'Deseo finalizar mi pedido', 'Deseo continuar con mi pedido', 'Hagamos mi pedido',
        'Pasemos a concluir mi pedido', 'Quiero concluir mi pedido',
      ]) {
        const pending = await orders.addToPending(sender, first);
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
      await service.handleMessage(expiredCancellation);
      await send('Cancela mi pedido');
      await service.handleMessage(expiredCancellation);
      expect(await orders.getPending(sender)).toEqual(large.order);
      expect(conversation.deleteThread).not.toHaveBeenCalled();

      service = createService();
      const cancellation = event('Estoy de acuerdo');
      conversation.deleteThread.mockRejectedValueOnce(new Error('Interrupted cancellation'));
      await expect(service.handleMessage(cancellation)).rejects.toThrow('Interrupted cancellation');
      expect(await orders.getById(sender, large.order.id)).toMatchObject({ status: 'cancelled' });
      await service.handleMessage(cancellation);
      expect(messages.sendTextReply.mock.lastCall).toEqual([cancellation, 'Tu pedido fue cancelado.']);
      expect(await selections.getCurrent(sender)).toBeNull();
      expect(await selections.getCurrent(otherSender)).toEqual(selection);
      expect(conversation.deleteThread.mock.calls).toEqual([[`whatsapp:${sender}`], [`whatsapp:${sender}`]]);

      await send('Cancela mi pedido');
      expect(messages.sendTextReply.mock.lastCall?.[1]).toBe('No tienes un pedido pendiente para cancelar.');
      const replacement = await orders.addToPending(sender, first);
      await service.handleMessage(cancellation);
      expect(await orders.getPending(sender)).toEqual(replacement.order);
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
