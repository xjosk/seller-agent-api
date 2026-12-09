import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AIMessage, fakeModel } from 'langchain';
import { ConversationService } from '../../src/services/conversation.service.js';

const temporaryDirectories: string[] = [];

async function sqlitePath(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'conversation-service-'));
  temporaryDirectories.push(directory);
  return join(directory, 'langgraph.sqlite');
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
      { findAnswer: () => Promise.resolve('Respuesta exacta de FAQ') },
    );

    await expect(service.generateReply('whatsapp:sender', 'Pregunta frecuente')).resolves.toBe(
      'Respuesta exacta de FAQ',
    );
    expect(model.callCount).toBe(0);
  });

  it('preserves the general response when no FAQ matches', async () => {
    const model = fakeModel().respond(new AIMessage('Respuesta general'));
    const service = await ConversationService.create(
      { apiKey: 'test-key', model: 'test-model', sqlitePath: await sqlitePath() },
      model,
      { findAnswer: () => Promise.resolve(null) },
    );

    await expect(service.generateReply('whatsapp:sender', 'Otra consulta')).resolves.toBe(
      'Respuesta general',
    );
    expect(model.callCount).toBe(1);
  });

  it('persists FAQ answers in SQLite across service restarts', async () => {
    const path = await sqlitePath();
    const config = { apiKey: 'test-key', model: 'test-model', sqlitePath: path };
    const knowledgeBase = { findAnswer: () => Promise.resolve('Respuesta persistida de FAQ') };
    const firstService = await ConversationService.create(config, fakeModel(), knowledgeBase);
    await firstService.generateReply('whatsapp:sender', 'Pregunta frecuente');

    const restartedModel = fakeModel().respond(
      (messages) =>
        new AIMessage(
          messages.some((message) => message.content === 'Respuesta persistida de FAQ')
            ? 'FAQ recuperada.'
            : 'FAQ ausente.',
        ),
    );
    const restartedService = await ConversationService.create(config, restartedModel, {
      findAnswer: () => Promise.resolve(null),
    });

    await expect(restartedService.generateReply('whatsapp:sender', 'Otra consulta')).resolves.toBe(
      'FAQ recuperada.',
    );
  });

  it('keeps FAQ history isolated between senders', async () => {
    const path = await sqlitePath();
    const config = { apiKey: 'test-key', model: 'test-model', sqlitePath: path };
    const service = await ConversationService.create(config, fakeModel(), {
      findAnswer: () => Promise.resolve('Respuesta privada de FAQ'),
    });
    await service.generateReply('whatsapp:first', 'Pregunta frecuente');

    const model = fakeModel().respond(new AIMessage('Respuesta general'));
    const restartedService = await ConversationService.create(config, model, {
      findAnswer: () => Promise.resolve(null),
    });
    await restartedService.generateReply('whatsapp:second', 'Otra consulta');

    expect(model.calls[0]?.messages).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ content: 'Respuesta privada de FAQ' }),
      ]),
    );
  });

  it('does not replace embedding errors with a general model response', async () => {
    const model = fakeModel().respond(new AIMessage('Respuesta inventada'));
    const service = await ConversationService.create(
      { apiKey: 'test-key', model: 'test-model', sqlitePath: await sqlitePath() },
      model,
      { findAnswer: async () => Promise.reject(new Error('Embedding provider failed')) },
    );

    await expect(service.generateReply('whatsapp:sender', 'Consulta')).rejects.toThrow(
      'Embedding provider failed',
    );
    expect(model.callCount).toBe(0);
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
