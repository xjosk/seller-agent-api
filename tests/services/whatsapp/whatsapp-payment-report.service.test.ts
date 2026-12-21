import sharp from 'sharp';
import { describe, expect, it, vi } from 'vitest';
import type { WhatsAppMessage } from '../../../src/models/whatsapp-webhook.model.js';
import { WhatsAppPaymentReportService } from '../../../src/services/whatsapp/whatsapp-payment-report.service.js';

const message: WhatsAppMessage = {
  type: 'image', id: 'incoming-message', from: 'customer', timestamp: '1800000000',
  image: { id: '123', caption: 'Folio 42' },
};

function fixture() {
  const messages = { downloadMedia: vi.fn(), sendTextReply: vi.fn() };
  const reports = { lookup: vi.fn(), record: vi.fn(), referencesEvidence: vi.fn() };
  const evidence = { upload: vi.fn(), delete: vi.fn() };
  reports.lookup.mockResolvedValue({});
  reports.referencesEvidence.mockResolvedValue(false);
  return { messages, reports, evidence, service: new WhatsAppPaymentReportService(messages, reports, evidence) };
}

async function image() {
  return sharp({ create: { width: 1, height: 1, channels: 3, background: '#000000' } }).png().toBuffer();
}

describe('WhatsApp payment evidence', () => {
  it('verifies ownership and an explicit caption before looking up media', async () => {
    const { service, reports, messages, evidence } = fixture();
    await service.handle({ ...message, image: { id: '123', caption: '42' } });
    expect(reports.lookup).not.toHaveBeenCalled();
    reports.lookup.mockResolvedValue(undefined);
    await service.handle(message);
    expect(reports.lookup).toHaveBeenCalledWith({ senderId: 'customer', messageId: message.id, folio: '42' });
    expect(messages.downloadMedia).not.toHaveBeenCalled();
    expect(evidence.upload).not.toHaveBeenCalled();
  });

  it('keeps the stored response when the webhook replays a message', async () => {
    const { service, reports, messages } = fixture();
    reports.lookup.mockResolvedValue({ outcome: 'reconciliation_required' });
    await service.handle(message);
    expect(messages.downloadMedia).not.toHaveBeenCalled();
    expect(messages.sendTextReply).toHaveBeenCalledWith(message, expect.stringContaining('conciliación'));
  });

  it('rejects invalid file bytes without opening a review', async () => {
    const { service, messages, reports, evidence } = fixture();
    messages.downloadMedia.mockResolvedValue(Buffer.from('not a valid image'));
    await service.handle(message);
    expect(reports.record).not.toHaveBeenCalled();
    expect(evidence.upload).not.toHaveBeenCalled();
    expect(messages.sendTextReply).toHaveBeenCalledWith(message, expect.stringContaining('JPEG'));
  });

  it('does not persist a report if uploading its evidence fails', async () => {
    const { service, messages, reports, evidence } = fixture();
    messages.downloadMedia.mockResolvedValue(await image());
    evidence.upload.mockRejectedValue(new Error('unavailable'));
    await expect(service.handle(message)).rejects.toThrow('Payment evidence processing failed');
    expect(reports.record).not.toHaveBeenCalled();
    expect(evidence.delete).toHaveBeenCalledTimes(1);
  });

  it('deletes this attempt’s evidence if a concurrent attempt already saved the report', async () => {
    const { service, messages, reports, evidence } = fixture();
    messages.downloadMedia.mockResolvedValue(await image());
    reports.record.mockResolvedValue({ outcome: 'payment_review', evidenceKey: 'winning-attempt' });
    await service.handle(message);
    const [[key]] = evidence.upload.mock.calls as [[string, Buffer, string]];
    expect(evidence.delete).toHaveBeenCalledWith(key);
    expect(messages.sendTextReply).toHaveBeenCalledWith(message, expect.stringContaining('revisión'));
  });
});
