import { describe, expect, it, vi } from 'vitest';
import type { Faq } from '../../src/models/faq.model.js';
import type { FaqRepository } from '../../src/services/faq-repository.js';
import {
  parseFaqSimilarityThreshold,
  SemanticFaqKnowledgeBase,
  type FaqEmbeddingModel,
} from '../../src/services/faq-knowledge-base.service.js';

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

function knowledgeRecord(id: string, value = `Respuesta de ${id}`, version = 1) {
  return { recordId: id, value, version };
}

function repository(faqs: readonly Faq[]): FaqRepository {
  return {
    listActive: vi.fn().mockResolvedValue(faqs),
    findActiveById: vi.fn((id: string) =>
      Promise.resolve(faqs.find((faq) => faq.id === id && faq.enabled) ?? null)),
  };
}

function embeddings(vectors: Readonly<Record<string, readonly number[]>>) {
  const embedDocuments = vi.fn((texts: readonly string[]) =>
    Promise.resolve(texts.map((text) => [...(vectors[text] ?? [0, 0])])),
  );
  const embedQuery = vi.fn((text: string) => Promise.resolve(vectors[text] ?? [0, 0]));
  const model: FaqEmbeddingModel = { embedDocuments, embedQuery };
  return { model, embedDocuments, embedQuery };
}

function embeddingModel(vectors: Readonly<Record<string, readonly number[]>>): FaqEmbeddingModel {
  return embeddings(vectors).model;
}

describe('parseFaqSimilarityThreshold', () => {
  it('uses 0.80 by default and accepts values between zero and one', () => {
    expect(parseFaqSimilarityThreshold(undefined)).toBe(0.8);
    expect(parseFaqSimilarityThreshold('0')).toBe(0);
    expect(parseFaqSimilarityThreshold('0.85')).toBe(0.85);
    expect(parseFaqSimilarityThreshold('1')).toBe(1);
  });

  it.each(['', 'not-a-number', '-0.1', '1.1', 'Infinity'])(
    'rejects invalid threshold %s',
    (value) => {
      expect(() => parseFaqSimilarityThreshold(value)).toThrow(
        'FAQ_SIMILARITY_THRESHOLD must be a number between 0 and 1',
      );
    },
  );
});

