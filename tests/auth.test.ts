import { afterAll, describe, expect, it } from 'vitest';
import { createAuth } from '../src/auth.js';
import { createPostgresPool } from '../src/services/database/postgres-database.js';

const pool = createPostgresPool('postgresql://postgres:postgres@localhost:5432/not_connected');

afterAll(async () => {
  await pool.end();
});
const environment = {
  BETTER_AUTH_SECRET: 'test-secret-with-sufficient-entropy-for-configuration',
  BETTER_AUTH_URL: 'http://localhost:3000',
};

describe('Better Auth configuration', () => {
  it('uses the supplied pool and disables public email/password sign-up', () => {
    const auth = createAuth(pool, environment);

    expect(auth.options.database).toBe(pool);
    expect(auth.options.secret).toBe(environment.BETTER_AUTH_SECRET);
    expect(auth.options.baseURL).toBe(environment.BETTER_AUTH_URL);
    expect(auth.options.emailAndPassword).toEqual({ enabled: true, disableSignUp: true });
    expect(auth.options.plugins.map((plugin) => plugin.id)).toEqual(
      expect.arrayContaining(['admin', 'bearer']),
    );
  });

  it('parses optional trusted origins and omits empty values', () => {
    expect(createAuth(pool, {
      ...environment,
      BETTER_AUTH_TRUSTED_ORIGINS: 'https://admin.example.com, https://ops.example.com',
    }).options.trustedOrigins).toEqual(['https://admin.example.com', 'https://ops.example.com']);
    expect(createAuth(pool, environment).options.trustedOrigins).toEqual([]);
  });

  it('requires the secret, public URL and database URL', () => {
    expect(() => createAuth(pool, { BETTER_AUTH_URL: environment.BETTER_AUTH_URL }))
      .toThrow('Missing required environment variable: BETTER_AUTH_SECRET');
    expect(() => createAuth(pool, { BETTER_AUTH_SECRET: environment.BETTER_AUTH_SECRET }))
      .toThrow('Missing required environment variable: BETTER_AUTH_URL');
  });
});
