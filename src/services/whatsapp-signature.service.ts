import { createHmac, timingSafeEqual } from 'node:crypto';

const signaturePrefix = 'sha256=';
const sha256HexPattern = /^[a-f\d]{64}$/i;

export function isValidWhatsAppSignature(
  rawBody: Buffer,
  signatureHeader: string | undefined,
  appSecret: string,
): boolean {
  if (signatureHeader === undefined || !signatureHeader.startsWith(signaturePrefix)) {
    return false;
  }

  const receivedHex = signatureHeader.slice(signaturePrefix.length);
  if (!sha256HexPattern.test(receivedHex)) {
    return false;
  }

  const expectedSignature = createHmac('sha256', appSecret).update(rawBody).digest();
  const receivedSignature = Buffer.from(receivedHex, 'hex');

  return timingSafeEqual(expectedSignature, receivedSignature);
}
