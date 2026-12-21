import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WhatsAppMessageHandler } from '../../../src/models/whatsapp-webhook.model.js';
import { whatsAppWebhookSchema } from '../../../src/models/whatsapp-webhook.model.js';
import { WhatsAppWebhookService } from '../../../src/services/whatsapp/whatsapp-webhook.service.js';
import {
  deliveredStatusWebhook,
  textMessageWebhook,
  webhookReferenceTimeMs,
} from '../../fixtures/whatsapp-webhook.fixture.js';

function messageBatch(...offsetsInSeconds: number[]) {
  const [entry] = textMessageWebhook.entry;
  const [change] = entry.changes;
  const [message] = change.value.messages;
  const messages = offsetsInSeconds.map((offset, index) => ({
    ...message,
    id: `wamid.batch-${String(index)}`,
    timestamp: String(webhookReferenceTimeMs / 1000 + offset),
  }));

  return whatsAppWebhookSchema.parse({
    ...textMessageWebhook,
    entry: [{ ...entry, changes: [{ ...change, value: { ...change.value, messages } }] }],
  });
}

describe('WhatsAppWebhookService', () => {
  beforeEach(() => {
    vi.spyOn(Date, 'now').mockReturnValue(webhookReferenceTimeMs);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('forwards incoming messages', async () => {
    const messageHandler = vi.fn<WhatsAppMessageHandler>();
    const service = new WhatsAppWebhookService(messageHandler);
    const payload = whatsAppWebhookSchema.parse(textMessageWebhook);

    const result = await service.process(payload);

    expect(result.messagesProcessed).toBe(1);
    expect(messageHandler).toHaveBeenCalledTimes(1);
    expect(messageHandler).toHaveBeenCalledWith(
      expect.objectContaining({
        from: '16505551234',
        from_user_id: 'US.13491208655302741918',
        id: 'wamid.text-message',
        type: 'text',
      }),
      expect.objectContaining({ wa_id: '16505551234' }),
    );
  });

  it('forwards only messages within the inclusive window, in delivery order', async () => {
    const messageHandler = vi.fn<WhatsAppMessageHandler>();
    const service = new WhatsAppWebhookService(messageHandler);

    const result = await service.process(messageBatch(-121, 120, 121, -120));

    expect(result).toEqual({ messagesProcessed: 2 });
    expect(messageHandler.mock.calls.map(([message]) => message.id)).toEqual([
      'wamid.batch-1',
      'wamid.batch-3',
    ]);
  });

  it('keeps the receipt time for the entire batch when the first handler takes time', async () => {
    const clock = vi.mocked(Date.now);
    const messageHandler = vi.fn<WhatsAppMessageHandler>().mockImplementationOnce(() => {
      clock.mockReturnValue(webhookReferenceTimeMs + 2000);
    });
    const service = new WhatsAppWebhookService(messageHandler);
    const payload = messageBatch(0, -119);

    const result = await service.process(payload);

    expect(result).toEqual({ messagesProcessed: 2 });
    expect(messageHandler.mock.calls.map(([message]) => message.id)).toEqual([
      'wamid.batch-0',
      'wamid.batch-1',
    ]);
    expect(clock).toHaveBeenCalledTimes(1);
  });

  it('routes a delayed payment attachment to the report handler without involving the conversation', async () => {
    const messageHandler = vi.fn<WhatsAppMessageHandler>();
    const handle = vi.fn().mockResolvedValue(true);
    const service = new WhatsAppWebhookService(messageHandler, { handle });
    const [entry] = messageBatch(-180).entry;
    const [change] = entry?.changes ?? [];
    const [message] = change?.value.messages ?? [];
    if (!change || !message) throw new Error('Missing message fixture');
    change.value.messages = [{ ...message, type: 'document', document: { id: '123', caption: 'Folio 42' } }];
    const result = await service.process({ object: 'whatsapp_business_account', entry: [{ ...entry, changes: [change], id: '1' }] });
    expect(result.messagesProcessed).toBe(1);
    expect(handle).toHaveBeenCalledWith(expect.objectContaining({ type: 'document' }));
    expect(messageHandler).not.toHaveBeenCalled();
  });

  it('acknowledges status updates without treating them as incoming messages', async () => {
    const messageHandler = vi.fn<WhatsAppMessageHandler>();
    const service = new WhatsAppWebhookService(messageHandler);
    const payload = whatsAppWebhookSchema.parse(deliveredStatusWebhook);

    const result = await service.process(payload);

    expect(result).toEqual({ messagesProcessed: 0 });
    expect(messageHandler).not.toHaveBeenCalled();
  });
});
