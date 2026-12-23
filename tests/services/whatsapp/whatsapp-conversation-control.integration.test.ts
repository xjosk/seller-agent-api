import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../../../src/app.js';
import type { Auth } from '../../../src/auth.js';
import { AdminAuthService } from '../../../src/services/auth/admin-auth.service.js';
import { AIMessage, fakeModel } from 'langchain';
import sharp from 'sharp';
import { createPostgresPool, migratePostgres, queryRows, type PostgresPool } from '../../../src/services/database/postgres-database.js';
import { ConversationService } from '../../../src/services/conversation/conversation.service.js';
import { PostgresWhatsAppReservationRepository } from '../../../src/services/reservations/postgres-whatsapp-reservation-repository.js';
import { sendReservationNotice } from '../../../src/services/reservations/whatsapp-reservation-jobs.js';
import { PostgresWhatsAppConversationControlRepository } from '../../../src/services/whatsapp/postgres-whatsapp-conversation-control-repository.js';
import { PostgresWhatsAppCatalogSelectionRepository } from '../../../src/services/whatsapp/postgres-whatsapp-catalog-selection-repository.js';
import { processWhatsAppAgentJob, WhatsAppAgentTurnCancelled } from '../../../src/services/whatsapp/whatsapp-agent-jobs.js';
import { WhatsAppConversationService } from '../../../src/services/whatsapp/whatsapp-conversation.service.js';
import { WhatsAppMessageService } from '../../../src/services/whatsapp/whatsapp-message.service.js';

const databaseUrl = process.env['TEST_DATABASE_URL'];
const describePostgres = databaseUrl ? describe : describe.skip;

async function enableTestScope(pool: PostgresPool, scope: { businessId: string; phoneNumberId: string }) {
  await pool.query(`
    INSERT INTO whatsapp_number_automation (business_id, waba_id, phone_number_id, status, reason, actor)
    VALUES ($1, 'test-waba', $2, 'ENABLED', 'test fixture', 'test')
  `, [scope.businessId, scope.phoneNumberId]);
}

async function clearScope(pool: PostgresPool, businessId: string) {
  const ids = 'SELECT id FROM whatsapp_conversations WHERE business_id = $1';
  await pool.query(`DELETE FROM whatsapp_agent_attempts WHERE job_id IN (
    SELECT id FROM whatsapp_agent_jobs WHERE conversation_id IN (${ids}))`, [businessId]);
  for (const table of ['whatsapp_agent_jobs', 'whatsapp_conversation_messages', 'whatsapp_conversation_aliases',
    'whatsapp_conversation_control_history', 'whatsapp_conversation_control_operations']) {
    await pool.query(`DELETE FROM ${table} WHERE conversation_id IN (${ids})`, [businessId]);
  }
  await pool.query('DELETE FROM whatsapp_conversation_events WHERE business_id = $1', [businessId]);
  await pool.query('DELETE FROM whatsapp_conversations WHERE business_id = $1', [businessId]);
  await pool.query('DELETE FROM whatsapp_number_automation WHERE business_id = $1', [businessId]);
}

function conversationAdminApi(repository: PostgresWhatsAppConversationControlRepository) {
  const authentication = new AdminAuthService({ api: { getSession: ({ headers }: { headers: Headers }) => {
    const actor = headers.get('authorization');
    return Promise.resolve(actor ? { user: { email: actor, role: actor === 'member' ? 'user' : 'admin' } } : null);
  } } } as unknown as Auth);
  return request(createApp({
    whatsApp: { appSecret: 'secret', verifyToken: 'token' },
    whatsAppConversationAdmin: { repository, authentication },
  }));
}

