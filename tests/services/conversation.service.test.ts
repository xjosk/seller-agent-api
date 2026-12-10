import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AIMessage, fakeModel } from 'langchain';
import { ConversationService } from '../../src/services/conversation.service.js';
import type {
  KnowledgeBase,
  KnowledgeRecord,
} from '../../src/services/faq-knowledge-base.service.js';

const temporaryDirectories: string[] = [];

async function sqlitePath(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'conversation-service-'));
  temporaryDirectories.push(directory);
  return join(directory, 'langgraph.sqlite');
}

function knowledgeRecord(value: string, recordId = 'delivery'): KnowledgeRecord {
  return { recordId, value, version: 1 };
}

function knowledgeBase(
  findAnswer: KnowledgeBase['findAnswer'],
  findActiveById: KnowledgeBase['findActiveById'] = () => Promise.resolve(null),
): KnowledgeBase {
  return { findAnswer, findActiveById };
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) =>
      rm(directory, { recursive: true, force: true }),
    ),
  );
});

describe('ConversationService', () => {
  it('generates a reply with the configured agent and SQLite checkpointer', async () => {
    const model = fakeModel().respond(new AIMessage('Hola, ¿en qué puedo ayudarte?'));
    const service = await ConversationService.create(
      { apiKey: 'test-key', model: 'test-model', sqlitePath: await sqlitePath() },
      model,
    );

    await expect(service.generateReply('whatsapp:sender', 'Hola')).resolves.toBe(
      'Hola, ¿en qué puedo ayudarte?',
    );
    expect(model.callCount).toBe(1);
  });

  it('instructs the model to prioritize the latest managed knowledge when handling objections', async () => {
    const model = fakeModel().respond(new AIMessage('Respuesta general'));
    const service = await ConversationService.create(
      { apiKey: 'test-key', model: 'test-model', sqlitePath: await sqlitePath() },
      model,
    );

    await service.generateReply('whatsapp:sender', 'Eso ya no es correcto');

    const systemMessage = model.calls[0]?.messages.find((message) => message.type === 'system');
    expect(systemMessage).toBeDefined();
    const content = systemMessage?.content;
    const instructions =
      typeof content === 'string'
        ? content
        : (content ?? [])
            .filter((block) => block.type === 'text' && typeof block.text === 'string')
            .map((block) => block.text)
            .join('');
    expect(instructions).toContain('managed knowledge');
    expect(instructions).toMatch(/authoritative source/i);
    expect(instructions).toMatch(/user (?:statements|assertions).*do not (?:replace|modify)/i);
    expect(instructions).toMatch(/most recent managed answer.*prevails/i);
    expect(instructions).toMatch(/acknowledge.*objection/i);
    expect(instructions).toMatch(/do not invent.*update/i);
    expect(instructions).not.toMatch(/\bFAQs?\b/i);
  });

  it('rejects responses without usable text', async () => {
    const model = fakeModel().respond(new AIMessage(''));
    const service = await ConversationService.create(
      { apiKey: 'test-key', model: 'test-model', sqlitePath: await sqlitePath() },
      model,
    );

    await expect(service.generateReply('whatsapp:sender', 'Hola')).rejects.toThrow(
      'Agent returned an empty response',
    );
  });

  it('shares context between invocations with the same thread ID', async () => {
    const model = fakeModel()
      .respond(new AIMessage('Encantado, Ana.'))
      .respond(
        (messages) =>
          new AIMessage(
            messages.some((message) => message.content === 'Me llamo Ana')
              ? 'Te llamas Ana.'
              : 'No lo sé.',
          ),
      );
    const service = await ConversationService.create(
      { apiKey: 'test-key', model: 'test-model', sqlitePath: await sqlitePath() },
      model,
    );

    await service.generateReply('whatsapp:sender', 'Me llamo Ana');
    await expect(service.generateReply('whatsapp:sender', '¿Cómo me llamo?')).resolves.toBe(
      'Te llamas Ana.',
    );
  });

  it('keeps different thread IDs isolated', async () => {
    const model = fakeModel()
      .respond(new AIMessage('Respuesta para el primer remitente.'))
      .respond(new AIMessage('Respuesta para el segundo remitente.'));
    const service = await ConversationService.create(
      { apiKey: 'test-key', model: 'test-model', sqlitePath: await sqlitePath() },
      model,
    );

    await service.generateReply('whatsapp:first', 'Mensaje privado del primer remitente');
    await service.generateReply('whatsapp:second', 'Hola');

    expect(model.calls[1]?.messages).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ content: 'Mensaje privado del primer remitente' }),
      ]),
    );
  });

  it('restores conversation history from the same SQLite file', async () => {
    const path = await sqlitePath();
    const config = { apiKey: 'test-key', model: 'test-model', sqlitePath: path };
    const firstModel = fakeModel().respond(new AIMessage('Recordaré el código AZ9.'));
    const firstService = await ConversationService.create(config, firstModel);
    await firstService.generateReply('whatsapp:sender', 'El código es AZ9');

    const restartedModel = fakeModel().respond(
      (messages) =>
        new AIMessage(
          messages.some((message) => message.content === 'El código es AZ9')
            ? 'El código es AZ9.'
            : 'No recuerdo el código.',
        ),
    );
    const restartedService = await ConversationService.create(config, restartedModel);

    await expect(restartedService.generateReply('whatsapp:sender', '¿Cuál es el código?')).resolves.toBe(
      'El código es AZ9.',
    );
  });

  it('returns a FAQ answer without calling the conversational model', async () => {
    const model = fakeModel().respond(new AIMessage('Respuesta general'));
    const service = await ConversationService.create(
      { apiKey: 'test-key', model: 'test-model', sqlitePath: await sqlitePath() },
      model,
      knowledgeBase(() => Promise.resolve(knowledgeRecord('Respuesta exacta de FAQ'))),
    );

    await expect(service.generateReply('whatsapp:sender', 'Pregunta frecuente')).resolves.toBe(
      'Respuesta exacta de FAQ',
    );
    expect(model.callCount).toBe(0);
  });

  it('returns the exact managed answer for a directly matching objection without calling the model', async () => {
    const model = fakeModel().respond(new AIMessage('Respuesta general'));
    const findAnswer = vi.fn().mockResolvedValue(knowledgeRecord('Pepito hará la entrega.'));
    const service = await ConversationService.create(
      { apiKey: 'test-key', model: 'test-model', sqlitePath: await sqlitePath() },
      model,
      knowledgeBase(findAnswer),
    );

    await expect(
      service.generateReply('whatsapp:sender', '¡Pero me habías dicho que Brandon!'),
    ).resolves.toBe('Pepito hará la entrega.');
    expect(findAnswer).toHaveBeenCalledExactlyOnceWith('¡Pero me habías dicho que Brandon!');
    expect(model.callCount).toBe(0);
  });

  it('persists provenance and the previous value for direct managed answers', async () => {
    const model = fakeModel().respond(new AIMessage('Respuesta general'));
    const findAnswer = vi.fn()
      .mockResolvedValueOnce(knowledgeRecord('Brandon'))
      .mockResolvedValueOnce({ recordId: 'delivery', value: 'Pepito', version: 2 })
      .mockResolvedValueOnce(null);
    const service = await ConversationService.create(
      { apiKey: 'test-key', model: 'test-model', sqlitePath: await sqlitePath() },
      model,
      knowledgeBase(findAnswer),
      () => new Date('2026-12-09T23:30:00.000Z'),
    );

    await expect(service.generateReply('whatsapp:sender', 'Primera pregunta')).resolves.toBe('Brandon');
    await expect(service.generateReply('whatsapp:sender', 'Segunda pregunta')).resolves.toBe('Pepito');
    await service.generateReply('whatsapp:sender', 'Seguimiento');

    expect(model.callCount).toBe(1);
    const metadata = model.calls[0]?.messages
      .map((message) => message.response_metadata['managed_knowledge'])
      .filter((value) => value !== undefined);
    expect(metadata).toEqual([
      {
        source: 'database',
        record_id: 'delivery',
        retrieved_at: '2026-12-09T23:30:00.000Z',
        record_version: 1,
        current_value: 'Brandon',
        previous_value: null,
        status: 'active',
      },
      {
        source: 'database',
        record_id: 'delivery',
        retrieved_at: '2026-12-09T23:30:00.000Z',
        record_version: 2,
        current_value: 'Pepito',
        previous_value: 'Brandon',
        status: 'active',
      },
    ]);
  });

  it('preserves the general response when no FAQ matches', async () => {
    const model = fakeModel().respond(new AIMessage('Respuesta general'));
    const service = await ConversationService.create(
      { apiKey: 'test-key', model: 'test-model', sqlitePath: await sqlitePath() },
      model,
      knowledgeBase(() => Promise.resolve(null)),
    );

    await expect(service.generateReply('whatsapp:sender', 'Otra consulta')).resolves.toBe(
      'Respuesta general',
    );
    expect(model.callCount).toBe(1);
  });

  it('gives the model both managed answers when the user objects to an update', async () => {
    const model = fakeModel().respond(
      new AIMessage('Es correcto. La información más reciente indica que Pepito hará la entrega.'),
    );
    const findAnswer = vi
      .fn()
      .mockResolvedValueOnce(knowledgeRecord('Brandon'))
      .mockResolvedValueOnce(knowledgeRecord('Pepito'))
      .mockResolvedValueOnce(null);
    const service = await ConversationService.create(
      { apiKey: 'test-key', model: 'test-model', sqlitePath: await sqlitePath() },
      model,
      knowledgeBase(findAnswer),
    );

    await service.generateReply('whatsapp:sender', '¿Quién hará la entrega de mi equipo?');
    await service.generateReply('whatsapp:sender', '¿Quién me hará la entrega?');
    await expect(
      service.generateReply('whatsapp:sender', '¡Pero me habías dicho que Brandon!'),
    ).resolves.toBe('Es correcto. La información más reciente indica que Pepito hará la entrega.');

    expect(findAnswer).toHaveBeenCalledTimes(3);
    expect(model.callCount).toBe(1);
    expect(model.calls[0]?.messages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: 'system' }),
        expect.objectContaining({ content: 'Brandon' }),
        expect.objectContaining({ content: 'Pepito' }),
        expect.objectContaining({ content: '¡Pero me habías dicho que Brandon!' }),
      ]),
    );
  });

  it('persists FAQ answers in SQLite across service restarts', async () => {
    const path = await sqlitePath();
    const config = { apiKey: 'test-key', model: 'test-model', sqlitePath: path };
    const managedKnowledgeBase = knowledgeBase(() =>
      Promise.resolve(knowledgeRecord('Respuesta persistida de FAQ')));
    const firstService = await ConversationService.create(
      config,
      fakeModel(),
      managedKnowledgeBase,
      () => new Date('2026-12-09T23:30:00.000Z'),
    );
    await firstService.generateReply('whatsapp:sender', 'Pregunta frecuente');

    const restartedModel = fakeModel().respond(
      (messages) =>
        new AIMessage(
          messages.some((message) => message.content === 'Respuesta persistida de FAQ')
            ? 'FAQ recuperada.'
            : 'FAQ ausente.',
        ),
    );
    const restartedService = await ConversationService.create(config, restartedModel,
      knowledgeBase(() => Promise.resolve(null)));

    await expect(restartedService.generateReply('whatsapp:sender', 'Otra consulta')).resolves.toBe(
      'FAQ recuperada.',
    );
    expect(restartedModel.calls[0]?.messages).toEqual(expect.arrayContaining([
      expect.objectContaining({
        content: 'Respuesta persistida de FAQ',
        response_metadata: {
          managed_knowledge: {
            source: 'database',
            record_id: 'delivery',
            retrieved_at: '2026-12-09T23:30:00.000Z',
            record_version: 1,
            current_value: 'Respuesta persistida de FAQ',
            previous_value: null,
            status: 'active',
          },
        },
      }),
    ]));
  });

  it('keeps FAQ history isolated between senders', async () => {
    const path = await sqlitePath();
    const config = { apiKey: 'test-key', model: 'test-model', sqlitePath: path };
    const service = await ConversationService.create(config, fakeModel(),
      knowledgeBase(() => Promise.resolve(knowledgeRecord('Respuesta privada de FAQ'))));
    await service.generateReply('whatsapp:first', 'Pregunta frecuente');

    const model = fakeModel().respond(new AIMessage('Respuesta general'));
    const restartedService = await ConversationService.create(config, model,
      knowledgeBase(() => Promise.resolve(null)));
    await restartedService.generateReply('whatsapp:second', 'Otra consulta');

    expect(model.calls[0]?.messages).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ content: 'Respuesta privada de FAQ' }),
      ]),
    );
    expect(
      model.calls[0]?.messages.some(
        (message) => message.response_metadata['managed_knowledge'] !== undefined,
      ),
    ).toBe(false);
  });

  it('does not replace embedding errors with a general model response', async () => {
    const model = fakeModel().respond(new AIMessage('Respuesta inventada'));
    const service = await ConversationService.create(
      { apiKey: 'test-key', model: 'test-model', sqlitePath: await sqlitePath() },
      model,
      knowledgeBase(async () => Promise.reject(new Error('Embedding provider failed'))),
    );

    await expect(service.generateReply('whatsapp:sender', 'Consulta')).rejects.toThrow(
      'Embedding provider failed',
    );
    expect(model.callCount).toBe(0);
  });

  it('revalidates the latest managed record before handling an objection without a direct match', async () => {
    const events: string[] = [];
    const model = fakeModel().respond(() => {
      events.push('model');
      return new AIMessage('Ahora Pepito hará la entrega.');
    });
    const findAnswer = vi.fn()
      .mockResolvedValueOnce(knowledgeRecord('Brandon'))
      .mockResolvedValueOnce(null);
    const findActiveById = vi.fn().mockImplementation(() => {
      events.push('revalidation');
      return Promise.resolve({ recordId: 'delivery', value: 'Pepito', version: 2 });
    });
    const service = await ConversationService.create(
      { apiKey: 'test-key', model: 'test-model', sqlitePath: await sqlitePath() },
      model,
      knowledgeBase(findAnswer, findActiveById),
      () => new Date('2026-12-09T23:30:00.000Z'),
    );

    await service.generateReply('whatsapp:sender', '¿Quién hará la entrega?');
    await expect(
      service.generateReply('whatsapp:sender', '¡Pero me habías dicho que Brandon!'),
    ).resolves.toBe('Ahora Pepito hará la entrega.');

    expect(findActiveById).toHaveBeenCalledExactlyOnceWith('delivery');
    expect(events).toEqual(['revalidation', 'model']);
    const systemMessage = model.calls[0]?.messages.find((message) => message.type === 'system');
    expect(systemMessage?.text).toContain(JSON.stringify({
      source: 'database',
      record_id: 'delivery',
      retrieved_at: '2026-12-09T23:30:00.000Z',
      record_version: 2,
      current_value: 'Pepito',
      previous_value: 'Brandon',
      status: 'active',
    }));
  });

  it('revalidates unchanged values without treating a new timestamp as an update', async () => {
    const model = fakeModel().respond(new AIMessage('Lo acabo de corroborar: Brandon.'));
    const findActiveById = vi.fn().mockResolvedValue(knowledgeRecord('Brandon'));
    const service = await ConversationService.create(
      { apiKey: 'test-key', model: 'test-model', sqlitePath: await sqlitePath() },
      model,
      knowledgeBase(
        vi.fn().mockResolvedValueOnce(knowledgeRecord('Brandon')).mockResolvedValueOnce(null),
        findActiveById,
      ),
      () => new Date('2026-12-09T23:30:00.000Z'),
    );

    await service.generateReply('whatsapp:sender', '¿Quién hará la entrega?');
    await service.generateReply('whatsapp:sender', '¿Estás seguro?');

    const systemMessage = model.calls[0]?.messages.find((message) => message.type === 'system');
    expect(systemMessage?.text).toContain('"record_version":1');
    expect(systemMessage?.text).toContain('"current_value":"Brandon"');
    expect(systemMessage?.text).toContain('"previous_value":"Brandon"');
    expect(systemMessage?.text).toMatch(/version and value/i);
    expect(systemMessage?.text).toMatch(/do not claim.*updated/i);
  });

  it.each(['deleted', 'deactivated'])(
    'marks a %s managed record as unavailable without calling embeddings again by ID',
    async () => {
      const model = fakeModel().respond(new AIMessage('Esa información ya no está disponible.'));
      const findActiveById = vi.fn().mockResolvedValue(null);
      const service = await ConversationService.create(
        { apiKey: 'test-key', model: 'test-model', sqlitePath: await sqlitePath() },
        model,
        knowledgeBase(
          vi.fn().mockResolvedValueOnce(knowledgeRecord('Brandon')).mockResolvedValueOnce(null),
          findActiveById,
        ),
        () => new Date('2026-12-09T23:30:00.000Z'),
      );

      await service.generateReply('whatsapp:sender', '¿Quién hará la entrega?');
      await service.generateReply('whatsapp:sender', '¿Sigue siendo Brandon?');

      expect(findActiveById).toHaveBeenCalledExactlyOnceWith('delivery');
      const systemMessage = model.calls[0]?.messages.find((message) => message.type === 'system');
      expect(systemMessage?.text).toContain(JSON.stringify({
        source: 'database',
        record_id: 'delivery',
        retrieved_at: '2026-12-09T23:30:00.000Z',
        record_version: null,
        current_value: null,
        previous_value: 'Brandon',
        status: 'unavailable',
      }));
      expect(systemMessage?.text).toMatch(/unavailable.*do not.*previous value.*current/i);
    },
  );

  it('does not revalidate when there is no previous managed metadata', async () => {
    const model = fakeModel().respond(new AIMessage('Respuesta general'));
    const findActiveById = vi.fn().mockResolvedValue(knowledgeRecord('Pepito'));
    const service = await ConversationService.create(
      { apiKey: 'test-key', model: 'test-model', sqlitePath: await sqlitePath() },
      model,
      knowledgeBase(() => Promise.resolve(null), findActiveById),
    );

    await service.generateReply('whatsapp:sender', 'Consulta general');

    expect(findActiveById).not.toHaveBeenCalled();
    expect(model.callCount).toBe(1);
  });

  it('does not revalidate after a direct match', async () => {
    const model = fakeModel();
    const findActiveById = vi.fn();
    const service = await ConversationService.create(
      { apiKey: 'test-key', model: 'test-model', sqlitePath: await sqlitePath() },
      model,
      knowledgeBase(() => Promise.resolve(knowledgeRecord('Brandon')), findActiveById),
    );

    await expect(service.generateReply('whatsapp:sender', 'Pregunta frecuente')).resolves.toBe('Brandon');

    expect(findActiveById).not.toHaveBeenCalled();
    expect(model.callCount).toBe(0);
  });

  it('does not call the model when managed knowledge revalidation fails', async () => {
    const model = fakeModel().respond(new AIMessage('Respuesta inventada'));
    const service = await ConversationService.create(
      { apiKey: 'test-key', model: 'test-model', sqlitePath: await sqlitePath() },
      model,
      knowledgeBase(
        vi.fn().mockResolvedValueOnce(knowledgeRecord('Brandon')).mockResolvedValueOnce(null),
        () => Promise.reject(new Error('SQLite read failed')),
      ),
    );

    await service.generateReply('whatsapp:sender', '¿Quién hará la entrega?');
    await expect(service.generateReply('whatsapp:sender', '¿Estás seguro?')).rejects.toThrow(
      'SQLite read failed',
    );
    expect(model.callCount).toBe(0);
  });

  it('persists fresh metadata on model responses and preserves provider metadata', async () => {
    const model = fakeModel()
      .respond(new AIMessage({
        content: 'Ahora Pepito hará la entrega.',
        response_metadata: { provider: 'test-provider', tokenUsage: { totalTokens: 12 } },
      }))
      .respond(new AIMessage('Respuesta posterior'));
    const service = await ConversationService.create(
      { apiKey: 'test-key', model: 'test-model', sqlitePath: await sqlitePath() },
      model,
      knowledgeBase(
        vi.fn()
          .mockResolvedValueOnce(knowledgeRecord('Brandon'))
          .mockResolvedValue(null),
        vi.fn().mockResolvedValue({ recordId: 'delivery', value: 'Pepito', version: 2 }),
      ),
      () => new Date('2026-12-09T23:30:00.000Z'),
    );

    await service.generateReply('whatsapp:sender', '¿Quién hará la entrega?');
    await service.generateReply('whatsapp:sender', '¿Estás seguro?');
    await service.generateReply('whatsapp:sender', 'Gracias');

    const response = model.calls[1]?.messages.find(
      (message) => message.content === 'Ahora Pepito hará la entrega.',
    );
    expect(response?.response_metadata).toEqual({
      provider: 'test-provider',
      tokenUsage: { totalTokens: 12 },
      managed_knowledge: {
        source: 'database',
        record_id: 'delivery',
        retrieved_at: '2026-12-09T23:30:00.000Z',
        record_version: 2,
        current_value: 'Pepito',
        previous_value: 'Brandon',
        status: 'active',
      },
    });
  });

  it('uses persisted managed metadata for revalidation after a restart', async () => {
    const path = await sqlitePath();
    const config = { apiKey: 'test-key', model: 'test-model', sqlitePath: path };
    const firstService = await ConversationService.create(
      config,
      fakeModel(),
      knowledgeBase(() => Promise.resolve(knowledgeRecord('Brandon'))),
    );
    await firstService.generateReply('whatsapp:sender', '¿Quién hará la entrega?');

    const model = fakeModel().respond(new AIMessage('Ahora Pepito hará la entrega.'));
    const findActiveById = vi.fn().mockResolvedValue({
      recordId: 'delivery',
      value: 'Pepito',
      version: 2,
    });
    const restartedService = await ConversationService.create(
      config,
      model,
      knowledgeBase(() => Promise.resolve(null), findActiveById),
    );
    await restartedService.generateReply('whatsapp:sender', '¿Estás seguro?');

    expect(findActiveById).toHaveBeenCalledExactlyOnceWith('delivery');
    const systemMessage = model.calls[0]?.messages.find((message) => message.type === 'system');
    expect(systemMessage?.text).toContain('"previous_value":"Brandon"');
    expect(systemMessage?.text).toContain('"current_value":"Pepito"');
  });

  it('does not revalidate metadata belonging to another thread', async () => {
    const path = await sqlitePath();
    const config = { apiKey: 'test-key', model: 'test-model', sqlitePath: path };
    const service = await ConversationService.create(
      config,
      fakeModel(),
      knowledgeBase(() => Promise.resolve(knowledgeRecord('Brandon'))),
    );
    await service.generateReply('whatsapp:first', '¿Quién hará la entrega?');

    const model = fakeModel().respond(new AIMessage('Respuesta general'));
    const findActiveById = vi.fn();
    const restartedService = await ConversationService.create(
      config,
      model,
      knowledgeBase(() => Promise.resolve(null), findActiveById),
    );
    await restartedService.generateReply('whatsapp:second', 'Consulta general');

    expect(findActiveById).not.toHaveBeenCalled();
    expect(model.callCount).toBe(1);
  });

  it('sends only the latest 20 messages to the model', async () => {
    let model = fakeModel();
    for (let index = 0; index < 11; index += 1) {
      model = model.respond(new AIMessage(`response-${String(index)}`));
    }
    const service = await ConversationService.create(
      { apiKey: 'test-key', model: 'test-model', sqlitePath: await sqlitePath() },
      model,
    );

    for (let index = 0; index < 11; index += 1) {
      await service.generateReply('whatsapp:sender', `message-${String(index)}`);
    }

    const lastCallMessages = (model.calls.at(-1)?.messages ?? []).filter(
      (message) => message.type !== 'system',
    );
    expect(lastCallMessages).toHaveLength(20);
    expect(lastCallMessages[0]?.content).toBe('response-0');
    expect(lastCallMessages.at(-1)?.content).toBe('message-10');
  });
});
