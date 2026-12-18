import { AIMessage, HumanMessage, type BaseMessage } from '@langchain/core/messages';
import type { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { describe, expect, it, vi } from 'vitest';
import { LlmInventoryIntentClassifier } from '../../../src/services/conversation/inventory-intent-classifier.js';

function classifierWithResult(invoke: ReturnType<typeof vi.fn>) {
  const withStructuredOutput = vi.fn().mockReturnValue({ invoke });
  const model = { withStructuredOutput } as unknown as BaseChatModel;
  return { classifier: new LlmInventoryIntentClassifier(model), invoke, withStructuredOutput };
}

describe('LlmInventoryIntentClassifier', () => {
  it('classifies direct inventory questions', async () => {
    const { classifier, invoke } = classifierWithResult(vi.fn().mockResolvedValue({ inventory: true }));

    await expect(classifier.classify([
      new HumanMessage('¿Qué iPhones tienen disponibles hoy?'),
    ])).resolves.toBe('inventory');
    expect(invoke).toHaveBeenCalledOnce();
  });

  it('uses recent context to recognize inventory follow-ups and sends at most 20 messages', async () => {
    const { classifier, invoke } = classifierWithResult(vi.fn().mockResolvedValue({ inventory: true }));
    const messages: BaseMessage[] = Array.from({ length: 23 }, (_, index) =>
      index % 2 === 0 ? new HumanMessage(`message-${String(index)}`) : new AIMessage(`response-${String(index)}`));
    messages.push(new HumanMessage('¿Y en color negro?'));

    await expect(classifier.classify(messages)).resolves.toBe('inventory');
    const invocation = invoke.mock.calls[0]?.[0] as BaseMessage[];
    expect(invocation).toHaveLength(21);
    expect(invocation[0]?.type).toBe('system');
    expect(invocation.at(-1)?.content).toBe('¿Y en color negro?');
    expect(invocation.slice(1)).toEqual(messages.slice(-20));
  });

  it('classifies unrelated messages as other', async () => {
    const { classifier } = classifierWithResult(vi.fn().mockResolvedValue({ inventory: false }));

    await expect(classifier.classify([
      new HumanMessage('¿Cuál es su horario de atención?'),
    ])).resolves.toBe('other');
  });

  it('degrades structured-output and model errors to unknown', async () => {
    const failingModel = classifierWithResult(vi.fn().mockRejectedValue(new Error('LLM unavailable')));
    await expect(failingModel.classifier.classify([new HumanMessage('¿Hay equipos?')]))
      .resolves.toBe('unknown');

    const model = {
      withStructuredOutput: () => { throw new Error('Unsupported structured output'); },
    } as unknown as BaseChatModel;
    await expect(new LlmInventoryIntentClassifier(model).classify([new HumanMessage('Hola')]))
      .resolves.toBe('unknown');
  });
});