describePostgres('WhatsApp conversation control', () => {
  it('scopes the admin API and serializes operators, echoes and operation retries', async () => {
    if (!databaseUrl) return;
    const pool = createPostgresPool(databaseUrl);
    const scope = { businessId: randomUUID(), phoneNumberId: 'admin-number' };
    const repository = new PostgresWhatsAppConversationControlRepository(pool, scope);
    const api = conversationAdminApi(repository);
    const base = '/api/admin/whatsapp/conversations';
    const noLegacy = () => Promise.resolve(false);
    try {
      await migratePostgres(pool);
      await enableTestScope(pool, scope);
      for (const phoneNumberId of [scope.phoneNumberId, 'other-number']) {
        await new PostgresWhatsAppConversationControlRepository(pool, { ...scope, phoneNumberId }).receiveMessage({
          message: { id: randomUUID(), from_user_id: 'MX.AdminConsumer', timestamp: '1', type: 'image',
            image: { id: 'private-media-id', caption: 'Producto' } },
          contact: { profile: { name: 'Consumidor' } }, eligible: true,
        }, noLegacy);
      }
      const [visible] = await queryRows<{ id: string }>(pool,
        'SELECT id FROM whatsapp_conversations WHERE business_id = $1 AND phone_number_id = $2', [scope.businessId, scope.phoneNumberId]);
      const [hidden] = await queryRows<{ id: string }>(pool,
        'SELECT id FROM whatsapp_conversations WHERE business_id = $1 AND phone_number_id = $2', [scope.businessId, 'other-number']);
      if (!visible || !hidden) throw new Error('Missing conversations');
      const get = (path: string) => api.get(path).set('Authorization', 'operator@example.com');
      const post = (path: string, expectedRevision: string, operationId = randomUUID(), actor = 'operator@example.com') =>
        api.post(path).set('Authorization', actor).send({ operationId, expectedRevision });
      const chat = `${base}/${visible.id}`;
      await api.get(base).expect(401);
      await api.post(`${chat}/take-control`).expect(401);
      await api.get(chat).set('Authorization', 'member').expect(403);
      await post(`${chat}/take-control`, '0', randomUUID(), 'member').expect(403);
      for (const suffix of ['', '/messages', '/control-history']) await get(`${base}/${hidden.id}${suffix}`).expect(404);
      await post(`${base}/${hidden.id}/take-control`, '0').expect(404);
      const list = await get(base).expect(200);
      expect(list.body).toMatchObject({ items: [{ id: visible.id, label: 'Consumidor' }], nextCursor: null });
      const messages = await get(`${chat}/messages`).expect(200);
      expect(messages.body).toMatchObject({ items: [{ type: 'image', text: 'Producto', origin: 'CUSTOMER' }] });
      expect(messages.text).not.toContain('private');

      const commands = [{ operationId: randomUUID(), actor: 'first@example.com' },
        { operationId: randomUUID(), actor: 'second@example.com' }];
      const results = await Promise.all(commands.map(({ operationId, actor }) =>
        post(`${chat}/take-control`, '0', operationId, actor)));
      expect(results.map(({ status }) => status).sort()).toEqual([200, 409]);
      const winner = commands[results.findIndex(({ status }) => status === 200)];
      if (!winner) throw new Error('Missing successful takeover');
      await repository.receiveAuxiliaryEvent({ kind: 'BUSINESS_APP', message: {
        id: randomUUID(), to_user_id: 'MX.AdminConsumer', timestamp: '2', type: 'text',
      } }, noLegacy);
      await post(`${chat}/resume-bot`, '1').expect(409);
      await post(`${chat}/resume-bot`, '2').expect(200);
      const retry = await post(`${chat}/take-control`, '0', winner.operationId, winner.actor).expect(200);
      expect(retry.body).toMatchObject({
        result: { mode: 'HUMAN_ACTIVE', revision: '1' }, current: { mode: 'BOT_ACTIVE', revision: '3' },
      });
      await post(`${chat}/take-control`, '3', winner.operationId, winner.actor).expect(409);
      const history = await get(`${chat}/control-history?limit=2`).expect(200);
      expect(history.body).toMatchObject({ items: [{ revision: '3' }, { revision: '2' }] });
      const cursor = (history.body as { nextCursor: string }).nextCursor;
      expect(typeof cursor).toBe('string');
      const older = await get(`${chat}/control-history?cursor=${cursor}`).expect(200);
      expect(older.body).toMatchObject({ items: [{ revision: '1', actor: winner.actor }, { revision: '0' }], nextCursor: null });
    } finally {
      try {
        await clearScope(pool, scope.businessId);
      } finally {
        await pool.end();
      }
    }
  });

  it('deduplicates a BSUID echo across resume and invalidates other pending jobs on number block', async () => {
    if (!databaseUrl) return;
    const pool = createPostgresPool(databaseUrl);
    const scope = { businessId: randomUUID(), phoneNumberId: 'test-number' };
    const repository = new PostgresWhatsAppConversationControlRepository(pool, scope);
    const noLegacy = () => Promise.resolve(false);
    try {
      await migratePostgres(pool);
      await enableTestScope(pool, scope);
      for (const from_user_id of ['MX.ConsumerA', 'MX.ConsumerB']) {
        await repository.receiveMessage({
          message: { id: randomUUID(), from_user_id, type: 'text', timestamp: '1' },
          contact: undefined, eligible: true,
        }, noLegacy);
      }
      const echo = { kind: 'BUSINESS_APP', message: {
        id: randomUUID(), to_user_id: 'MX.ConsumerA', type: 'text', timestamp: '1',
      } } as const;
      await repository.receiveAuxiliaryEvent(echo, noLegacy);
      const [paused] = await queryRows<{ id: string; revision: string }>(pool, `
        SELECT id, revision FROM whatsapp_conversations WHERE business_id = $1 AND mode = 'HUMAN_ACTIVE'
      `, [scope.businessId]);
      if (!paused) throw new Error('Missing paused conversation');
      await repository.changeMode({
        conversationId: paused.id, expectedRevision: paused.revision, mode: 'BOT_ACTIVE',
        actor: 'operator', reason: 'test', operationId: randomUUID(),
      }, () => Promise.resolve(true));
      await repository.receiveAuxiliaryEvent(echo, noLegacy);
      expect(await queryRows(pool, 'SELECT mode FROM whatsapp_conversations WHERE id = $1', [paused.id]))
        .toEqual([{ mode: 'BOT_ACTIVE' }]);
      expect(await queryRows(pool, 'SELECT id FROM whatsapp_conversation_messages WHERE meta_message_id = $1', [echo.message.id]))
        .toHaveLength(1);
      expect(await queryRows(pool, `
        SELECT j.state FROM whatsapp_agent_jobs j JOIN whatsapp_conversations c ON c.id = j.conversation_id
        WHERE c.business_id = $1 AND j.state = 'PENDING'
      `, [scope.businessId])).toEqual([{ state: 'PENDING' }]);
      await pool.query("SELECT set_whatsapp_number_automation($1, 'test-waba', $2, 0, 'BLOCKED', 'test block', 'test')",
        [scope.businessId, scope.phoneNumberId]);
      await pool.query("SELECT set_whatsapp_number_automation($1, 'test-waba', $2, 1, 'ENABLED', 'test revalidation', 'test')",
        [scope.businessId, scope.phoneNumberId]);
      expect(await processWhatsAppAgentJob(pool, scope, () => Promise.reject(new Error('Obsolete job ran')))).toBe(false);
    } finally {
      try {
        await clearScope(pool, scope.businessId);
      } finally {
        await pool.end();
      }
    }
  });

  it('serves the takeover and resume flow while an in-flight reply finishes', async () => {
    if (!databaseUrl) return;
    const pool = createPostgresPool(databaseUrl);
    const scope = { businessId: randomUUID(), phoneNumberId: 'test-number' };
    const repository = new PostgresWhatsAppConversationControlRepository(pool, scope);
    const api = conversationAdminApi(repository);
    const base = '/api/admin/whatsapp/conversations';
    const get = (path: string) => api.get(path).set('Authorization', 'operator@example.com');
    const command = (path: string, expectedRevision: string) => api.post(path)
      .set('Authorization', 'operator@example.com').send({ expectedRevision, operationId: randomUUID() });
    let signalEntered: (() => void) | undefined;
    let finishSend: ((response: Response) => void) | undefined;
    const entered = new Promise<void>((resolve) => { signalEntered = resolve; });
    const respond = new Promise<Response>((resolve) => { finishSend = resolve; });
    let sends = 0;
    const messages = new WhatsAppMessageService(
      { accessToken: 'unused', phoneNumberId: scope.phoneNumberId, graphApiVersion: 'test' },
      async () => {
        sends++;
        signalEntered?.();
        return respond;
      },
    );
    const inbound = { id: randomUUID(), from: '525599001234', from_user_id: 'MX.TestFragment', type: 'text', timestamp: '1' };
    try {
      await migratePostgres(pool);
      await enableTestScope(pool, scope);
      const receive = () => repository.receiveMessage({ message: inbound, contact: undefined, eligible: true },
        () => Promise.resolve(false));
      expect((await Promise.all([receive(), receive()])).sort()).toEqual([false, true]);
      const list = await get(base).expect(200);
      const [listed] = (list.body as { items: { id: string; mode: string }[] }).items;
      if (!listed) throw new Error('Missing conversation');
      const chat = `${base}/${listed.id}`;
      const worker = processWhatsAppAgentJob(pool, scope, async (message) => {
        await messages.sendTextReply(message, 'first');
        await messages.sendTextReply(message, 'second');
      });
      try {
        await Promise.race([entered, worker.then(() => { throw new Error('No dispatch started'); })]);
        expect(await processWhatsAppAgentJob(pool, scope, () => Promise.reject(new Error('Concurrent worker')))).toBe(false);
        const before = await get(chat).expect(200);
        expect(before.body).toMatchObject({ mode: 'BOT_ACTIVE', revision: '0', startedSends: 1, uncertainSends: 0 });
        const taken = await command(`${chat}/take-control`, '0').expect(200);
        expect(taken.body).toMatchObject({
          current: { mode: 'HUMAN_ACTIVE', revision: '1', startedSends: 1, uncertainSends: 0 },
        });
        await repository.receiveMessage({
          message: { ...inbound, id: randomUUID(), text: { body: 'Consulta durante la pausa' } },
          contact: undefined, eligible: true,
        }, () => Promise.resolve(false));
        const history = await get(`${chat}/messages`).expect(200);
        expect(history.body).toMatchObject({
          items: [{ text: 'Consulta durante la pausa', status: 'SUPPRESSED_HUMAN_MODE' }, {}],
        });
      } finally {
        finishSend?.(Response.json({ messages: [{ id: randomUUID() }] }));
        await worker;
      }
      expect(sends).toBe(1);
      const attempts = await queryRows(pool, `
        SELECT a.state, a.result->'overlap' AS overlap FROM whatsapp_agent_attempts a
        JOIN whatsapp_agent_jobs j ON j.id = a.job_id JOIN whatsapp_conversations c ON c.id = j.conversation_id
        WHERE c.business_id = $1 ORDER BY a.action_key
      `, [scope.businessId]);
      expect(attempts).toEqual([{ state: 'CONFIRMED', overlap: true }, { state: 'DISCARDED', overlap: null }]);
      const after = await get(chat).expect(200);
      expect(after.body).toMatchObject({ mode: 'HUMAN_ACTIVE', startedSends: 0, uncertainSends: 0 });
      await pool.query("SELECT set_whatsapp_number_automation($1, 'test-waba', $2, 0, 'BLOCKED', 'test block', 'test')",
        [scope.businessId, scope.phoneNumberId]);
      const resumed = await command(`${chat}/resume-bot`, '1').expect(200);
      expect(resumed.body).toMatchObject({ current: { mode: 'BOT_ACTIVE', revision: '2', numberStatus: 'BLOCKED' } });
      await pool.query("SELECT set_whatsapp_number_automation($1, 'test-waba', $2, 1, 'ENABLED', 'test revalidation', 'test')",
        [scope.businessId, scope.phoneNumberId]);
      expect(await processWhatsAppAgentJob(pool, scope, () => Promise.reject(new Error('A suppressed message was replayed'))))
        .toBe(false);
      const finalHistory = await get(`${chat}/messages`).expect(200);
      expect(finalHistory.body).toMatchObject({
        items: [{ text: 'first', status: 'CONFIRMED' }, { text: 'Consulta durante la pausa', status: 'SUPPRESSED_HUMAN_MODE' }, {}],
      });
    } finally {
      try {
        await clearScope(pool, scope.businessId);
      } finally {
        await pool.end();
      }
    }
  });

  it('retains the legacy history and human interval without adding discarded generations to the next turn', async () => {
    if (!databaseUrl) return;
    const pool = createPostgresPool(databaseUrl);
    const scope = { businessId: randomUUID(), phoneNumberId: 'test-number' };
    const repository = new PostgresWhatsAppConversationControlRepository(pool, scope);
    const sender = '525512345679';
    const selections = new PostgresWhatsAppCatalogSelectionRepository(pool, () => new Date('2026-12-22T16:00:00Z'));
    const thread = `whatsapp:${sender}`;
    const legacy = 'Historial anterior al piloto';
    const human = 'Mensaje durante la atención humana';
    const discarded = 'Borrador que no salió';
    let generationStarted: (() => void) | undefined;
    let unblock: (() => void) | undefined;
    const generating = new Promise<void>((resolve) => { generationStarted = resolve; });
    const blocked = new Promise<void>((resolve) => { unblock = resolve; });
    const model = fakeModel()
      .respond(new AIMessage(legacy))
      .respond(new AIMessage(discarded))
      .respond((messages) => {
        const contents = messages.map(({ content }) => content);
        expect(contents).toContain(legacy);
        expect(contents).toContain(human);
        expect(contents).not.toContain(discarded);
        return new AIMessage('Respuesta del nuevo turno');
      });
    const conversation = await ConversationService.create({ apiKey: 'test', model: 'test', databaseUrl },
      model, undefined, undefined, undefined, undefined, {
        classifyInput: () => Promise.resolve('article'),
        validateOutput: async ({ candidate }) => {
          if (candidate === discarded) {
            generationStarted?.();
            await blocked;
          }
          return 'approved';
        },
        validatePhoto: () => Promise.resolve('unavailable'),
      });
    const receive = async (body: string, simulateVerifiedOrder = false) => {
      const messageId = randomUUID();
      await repository.receiveMessage({
        message: { id: messageId, from: sender, type: 'text', timestamp: '1', text: { body } },
        contact: undefined, eligible: true,
      }, (id) => conversation.hasActiveThread(id));
      if (!simulateVerifiedOrder) return;
      // Exercise the SPEC 05 worker with a job whose post-resume order was independently verified.
      // Ingestion must first suppress it because this fixture has no provider ordering evidence.
      const queued = await pool.query(`
        INSERT INTO whatsapp_agent_jobs (conversation_id, message_id, expected_revision, expected_number_version)
        SELECT c.id, m.id, c.revision, n.version
        FROM whatsapp_conversations c JOIN whatsapp_conversation_messages m ON m.conversation_id = c.id
        JOIN whatsapp_number_automation n ON n.business_id = c.business_id AND n.phone_number_id = c.phone_number_id
        WHERE c.business_id = $1 AND m.meta_message_id = $2 AND m.decision = 'INELIGIBLE'
      `, [scope.businessId, messageId]);
      expect(queued.rowCount).toBe(1);
    };
    try {
      await migratePostgres(pool);
      await enableTestScope(pool, scope);
      await conversation.generateReply(thread, 'Consulta anterior');
      const previousSelection = { catalogDate: '2026-12-22', articleIds: ['product-1', 'product-2', 'product-3'] };
      await selections.allocateNumbers(sender, previousSelection.catalogDate, previousSelection.articleIds);
      await selections.save(sender, previousSelection);
      await receive('Mensaje inicial del piloto');
      const [initial] = await queryRows<{ id: string; mode: string; revision: string }>(pool, `
        SELECT id, mode, revision FROM whatsapp_conversations WHERE business_id = $1
      `, [scope.businessId]);
      expect(initial?.mode).toBe('HUMAN_ACTIVE');
      if (!initial) throw new Error('Missing conversation');
      const change = (mode: 'HUMAN_ACTIVE' | 'BOT_ACTIVE', expectedRevision: string) => repository.changeMode({
        conversationId: initial.id, mode, expectedRevision, actor: 'operator', reason: 'test',
        operationId: randomUUID(),
      }, () => Promise.resolve(true));
      const resumed = await change('BOT_ACTIVE', initial.revision);
      await receive('Generar durante el primer turno', true);
      const first = processWhatsAppAgentJob(pool, scope, async (message) => {
        await conversation.generateReply(thread, message.text?.body ?? '');
      });
      try {
        await Promise.race([generating, first.then(() => { throw new Error('No generation started'); })]);
        const taken = await change('HUMAN_ACTIVE', resumed.revision);
        await receive(human);
        await change('BOT_ACTIVE', taken.revision);
      } finally {
        unblock?.();
        await first;
      }
      expect(await processWhatsAppAgentJob(pool, scope, () => Promise.reject(new Error('Unexpected job')))).toBe(false);
      await receive('Nueva consulta', true);
      let reply: string | undefined;
      await processWhatsAppAgentJob(pool, scope, async (message) => {
        reply = await conversation.generateReply(thread, message.text?.body ?? '');
      });
      expect(reply).toBe('Respuesta del nuevo turno');
      expect(await conversation.hasActiveThread(thread)).toBe(true);

      const lookedUp: string[] = [];
      const replies: string[] = [];
      const handler = new WhatsAppConversationService(conversation, {
        sendTextReply: (_message, text) => { replies.push(text); return Promise.resolve(); },
        sendImageReply: () => Promise.reject(new Error('Unexpected photo upload')),
      }, {
        download: () => Promise.reject(new Error('Unexpected image download')),
      }, selections, undefined, {
        findCurrentById: (id) => { lookedUp.push(id); return Promise.resolve(null); },
      });
      for (const text of ['Foto del 3', 'Ver foto']) {
        await receive(text, true);
        await processWhatsAppAgentJob(pool, scope, (message, contact, turn) => handler.handleMessage(message, contact, turn));
      }
      expect(lookedUp).toEqual(['product-3']);
      expect(replies.at(-1)).toContain('Escribe «Foto del N»');
    } finally {
      try {
        await conversation.deleteThread(thread);
        await clearScope(pool, scope.businessId);
        await pool.query('DELETE FROM whatsapp_catalog_pages WHERE whatsapp_sender_id = $1', [sender]);
        await pool.query('DELETE FROM whatsapp_catalog_numbering WHERE whatsapp_sender_id = $1', [sender]);
      } finally {
        await pool.end();
      }
    }
  });

  it('discards a prepared photo and rejects a business write after takeover during media preparation', async () => {
    if (!databaseUrl) return;
    const pool = createPostgresPool(databaseUrl);
    const scope = { businessId: randomUUID(), phoneNumberId: 'test-number' };
    const repository = new PostgresWhatsAppConversationControlRepository(pool, scope);
    const inbound = { id: randomUUID(), from: '525512345680', from_user_id: 'MX.TestPhoto', type: 'text', timestamp: '1' };
    let startUpload: (() => void) | undefined;
    let finishUpload: (() => void) | undefined;
    const uploading = new Promise<void>((resolve) => { startUpload = resolve; });
    const release = new Promise<void>((resolve) => { finishUpload = resolve; });
    let sends = 0;
    const messages = new WhatsAppMessageService(
      { accessToken: 'unused', phoneNumberId: scope.phoneNumberId, graphApiVersion: 'test' },
      async (url) => {
        if (typeof url === 'string' && url.endsWith('/media')) {
          startUpload?.();
          await release;
          return Response.json({ id: 'media-id' });
        }
        sends++;
        return Response.json({ messages: [{ id: randomUUID() }] });
      },
    );
    try {
      await migratePostgres(pool);
      await enableTestScope(pool, scope);
      await repository.receiveMessage({ message: inbound, contact: undefined, eligible: true },
        () => Promise.resolve(false));
      const image = await sharp({ create: { width: 1, height: 1, channels: 3, background: '#fff' } }).png().toBuffer();
      const worker = processWhatsAppAgentJob(pool, scope, async (message) => {
        await expect(messages.sendImageReply(message, image, 'Foto del 3')).rejects.toBeInstanceOf(WhatsAppAgentTurnCancelled);
        await expect(new PostgresWhatsAppCatalogSelectionRepository(pool).save(scope.businessId,
          { catalogDate: '2026-12-22', articleIds: ['product-3'] })).rejects.toBeInstanceOf(WhatsAppAgentTurnCancelled);
      });
      try {
        await Promise.race([uploading, worker.then(() => { throw new Error('No media upload started'); })]);
        const [control] = await queryRows<{ id: string; revision: string }>(pool,
          'SELECT id, revision FROM whatsapp_conversations WHERE business_id = $1', [scope.businessId]);
        if (!control) throw new Error('Missing conversation');
        await repository.changeMode({
          conversationId: control.id, expectedRevision: control.revision, mode: 'HUMAN_ACTIVE',
          actor: 'operator', reason: 'test', operationId: randomUUID(),
        }, () => Promise.resolve(true));
      } finally {
        finishUpload?.();
        await worker;
      }
      expect(sends).toBe(0);
      expect(await queryRows(pool, 'SELECT 1 FROM whatsapp_catalog_pages WHERE whatsapp_sender_id = $1',
        [scope.businessId])).toEqual([]);
      expect(await queryRows(pool, `
        SELECT a.state FROM whatsapp_agent_attempts a
        JOIN whatsapp_agent_jobs j ON j.id = a.job_id JOIN whatsapp_conversations c ON c.id = j.conversation_id
        WHERE c.business_id = $1
      `, [scope.businessId])).toEqual([{ state: 'DISCARDED' }]);
    } finally {
      try {
        await clearScope(pool, scope.businessId);
      } finally {
        await pool.end();
      }
    }
  });

  it('does not resend either a confirmed fragment or a fragment that timed out on recovery', async () => {
    if (!databaseUrl) return;
    const pool = createPostgresPool(databaseUrl);
    const scope = { businessId: randomUUID(), phoneNumberId: 'test-number' };
    const repository = new PostgresWhatsAppConversationControlRepository(pool, scope);
    const inbound = { id: randomUUID(), from: '525512345681', from_user_id: 'MX.TestRecovery', type: 'text', timestamp: '1' };
    let sends = 0;
    const messages = new WhatsAppMessageService(
      { accessToken: 'unused', phoneNumberId: scope.phoneNumberId, graphApiVersion: 'test' },
      () => {
        sends++;
        return sends === 1 ? Promise.resolve(Response.json({ messages: [{ id: randomUUID() }] })) :
          Promise.reject(new DOMException('Timed out', 'TimeoutError'));
      },
    );
    try {
      await migratePostgres(pool);
      await enableTestScope(pool, scope);
      await repository.receiveMessage({ message: inbound, contact: undefined, eligible: true },
        () => Promise.resolve(false));
      const dispatch = async () => {
        await messages.sendTextReply(inbound, 'confirmed fragment');
        await messages.sendTextReply(inbound, 'uncertain fragment');
      };
      await processWhatsAppAgentJob(pool, scope, dispatch);
      await pool.query(`
        UPDATE whatsapp_agent_jobs j SET state = 'RUNNING', available_at = now()
        FROM whatsapp_conversations c WHERE c.id = j.conversation_id AND c.business_id = $1
      `, [scope.businessId]);
      await processWhatsAppAgentJob(pool, scope, dispatch);
      expect(sends).toBe(2);
      expect(await queryRows(pool, `
        SELECT a.state FROM whatsapp_agent_attempts a
        JOIN whatsapp_agent_jobs j ON j.id = a.job_id JOIN whatsapp_conversations c ON c.id = j.conversation_id
        WHERE c.business_id = $1 ORDER BY a.action_key
      `, [scope.businessId])).toEqual([{ state: 'CONFIRMED' }, { state: 'UNCERTAIN' }]);
    } finally {
      try {
        await clearScope(pool, scope.businessId);
      } finally {
        await pool.end();
      }
    }
  });

  it('keeps administrative notices during human control and does not link the legacy thread to another scope', async () => {
    if (!databaseUrl) return;
    const pool = createPostgresPool(databaseUrl);
    const scope = { businessId: randomUUID(), phoneNumberId: 'test-number' };
    const otherScope = { businessId: randomUUID(), phoneNumberId: 'other-number' };
    const repository = new PostgresWhatsAppConversationControlRepository(pool, scope);
    const otherRepository = new PostgresWhatsAppConversationControlRepository(pool, otherScope);
    const sender = '525512345682';
    const externalId = randomUUID();
    let folio: string | undefined;
    try {
      await migratePostgres(pool);
      await pool.query('INSERT INTO whatsapp_senders (whatsapp_sender_id) VALUES ($1)', [sender]);
      const [order] = await queryRows<{ folio: string }>(pool, `
        INSERT INTO whatsapp_reservation_orders
          (whatsapp_sender_id, article_ids, article_names, confirmation_message_id, status, cancelled_at, cancellation_reason)
        VALUES ($1, ARRAY['product-3'], ARRAY['Product 3'], $2, 'cancelled', now(), 'request_rejected')
        RETURNING folio
      `, [sender, randomUUID()]);
      folio = order?.folio;
      if (!folio) throw new Error('Missing reservation order');
      await pool.query(`
        INSERT INTO whatsapp_reservation_outbox (folio, event_type, destination, custom_text, chat_received_at)
        VALUES ($1, 'request_rejected', $2, 'motivo de prueba', now())
      `, [folio, sender]);
      const aliases = [{ kind: 'PHONE', value: sender }] as const;
      const lookup = () => Promise.resolve({ senderIds: [sender], ambiguous: false });
      const control = await repository.materialize(aliases, lookup);
      expect(control).toMatchObject({ mode: 'HUMAN_ACTIVE', legacySenderId: sender });
      expect(await otherRepository.materialize(aliases, lookup)).toMatchObject({
        mode: 'BOT_ACTIVE', legacySenderId: null,
      });

      const reservations = new PostgresWhatsAppReservationRepository(
        pool, undefined, undefined, undefined, repository.recordAdministrativeNotice.bind(repository),
      );
      await sendReservationNotice(reservations, {
        sendReservationNotice: (destination, body) => {
          expect(destination).toBe(sender);
          expect(body).toContain('motivo de prueba');
          return Promise.resolve(externalId);
        },
      }, folio, 'request_rejected');
      expect(await queryRows(pool, `
        SELECT m.origin, m.meta_message_id, c.mode
        FROM whatsapp_conversation_messages m JOIN whatsapp_conversations c ON c.id = m.conversation_id
        WHERE c.business_id = $1
      `, [scope.businessId])).toEqual([{ origin: 'ADMIN_NOTIFICATION', meta_message_id: externalId, mode: 'HUMAN_ACTIVE' }]);
    } finally {
      try {
        await clearScope(pool, scope.businessId);
        await clearScope(pool, otherScope.businessId);
        await pool.query('DELETE FROM whatsapp_reservation_outbox WHERE folio = $1', [folio ?? null]);
        await pool.query('DELETE FROM whatsapp_reservation_orders WHERE folio = $1', [folio ?? null]);
        await pool.query('DELETE FROM whatsapp_senders WHERE whatsapp_sender_id = $1', [sender]);
      } finally {
        await pool.end();
      }
    }
  });
});
