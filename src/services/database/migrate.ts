import { createPostgresPool, migratePostgres } from './postgres-database.js';

const databaseUrl = process.env['DATABASE_URL'];
if (!databaseUrl) {
  throw new Error('Missing required environment variable: DATABASE_URL');
}

const pool = createPostgresPool(databaseUrl);
try {
  await migratePostgres(pool);
} finally {
  await pool.end();
}
