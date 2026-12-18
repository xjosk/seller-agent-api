/* eslint-disable @typescript-eslint/no-unsafe-assignment */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Faq } from '../../../src/models/faq.model.js';
import {
  createPostgresPool,
  migratePostgres,
  type PostgresPool,
} from '../../../src/services/database/postgres-database.js';
import { PostgresFaqRepository } from '../../../src/services/faq/postgres-faq-repository.js';

const databaseUrl = process.env['TEST_DATABASE_URL'];
const describePostgres = databaseUrl ? describe : describe.skip;
let pool: PostgresPool;
let repository: PostgresFaqRepository;
const ids = new Set<string>();

function faq(id: string, overrides: Partial<Faq> = {}): Faq {
  return {
    id, question: 'Pregunta principal', answer: 'Respuesta literal',
    alternativeQuestions: ['Primera alternativa', 'Segunda alternativa'],
    uploadedAt: '2026-12-12T10:00:00.000Z', updatedAt: '2026-12-12T10:00:00.000Z',
    enabled: true, recordVersion: 1, ...overrides,
  };
}

beforeAll(async () => {
  if (!databaseUrl) return;
  pool = createPostgresPool(databaseUrl);
  await migratePostgres(pool);
  repository = new PostgresFaqRepository(pool);
});

afterAll(async () => {
  if (!databaseUrl) return;
  for (const id of ids) await pool.query('DELETE FROM faqs WHERE id = $1', [id]);
  await pool.end();
});

describePostgres('PostgresFaqRepository (requires TEST_DATABASE_URL)', () => {
  it('persists CRUD data, alternative ordering and persisted vectors', async () => {
    const id = `pregunta-principal-${randomUUID()}`; ids.add(id);
    const original = faq(id);
    const embeddings = new Map([
      ['Pregunta principal', [1, 0, 0]],
      ['Primera alternativa', [0, 1, 0]],
      ['Segunda alternativa', [0, 0, 1]],
    ]);
    await repository.create(original, embeddings);
    await expect(repository.findById(id)).resolves.toEqual(original);
    expect(await repository.findQuestionEmbeddings(id)).toHaveLength(3);

    const updated = { ...original, answer: 'Nueva respuesta', enabled: false, recordVersion: 2 };
    await repository.update(updated, embeddings);
    await expect(repository.findActiveById(id)).resolves.toBeNull();
    await expect(repository.findById(id)).resolves.toEqual(updated);

    await repository.delete(id);
    expect((await pool.query('SELECT 1 FROM faq_questions WHERE faq_id = $1', [id])).rowCount).toBe(0);
  });

  it('groups best scores by FAQ and detects ties without variant ambiguity', async () => {
    const first = `primera-pregunta-${randomUUID()}`;
    const second = `segunda-pregunta-${randomUUID()}`;
    ids.add(first).add(second);
    await repository.create(faq(first), new Map([
      ['Pregunta principal', [1, 0, 0]],
      ['Primera alternativa', [1, 0, 0]],
      ['Segunda alternativa', [0, 1, 0]],
    ]));
    await repository.create(faq(second, { question: 'Otra pregunta', alternativeQuestions: [] }),
      new Map([['Otra pregunta', [0, 1, 0]]]));

    const matches = await repository.searchActive([1, 0, 0]);
    expect(matches[0]).toEqual(expect.objectContaining({
      record: expect.objectContaining({ recordId: first }), score: 1,
    }));
    expect(matches).toHaveLength(2);
    expect(matches[1]?.score).toBeCloseTo(0);
  });

  it('rejects incompatible embedding dimensions explicitly', async () => {
    const id = `dimension-original-${randomUUID()}`; ids.add(id);
    await repository.create(faq(id, { alternativeQuestions: [] }),
      new Map([['Pregunta principal', [1, 0, 0]]]));
    const other = `dimension-incompatible-${randomUUID()}`; ids.add(other);
    await expect(repository.create(faq(other, { question: 'Otra', alternativeQuestions: [] }),
      new Map([['Otra', [1, 0]]]))).rejects.toThrow('dimension mismatch');
    await expect(repository.findById(other)).resolves.toBeNull();
  });
});
