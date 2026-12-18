import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Article } from '../../../../src/models/article.model.js';
import { ArticleAdministrationService, ArticleNotFoundError } from '../../../../src/services/articles/article-administration.service.js';
import type { ArticleRepository } from '../../../../src/services/articles/article-repository.js';

const imageId = '7f58d44d-93f8-45ed-a2a4-e08a8dbd2e52';
const article: Article = {
  id: '42', type: 'cell_phone', brand: 'Apple', productLine: null, generation: null,
  model: 'iPhone', variant: null, description: null, priceMxn: '100.00', status: 'available',
  images: [], createdAt: '2026-12-16T00:00:00.000Z', updatedAt: '2026-12-16T00:00:00.000Z',
  storageGb: null, ramGb: null, carrier: null, simType: null,
  batteryPercentage: null, screenSizeInches: null,
};

function setup() {
  const repository = {
    create: vi.fn(), findById: vi.fn().mockResolvedValue(article), list: vi.fn(), update: vi.fn(),
    delete: vi.fn(), deleteWithImages: vi.fn(), addImage: vi.fn(), replaceImage: vi.fn(), removeImage: vi.fn(),
  } satisfies ArticleRepository;
  const processor = { process: vi.fn().mockResolvedValue({ body: Buffer.from('webp'), width: 800, height: 600 }) };
  const storage = {
    publicUrl: vi.fn((key: string) => `https://files.example.com/${key}`),
    upload: vi.fn().mockResolvedValue(undefined), delete: vi.fn().mockResolvedValue(undefined),
  };
  const deletions = { delete: vi.fn().mockResolvedValue(undefined), enqueue: vi.fn().mockResolvedValue(undefined) };
  const audit = vi.fn();
  const service = new ArticleAdministrationService(repository, () => new Date('2026-12-16T12:00:00Z'), audit, {
    processor, storage, deletions, createId: () => imageId,
  });
  return { repository, processor, storage, deletions, audit, service };
}

describe('ArticleAdministrationService image upload', () => {
  beforeEach(() => vi.clearAllMocks());

  it('processes and uploads before committing generated metadata, then audits the update', async () => {
    const { service, repository, processor, storage, audit } = setup();
    const image = {
      id: imageId, key: `articles/42/${imageId}.webp`,
      url: `https://files.example.com/articles/42/${imageId}.webp`, width: 800, height: 600,
    };
    const updated = { ...article, images: [image] };
    repository.addImage.mockResolvedValue(updated);

    await expect(service.addImage('admin@example.com', '42', Buffer.from('jpeg'))).resolves.toEqual(updated);
    expect(processor.process).toHaveBeenCalledWith(Buffer.from('jpeg'));
    expect(storage.upload).toHaveBeenCalledWith({
      key: image.key, body: Buffer.from('webp'), contentType: 'image/webp',
    });
    expect(repository.addImage).toHaveBeenCalledWith('42', image);
    expect(storage.delete).not.toHaveBeenCalled();
    expect(audit).toHaveBeenCalledWith(expect.objectContaining({ action: 'update', articleId: '42' }));
  });

  it('compensates the new object when PostgreSQL fails and keeps the original error', async () => {
    const { service, repository, storage, deletions, audit } = setup();
    const failure = new Error('database failed');
    repository.addImage.mockRejectedValue(failure);
    await expect(service.addImage('admin', '42', Buffer.from('jpeg'))).rejects.toBe(failure);
    expect(storage.delete).toHaveBeenCalledWith(`articles/42/${imageId}.webp`);
    expect(deletions.enqueue).not.toHaveBeenCalled();
    expect(audit).not.toHaveBeenCalled();
  });

  it('persists the new key for retry when compensation also fails', async () => {
    const { service, repository, storage, deletions } = setup();
    repository.addImage.mockRejectedValue(new Error('database failed'));
    const storageFailure = new Error('storage failed');
    storage.delete.mockRejectedValue(storageFailure);
    await expect(service.addImage('admin', '42', Buffer.from('jpeg'))).rejects.toThrow('database failed');
    expect(deletions.enqueue).toHaveBeenCalledWith(`articles/42/${imageId}.webp`, storageFailure);
  });

  it('does not process or upload missing articles', async () => {
    const { service, repository, processor, storage } = setup();
    repository.findById.mockResolvedValue(null);
    await expect(service.addImage('admin', '42', Buffer.from('jpeg'))).rejects.toBeInstanceOf(ArticleNotFoundError);
    expect(processor.process).not.toHaveBeenCalled();
    expect(storage.upload).not.toHaveBeenCalled();
  });

  it('replaces metadata before deleting only the previous object', async () => {
    const { service, repository, storage, deletions } = setup();
    const previous = {
      id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', key: 'articles/42/old.webp',
      url: 'https://files.example.com/articles/42/old.webp', width: 100, height: 100,
    };
    repository.findById.mockResolvedValue({ ...article, images: [previous] });
    const replacement = {
      id: imageId, key: `articles/42/${imageId}.webp`,
      url: `https://files.example.com/articles/42/${imageId}.webp`, width: 800, height: 600,
    };
    repository.replaceImage.mockResolvedValue({ article: { ...article, images: [replacement] }, deletedKeys: [previous.key] });
    const result = await service.replaceImage('admin', '42', previous.id, Buffer.from('jpeg'));
    expect(result.images).toEqual([replacement]);
    expect(repository.replaceImage).toHaveBeenCalledWith('42', previous.id, replacement);
    expect(storage.delete).not.toHaveBeenCalled();
    expect(deletions.delete).toHaveBeenCalledWith([previous.key]);
    expect(repository.replaceImage.mock.invocationCallOrder[0]).toBeLessThan(deletions.delete.mock.invocationCallOrder[0] ?? 0);
  });

  it('deletes every article object only after the article transaction commits', async () => {
    const { service, repository, deletions, audit } = setup();
    repository.deleteWithImages.mockResolvedValue(['articles/42/a.webp', 'articles/42/b.webp']);
    await service.delete('admin', '42');
    expect(repository.deleteWithImages).toHaveBeenCalledWith('42');
    expect(repository.delete).not.toHaveBeenCalled();
    expect(deletions.delete).toHaveBeenCalledWith(['articles/42/a.webp', 'articles/42/b.webp']);
    expect(audit).toHaveBeenCalledWith(expect.objectContaining({ action: 'delete' }));
  });

  it('removes metadata before deleting its object', async () => {
    const { service, repository, deletions, audit } = setup();
    repository.removeImage.mockResolvedValue({ article, deletedKeys: ['articles/42/old.webp'] });
    await expect(service.removeImage('admin', '42', imageId)).resolves.toEqual(article);
    expect(deletions.delete).toHaveBeenCalledWith(['articles/42/old.webp']);
    expect(audit).toHaveBeenCalledWith(expect.objectContaining({ action: 'update' }));
  });
});
