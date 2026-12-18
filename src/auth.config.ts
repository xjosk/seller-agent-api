import { createAuth } from './auth.js';
import { createPostgresPool } from './services/database/postgres-database.js';

const databaseUrl = process.env['DATABASE_URL'];
if (!databaseUrl) {
  throw new Error('Missing required environment variable: DATABASE_URL');
}

const pool = createPostgresPool(databaseUrl);

export const auth = createAuth(pool);
export default auth;
