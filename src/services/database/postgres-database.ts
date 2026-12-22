import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import pg, { type PoolClient, type QueryResultRow } from 'pg';

const { Pool } = pg;

export type PostgresPool = pg.Pool;

export function createPostgresPool(databaseUrl: string): PostgresPool {
  return new Pool({ connectionString: databaseUrl });
}

export async function withTransaction<T>(
  pool: PostgresPool,
  operation: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    return await withClientTransaction(client, operation);
  } finally {
    client.release();
  }
}

export async function withClientTransaction<T>(
  client: PoolClient,
  operation: (client: PoolClient) => Promise<T>,
): Promise<T> {
  try {
    await client.query('BEGIN');
    const result = await operation(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  }
}

export async function queryRows<T extends QueryResultRow>(
  connection: PostgresPool | PoolClient,
  text: string,
  values: readonly unknown[] = [],
): Promise<readonly T[]> {
  const result = await connection.query<T>(text, [...values]);
  return result.rows;
}

export async function retryTransaction<T>(pool: PostgresPool, operation: (client: PoolClient) => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await withTransaction(pool, operation);
    } catch (error) {
      const code = error instanceof Error && 'code' in error ? error.code : undefined;
      if (attempt === 3 || (code !== '40001' && code !== '40P01')) throw error;
    }
  }
}

export async function migratePostgres(
  pool: PostgresPool,
  migrationsDirectory = join(process.cwd(), 'migrations'),
): Promise<void> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      name TEXT PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  const applied = await queryRows<{ name: string }>(
    pool,
    'SELECT name FROM schema_migrations',
  );
  const appliedNames = new Set(applied.map(({ name }) => name));
  const files = (await readdir(migrationsDirectory))
    .filter((name) => /^\d+.*\.sql$/.test(name))
    .sort();

  for (const name of files) {
    if (appliedNames.has(name)) {
      continue;
    }
    const sql = await readFile(join(migrationsDirectory, name), 'utf8');
    await withTransaction(pool, async (client) => {
      await client.query(sql);
      await client.query('INSERT INTO schema_migrations (name) VALUES ($1)', [name]);
    });
  }
}
