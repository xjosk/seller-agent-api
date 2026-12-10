import { cosineSimilarity } from '@langchain/core/utils/math';
import type { Faq } from '../models/faq.model.js';
import type {
  FaqIndexCoordinator,
  FaqRepository,
  PreparedFaqIndex,
} from './faq-repository.js';
import { FaqIndexPreparationError } from './faq-repository.js';

export interface KnowledgeBase {
  findAnswer(question: string): Promise<string | null>;
}

export interface FaqEmbeddingModel {
  embedDocuments(texts: readonly string[]): Promise<readonly number[][]>;
  embedQuery(text: string): Promise<readonly number[]>;
}

interface IndexedQuestion {
  readonly faq: Faq;
  readonly question: string;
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

export class SemanticFaqKnowledgeBase implements KnowledgeBase, FaqIndexCoordinator {
  private constructor(
    private index: readonly IndexedQuestion[],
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
    const index = documents.map(({ faq, question }, position) => ({
      faq,
      question,
      vector: vectors[position] ?? [],
    }));

    return new SemanticFaqKnowledgeBase(index, embeddings, threshold);
  }

  async prepare(faqs: readonly Faq[]): Promise<PreparedFaqIndex> {
    try {
      const existingVectors = new Map<string, readonly number[]>();
      for (const { faq, question, vector } of this.index) {
        existingVectors.set(`${faq.id}\0${question}`, vector);
      }

      const documents = faqs.filter((faq) => faq.enabled).flatMap((faq) =>
        [faq.question, ...faq.alternativeQuestions].map((question) => ({ faq, question })),
      );
      const missing = documents.filter(
        ({ faq, question }) => !existingVectors.has(`${faq.id}\0${question}`),
      );
      const vectors = missing.length > 0
        ? await this.embeddings.embedDocuments(missing.map(({ question }) => question))
        : [];
      missing.forEach(({ faq, question }, position) => {
        existingVectors.set(`${faq.id}\0${question}`, vectors[position] ?? []);
      });

      const nextIndex = Object.freeze(documents.map(({ faq, question }) => Object.freeze({
        faq,
        question,
        vector: existingVectors.get(`${faq.id}\0${question}`) ?? [],
      })));
      return {
        publish: () => {
          this.index = nextIndex;
        },
      };
    } catch (error) {
      throw new FaqIndexPreparationError(error);
    }
  }

  async findAnswer(question: string): Promise<string | null> {
    const index = this.index;
    if (index.length === 0) {
      return null;
    }

    const queryVector = await this.embeddings.embedQuery(question.trim());
    const bestByFaq = new Map<string, { answer: string; score: number }>();
    for (const { faq, vector } of index) {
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
