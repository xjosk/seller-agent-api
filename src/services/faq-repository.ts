import type { Faq } from '../models/faq.model.js';

export interface FaqRepository {
  listActive(): Promise<readonly Faq[]>;
}
