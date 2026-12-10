/* eslint-disable @typescript-eslint/unbound-method */
import { describe, expect, it, vi } from 'vitest';
import type { Faq } from '../../src/models/faq.model.js';
import {
  FaqAdministrationService,
  FaqConflictError,
  FaqNotFoundError,
} from '../../src/services/faq-administration.service.js';
import type {
  FaqAdministrationRepository,
  FaqIndexCoordinator,
} from '../../src/services/faq-repository.js';

function faq(overrides: Partial<Faq> = {}): Faq {
  return {
    id: 'shipping',
    question: 'Pregunta',
    answer: 'Respuesta',
    alternativeQuestions: [],
    uploadedAt: '2026-12-09T10:00:00.000Z',
    updatedAt: '2026-12-09T10:00:00.000Z',
    enabled: true,
    recordVersion: 1,
    ...overrides,
  };
}

function setup(stored: Faq | null = null) {
  let current = stored;
  const publish = vi.fn();
  const repository: FaqAdministrationRepository = {
    listActive: vi.fn(() => Promise.resolve(current?.enabled ? [current] : [])),
    findActiveById: vi.fn((id: string) =>
      Promise.resolve(current?.enabled && current.id === id ? current : null)),
    list: vi.fn(() => Promise.resolve(current ? [current] : [])),
    findById: vi.fn(() => Promise.resolve(current)),
    create: vi.fn((created: Faq) => {
      current = created;
      return Promise.resolve();
    }),
    update: vi.fn((updated: Faq) => {
      current = updated;
      return Promise.resolve();
    }),
    delete: vi.fn(() => {
      current = null;
      return Promise.resolve();
    }),
  };
  const index: FaqIndexCoordinator = {
    prepare: vi.fn(() => Promise.resolve({ publish })),
  };
  const audit = vi.fn();
  const service = new FaqAdministrationService(
    repository,
    index,
    () => new Date('2026-12-09T12:00:00.000Z'),
    audit,
  );
  return { service, repository, index, publish, audit };
}

describe('FaqAdministrationService', () => {
  it('creates a FAQ with server metadata and publishes only after persistence', async () => {
    const { service, repository, index, publish, audit } = setup();
    const events: string[] = [];
    vi.mocked(repository.create).mockImplementation((created) => {
      events.push(`persist:${String(publish.mock.calls.length)}`);
      return Promise.resolve().then(() => {
        currentFaq = created;
      });
    });
    let currentFaq: Faq | null = null;

    const created = await service.create('brandon', {
      id: 'shipping',
      question: 'Pregunta',
      answer: 'Respuesta',
    });

    expect(created).toEqual(faq({
      uploadedAt: '2026-12-09T12:00:00.000Z',
      updatedAt: '2026-12-09T12:00:00.000Z',
    }));
    expect(index.prepare).toHaveBeenCalledBefore(repository.create as ReturnType<typeof vi.fn>);
    expect(events).toEqual(['persist:0']);
    expect(publish).toHaveBeenCalledOnce();
    expect(audit).toHaveBeenCalledWith(expect.objectContaining({
      actor: 'brandon', action: 'create', faqId: 'shipping', result: 'success',
    }));
    expect(currentFaq).toEqual(created);
  });

  it('rejects duplicate IDs without preparing or persisting', async () => {
    const { service, repository, index } = setup(faq());

    await expect(service.create('brandon', {
      id: 'shipping', question: 'Otra', answer: 'Otra',
    })).rejects.toBeInstanceOf(FaqConflictError);
    expect(index.prepare).not.toHaveBeenCalled();
    expect(repository.create).not.toHaveBeenCalled();
  });

  it('updates mutable fields, preserves server metadata and increments successive versions', async () => {
    const { service, repository } = setup(faq());

    const first = await service.update('brandon', 'shipping', { answer: 'Nueva respuesta' });
    const second = await service.update('brandon', 'shipping', { enabled: false });

    expect(first).toEqual(faq({
      answer: 'Nueva respuesta', updatedAt: '2026-12-09T12:00:00.000Z', recordVersion: 2,
    }));
    expect(second).toEqual(faq({
      answer: 'Nueva respuesta', enabled: false,
      updatedAt: '2026-12-09T12:00:00.000Z', recordVersion: 3,
    }));
    expect(repository.update).toHaveBeenNthCalledWith(1, first);
    expect(repository.update).toHaveBeenNthCalledWith(2, second);
  });

  it('returns 404-domain errors when updating or deleting an unknown FAQ', async () => {
    const { service, repository } = setup();

    await expect(service.update('brandon', 'unknown', { enabled: false })).rejects.toBeInstanceOf(FaqNotFoundError);
    await expect(service.delete('brandon', 'unknown')).rejects.toBeInstanceOf(FaqNotFoundError);
    expect(repository.update).not.toHaveBeenCalled();
    expect(repository.delete).not.toHaveBeenCalled();
  });

  it('does not publish a prepared index if SQLite fails', async () => {
    const { service, repository, publish } = setup(faq());
    vi.mocked(repository.delete).mockRejectedValue(new Error('SQLite unavailable'));

    await expect(service.delete('brandon', 'shipping')).rejects.toThrow('SQLite unavailable');
    expect(publish).not.toHaveBeenCalled();
  });

  it('serializes concurrent updates so neither change is lost', async () => {
    const { service, repository, index } = setup(faq());
    let releaseFirstPreparation: (() => void) | undefined;
    vi.mocked(index.prepare).mockImplementationOnce(() => new Promise((resolve) => {
      releaseFirstPreparation = () => {
        resolve({ publish: vi.fn() });
      };
    }));

    const first = service.update('brandon', 'shipping', { answer: 'Primera respuesta' });
    const second = service.update('brandon', 'shipping', { enabled: false });
    await vi.waitFor(() => {
      expect(releaseFirstPreparation).toBeDefined();
    });
    expect(index.prepare).toHaveBeenCalledTimes(1);
    releaseFirstPreparation?.();
    await Promise.all([first, second]);

    expect(repository.update).toHaveBeenNthCalledWith(2, expect.objectContaining({
      answer: 'Primera respuesta', enabled: false,
    }));
  });
});
