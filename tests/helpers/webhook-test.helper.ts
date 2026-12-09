import { createHmac } from 'node:crypto';

export function signPayload(payload: string, appSecret: string): string {
  const digest = createHmac('sha256', appSecret).update(payload).digest('hex');
  return `sha256=${digest}`;
}
