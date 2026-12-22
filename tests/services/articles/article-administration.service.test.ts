import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Article } from '../../../src/models/article.model.js';
import {
  ArticleNotFoundError,
  ArticleTypeChangeError,
  ArticleAdministrationService,
} from '../../../src/services/articles/article-administration.service.js';
import type { ArticlePage, ArticleRepository } from '../../../src/services/articles/article-repository.js';

const article: Article = {
  id: '42',
  type: 'cell_phone',
  brand: 'Apple',
  productLine: 'iPhone',
  generation: '17',
  model: 'iPhone 17 Pro',
  variant: 'PRO',
  description: 'Equipo liberado',
  priceMxn: '25999.00',
  status: 'available',
  images: [],
  createdAt: '2026-12-15T10:00:00.000Z',
  updatedAt: '2026-12-15T10:00:00.000Z',
  storageGb: 256,
  ramGb: 12,
  carrier: 'unlocked',
  simType: 'both',
  batteryPercentage: 98,
  screenSizeInches: 6.3,
};

const page: ArticlePage = { articles: [article], total: 1, page: 1, pageSize: 20 };

let repository: {
  create: ReturnType<typeof vi.fn>;
  findById: ReturnType<typeof vi.fn>;
  list: ReturnType<typeof vi.fn>;
  update: ReturnType<typeof vi.fn>;
  delete: ReturnType<typeof vi.fn>;
};
let service: ArticleAdministrationService;

beforeEach(() => {
  repository = {
    create: vi.fn(),
    findById: vi.fn().mockResolvedValue(article),
    list: vi.fn().mockResolvedValue(page),
    update: vi.fn(),
    delete: vi.fn(),
  };
  service = new ArticleAdministrationService(repository as unknown as ArticleRepository);
});

describe('article administration creation', () => {
  it('delegates ID and timestamp generation to the repository and audits success', async () => {
    const audit = vi.fn();
    service = new ArticleAdministrationService(
      repository as unknown as ArticleRepository,
      () => new Date('2026-12-16T12:00:00.000Z'),
      audit,
    );
    repository.create.mockResolvedValue(article);
    const input = {
      type: 'cell_phone', brand: 'Apple', model: 'iPhone 17 Pro', priceMxn: '25999.00',
    } as const;

    await expect(service.create('admin@example.com', input)).resolves.toBe(article);
    expect(repository.create).toHaveBeenCalledWith(input);
    expect(audit).toHaveBeenCalledWith({
      actor: 'admin@example.com',
      action: 'create',
      articleId: '42',
      articleType: 'cell_phone',
      timestamp: '2026-12-16T12:00:00.000Z',
      result: 'success',
    });
  });

  it('does not audit a failed creation', async () => {
    const audit = vi.fn();
    service = new ArticleAdministrationService(
      repository as unknown as ArticleRepository,
      () => new Date(),
      audit,
    );
    repository.create.mockRejectedValue(new Error('database unavailable'));

    await expect(service.create('admin@example.com', {
      type: 'computer', brand: 'Apple', model: 'MacBook', priceMxn: '28999.00',
    })).rejects.toThrow('database unavailable');
    expect(audit).not.toHaveBeenCalled();
  });
});

describe('article administration updates', () => {
  it('merges a partial patch into the complete entity and audits the stored result', async () => {
    const audit = vi.fn();
    service = new ArticleAdministrationService(
      repository as unknown as ArticleRepository,
      () => new Date('2026-12-16T12:30:00.000Z'),
      audit,
    );
    const updated: Article = {
      ...article,
      description: null,
      priceMxn: '24999.00',
      status: 'reserved',
      updatedAt: '2026-12-16T12:30:00.000Z',
    };
    repository.update.mockResolvedValue(updated);

    await expect(service.update('admin@example.com', '42', {
      type: 'cell_phone', description: null, priceMxn: '24999.00', status: 'reserved',
    })).resolves.toBe(updated);
    expect(repository.update).toHaveBeenCalledWith({
      ...article, description: null, priceMxn: '24999.00', status: 'reserved',
    }, { preserveStatus: false });
    expect(audit).toHaveBeenCalledWith({
      actor: 'admin@example.com', action: 'update', articleId: '42', articleType: 'cell_phone',
      timestamp: '2026-12-16T12:30:00.000Z', result: 'success',
    });
  });

  it('rejects a type change without updating or auditing', async () => {
    const audit = vi.fn();
    service = new ArticleAdministrationService(repository as unknown as ArticleRepository, () => new Date(), audit);

    await expect(service.update('admin@example.com', '42', {
      type: 'computer', processor: 'Apple M4',
    })).rejects.toBeInstanceOf(ArticleTypeChangeError);
    expect(repository.update).not.toHaveBeenCalled();
    expect(audit).not.toHaveBeenCalled();
  });

  it('treats an article that disappears during update as not found', async () => {
    repository.update.mockResolvedValue(null);
    await expect(service.update('admin@example.com', '42', {
      type: 'cell_phone', status: 'sold',
    })).rejects.toBeInstanceOf(ArticleNotFoundError);
  });

  it('does not look up or update an article that is already missing', async () => {
    repository.findById.mockResolvedValue(null);
    await expect(service.update('admin@example.com', '42', {
      type: 'cell_phone', status: 'sold',
    })).rejects.toBeInstanceOf(ArticleNotFoundError);
    expect(repository.update).not.toHaveBeenCalled();
  });
});

describe('article administration deletion', () => {
  it('checks existence, deletes and audits success', async () => {
    const audit = vi.fn();
    service = new ArticleAdministrationService(
      repository as unknown as ArticleRepository,
      () => new Date('2026-12-16T13:00:00.000Z'),
      audit,
    );
    repository.delete.mockResolvedValue(true);

    await expect(service.delete('admin@example.com', '42')).resolves.toBeUndefined();
    expect(repository.findById).toHaveBeenCalledWith('42');
    expect(repository.delete).toHaveBeenCalledWith('42');
    expect(audit).toHaveBeenCalledWith({
      actor: 'admin@example.com', action: 'delete', articleId: '42', articleType: 'cell_phone',
      timestamp: '2026-12-16T13:00:00.000Z', result: 'success',
    });
  });

  it.each([null, article])('reports missing and concurrently deleted articles as not found', async (existing) => {
    repository.findById.mockResolvedValue(existing);
    repository.delete.mockResolvedValue(false);
    await expect(service.delete('admin@example.com', '42')).rejects.toBeInstanceOf(ArticleNotFoundError);
  });

  it('does not audit a failed deletion', async () => {
    const audit = vi.fn();
    service = new ArticleAdministrationService(repository as unknown as ArticleRepository, () => new Date(), audit);
    repository.delete.mockRejectedValue(new Error('database unavailable'));
    await expect(service.delete('admin@example.com', '42')).rejects.toThrow('database unavailable');
    expect(audit).not.toHaveBeenCalled();
  });
});

describe('article administration reads', () => {
  it('delegates a validated list query without changing it', async () => {
    const query = { page: 2, pageSize: 50, type: 'cell_phone', brand: 'Apple' } as const;
    await expect(service.list(query)).resolves.toBe(page);
    expect(repository.list).toHaveBeenCalledWith(query);
  });

  it('returns a complete article by ID', async () => {
    await expect(service.findById('42')).resolves.toBe(article);
    expect(repository.findById).toHaveBeenCalledWith('42');
  });

  it('throws not found for an unknown ID', async () => {
    repository.findById.mockResolvedValue(null);
    await expect(service.findById('999')).rejects.toBeInstanceOf(ArticleNotFoundError);
  });
});
