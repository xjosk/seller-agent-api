import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { AIMessage, fakeModel } from 'langchain';
import { ConversationService } from '../../src/services/conversation.service.js';

const databaseUrl = process.env['TEST_DATABASE_URL'];
const describePostgres = databaseUrl ? describe : describe.skip;

describePostgres('ConversationService PostgreSQL integration (requires TEST_DATABASE_URL)', () => {
  it('restores thread history after restart and keeps another sender isolated', async () => {
    if (!databaseUrl) return;
    const threadId = `whatsapp:${randomUUID()}`;
    const otherThreadId = `whatsapp:${randomUUID()}`;
    const config = { apiKey: 'test-key', model: 'test-model', databaseUrl };
    const first = await ConversationService.create(config,
      fakeModel().respond(new AIMessage('Código guardado.')));
    await first.generateReply(threadId, 'El código es AZ9');

    const restartedModel = fakeModel();
    for (let invocation = 0; invocation < 2; invocation += 1) {
      restartedModel.respond((messages) =>
        new AIMessage(messages.some((message) => message.content === 'El código es AZ9')
          ? 'El código es AZ9.'
          : 'Sin historial.'));
    }
    const restarted = await ConversationService.create(config, restartedModel);
    await expect(restarted.generateReply(threadId, '¿Cuál es el código?')).resolves.toBe('El código es AZ9.');
    await expect(restarted.generateReply(otherThreadId, '¿Cuál es el código?')).resolves.toBe('Sin historial.');
  });
});
