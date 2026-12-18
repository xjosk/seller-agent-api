import { describe, expect, it } from 'vitest';
import { isValidWhatsAppSignature } from '../../../src/services/whatsapp/whatsapp-signature.service.js';
import { signPayload } from '../../helpers/webhook-test.helper.js';

const appSecret = 'test-app-secret';
const rawBody = Buffer.from(JSON.stringify({ object: 'whatsapp_business_account' }));

describe('isValidWhatsAppSignature', () => {
  it('accepts the HMAC-SHA256 signature of the exact raw body', () => {
    const signature = signPayload(rawBody.toString('utf8'), appSecret);

    expect(isValidWhatsAppSignature(rawBody, signature, appSecret)).toBe(true);
  });

  it('rejects a signature when the body has changed', () => {
    const signature = signPayload(rawBody.toString('utf8'), appSecret);
    const tamperedBody = Buffer.from(JSON.stringify({ object: 'tampered' }));

    expect(isValidWhatsAppSignature(tamperedBody, signature, appSecret)).toBe(false);
  });

  it.each([undefined, '', 'sha256=abc', 'sha1=0123456789abcdef'])(
    'rejects a missing or malformed signature: %s',
    (signature) => {
      expect(isValidWhatsAppSignature(rawBody, signature, appSecret)).toBe(false);
    },
  );
});
