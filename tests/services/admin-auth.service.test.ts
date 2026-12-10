import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { AdminAuthService } from '../../src/services/admin-auth.service.js';

function token(value: string): string {
  return createHash('sha256').update(value).digest('base64url');
}

const brandonToken = token('brandon');
const operationsToken = token('operations');
const configuration = `brandon=${brandonToken},operaciones=${operationsToken}`;

describe('AdminAuthService', () => {
  it('authorizes each configured actor with its independent Bearer token', () => {
    const service = new AdminAuthService(configuration);

    expect(service.authenticate(`Bearer ${brandonToken}`)).toBe('brandon');
    expect(service.authenticate(`Bearer ${operationsToken}`)).toBe('operaciones');
  });

  it.each([
    undefined,
    '',
    'Bearer',
    `Basic ${brandonToken}`,
    `bearer ${brandonToken}`,
    `Bearer  ${brandonToken}`,
    `Bearer ${brandonToken} extra`,
    `Bearer ${operationsToken.slice(1)}`,
    'Bearer short',
  ])('rejects a missing, malformed or invalid authorization header: %s', (header) => {
    const service = new AdminAuthService(configuration);

    expect(service.authenticate(header)).toBeNull();
  });

  it('revokes access when an actor is removed from a new configuration', () => {
    const service = new AdminAuthService(`operaciones=${operationsToken}`);

    expect(service.authenticate(`Bearer ${brandonToken}`)).toBeNull();
    expect(service.authenticate(`Bearer ${operationsToken}`)).toBe('operaciones');
  });

  it.each([
    ['missing configuration', undefined],
    ['empty configuration', ''],
    ['blank configuration', '   '],
    ['an actor without a token', 'brandon='],
    ['a token without an actor', `=${brandonToken}`],
    ['an invalid actor', `Brandon=${brandonToken}`],
    ['a weak token', 'brandon=too-short'],
    ['a token with invalid encoding', `brandon=${brandonToken}+`],
    ['duplicate actors', `brandon=${brandonToken},brandon=${operationsToken}`],
    ['duplicate tokens', `brandon=${brandonToken},operaciones=${brandonToken}`],
    ['an empty entry', `${configuration},`],
  ])('rejects %s', (_description, invalidConfiguration) => {
    expect(() => new AdminAuthService(invalidConfiguration)).toThrow(
      'Invalid ADMIN_API_KEYS configuration',
    );
  });
});
