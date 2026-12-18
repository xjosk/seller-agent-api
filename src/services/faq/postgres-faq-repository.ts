import type { PoolClient } from 'pg';
import type { Faq } from '../../models/faq.model.js';
import type {
  FaqAdministrationRepository,
  FaqSearchMatch,
  StoredQuestionEmbedding,
} from './faq-repository.js';
import {
  queryRows,
  withTransaction,
  type PostgresPool,
} from '../database/postgres-database.js';

interface FaqRow {
  id: string;
  question: string;
  answer: string;
  alternative_questions: string[] | null;
  uploaded_at: Date;
  updated_at: Date;
  enabled: boolean;
  record_version: number;
}

interface SearchRow {
  id: string;
  answer: string;
  record_version: number;
  score: number | string;
}

interface DimensionRow {
  dimensions: number;
}

const faqSelection = `
  SELECT f.id, f.answer, f.uploaded_at, f.updated_at, f.enabled, f.record_version,
    principal.question,
    ARRAY_AGG(alternative.question ORDER BY alternative.position)
      FILTER (WHERE alternative.position IS NOT NULL) AS alternative_questions
  FROM faqs f
  JOIN faq_questions principal
    ON principal.faq_id = f.id AND principal.position = 0
  LEFT JOIN faq_questions alternative
    ON alternative.faq_id = f.id AND alternative.position > 0
`;

function mapFaq(row: FaqRow): Faq {
  return {
    id: row.id,
    question: row.question,
    answer: row.answer,
    alternativeQuestions: row.alternative_questions ?? [],
    uploadedAt: row.uploaded_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
    enabled: row.enabled,
    recordVersion: row.record_version,
  };
}

function vectorLiteral(embedding: readonly number[]): string {
  if (embedding.length === 0 || embedding.some((value) => !Number.isFinite(value))) {
    throw new Error('FAQ embeddings must be non-empty finite numeric vectors');
  }
  return `[${embedding.join(',')}]`;
}

export class PostgresFaqRepository implements FaqAdministrationRepository {
  constructor(private readonly pool: PostgresPool) {}

  async list(): Promise<readonly Faq[]> {
    return (await queryRows<FaqRow>(this.pool, `${faqSelection} GROUP BY f.id, principal.question ORDER BY f.id`)).map(mapFaq);
  }

  async listActive(): Promise<readonly Faq[]> {
    return (await queryRows<FaqRow>(this.pool, `${faqSelection} WHERE f.enabled = TRUE GROUP BY f.id, principal.question ORDER BY f.id`)).map(mapFaq);
  }

  async findActiveById(id: string): Promise<Faq | null> {
    return this.findOne(id, true);
  }

  async findById(id: string): Promise<Faq | null> {
    return this.findOne(id, false);
  }

  async hasActive(): Promise<boolean> {
    const rows = await queryRows<{ exists: boolean }>(
      this.pool,
      'SELECT EXISTS(SELECT 1 FROM faqs WHERE enabled = TRUE) AS exists',
    );
    return rows[0]?.exists ?? false;
  }

  async findQuestionEmbeddings(id: string): Promise<readonly StoredQuestionEmbedding[]> {
    const rows = await queryRows<{ question: string; embedding: string }>(
      this.pool,
      'SELECT question, embedding::text FROM faq_questions WHERE faq_id = $1 ORDER BY position',
      [id],
    );
    return rows.map(({ question, embedding }) => ({
      question,
      embedding: JSON.parse(embedding) as number[],
    }));
  }

  async searchActive(embedding: readonly number[]): Promise<readonly FaqSearchMatch[]> {
    const rows = await queryRows<SearchRow>(this.pool, `
      WITH best_by_faq AS (
        SELECT f.id, f.answer, f.record_version,
          MAX(1 - (q.embedding <=> $1::vector)) AS score
        FROM faqs f
        JOIN faq_questions q ON q.faq_id = f.id
        WHERE f.enabled = TRUE
        GROUP BY f.id, f.answer, f.record_version
      )
      SELECT id, answer, record_version, score
      FROM best_by_faq
      ORDER BY score DESC
      LIMIT 2
    `, [vectorLiteral(embedding)]);
    return rows.map((row) => ({
      record: {
        recordId: row.id,
        value: row.answer,
        version: row.record_version,
      },
      score: Number(row.score),
    }));
  }

  async create(faq: Faq, embeddings: ReadonlyMap<string, readonly number[]>): Promise<void> {
    await withTransaction(this.pool, async (client) => {
      await this.assertDimensions(client, embeddings);
      await client.query(`
        INSERT INTO faqs (id, answer, uploaded_at, updated_at, enabled, record_version)
        VALUES ($1, $2, $3, $4, $5, $6)
      `, [faq.id, faq.answer, faq.uploadedAt, faq.updatedAt, faq.enabled, faq.recordVersion]);
      await this.insertQuestions(client, faq, embeddings);
    });
  }

  async update(faq: Faq, embeddings: ReadonlyMap<string, readonly number[]>): Promise<void> {
    await withTransaction(this.pool, async (client) => {
      await this.assertDimensions(client, embeddings);
      await client.query(`
        UPDATE faqs
        SET answer = $2, updated_at = $3, enabled = $4, record_version = $5
        WHERE id = $1
      `, [faq.id, faq.answer, faq.updatedAt, faq.enabled, faq.recordVersion]);
      await client.query('DELETE FROM faq_questions WHERE faq_id = $1', [faq.id]);
      await this.insertQuestions(client, faq, embeddings);
    });
  }

  async delete(id: string): Promise<void> {
    await this.pool.query('DELETE FROM faqs WHERE id = $1', [id]);
  }

  private async findOne(id: string, activeOnly: boolean): Promise<Faq | null> {
    const rows = await queryRows<FaqRow>(this.pool, `
      ${faqSelection}
      WHERE f.id = $1 ${activeOnly ? 'AND f.enabled = TRUE' : ''}
      GROUP BY f.id, principal.question
    `, [id]);
    const row = rows[0];
    return row ? mapFaq(row) : null;
  }

  private async assertDimensions(
    client: PoolClient,
    embeddings: ReadonlyMap<string, readonly number[]>,
  ): Promise<void> {
    for (const embedding of embeddings.values()) {
      vectorLiteral(embedding);
    }
    const result = await client.query<DimensionRow>(
      'SELECT vector_dims(embedding) AS dimensions FROM faq_questions LIMIT 1',
    );
    const expected = result.rows[0]?.dimensions;
    if (expected === undefined) {
      return;
    }
    for (const embedding of embeddings.values()) {
      if (embedding.length !== expected) {
        throw new Error(`Embedding dimension mismatch: expected ${String(expected)}, received ${String(embedding.length)}`);
      }
    }
  }

  private async insertQuestions(
    client: PoolClient,
    faq: Faq,
    embeddings: ReadonlyMap<string, readonly number[]>,
  ): Promise<void> {
    const questions = [faq.question, ...faq.alternativeQuestions];
    for (const [position, question] of questions.entries()) {
      const embedding = embeddings.get(question);
      if (!embedding) {
        throw new Error(`Missing embedding for FAQ question: ${question}`);
      }
      await client.query(`
        INSERT INTO faq_questions (faq_id, position, question, embedding)
        VALUES ($1, $2, $3, $4::vector)
      `, [faq.id, position, question, vectorLiteral(embedding)]);
    }
  }
}
