import Database from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export const FAQ_SCHEMA_VERSION = 2;

export function openSqliteDatabase(path: string): Database.Database {
  mkdirSync(dirname(path), { recursive: true });
  const database = new Database(path);

  try {
    database.pragma('foreign_keys = ON');
    database.pragma('journal_mode = WAL');
    database.pragma('busy_timeout = 5000');

    const version = database.pragma('user_version', { simple: true }) as number;
    if (version > FAQ_SCHEMA_VERSION) {
      throw new Error(`Unsupported FAQ database schema version: ${String(version)}`);
    }

    if (version === 0) {
      database.transaction(() => {
        database.exec(`
          CREATE TABLE faqs (
            id TEXT PRIMARY KEY,
            question TEXT NOT NULL,
            answer TEXT NOT NULL,
            uploaded_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
            record_version INTEGER NOT NULL DEFAULT 1
          );

          CREATE TABLE faq_alternative_questions (
            faq_id TEXT NOT NULL,
            position INTEGER NOT NULL,
            question TEXT NOT NULL,
            PRIMARY KEY (faq_id, position),
            FOREIGN KEY (faq_id) REFERENCES faqs(id) ON DELETE CASCADE
          );
        `);
        database.pragma(`user_version = ${String(FAQ_SCHEMA_VERSION)}`);
      })();
    } else if (version === 1) {
      database.transaction(() => {
        database.exec('ALTER TABLE faqs ADD COLUMN record_version INTEGER NOT NULL DEFAULT 1');
        database.pragma(`user_version = ${String(FAQ_SCHEMA_VERSION)}`);
      })();
    }

    return database;
  } catch (error) {
    database.close();
    throw error;
  }
}
