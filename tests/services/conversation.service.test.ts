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
