import { cosineSimilarity } from '@langchain/core/utils/math';
import type { Faq } from '../models/faq.model.js';
import type { FaqRepository } from './faq-repository.js';

export interface KnowledgeBase {
  findAnswer(question: string): Promise<string | null>;
}

export interface FaqEmbeddingModel {
  embedDocuments(texts: readonly string[]): Promise<readonly number[][]>;
  embedQuery(text: string): Promise<readonly number[]>;
}

interface IndexedQuestion {
  readonly faq: Faq;
  readonly vector: readonly number[];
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

export class SemanticFaqKnowledgeBase implements KnowledgeBase {
  private constructor(
    private readonly index: readonly IndexedQuestion[],
    private readonly embeddings: FaqEmbeddingModel,
    private readonly threshold: number,
  ) {}

  static async create(
    repository: FaqRepository,
    embeddings: FaqEmbeddingModel,
    threshold = 0.8,
  ): Promise<SemanticFaqKnowledgeBase> {
    const faqs = await repository.listActive();
    const documents = faqs.flatMap((faq) =>
      [faq.question, ...faq.alternativeQuestions].map((question) => ({ faq, question })),
    );
    const vectors = documents.length > 0
      ? await embeddings.embedDocuments(documents.map(({ question }) => question))
      : [];
    const index = documents.map(({ faq }, position) => ({
      faq,
      vector: vectors[position] ?? [],
    }));

    return new SemanticFaqKnowledgeBase(index, embeddings, threshold);
  }

  async findAnswer(question: string): Promise<string | null> {
    if (this.index.length === 0) {
      return null;
    }

    const queryVector = await this.embeddings.embedQuery(question.trim());
    const bestByFaq = new Map<string, { answer: string; score: number }>();
    for (const { faq, vector } of this.index) {
      const score = cosineSimilarity([[...queryVector]], [[...vector]])[0]?.[0] ?? 0;
      const current = bestByFaq.get(faq.id);
      if (!current || score > current.score) {
        bestByFaq.set(faq.id, { answer: faq.answer, score });
      }
    }

    const bestMatches = [...bestByFaq.values()].sort((left, right) => right.score - left.score);
    const best = bestMatches[0];
    const second = bestMatches[1];
    if (!best || best.score < this.threshold || second?.score === best.score) {
      return null;
    }

    return best.answer;
  }
}
