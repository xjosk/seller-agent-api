/* eslint-disable @typescript-eslint/unbound-method */
import { describe, expect, it, vi } from 'vitest';
import type { Faq } from '../../../src/models/faq.model.js';
import type { FaqRepository, FaqSearchMatch } from '../../../src/services/faq/faq-repository.js';
import {
  parseFaqSimilarityThreshold,
  SemanticFaqKnowledgeBase,
  type FaqEmbeddingModel,
  type KnowledgeRecord,
} from '../../../src/services/faq/faq-knowledge-base.service.js';

function faq(id: string, question: string, alternativeQuestions: string[] = []): Faq {
  return {
    id,
    question,
    answer: `Respuesta de ${id}`,
    alternativeQuestions,
    uploadedAt: '2026-12-09T10:00:00.000Z',
    updatedAt: '2026-12-09T10:00:00.000Z',
    enabled: true,
    recordVersion: 1,
  };
}

function record(id: string): KnowledgeRecord {
  return { recordId: id, value: `Respuesta de ${id}`, version: 1 };
}

function setup(matches: FaqSearchMatch[] = [], active = true) {
  const repository: FaqRepository = {
    listActive: vi.fn().mockResolvedValue([]),
    findActiveById: vi.fn().mockResolvedValue(faq('shipping', 'Pregunta')),
    hasActive: vi.fn().mockResolvedValue(active),
    searchActive: vi.fn().mockResolvedValue(matches),
  };
  const embeddings: FaqEmbeddingModel = {
    embedDocuments: vi.fn((texts: readonly string[]) => Promise.resolve(texts.map(() => [1, 0]))),
    embedQuery: vi.fn().mockResolvedValue([1, 0]),
  };
  return { repository, embeddings };
}

describe('parseFaqSimilarityThreshold', () => {
  it('uses 0.80 by default and validates its range', () => {
    expect(parseFaqSimilarityThreshold(undefined)).toBe(0.8);
    expect(parseFaqSimilarityThreshold('0.85')).toBe(0.85);
    expect(() => parseFaqSimilarityThreshold('1.1')).toThrow();
    expect(() => parseFaqSimilarityThreshold('')).toThrow();
  });
});

describe('SemanticFaqKnowledgeBase', () => {
  it('does not build an in-memory index or embed FAQs during initialization', async () => {
    const { repository, embeddings } = setup();
    await SemanticFaqKnowledgeBase.create(repository, embeddings);
    expect(repository.listActive).not.toHaveBeenCalled();
    expect(embeddings.embedDocuments).not.toHaveBeenCalled();
  });

  it('returns the best record and trims the query before embedding it', async () => {
    const { repository, embeddings } = setup([{ record: record('shipping'), score: 0.9 }]);
    const knowledgeBase = await SemanticFaqKnowledgeBase.create(repository, embeddings);
    await expect(knowledgeBase.findAnswer('  Consulta  ')).resolves.toEqual(record('shipping'));
    expect(embeddings.embedQuery).toHaveBeenCalledExactlyOnceWith('Consulta');
    expect(repository.searchActive).toHaveBeenCalledExactlyOnceWith([1, 0]);
  });

  it('accepts the threshold and rejects lower scores and ties between FAQs', async () => {
    const equal = setup([{ record: record('shipping'), score: 0.8 }]);
    const lower = setup([{ record: record('shipping'), score: 0.79 }]);
    const tie = setup([
      { record: record('shipping'), score: 0.9 },
      { record: record('returns'), score: 0.9 },
    ]);
    await expect((await SemanticFaqKnowledgeBase.create(equal.repository, equal.embeddings)).findAnswer('x')).resolves.toEqual(record('shipping'));
    await expect((await SemanticFaqKnowledgeBase.create(lower.repository, lower.embeddings)).findAnswer('x')).resolves.toBeNull();
    await expect((await SemanticFaqKnowledgeBase.create(tie.repository, tie.embeddings)).findAnswer('x')).resolves.toBeNull();
  });

  it('avoids embeddings when no FAQ is active', async () => {
    const { repository, embeddings } = setup([], false);
    const knowledgeBase = await SemanticFaqKnowledgeBase.create(repository, embeddings);
    await expect(knowledgeBase.findAnswer('Consulta')).resolves.toBeNull();
    expect(embeddings.embedQuery).not.toHaveBeenCalled();
    expect(repository.searchActive).not.toHaveBeenCalled();
  });

  it('prepares only new or modified questions and reuses stored vectors', async () => {
    const { repository, embeddings } = setup();
    const knowledgeBase = await SemanticFaqKnowledgeBase.create(repository, embeddings);
    const prepared = await knowledgeBase.prepare(
      faq('shipping', 'Principal', ['Alternativa', 'Nueva']),
      [
        { question: 'Principal', embedding: [1, 0] },
        { question: 'Alternativa', embedding: [0, 1] },
      ],
    );
    expect(embeddings.embedDocuments).toHaveBeenCalledExactlyOnceWith(['Nueva']);
    expect(prepared.embeddings.get('Principal')).toEqual([1, 0]);
    expect(prepared.embeddings.get('Nueva')).toEqual([1, 0]);
  });

  it('does not call the provider for answer or enabled changes', async () => {
    const { repository, embeddings } = setup();
    const knowledgeBase = await SemanticFaqKnowledgeBase.create(repository, embeddings);
    await knowledgeBase.prepare(faq('shipping', 'Principal'), [
      { question: 'Principal', embedding: [1, 0] },
    ]);
    expect(embeddings.embedDocuments).not.toHaveBeenCalled();
  });

  it('revalidates by ID without embeddings', async () => {
    const { repository, embeddings } = setup();
    const knowledgeBase = await SemanticFaqKnowledgeBase.create(repository, embeddings);
    await expect(knowledgeBase.findActiveById('shipping')).resolves.toEqual(record('shipping'));
    expect(embeddings.embedQuery).not.toHaveBeenCalled();
    expect(embeddings.embedDocuments).not.toHaveBeenCalled();
  });
});