describe('SemanticFaqKnowledgeBase', () => {
  it('indexes the main and alternative questions once during initialization', async () => {
    const { model, embedDocuments } = embeddings({
      'Pregunta principal': [1, 0],
      'Pregunta alternativa': [0, 1],
    });
    const knowledgeBase = await SemanticFaqKnowledgeBase.create(
      repository([faq('shipping', 'Pregunta principal', ['Pregunta alternativa'])]),
      model,
    );

    expect(embedDocuments).toHaveBeenCalledExactlyOnceWith([
      'Pregunta principal',
      'Pregunta alternativa',
    ]);
    await knowledgeBase.findAnswer('Sin coincidencia');
    await knowledgeBase.findAnswer('Sin coincidencia');
    expect(embedDocuments).toHaveBeenCalledTimes(1);
  });

  it('returns exactly the answer for the best matching FAQ', async () => {
    const knowledgeBase = await SemanticFaqKnowledgeBase.create(
      repository([faq('shipping', 'Pregunta principal')]),
      embeddingModel({ 'Pregunta principal': [1, 0], 'Consulta equivalente': [1, 0] }),
    );

    await expect(knowledgeBase.findAnswer('  Consulta equivalente  ')).resolves.toEqual(
      knowledgeRecord('shipping'),
    );
  });

  it('allows an alternative question to produce the best match', async () => {
    const knowledgeBase = await SemanticFaqKnowledgeBase.create(
      repository([
        faq('shipping', 'Pregunta principal', ['Pregunta alternativa']),
        faq('returns', 'Otra pregunta'),
      ]),
      embeddingModel({
        'Pregunta principal': [0, 1],
        'Pregunta alternativa': [1, 0],
        'Otra pregunta': [-1, 0],
        Consulta: [1, 0],
      }),
    );

    await expect(knowledgeBase.findAnswer('Consulta')).resolves.toEqual(knowledgeRecord('shipping'));
  });

  it('accepts a score equal to the threshold and rejects a lower score', async () => {
    const { model } = embeddings({
      Pregunta: [1, 0],
      Igual: [0.8, 0.6],
      Inferior: [0.79, Math.sqrt(1 - 0.79 ** 2)],
    });
    const knowledgeBase = await SemanticFaqKnowledgeBase.create(
      repository([faq('shipping', 'Pregunta')]),
      model,
      0.8,
    );

    await expect(knowledgeBase.findAnswer('Igual')).resolves.toEqual(knowledgeRecord('shipping'));
    await expect(knowledgeBase.findAnswer('Inferior')).resolves.toBeNull();
  });

  it('returns null for an exact tie between different FAQs', async () => {
    const knowledgeBase = await SemanticFaqKnowledgeBase.create(
      repository([faq('shipping', 'Primera'), faq('returns', 'Segunda')]),
      embeddingModel({ Primera: [1, 0], Segunda: [1, 0], Consulta: [1, 0] }),
    );

    await expect(knowledgeBase.findAnswer('Consulta')).resolves.toBeNull();
  });

  it('does not treat variants of the same FAQ as an ambiguous tie', async () => {
    const knowledgeBase = await SemanticFaqKnowledgeBase.create(
      repository([faq('shipping', 'Principal', ['Alternativa'])]),
      embeddingModel({ Principal: [1, 0], Alternativa: [1, 0], Consulta: [1, 0] }),
    );

    await expect(knowledgeBase.findAnswer('Consulta')).resolves.toEqual(knowledgeRecord('shipping'));
  });

  it('uses the initial threshold to separate representative rephrasing from counterexamples', async () => {
    const shipping = {
      ...faq('shipping', '¿Cuánto tarda en llegar mi pedido?', [
        '¿En cuántos días recibo mi compra?',
      ]),
      answer: 'Los pedidos llegan entre 3 y 5 días hábiles después de su confirmación.',
    };
    const returns = faq('returns', '¿Cómo puedo devolver un producto?');
    const model = embeddingModel({
      '¿Cuánto tarda en llegar mi pedido?': [1, 0, 0],
      '¿En cuántos días recibo mi compra?': [0.95, 0.05, 0],
      '¿Cómo puedo devolver un producto?': [0, 1, 0],
      '¿Cuándo recibiré lo que compré?': [0.9, 0.1, 0],
      '¿Cuál es el plazo para devoluciones?': [0, 1, 0],
      '¿Tienen tienda física?': [0, 0, 1],
    });
    const knowledgeBase = await SemanticFaqKnowledgeBase.create(
      repository([shipping, returns]),
      model,
    );

    await expect(knowledgeBase.findAnswer('¿Cuándo recibiré lo que compré?')).resolves.toEqual(
      knowledgeRecord(
        'shipping',
        'Los pedidos llegan entre 3 y 5 días hábiles después de su confirmación.',
      ),
    );
    await expect(knowledgeBase.findAnswer('¿Cuál es el plazo para devoluciones?')).resolves.toEqual(
      knowledgeRecord('returns'),
    );
    await expect(knowledgeBase.findAnswer('¿Tienen tienda física?')).resolves.toBeNull();
  });

  it('falls back without requesting query embeddings when the index is empty', async () => {
    const { model, embedDocuments, embedQuery } = embeddings({});
    const knowledgeBase = await SemanticFaqKnowledgeBase.create(repository([]), model);

    await expect(knowledgeBase.findAnswer('Consulta')).resolves.toBeNull();
    expect(embedDocuments).not.toHaveBeenCalled();
    expect(embedQuery).not.toHaveBeenCalled();
  });

  it('prepares a replacement without publishing it and reuses unchanged question vectors', async () => {
    const original = faq('shipping', 'Principal', ['Alternativa']);
    const { model, embedDocuments } = embeddings({
      Principal: [1, 0],
      Alternativa: [0, 1],
      Nueva: [0, -1],
      Consulta: [1, 0],
    });
    const knowledgeBase = await SemanticFaqKnowledgeBase.create(repository([original]), model);
    embedDocuments.mockClear();

    const prepared = await knowledgeBase.prepare([
      { ...original, answer: 'Respuesta nueva', alternativeQuestions: ['Nueva'] },
    ]);

    expect(embedDocuments).toHaveBeenCalledExactlyOnceWith(['Nueva']);
    await expect(knowledgeBase.findAnswer('Consulta')).resolves.toEqual(knowledgeRecord('shipping'));
    prepared.publish();
    await expect(knowledgeBase.findAnswer('Consulta')).resolves.toEqual(knowledgeRecord('shipping', 'Respuesta nueva'));
    expect(embedDocuments).toHaveBeenCalledTimes(1);
  });

  it('does not request embeddings when all FAQs are disabled or removed', async () => {
    const original = faq('shipping', 'Principal');
    const { model, embedDocuments } = embeddings({ Principal: [1, 0] });
    const knowledgeBase = await SemanticFaqKnowledgeBase.create(repository([original]), model);
    embedDocuments.mockClear();

    const disabled = await knowledgeBase.prepare([{ ...original, enabled: false }]);
    const removed = await knowledgeBase.prepare([]);

    expect(embedDocuments).not.toHaveBeenCalled();
    disabled.publish();
    await expect(knowledgeBase.findAnswer('Principal')).resolves.toBeNull();
    removed.publish();
    await expect(knowledgeBase.findAnswer('Principal')).resolves.toBeNull();
  });

  it('keeps serving the previous snapshot when preparing embeddings fails', async () => {
    const original = faq('shipping', 'Principal');
    const { model, embedDocuments } = embeddings({ Principal: [1, 0], Consulta: [1, 0] });
    const knowledgeBase = await SemanticFaqKnowledgeBase.create(repository([original]), model);
    embedDocuments.mockRejectedValueOnce(new Error('Provider unavailable'));

    await expect(knowledgeBase.prepare([faq('returns', 'Nueva')])).rejects.toThrow(
      'FAQ index could not be prepared',
    );
    await expect(knowledgeBase.findAnswer('Consulta')).resolves.toEqual(knowledgeRecord('shipping'));
  });

  it('finishes an in-flight read with the snapshot captured before publication', async () => {
    const original = faq('shipping', 'Principal');
    const { model, embedQuery } = embeddings({ Principal: [1, 0], Consulta: [1, 0] });
    const knowledgeBase = await SemanticFaqKnowledgeBase.create(repository([original]), model);
    let releaseQuery: ((vector: number[]) => void) | undefined;
    embedQuery.mockImplementationOnce(() => new Promise<number[]>((resolve) => {
      releaseQuery = resolve;
    }));

    const pendingAnswer = knowledgeBase.findAnswer('Consulta');
    const prepared = await knowledgeBase.prepare([{ ...original, answer: 'Respuesta nueva' }]);
    prepared.publish();
    releaseQuery?.([1, 0]);

    await expect(pendingAnswer).resolves.toEqual(knowledgeRecord('shipping'));
  });
});
