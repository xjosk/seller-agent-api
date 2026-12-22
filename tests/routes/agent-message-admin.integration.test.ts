import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../src/app.js';
import { agentMessageSchema, type AgentMessage } from '../../src/models/agent-message.model.js';
import { AgentMessageAdministrationService } from '../../src/services/agent-messages/agent-message-administration.service.js';
import { PostgresAgentMessageRepository } from '../../src/services/agent-messages/postgres-agent-message-repository.js';
import type { AdminAuthenticationResult, AdminAuthService } from '../../src/services/auth/admin-auth.service.js';
import { createPostgresPool, migratePostgres, type PostgresPool } from '../../src/services/database/postgres-database.js';

const databaseUrl = process.env['TEST_DATABASE_URL'];
const describePostgres = databaseUrl ? describe : describe.skip;
const path = '/api/admin/agent-messages';
const fixture = randomUUID();
const greeting = { text: `${fixture} Hola`, showWhen: 'greeting', position: 4 };

describePostgres('agent message administration with PostgreSQL (requires TEST_DATABASE_URL)', () => {
  let pool: PostgresPool;
  let app: ReturnType<typeof createApp>;
  let repository: PostgresAgentMessageRepository;

  beforeAll(async () => {
    if (!databaseUrl) return;
    pool = createPostgresPool(databaseUrl);
    await migratePostgres(pool);
    const authentication = {
      authenticate: (headers: Record<string, unknown>): Promise<AdminAuthenticationResult> => {
        if (headers['authorization'] === 'Bearer admin') {
          return Promise.resolve({ status: 'authenticated', actor: 'admin@example.com' });
        }
        if (headers['authorization'] === 'Bearer member') {
          return Promise.resolve({ status: 'forbidden' });
        }
        return Promise.resolve({ status: 'unauthenticated' });
      },
    } as unknown as AdminAuthService;
    repository = new PostgresAgentMessageRepository(pool);
    app = createApp({
      whatsApp: { verifyToken: 'test', appSecret: 'test' },
      agentMessageAdmin: {
        administration: new AgentMessageAdministrationService(repository),
        authentication,
      },
    });
  });

  afterEach(async () => {
    await pool.query('DELETE FROM agent_messages WHERE text LIKE $1', [`${fixture}%`]);
  });

  afterAll(async () => {
    await pool.end();
  });

  it('publishes the showWhen catalog when the list is empty', async () => {
    const list = vi.spyOn(repository, 'list').mockResolvedValueOnce([]);
    try {
      await request(app).get(path).set('Authorization', 'Bearer admin').expect(200, {
        messages: [],
        showWhen: [
          { value: 'greeting', label: 'Saludando' },
          { value: 'reserved', label: 'Pedido reservado' },
          { value: 'payment_confirmed', label: 'Pago confirmado' },
        ],
      });
    } finally {
      list.mockRestore();
    }
  });

  it('requires an admin session for all six operations', async () => {
    const idPath = `${path}/${randomUUID()}`;
    for (const [method, url] of [
      ['get', path], ['get', idPath], ['post', path],
      ['patch', path], ['patch', idPath], ['delete', idPath],
    ] as const) {
      await request(app)[method](url).expect(401);
      await request(app)[method](url).set('Authorization', 'Bearer member').expect(403);
    }
  });

  it('creates and edits free text for each event', async () => {
    const settings = ['greeting', 'reserved', 'payment_confirmed'].map((showWhen, position) => ({
      showWhen, position, text: `${fixture} Texto libre\nSegunda línea.`,
    }));
    const client = request(app);
    const admin = { Authorization: 'Bearer admin' };
    const created = (await client.post(path).set(admin).send(settings).expect(201)).body as AgentMessage[];
    const updates = created.map(({ id, text }) => ({ id, text: `${text} Editado.` }));
    await client.patch(path).set(admin).send(updates).expect(200);
    const listed = (await client.get(path).set(admin).expect(200)).body as { messages: AgentMessage[] };
    expect(listed.messages.filter(({ text }) => text.startsWith(fixture)))
      .toMatchObject(settings.map((setting) => ({ ...setting, text: `${setting.text} Editado.` })));
  });

  it('creates, lists, updates and deletes messages while preserving batch and list ordering', async () => {
    const client = request(app);
    const admin = { Authorization: 'Bearer admin' };
    await client.post(path).set(admin).send({ ...greeting, showWhen: 'unknown_event' }).expect(400);
    const first = (await client.post(path).set(admin).send(greeting).expect(201)).body as AgentMessage;
    expect(agentMessageSchema.safeParse(first).success).toBe(true);
    expect(first).toMatchObject(greeting);
    const batch = [
      { ...greeting, text: `${fixture} Instrucciones`, showWhen: 'reserved', position: 8 },
      { ...greeting, text: `${fixture} Pago recibido`, showWhen: 'payment_confirmed' },
    ];
    const created = (await client.post(path).set(admin).send(batch).expect(201)).body as AgentMessage[];
    expect(created).toMatchObject(batch);
    const createdIds = created.map(({ id }) => id);
    const [second, third] = createdIds;
    await client.get(`${path}/${first.id}`).set(admin).expect(200, first);

    await client.patch(`${path}/${first.id}`).set(admin).send({ showWhen: 'greeting' }).expect(200);
    const singleUpdate = await client.patch(`${path}/${first.id}`).set(admin)
      .send({ position: 0, showWhen: 'greeting' }).expect(200);
    const { updatedAt, ...updatedFirst } = agentMessageSchema.parse(singleUpdate.body as unknown);
    const { updatedAt: originalUpdatedAt, ...originalFirst } = first;
    expect(updatedAt >= originalUpdatedAt).toBe(true);
    expect(updatedFirst).toEqual({ ...originalFirst, position: 0 });
    const updates = [
      { id: third, position: 2 },
      { id: second, position: 2, showWhen: 'greeting' },
    ];
    const updated = await client.patch(path).set(admin).send(updates).expect(200);
    expect(updated.body).toMatchObject(updates);
    const listed = (await client.get(path).set(admin).expect(200)).body as { messages: AgentMessage[] };
    expect(listed.messages.filter(({ text }) => text.startsWith(fixture)).map(({ id }) => id))
      .toEqual([first.id, ...createdIds.sort()]);

    const reordered = [{ id: first.id, position: 3 }, { id: second, position: 0 }, { id: third, position: 1 }];
    await client.patch(path).set(admin).send(reordered).expect(200);
    const persisted = (await client.get(path).set(admin).expect(200)).body as { messages: AgentMessage[] };
    const savedOrder = persisted.messages.filter(({ text }) => text.startsWith(fixture));
    expect(savedOrder.map(({ id, position }) => ({ id, position })))
      .toEqual([reordered[1], reordered[2], reordered[0]]);

    await client.patch(path).set(admin).send([
      { id: first.id, position: 0 },
      { id: second, position: 3 },
      { id: randomUUID(), position: 4 },
    ]).expect(404);
    const afterFailure = (await client.get(path).set(admin).expect(200)).body as { messages: AgentMessage[] };
    expect(afterFailure.messages.filter(({ text }) => text.startsWith(fixture))).toEqual(savedOrder);

    await client.delete(`${path}/${first.id}`).set(admin).expect(204);
    await client.get(`${path}/${first.id}`).set(admin).expect(404);
    await client.patch(`${path}/${first.id}`).set(admin).send({ position: 0 }).expect(404);
    await client.delete(`${path}/${first.id}`).set(admin).expect(404);
  });

  it('rejects invalid inputs and rolls back updates when the last ID does not exist', async () => {
    const client = request(app);
    const admin = { Authorization: 'Bearer admin' };
    for (const invalid of [
      { ...greeting, text: ' \t\n' }, { ...greeting, showWhen: 'farewell' },
      { ...greeting, position: -1 }, { ...greeting, position: 1.5 },
      { ...greeting, position: 2_147_483_648 }, { text: greeting.text },
    ]) {
      await client.post(path).set(admin).send([greeting, invalid]).expect(400);
    }
    await client.post(path).set(admin).send([]).expect(400);
    const list = (await client.get(path).set(admin).expect(200)).body as { messages: AgentMessage[] };
    expect(list.messages.filter(({ text }) => text.startsWith(fixture))).toEqual([]);

    const first = (await client.post(path).set(admin).send(greeting).expect(201)).body as AgentMessage;
    for (const showWhen of ['reservation_waitlist_promotion', 'reservation_bank_instructions']) {
      await client.post(path).set(admin).send({ ...greeting, showWhen }).expect(400);
      await client.patch(`${path}/${first.id}`).set(admin).send({ showWhen }).expect(400);
      await expect(pool.query('SELECT $1::agent_message_show_when', [showWhen]))
        .rejects.toMatchObject({ code: '22P02' });
    }
    await client.get(`${path}/invalid-id`).set(admin).expect(400);
    await client.patch(`${path}/${first.id}`).set(admin).send({}).expect(400);
    for (const invalid of [
      [], [{ id: first.id }], [{ id: first.id, showWhen: 'farewell' }],
      [{ id: first.id, position: 0 }, { id: first.id.toUpperCase(), position: 1 }],
    ]) {
      await client.patch(path).set(admin).send(invalid).expect(400);
    }

    await client.patch(path).set(admin).send([
      { id: first.id, position: 0 },
      { id: randomUUID(), position: 1 },
    ]).expect(404);
    await client.get(`${path}/${first.id}`).set(admin).expect(200, first);

    await expect(pool.query(
      'INSERT INTO agent_messages (text, show_when, position) VALUES ($1, $2, $3)',
      [greeting.text, 'farewell', 0],
    )).rejects.toMatchObject({ code: '22P02' });
  });
});
