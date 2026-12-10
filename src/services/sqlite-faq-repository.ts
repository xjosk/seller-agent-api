import type Database from 'better-sqlite3';
import type { Faq } from '../models/faq.model.js';
import type { FaqAdministrationRepository } from './faq-repository.js';
import { openSqliteDatabase } from './sqlite-database.js';

interface FaqRow {
  id: string;
  question: string;
  answer: string;
  uploaded_at: string;
  updated_at: string;
  enabled: number;
  record_version: number;
}

interface AlternativeQuestionRow {
  question: string;
}

export class SqliteFaqRepository implements FaqAdministrationRepository {
  private readonly database: Database.Database;

  constructor(readonly path: string) {
    this.database = openSqliteDatabase(path);
  }

  list(): Promise<readonly Faq[]> {
    const rows = this.database
      .prepare('SELECT * FROM faqs ORDER BY id')
      .all() as FaqRow[];
    return Promise.resolve(rows.map((row) => this.mapFaq(row)));
  }

  listActive(): Promise<readonly Faq[]> {
    const rows = this.database
      .prepare('SELECT * FROM faqs WHERE enabled = 1 ORDER BY id')
      .all() as FaqRow[];
    return Promise.resolve(rows.map((row) => this.mapFaq(row)));
  }

  findActiveById(id: string): Promise<Faq | null> {
    const row = this.database
      .prepare('SELECT * FROM faqs WHERE id = ? AND enabled = 1')
      .get(id) as FaqRow | undefined;
    return Promise.resolve(row ? this.mapFaq(row) : null);
  }

  findById(id: string): Promise<Faq | null> {
    const row = this.database.prepare('SELECT * FROM faqs WHERE id = ?').get(id) as
      | FaqRow
      | undefined;
    return Promise.resolve(row ? this.mapFaq(row) : null);
  }

  create(faq: Faq): Promise<void> {
    try {
      this.database.transaction(() => {
        this.insertFaq(faq);
        this.insertAlternatives(faq);
      })();
      return Promise.resolve();
    } catch (error) {
      return Promise.reject(
        error instanceof Error ? error : new Error('FAQ database operation failed', { cause: error }),
      );
    }
  }

  update(faq: Faq): Promise<void> {
    try {
      this.database.transaction(() => {
        this.database
          .prepare(`
            UPDATE faqs
            SET question = ?, answer = ?, updated_at = ?, enabled = ?, record_version = ?
            WHERE id = ?
          `)
          .run(
            faq.question,
            faq.answer,
            faq.updatedAt,
            Number(faq.enabled),
            faq.recordVersion,
            faq.id,
          );
        this.database
          .prepare('DELETE FROM faq_alternative_questions WHERE faq_id = ?')
          .run(faq.id);
        this.insertAlternatives(faq);
      })();
      return Promise.resolve();
    } catch (error) {
      return Promise.reject(
        error instanceof Error ? error : new Error('FAQ database operation failed', { cause: error }),
      );
    }
  }

  delete(id: string): Promise<void> {
    this.database.prepare('DELETE FROM faqs WHERE id = ?').run(id);
    return Promise.resolve();
  }

  close(): void {
    this.database.close();
  }

  private mapFaq(row: FaqRow): Faq {
    const alternatives = this.database
      .prepare(
        'SELECT question FROM faq_alternative_questions WHERE faq_id = ? ORDER BY position',
      )
      .all(row.id) as AlternativeQuestionRow[];

    return {
      id: row.id,
      question: row.question,
      answer: row.answer,
      alternativeQuestions: alternatives.map(({ question }) => question),
      uploadedAt: row.uploaded_at,
      updatedAt: row.updated_at,
      enabled: row.enabled === 1,
      recordVersion: row.record_version,
    };
  }

  private insertFaq(faq: Faq): void {
    this.database
      .prepare(`
        INSERT INTO faqs (
          id, question, answer, uploaded_at, updated_at, enabled, record_version
        )
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        faq.id,
        faq.question,
        faq.answer,
        faq.uploadedAt,
        faq.updatedAt,
        Number(faq.enabled),
        faq.recordVersion,
      );
  }

  private insertAlternatives(faq: Faq): void {
    const statement = this.database.prepare(`
      INSERT INTO faq_alternative_questions (faq_id, position, question)
      VALUES (?, ?, ?)
    `);
    faq.alternativeQuestions.forEach((question, position) => {
      statement.run(faq.id, position, question);
    });
  }
}
