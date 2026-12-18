import type { Faq } from '../../models/faq.model.js';
import type {
  FaqIndexCoordinator,
  FaqRepository,
  PreparedFaqIndex,
  StoredQuestionEmbedding,
} from './faq-repository.js';
import { FaqIndexPreparationError } from './faq-repository.js';

export interface KnowledgeRecord {
  readonly recordId: string;
  readonly value: string;
  readonly version: number;
}

export interface KnowledgeBase {
  findAnswer(question: string): Promise<KnowledgeRecord | null>;
  findActiveById(recordId: string): Promise<KnowledgeRecord | null>;
}

export interface FaqEmbeddingModel {
  embedDocuments(texts: readonly string[]): Promise<readonly number[][]>;
  embedQuery(text: string): Promise<readonly number[]>;
}

function toKnowledgeRecord(faq: Faq): KnowledgeRecord {
  return {
    recordId: faq.id,
    value: faq.answer,
    version: faq.recordVersion,
  };
}

export function parseFaqSimilarityThreshold(value: string | undefined): number {
  if (value === undefined) {
    return 0.8;
  }

  const threshold = Number(value);
  if (value.trim() === '' || !Number.isFinite(threshold) || threshold < 0 || threshold > 1) {
    throw new Error('FAQ_SIMILARITY_THRESHOLD must be a number between 0 and 1');
  }

  return threshold;
}

export class SemanticFaqKnowledgeBase implements KnowledgeBase, FaqIndexCoordinator {
  private constructor(
    private readonly embeddings: FaqEmbeddingModel,
    private readonly threshold: number,
    private readonly repository: FaqRepository,
  ) {}

  static create(
    repository: FaqRepository,
    embeddings: FaqEmbeddingModel,
    threshold = 0.8,
  ): Promise<SemanticFaqKnowledgeBase> {
    return Promise.resolve(new SemanticFaqKnowledgeBase(embeddings, threshold, repository));
  }

  async prepare(
    faq: Faq,
    stored: readonly StoredQuestionEmbedding[],
  ): Promise<PreparedFaqIndex> {
    try {
      const result = new Map<string, readonly number[]>(
        stored.map(({ question, embedding }) => [question, embedding]),
      );
      const questions = [faq.question, ...faq.alternativeQuestions];
      const missing = questions.filter((question) => !result.has(question));
      const vectors = missing.length > 0
        ? await this.embeddings.embedDocuments(missing)
        : [];
      if (vectors.length !== missing.length) {
        throw new Error('Embedding provider returned an unexpected number of vectors');
      }
      missing.forEach((question, position) => {
        const vector = vectors[position];
        if (vector) {
          result.set(question, vector);
        }
      });
      return { embeddings: result };
    } catch (error) {
      throw new FaqIndexPreparationError(error);
    }
  }

  async findAnswer(question: string): Promise<KnowledgeRecord | null> {
    if (!(await this.repository.hasActive())) {
      return null;
    }

    const queryVector = await this.embeddings.embedQuery(question.trim());
    const [best, second] = await this.repository.searchActive(queryVector);
    if (!best || best.score < this.threshold || second?.score === best.score) {
      return null;
    }

    return best.record;
  }

  async findActiveById(recordId: string): Promise<KnowledgeRecord | null> {
    const faq = await this.repository.findActiveById(recordId);
    return faq ? toKnowledgeRecord(faq) : null;
  }
}
