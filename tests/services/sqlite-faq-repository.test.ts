import Database from 'better-sqlite3';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Faq } from '../../src/models/faq.model.js';
import { SqliteFaqRepository } from '../../src/services/sqlite-faq-repository.js';

const temporaryDirectories: string[] = [];
const repositories: SqliteFaqRepository[] = [];

async function createRepository(): Promise<SqliteFaqRepository> {
  const directory = await mkdtemp(join(tmpdir(), 'sqlite-faq-repository-'));
  temporaryDirectories.push(directory);
  const repository = new SqliteFaqRepository(join(directory, 'nested', 'knowledge.sqlite'));
  repositories.push(repository);
  return repository;
}

function faq(overrides: Partial<Faq> = {}): Faq {
  return {
    id: 'shipping',
    question: '¿Cuándo llega mi pedido?',
    answer: 'Entre 3 y 5 días hábiles.',
    alternativeQuestions: ['Primera alternativa', 'Segunda alternativa'],
    uploadedAt: '2026-12-09T10:00:00.000Z',
    updatedAt: '2026-12-09T10:00:00.000Z',
    enabled: true,
    recordVersion: 1,
    ...overrides,
  };
}

afterEach(async () => {
  for (const repository of repositories.splice(0)) {
    repository.close();
  }
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) =>
      rm(directory, { recursive: true, force: true }),
    ),
  );
});

describe('SqliteFaqRepository', () => {
  it('creates new databases with schema version 2', async () => {
    const repository = await createRepository();
    const database = new Database(repository.path, { readonly: true });

    try {
      expect(database.pragma('user_version', { simple: true })).toBe(2);
    } finally {
      database.close();
    }
  });

  it('migrates version 1 databases without losing FAQs or alternative questions', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'sqlite-faq-migration-'));
    temporaryDirectories.push(directory);
    const path = join(directory, 'knowledge.sqlite');
    const database = new Database(path);
    database.exec(`
      CREATE TABLE faqs (
        id TEXT PRIMARY KEY,
        question TEXT NOT NULL,
        answer TEXT NOT NULL,
        uploaded_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        enabled INTEGER NOT NULL CHECK (enabled IN (0, 1))
      );
      CREATE TABLE faq_alternative_questions (
        faq_id TEXT NOT NULL,
        position INTEGER NOT NULL,
        question TEXT NOT NULL,
        PRIMARY KEY (faq_id, position),
        FOREIGN KEY (faq_id) REFERENCES faqs(id) ON DELETE CASCADE
      );
    `);
    database.prepare(`
      INSERT INTO faqs (id, question, answer, uploaded_at, updated_at, enabled)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run('shipping', '¿Cuándo llega mi pedido?', 'Entre 3 y 5 días hábiles.',
      '2026-12-09T10:00:00.000Z', '2026-12-09T10:00:00.000Z', 1);
    const alternative = database.prepare(`
      INSERT INTO faq_alternative_questions (faq_id, position, question)
      VALUES (?, ?, ?)
    `);
    alternative.run('shipping', 0, 'Primera alternativa');
    alternative.run('shipping', 1, 'Segunda alternativa');
    database.pragma('user_version = 1');
    database.close();

    const repository = new SqliteFaqRepository(path);
    repositories.push(repository);

    await expect(repository.findById('shipping')).resolves.toEqual(faq({ recordVersion: 1 }));
    const migrated = new Database(path, { readonly: true });
    try {
      expect(migrated.pragma('user_version', { simple: true })).toBe(2);
    } finally {
      migrated.close();
    }
  });

  it('creates an empty database and persists FAQs across reopening', async () => {
    const repository = await createRepository();
    await expect(repository.list()).resolves.toEqual([]);

    await repository.create(faq());
    repository.close();
    repositories.splice(repositories.indexOf(repository), 1);

    const reopened = new SqliteFaqRepository(repository.path);
    repositories.push(reopened);
    await expect(reopened.findById('shipping')).resolves.toEqual(faq());
  });

  it('lists all FAQs deterministically and filters inactive FAQs', async () => {
    const repository = await createRepository();
    await repository.create(faq({ id: 'returns', enabled: false }));
    await repository.create(faq({ id: 'shipping' }));

    await expect(repository.list()).resolves.toEqual([
      faq({ id: 'returns', enabled: false }),
      faq(),
    ]);
    await expect(repository.listActive()).resolves.toEqual([faq()]);
  });

  it('updates a FAQ and replaces alternatives in their original order', async () => {
    const repository = await createRepository();
    await repository.create(faq());

    const updated = faq({
      question: 'Pregunta actualizada',
      answer: 'Respuesta actualizada',
      alternativeQuestions: ['Nueva primera', 'Nueva segunda'],
      updatedAt: '2026-12-09T11:00:00.000Z',
      enabled: false,
    });
    await repository.update(updated);

    await expect(repository.findById('shipping')).resolves.toEqual(updated);
  });

  it('returns null for an unknown FAQ and ignores deletion of unknown IDs', async () => {
    const repository = await createRepository();

    await expect(repository.findById('unknown')).resolves.toBeNull();
    await expect(repository.delete('unknown')).resolves.toBeUndefined();
  });

  it('deletes alternative questions through the foreign key cascade', async () => {
    const repository = await createRepository();
    await repository.create(faq());
    await repository.delete('shipping');

    const database = new Database(repository.path, { readonly: true });
    try {
      expect(
        database.prepare('SELECT COUNT(*) AS count FROM faq_alternative_questions').get(),
      ).toEqual({ count: 0 });
    } finally {
      database.close();
    }
  });

  it('rolls back both tables when persisting alternatives fails', async () => {
    const repository = await createRepository();
    const invalidFaq = faq({ alternativeQuestions: ['valid', null as unknown as string] });

    await expect(repository.create(invalidFaq)).rejects.toThrow();
    await expect(repository.findById('shipping')).resolves.toBeNull();
  });

  it('rejects a schema version newer than the supported version', async () => {
    const repository = await createRepository();
    const database = new Database(repository.path);
    database.pragma('user_version = 999');
    database.close();

    expect(() => new SqliteFaqRepository(repository.path)).toThrow(
      'Unsupported FAQ database schema version',
    );
  });
});
