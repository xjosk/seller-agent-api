import { describe, expect, it, vi } from 'vitest';
import type { Auth } from '../../../src/auth.js';
import { AdminAuthService } from '../../../src/services/auth/admin-auth.service.js';

function serviceWithSession(session: unknown) {
  let resolvedHeaders: Headers | undefined;
  const getSession = vi.fn((options: { headers: Headers }) => {
    resolvedHeaders = options.headers;
    return Promise.resolve(session);
  });
  const service = new AdminAuthService({ api: { getSession } } as unknown as Auth);
  return { resolvedHeaders: () => resolvedHeaders, service };
}

describe('AdminAuthService', () => {
  it('forwards cookie and Bearer headers when resolving the session', async () => {
    const { resolvedHeaders, service } = serviceWithSession({
      user: { email: 'admin@example.com', role: 'admin' },
    });

    await expect(service.authenticate({
      cookie: 'better-auth.session_token=session-cookie',
      authorization: 'Bearer session-token',
    })).resolves.toEqual({ status: 'authenticated', actor: 'admin@example.com' });

    const headers = resolvedHeaders();
    expect(headers?.get('cookie')).toBe('better-auth.session_token=session-cookie');
    expect(headers?.get('authorization')).toBe('Bearer session-token');
  });

  it('rejects missing, invalid or revoked sessions', async () => {
    const { service } = serviceWithSession(null);
    await expect(service.authenticate({})).resolves.toEqual({ status: 'unauthenticated' });
  });

  it.each([undefined, 'user', 'operator'])('distinguishes the non-admin role %s', async (role) => {
    const { service } = serviceWithSession({ user: { email: 'user@example.com', role } });
    await expect(service.authenticate({})).resolves.toEqual({ status: 'forbidden' });
  });

  it('accepts admin within multiple assigned roles', async () => {
    const { service } = serviceWithSession({
      user: { email: 'admin@example.com', role: 'user,admin' },
    });
    await expect(service.authenticate({})).resolves.toEqual({
      status: 'authenticated', actor: 'admin@example.com',
    });
  });

  it('propagates unexpected session resolution failures', async () => {
    const getSession = vi.fn().mockRejectedValue(new Error('database unavailable'));
    const service = new AdminAuthService({ api: { getSession } } as unknown as Auth);
    await expect(service.authenticate({})).rejects.toThrow('database unavailable');
  });
});
