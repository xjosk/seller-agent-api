import type { Faq } from '../../models/faq.model.js';
import type { KnowledgeRecord } from './faq-knowledge-base.service.js';

export interface FaqSearchMatch {
  readonly record: KnowledgeRecord;
  readonly score: number;
}

export interface StoredQuestionEmbedding {
  readonly question: string;
  readonly embedding: readonly number[];
}

export interface FaqRepository {
  listActive(): Promise<readonly Faq[]>;
  findActiveById(id: string): Promise<Faq | null>;
  hasActive(): Promise<boolean>;
  searchActive(embedding: readonly number[]): Promise<readonly FaqSearchMatch[]>;
}

export interface PreparedFaqIndex {
  readonly embeddings: ReadonlyMap<string, readonly number[]>;
}

export interface FaqIndexCoordinator {
  prepare(
    faq: Faq,
    stored: readonly StoredQuestionEmbedding[],
  ): Promise<PreparedFaqIndex>;
}

export class FaqIndexPreparationError extends Error {
  constructor(cause: unknown) {
    super('FAQ embeddings could not be prepared', { cause });
    this.name = 'FaqIndexPreparationError';
  }
}

export interface FaqAdministrationRepository extends FaqRepository {
  list(): Promise<readonly Faq[]>;
  findById(id: string): Promise<Faq | null>;
  findQuestionEmbeddings(id: string): Promise<readonly StoredQuestionEmbedding[]>;
  create(faq: Faq, embeddings: ReadonlyMap<string, readonly number[]>): Promise<void>;
  update(faq: Faq, embeddings: ReadonlyMap<string, readonly number[]>): Promise<void>;
  delete(id: string): Promise<void>;
}
