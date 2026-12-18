import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../../src/app.js';
import { createAuth, type Auth } from '../../../src/auth.js';
import { AdminAuthService } from '../../../src/services/auth/admin-auth.service.js';
import type { FaqAdministrationService } from '../../../src/services/faq/faq-administration.service.js';
import {
  createPostgresPool,
  migratePostgres,
  type PostgresPool,
} from '../../../src/services/database/postgres-database.js';

const databaseUrl = process.env['TEST_DATABASE_URL'];
const describePostgres = databaseUrl ? describe : describe.skip;
const fixtureId = randomUUID();
const adminEmail = `admin-${fixtureId}@example.com`;
const userEmail = `user-${fixtureId}@example.com`;
const password = 'integration-test-password';
let pool: PostgresPool;
let auth: Auth;

function responseCookie(headers: Record<string, unknown>): string {
  const setCookie: unknown = headers['set-cookie'];
  const firstCookie: unknown = Array.isArray(setCookie) ? setCookie[0] : setCookie;
  if (typeof firstCookie !== 'string') {
    throw new Error('Sign-in response did not contain a session cookie');
  }
  return firstCookie.split(';')[0] ?? '';
}

beforeAll(async () => {
  if (!databaseUrl) return;
  pool = createPostgresPool(databaseUrl);
  await migratePostgres(pool);
  auth = createAuth(pool, {
    BETTER_AUTH_SECRET: 'postgres-integration-secret-with-at-least-32-characters',
    BETTER_AUTH_URL: 'http://localhost:3000',
  });
  await auth.api.createUser({
    body: { name: 'Admin', email: adminEmail, password, role: 'admin' },
  });
  await auth.api.createUser({
    body: { name: 'User', email: userEmail, password, role: 'user' },
  });
});

afterAll(async () => {
  if (!databaseUrl) return;
  await pool.query('DELETE FROM "user" WHERE email = ANY($1)', [[adminEmail, userEmail]]);
  await pool.end();
});

describePostgres('Better Auth PostgreSQL integration (requires TEST_DATABASE_URL)', () => {
  it('supports cookie and Bearer sessions, roles, closed sign-up and revocation', async () => {
    const list = vi.fn().mockResolvedValue([]);
    const administration = { list } as unknown as FaqAdministrationService;
    const app = createApp({
      auth,
      whatsApp: { verifyToken: 'test', appSecret: 'test' },
      faqAdmin: { administration, authentication: new AdminAuthService(auth) },
    });

    await request(app).post('/api/auth/sign-up/email').send({
      name: 'Anonymous', email: `anonymous-${fixtureId}@example.com`, password,
    }).expect(400);

    const adminSignIn = await request(app).post('/api/auth/sign-in/email')
      .send({ email: adminEmail, password }).expect(200);
    const cookie = responseCookie(adminSignIn.headers);
    const bearerToken = adminSignIn.headers['set-auth-token'];
    expect(typeof bearerToken).toBe('string');

    await request(app).get('/api/admin/faqs').expect(401, { error: 'Unauthorized' });
    await request(app).get('/api/admin/faqs').set('Cookie', cookie)
      .expect(200, { faqs: [] });
    await request(app).get('/api/admin/faqs')
      .set('Authorization', `Bearer ${String(bearerToken)}`).expect(200, { faqs: [] });

    const userSignIn = await request(app).post('/api/auth/sign-in/email')
      .send({ email: userEmail, password }).expect(200);
    await request(app).get('/api/admin/faqs')
      .set('Cookie', responseCookie(userSignIn.headers))
      .expect(403, { error: 'Forbidden' });
    expect(list).toHaveBeenCalledTimes(2);

    await request(app).post('/api/auth/sign-out')
      .set('Authorization', `Bearer ${String(bearerToken)}`).expect(200);
    await request(app).get('/api/admin/faqs')
      .set('Authorization', `Bearer ${String(bearerToken)}`).expect(401);
  });

  it('records the versioned migration and creates Better Auth tables in public', async () => {
    const tables = await pool.query<{ table_name: string }>(`
      SELECT table_name FROM information_schema.tables
      WHERE table_schema = 'public' AND table_name = ANY($1)
    `, [['user', 'session', 'account', 'verification']]);
    expect(tables.rows.map(({ table_name }) => table_name).sort()).toEqual([
      'account', 'session', 'user', 'verification',
    ]);
    const migration = await pool.query(
      "SELECT name FROM schema_migrations WHERE name = '002_better_auth.sql'",
    );
    expect(migration.rowCount).toBe(1);
  });
});
