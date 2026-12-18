/* eslint-disable @typescript-eslint/unbound-method */
import { describe, expect, it, vi } from 'vitest';
import type { Faq } from '../../../src/models/faq.model.js';
import {
  FaqAdministrationService,
  FaqNotFoundError,
} from '../../../src/services/faq/faq-administration.service.js';
import type {
  FaqAdministrationRepository,
  FaqIndexCoordinator,
} from '../../../src/services/faq/faq-repository.js';

function faq(overrides: Partial<Faq> = {}): Faq {
  return {
    id: 'shipping', question: 'Pregunta', answer: 'Respuesta', alternativeQuestions: [],
    uploadedAt: '2026-12-09T10:00:00.000Z', updatedAt: '2026-12-09T10:00:00.000Z',
    enabled: true, recordVersion: 1, ...overrides,
  };
}

function setup(stored: Faq | null = null) {
  let current = stored;
  const repository: FaqAdministrationRepository = {
    listActive: vi.fn(() => Promise.resolve(current?.enabled ? [current] : [])),
    findActiveById: vi.fn(() => Promise.resolve(current?.enabled ? current : null)),
    hasActive: vi.fn(() => Promise.resolve(current?.enabled ?? false)),
    searchActive: vi.fn().mockResolvedValue([]),
    findQuestionEmbeddings: vi.fn().mockResolvedValue([]),
    list: vi.fn(() => Promise.resolve(current ? [current] : [])),
    findById: vi.fn((id: string) => Promise.resolve(current?.id === id ? current : null)),
    create: vi.fn((created: Faq) => { current = created; return Promise.resolve(); }),
    update: vi.fn((updated: Faq) => { current = updated; return Promise.resolve(); }),
    delete: vi.fn(() => { current = null; return Promise.resolve(); }),
  };
  const embeddings = new Map([['Pregunta', [1, 0]]]);
  const index: FaqIndexCoordinator = {
    prepare: vi.fn(() => Promise.resolve({ embeddings })),
  };
  const audit = vi.fn();
  const service = new FaqAdministrationService(repository, index,
    () => new Date('2026-12-09T12:00:00.000Z'), audit);
  return { service, repository, index, embeddings, audit };
}

describe('FaqAdministrationService', () => {
  it('creates a FAQ with a generated slug and persists prepared embeddings atomically', async () => {
    const { service, repository, index, embeddings, audit } = setup();
    const created = await service.create('seller', {
      question: '¿Cuánto tarda en llegar mi pedido?', answer: 'Respuesta',
    });
    expect(created).toEqual(faq({
      id: 'cuanto-tarda-en-llegar-mi-pedido', question: '¿Cuánto tarda en llegar mi pedido?',
      uploadedAt: '2026-12-09T12:00:00.000Z', updatedAt: '2026-12-09T12:00:00.000Z',
    }));
    expect(index.prepare).toHaveBeenCalledWith(created, []);
    expect(repository.create).toHaveBeenCalledExactlyOnceWith(created, embeddings);
    expect(audit).toHaveBeenCalledWith(expect.objectContaining({
      action: 'create', faqId: 'cuanto-tarda-en-llegar-mi-pedido', result: 'success',
    }));
  });

  it('adds incremental suffixes when generated slugs collide', async () => {
    const { service, repository } = setup(faq({ id: 'pregunta' }));
    const ids = new Set(['pregunta']);
    vi.mocked(repository.findById).mockImplementation((id) => Promise.resolve(
      ids.has(id) ? faq({ id }) : null,
    ));
    vi.mocked(repository.create).mockImplementation((created) => {
      ids.add(created.id);
      return Promise.resolve();
    });
    const second = await service.create('seller', { question: 'Pregunta', answer: 'Segunda' });
    const third = await service.create('seller', { question: 'Pregunta', answer: 'Tercera' });
    expect(second.id).toBe('pregunta-2');
    expect(third.id).toBe('pregunta-3');
    expect(repository.create).toHaveBeenNthCalledWith(1,
      expect.objectContaining({ id: 'pregunta-2' }), expect.any(Map));
    expect(repository.create).toHaveBeenNthCalledWith(2,
      expect.objectContaining({ id: 'pregunta-3' }), expect.any(Map));
  });

  it('reuses persisted vectors and increments versions', async () => {
    const { service, repository, index } = setup(faq());
    const first = await service.update('seller', 'shipping', { answer: 'Nueva respuesta' });
    const second = await service.update('seller', 'shipping', { enabled: false });
    expect(first.recordVersion).toBe(2);
    expect(second).toEqual(expect.objectContaining({ answer: 'Nueva respuesta', enabled: false, recordVersion: 3 }));
    expect(repository.findQuestionEmbeddings).toHaveBeenCalledTimes(2);
    expect(index.prepare).toHaveBeenCalledTimes(2);
  });

  it('does not prepare embeddings when deleting', async () => {
    const { service, repository, index } = setup(faq());
    await service.delete('seller', 'shipping');
    expect(index.prepare).not.toHaveBeenCalled();
    expect(repository.delete).toHaveBeenCalledExactlyOnceWith('shipping');
  });

  it('returns not-found errors for updates and deletes', async () => {
    const { service, repository } = setup();
    await expect(service.update('seller', 'unknown', { enabled: false })).rejects.toBeInstanceOf(FaqNotFoundError);
    await expect(service.delete('seller', 'unknown')).rejects.toBeInstanceOf(FaqNotFoundError);
    expect(repository.update).not.toHaveBeenCalled();
    expect(repository.delete).not.toHaveBeenCalled();
  });

  it('propagates database failures without reporting a successful audit event', async () => {
    const { service, repository, audit } = setup(faq());
    vi.mocked(repository.update).mockRejectedValue(new Error('PostgreSQL unavailable'));
    await expect(service.update('seller', 'shipping', { answer: 'Nueva' })).rejects.toThrow('PostgreSQL unavailable');
    expect(audit).not.toHaveBeenCalled();
  });

  it('serializes concurrent mutations', async () => {
    const { service, repository, index } = setup(faq());
    let release: (() => void) | undefined;
    vi.mocked(index.prepare).mockImplementationOnce(() => new Promise((resolve) => {
      release = () => { resolve({ embeddings: new Map([['Pregunta', [1, 0]]]) }); };
    }));
    const first = service.update('seller', 'shipping', { answer: 'Primera' });
    const second = service.update('seller', 'shipping', { enabled: false });
    await vi.waitFor(() => { expect(release).toBeDefined(); });
    expect(index.prepare).toHaveBeenCalledTimes(1);
    release?.();
    await Promise.all([first, second]);
    expect(repository.update).toHaveBeenNthCalledWith(2,
      expect.objectContaining({ answer: 'Primera', enabled: false }), expect.any(Map));
  });
});
