import { describe, expect, it, vi } from 'vitest';
import type { WhatsAppMessageHandler } from '../../../src/models/whatsapp-webhook.model.js';
import { whatsAppWebhookSchema } from '../../../src/models/whatsapp-webhook.model.js';
import { WhatsAppWebhookService } from '../../../src/services/whatsapp/whatsapp-webhook.service.js';
import { deliveredStatusWebhook, textMessageWebhook } from '../../fixtures/whatsapp-webhook.fixture.js';

describe('WhatsAppWebhookService', () => {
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
    );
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
