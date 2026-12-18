import { betterAuth } from 'better-auth';
import { admin, bearer } from 'better-auth/plugins';
import type { PostgresPool } from './services/database/postgres-database.js';

export type AuthEnvironment = Readonly<Record<string, string | undefined>>;

function requiredEnvironmentVariable(environment: AuthEnvironment, name: string): string {
  const value = environment[name];
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

export function createAuth(pool: PostgresPool, environment: AuthEnvironment = process.env) {
  return betterAuth({
    database: pool,
    secret: requiredEnvironmentVariable(environment, 'BETTER_AUTH_SECRET'),
    baseURL: requiredEnvironmentVariable(environment, 'BETTER_AUTH_URL'),
    trustedOrigins: (environment['BETTER_AUTH_TRUSTED_ORIGINS'] ?? '')
      .split(',')
      .map((origin) => origin.trim())
      .filter((origin) => origin.length > 0),
    emailAndPassword: {
      enabled: true,
      disableSignUp: true,
    },
    plugins: [admin(), bearer()],
  });
}

export type Auth = ReturnType<typeof createAuth>;
