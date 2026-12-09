import { OpenAIEmbeddings } from '@langchain/openai';
import type { FaqEmbeddingModel } from './faq-knowledge-base.service.js';

export class OpenAIFaqEmbeddingModel implements FaqEmbeddingModel {
  private readonly embeddings: OpenAIEmbeddings;

  constructor(apiKey: string, model: string) {
    this.embeddings = new OpenAIEmbeddings({ apiKey, model });
  }

  async embedDocuments(texts: readonly string[]): Promise<readonly number[][]> {
    return this.embeddings.embedDocuments([...texts]);
  }

  async embedQuery(text: string): Promise<readonly number[]> {
    return this.embeddings.embedQuery(text);
  }
}
