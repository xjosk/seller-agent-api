import { readFile } from 'node:fs/promises';
import { faqCollectionSchema } from '../models/faq.model.js';
import type { Faq } from '../models/faq.model.js';
import type { FaqRepository } from './faq-repository.js';

export class JsonFaqRepository implements FaqRepository {
  constructor(private readonly path: string) {}

  async listActive(): Promise<readonly Faq[]> {
    let data: unknown;
    try {
      const contents = await readFile(this.path, 'utf8');
      data = JSON.parse(contents) as unknown;
    } catch (error) {
      throw new Error('Invalid FAQ configuration', { cause: error });
    }

    const result = faqCollectionSchema.safeParse(data);
    if (!result.success) {
      throw new Error('Invalid FAQ configuration', { cause: result.error });
    }

    return result.data.faqs.filter((faq) => faq.enabled);
  }
}
