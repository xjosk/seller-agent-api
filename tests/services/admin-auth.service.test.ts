import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { AdminAuthService } from '../../src/services/admin-auth.service.js';

function token(value: string): string {
  return createHash('sha256').update(value).digest('base64url');
}

const sellerToken = token('seller');
const operationsToken = token('operations');
const configuration = `seller=${sellerToken},operaciones=${operationsToken}`;

describe('AdminAuthService', () => {
  it('authorizes each configured actor with its independent Bearer token', () => {
    const service = new AdminAuthService(configuration);

    expect(service.authenticate(`Bearer ${sellerToken}`)).toBe('seller');
    expect(service.authenticate(`Bearer ${operationsToken}`)).toBe('operaciones');
  });

  it.each([
    undefined,
    '',
    'Bearer',
    `Basic ${sellerToken}`,
    `bearer ${sellerToken}`,
    `Bearer  ${sellerToken}`,
    `Bearer ${sellerToken} extra`,
    `Bearer ${operationsToken.slice(1)}`,
    'Bearer short',
  ])('rejects a missing, malformed or invalid authorization header: %s', (header) => {
    const service = new AdminAuthService(configuration);

    expect(service.authenticate(header)).toBeNull();
  });

  it('revokes access when an actor is removed from a new configuration', () => {
    const service = new AdminAuthService(`operaciones=${operationsToken}`);

    expect(service.authenticate(`Bearer ${sellerToken}`)).toBeNull();
    expect(service.authenticate(`Bearer ${operationsToken}`)).toBe('operaciones');
  });

  it.each([
    ['missing configuration', undefined],
    ['empty configuration', ''],
    ['blank configuration', '   '],
    ['an actor without a token', 'seller='],
    ['a token without an actor', `=${sellerToken}`],
    ['an invalid actor', `Seller=${sellerToken}`],
    ['a weak token', 'seller=too-short'],
    ['a token with invalid encoding', `seller=${sellerToken}+`],
    ['duplicate actors', `seller=${sellerToken},seller=${operationsToken}`],
    ['duplicate tokens', `seller=${sellerToken},operaciones=${sellerToken}`],
    ['an empty entry', `${configuration},`],
  ])('rejects %s', (_description, invalidConfiguration) => {
    expect(() => new AdminAuthService(invalidConfiguration)).toThrow(
      'Invalid ADMIN_API_KEYS configuration',
    );
  });
});
