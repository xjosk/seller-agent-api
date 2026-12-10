import type { Faq } from '../models/faq.model.js';

export interface FaqRepository {
  listActive(): Promise<readonly Faq[]>;
  findActiveById(id: string): Promise<Faq | null>;
}

export interface PreparedFaqIndex {
  publish(): void;
}

export interface FaqIndexCoordinator {
  prepare(faqs: readonly Faq[]): Promise<PreparedFaqIndex>;
}

export class FaqIndexPreparationError extends Error {
  constructor(cause: unknown) {
    super('FAQ index could not be prepared', { cause });
    this.name = 'FaqIndexPreparationError';
  }
}

export interface FaqAdministrationRepository extends FaqRepository {
  list(): Promise<readonly Faq[]>;
  findById(id: string): Promise<Faq | null>;
  create(faq: Faq): Promise<void>;
  update(faq: Faq): Promise<void>;
  delete(id: string): Promise<void>;
}
