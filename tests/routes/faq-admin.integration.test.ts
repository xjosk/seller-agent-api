import express from 'express';
import { createHash } from 'node:crypto';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createFaqAdminRouter } from '../../src/routes/faq-admin.routes.js';
import { AdminAuthService } from '../../src/services/admin-auth.service.js';
import { FaqAdministrationService } from '../../src/services/faq-administration.service.js';
import { SemanticFaqKnowledgeBase } from '../../src/services/faq-knowledge-base.service.js';
import type { Faq } from '../../src/models/faq.model.js';
import type {
  FaqAdministrationRepository,
  FaqSearchMatch,
  StoredQuestionEmbedding,
} from '../../src/services/faq-repository.js';

const token = createHash('sha256').update('integration').digest('base64url');
const authorization = `Bearer ${token}`;

class MemoryRepository implements FaqAdministrationRepository {
  private readonly faqs = new Map<string, Faq>();
  private readonly vectors = new Map<string, StoredQuestionEmbedding[]>();

  list() { return Promise.resolve([...this.faqs.values()]); }
  listActive() { return Promise.resolve([...this.faqs.values()].filter((faq) => faq.enabled)); }
  findById(id: string) { return Promise.resolve(this.faqs.get(id) ?? null); }
  findActiveById(id: string) {
    const faq = this.faqs.get(id);
    return Promise.resolve(faq?.enabled ? faq : null);
  }
  hasActive() { return Promise.resolve([...this.faqs.values()].some((faq) => faq.enabled)); }
  findQuestionEmbeddings(id: string) { return Promise.resolve(this.vectors.get(id) ?? []); }
  create(faq: Faq, embeddings: ReadonlyMap<string, readonly number[]>) { return this.save(faq, embeddings); }
  update(faq: Faq, embeddings: ReadonlyMap<string, readonly number[]>) { return this.save(faq, embeddings); }
  delete(id: string) { this.faqs.delete(id); this.vectors.delete(id); return Promise.resolve(); }
  searchActive(query: readonly number[]): Promise<readonly FaqSearchMatch[]> {
    const matches = [...this.faqs.values()].filter((faq) => faq.enabled).map((faq) => ({
      record: { recordId: faq.id, value: faq.answer, version: faq.recordVersion },
      score: Math.max(...(this.vectors.get(faq.id) ?? []).map(({ embedding }) =>
        embedding.reduce((sum, value, index) => sum + value * (query[index] ?? 0), 0))),
    })).sort((a, b) => b.score - a.score).slice(0, 2);
    return Promise.resolve(matches);
  }
  private save(faq: Faq, embeddings: ReadonlyMap<string, readonly number[]>) {
    this.faqs.set(faq.id, faq);
    this.vectors.set(faq.id, [faq.question, ...faq.alternativeQuestions].map((question) => ({
      question, embedding: embeddings.get(question) ?? [],
    })));
    return Promise.resolve();
  }
}

describe('FAQ administration integration', () => {
  it('persists CRUD changes and makes them visible to semantic search immediately', async () => {
    const repository = new MemoryRepository();
    const vectors: Record<string, number[]> = {
      '¿Cuándo llega?': [1, 0], 'Consulta de entrega': [1, 0],
    };
    const embedDocuments = vi.fn((texts: readonly string[]) =>
      Promise.resolve(texts.map((text) => vectors[text] ?? [0, 1])));
    const knowledgeBase = await SemanticFaqKnowledgeBase.create(repository, {
      embedDocuments, embedQuery: (text) => Promise.resolve(vectors[text] ?? [0, 1]),
    });
    const administration = new FaqAdministrationService(repository, knowledgeBase);
    const app = express();
    app.use('/api/admin/faqs', createFaqAdminRouter(administration,
      new AdminAuthService(`seller=${token}`)));

    await request(app).post('/api/admin/faqs').set('Authorization', authorization)
      .send({ id: 'shipping', question: '¿Cuándo llega?', answer: 'En tres días.' }).expect(201);
    await expect(knowledgeBase.findAnswer('Consulta de entrega')).resolves.toEqual({
      recordId: 'shipping', value: 'En tres días.', version: 1,
    });
    await request(app).patch('/api/admin/faqs/shipping').set('Authorization', authorization)
      .send({ answer: '  Respuesta literal.  ' }).expect(200);
    await expect(knowledgeBase.findAnswer('Consulta de entrega')).resolves.toEqual({
      recordId: 'shipping', value: '  Respuesta literal.  ', version: 2,
    });
    expect(embedDocuments).toHaveBeenCalledTimes(1);

    embedDocuments.mockClear();
    await request(app).patch('/api/admin/faqs/shipping').set('Authorization', authorization)
      .send({ enabled: false }).expect(200);
    await expect(knowledgeBase.findAnswer('Consulta de entrega')).resolves.toBeNull();
    await request(app).delete('/api/admin/faqs/shipping').set('Authorization', authorization).expect(204);
    await expect(repository.findById('shipping')).resolves.toBeNull();
    expect(embedDocuments).not.toHaveBeenCalled();
  });
});
