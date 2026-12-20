import express from 'express';
import type { Express } from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Article } from '../../src/models/article.model.js';
import { createArticleAdminRouter } from '../../src/routes/article-admin.routes.js';
import type {
  AdminAuthenticationResult,
  AdminAuthService,
} from '../../src/services/auth/admin-auth.service.js';
import {
  ArticleNotFoundError,
  ArticleTypeChangeError,
  type ArticleAdministrationService,
} from '../../src/services/articles/article-administration.service.js';
import {
  ArticleIdConflictError,
  ArticleImageLimitError,
  ArticleImageNotFoundError,
} from '../../src/services/articles/article-repository.js';
import { InvalidArticleImageError } from '../../src/services/articles/images/article-image-processor.js';
import { ArticleImageStorageUnavailableError } from '../../src/services/articles/images/article-image-storage.js';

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
const page = { articles: [article], total: 1, page: 1, pageSize: 20 };
const administrator: AdminAuthenticationResult = {
  status: 'authenticated', actor: 'admin@example.com',
};

let app: Express;
let authenticate: ReturnType<typeof vi.fn>;
let service: {
  list: ReturnType<typeof vi.fn>;
  findById: ReturnType<typeof vi.fn>;
  create: ReturnType<typeof vi.fn>;
  update: ReturnType<typeof vi.fn>;
  delete: ReturnType<typeof vi.fn>;
  addImage: ReturnType<typeof vi.fn>;
  replaceImage: ReturnType<typeof vi.fn>;
  removeImage: ReturnType<typeof vi.fn>;
};

function authorized(test: request.Test): request.Test {
  return test.set('Authorization', 'Bearer session-token');
}

beforeEach(() => {
  service = {
    list: vi.fn().mockResolvedValue(page),
    findById: vi.fn().mockResolvedValue(article),
    create: vi.fn().mockResolvedValue(article),
    update: vi.fn().mockResolvedValue(article),
    delete: vi.fn().mockResolvedValue(undefined),
    addImage: vi.fn().mockResolvedValue(article),
    replaceImage: vi.fn().mockResolvedValue(article),
    removeImage: vi.fn().mockResolvedValue(article),
  };
  authenticate = vi.fn().mockResolvedValue(administrator);
  app = express();
  app.use('/api/admin/articles', createArticleAdminRouter(
    service as unknown as ArticleAdministrationService,
    { authenticate } as unknown as AdminAuthService,
  ));
});

describe('article administration reads', () => {
  it('lists status options without querying inventory and accepts each value in PATCH', async () => {
    const statuses = [
      { value: 'available', label: 'Disponible' },
      { value: 'reserved', label: 'Reservado' },
      { value: 'sold', label: 'Vendido' },
      { value: 'unavailable', label: 'No disponible' },
    ];
    await authorized(request(app).get('/api/admin/articles/statuses')).expect(200, { statuses });
    expect(service.list).not.toHaveBeenCalled();
    expect(service.findById).not.toHaveBeenCalled();
    for (const { value } of statuses) {
      await authorized(request(app).patch('/api/admin/articles/42'))
        .send({ type: 'cell_phone', status: value }).expect(200);
    }
  });

  it.each([
    ['unauthenticated', 401],
    ['forbidden', 403],
  ])('denies access to status options when %s', async (status, code) => {
    authenticate.mockResolvedValue({ status });
    await request(app).get('/api/admin/articles/statuses').expect(code);
  });

  it('lists with defaults and returns the complete page', async () => {
    await authorized(request(app).get('/api/admin/articles')).expect(200, page);
    expect(service.list).toHaveBeenCalledWith({ page: 1, pageSize: 20 });
  });

  it('passes validated filters and pagination to the service', async () => {
    await authorized(request(app).get('/api/admin/articles'))
      .query({ page: '2', pageSize: '50', type: 'cell_phone', brand: ' Apple ' })
      .expect(200);
    expect(service.list).toHaveBeenCalledWith({
      page: 2, pageSize: 50, type: 'cell_phone', brand: 'Apple',
    });
  });

  it('retrieves a complete article', async () => {
    await authorized(request(app).get('/api/admin/articles/42')).expect(200, article);
    expect(service.findById).toHaveBeenCalledWith('42');
  });

  it('maps a missing article to 404', async () => {
    service.findById.mockRejectedValue(new ArticleNotFoundError('999'));
    await authorized(request(app).get('/api/admin/articles/999'))
      .expect(404, { error: 'Article not found' });
  });
});

describe('article administration creation', () => {
  const creations = [
    {
      type: 'cell_phone', brand: 'Apple', model: 'iPhone 17 Pro', priceMxn: '25999.00',
      storageGb: 256,
    },
    {
      type: 'computer', brand: 'Apple', model: 'MacBook Air 13 M4', priceMxn: '28999.00',
      processor: 'Apple M4', ramGb: 16,
    },
    {
      type: 'smart_glasses', brand: 'Ray-Ban', model: 'Ray-Ban Meta Wayfarer', priceMxn: '8999.00',
      connectivity: 'both', cameraResolution: '12MP',
    },
  ];

  it.each(creations)('creates a $type through the polymorphic endpoint', async (payload) => {
    await authorized(request(app).post('/api/admin/articles')).send(payload).expect(201, article);
    expect(service.create).toHaveBeenCalledWith('admin@example.com', {
      ...payload,
      status: 'available',
      ...(payload.type === 'smart_glasses' ? { hasAudio: true } : {}),
    });
  });

  it.each([
    { type: 'cell_phone', brand: 'Apple', model: 'iPhone', priceMxn: '1', processor: 'M4' },
    { type: 'computer', brand: 'Apple', model: 'MacBook', priceMxn: '1', unknown: true },
    { type: 'smart_glasses', brand: 'Ray-Ban', model: 'Meta', priceMxn: '1', id: '1' },
  ])('rejects invalid creation payload %#', async (payload) => {
    await authorized(request(app).post('/api/admin/articles')).send(payload)
      .expect(400, { error: 'Invalid article payload' });
    expect(service.create).not.toHaveBeenCalled();
  });
});

describe('article administration mutations', () => {
  it('updates a partial article with the authenticated actor', async () => {
    const patch = { type: 'cell_phone', status: 'reserved', description: null };
    await authorized(request(app).patch('/api/admin/articles/42')).send(patch).expect(200, article);
    expect(service.update).toHaveBeenCalledWith('admin@example.com', '42', patch);
  });

  it('deletes an article with 204 and no body', async () => {
    const response = await authorized(request(app).delete('/api/admin/articles/42')).expect(204);
    expect(response.text).toBe('');
    expect(service.delete).toHaveBeenCalledWith('admin@example.com', '42');
  });

  it('rejects a patch without mutable fields', async () => {
    await authorized(request(app).patch('/api/admin/articles/42')).send({ type: 'cell_phone' })
      .expect(400, { error: 'Invalid article payload' });
    expect(service.update).not.toHaveBeenCalled();
  });

  it('maps type changes and ambiguous IDs to 409', async () => {
    service.update.mockRejectedValue(new ArticleTypeChangeError('42'));
    await authorized(request(app).patch('/api/admin/articles/42'))
      .send({ type: 'computer', status: 'sold' })
      .expect(409, { error: 'Article type cannot be changed' });
    service.findById.mockRejectedValue(new ArticleIdConflictError('42'));
    await authorized(request(app).get('/api/admin/articles/42'))
      .expect(409, { error: 'Article ID conflict' });
  });

  it('maps update and delete misses to 404', async () => {
    service.update.mockRejectedValue(new ArticleNotFoundError('42'));
    await authorized(request(app).patch('/api/admin/articles/42'))
      .send({ type: 'cell_phone', status: 'sold' }).expect(404);
    service.delete.mockRejectedValue(new ArticleNotFoundError('42'));
    await authorized(request(app).delete('/api/admin/articles/42')).expect(404);
  });
});

describe('article image administration', () => {
  const imageId = '7f58d44d-93f8-45ed-a2a4-e08a8dbd2e52';

  it('uploads, replaces and deletes images through multipart-specific endpoints', async () => {
    await authorized(request(app).post('/api/admin/articles/42/images'))
      .attach('image', Buffer.from('image'), 'original.jpg').expect(201, article);
    expect(service.addImage).toHaveBeenCalledWith('admin@example.com', '42', expect.any(Buffer));

    await authorized(request(app).put(`/api/admin/articles/42/images/${imageId}`))
      .attach('image', Buffer.from('replacement'), 'replacement.png').expect(200, article);
    expect(service.replaceImage).toHaveBeenCalledWith('admin@example.com', '42', imageId, expect.any(Buffer));

    await authorized(request(app).delete(`/api/admin/articles/42/images/${imageId}`)).expect(200, article);
    expect(service.removeImage).toHaveBeenCalledWith('admin@example.com', '42', imageId);
  });

  it('rejects missing files, unexpected files and invalid UUIDs', async () => {
    await authorized(request(app).post('/api/admin/articles/42/images')).expect(400, { error: 'Image file is required' });
    await authorized(request(app).post('/api/admin/articles/42/images'))
      .attach('other', Buffer.from('image'), 'image.jpg').expect(400, { error: 'Invalid multipart payload' });
    await authorized(request(app).delete('/api/admin/articles/42/images/not-a-uuid')).expect(400);
    expect(service.addImage).not.toHaveBeenCalled();
    expect(service.removeImage).not.toHaveBeenCalled();
  });

  it('maps file size, content, limit, missing image and storage errors', async () => {
    await authorized(request(app).post('/api/admin/articles/42/images'))
      .attach('image', Buffer.alloc(5 * 1024 * 1024 + 1), 'large.jpg')
      .expect(413, { error: 'Image file is too large' });
    service.addImage.mockRejectedValueOnce(new InvalidArticleImageError());
    await authorized(request(app).post('/api/admin/articles/42/images'))
      .attach('image', Buffer.from('bad'), 'bad.jpg').expect(415);
    service.addImage.mockRejectedValueOnce(new ArticleImageLimitError('42'));
    await authorized(request(app).post('/api/admin/articles/42/images'))
      .attach('image', Buffer.from('image'), 'image.jpg').expect(409);
    service.removeImage.mockRejectedValueOnce(new ArticleImageNotFoundError('42', imageId));
    await authorized(request(app).delete(`/api/admin/articles/42/images/${imageId}`)).expect(404);
    service.addImage.mockRejectedValueOnce(new ArticleImageStorageUnavailableError());
    await authorized(request(app).post('/api/admin/articles/42/images'))
      .attach('image', Buffer.from('image'), 'image.jpg').expect(503);
  });

  it('authenticates before multipart parsing and never exposes storage keys', async () => {
    authenticate.mockResolvedValueOnce({ status: 'unauthenticated' });
    await request(app).post('/api/admin/articles/42/images')
      .attach('image', Buffer.from('image'), 'image.jpg').expect(401);
    expect(service.addImage).not.toHaveBeenCalled();

    const storedImage = {
      id: imageId, key: 'articles/42/internal.webp', url: 'https://files.example.com/image.webp', width: 10, height: 20,
    };
    service.findById.mockResolvedValueOnce({ ...article, images: [storedImage] });
    const response = await authorized(request(app).get('/api/admin/articles/42')).expect(200);
    const body = response.body as { images: Array<Record<string, unknown>> };
    expect(body.images).toEqual([{ id: imageId, url: storedImage.url, width: 10, height: 20 }]);
    expect(body.images[0]).not.toHaveProperty('key');
  });
});

describe('article administration request validation', () => {
  it.each(['0', '-1', '1.5', '1e3', ' 1', '9223372036854775808'])('rejects invalid ID %s on every ID route', async (id) => {
    await authorized(request(app).get(`/api/admin/articles/${id}`))
      .expect(400, { error: 'Invalid article ID' });
    await authorized(request(app).patch(`/api/admin/articles/${id}`))
      .send({ type: 'cell_phone', status: 'sold' }).expect(400, { error: 'Invalid article ID' });
    await authorized(request(app).delete(`/api/admin/articles/${id}`))
      .expect(400, { error: 'Invalid article ID' });
    expect(service.findById).not.toHaveBeenCalled();
    expect(service.update).not.toHaveBeenCalled();
    expect(service.delete).not.toHaveBeenCalled();
  });

  it.each([
    'page=0', 'pageSize=101', 'page=1&page=2', 'type=tablet', 'status=archived',
    'brand=%20%20', 'unknown=value',
  ])('rejects invalid list query %s', async (query) => {
    await authorized(request(app).get(`/api/admin/articles?${query}`))
      .expect(400, { error: 'Invalid article query' });
    expect(service.list).not.toHaveBeenCalled();
  });

  it('rejects malformed JSON and non-object JSON', async () => {
    await authorized(request(app).post('/api/admin/articles'))
      .set('Content-Type', 'application/json').send('{"type":')
      .expect(400, { error: 'Invalid article payload' });
    await authorized(request(app).post('/api/admin/articles'))
      .set('Content-Type', 'application/json').send('[]')
      .expect(400, { error: 'Invalid article payload' });
    expect(service.create).not.toHaveBeenCalled();
  });

  it('rejects an authorized body over 64 KiB with 413', async () => {
    await authorized(request(app).post('/api/admin/articles'))
      .set('Content-Type', 'application/json')
      .send(`{"description":"${'x'.repeat(70_000)}"}`)
      .expect(413, { error: 'Request body too large' });
    expect(service.create).not.toHaveBeenCalled();
  });
});

describe('article administration authorization', () => {
  it.each(['/api/admin/articles', '/api/admin/articles/42'])('rejects an unauthenticated GET %s', async (path) => {
    authenticate.mockResolvedValue({ status: 'unauthenticated' });
    await request(app).get(path).expect(401, { error: 'Unauthorized' });
    expect(service.list).not.toHaveBeenCalled();
    expect(service.findById).not.toHaveBeenCalled();
  });

  it.each(['post', 'patch', 'delete'] as const)('rejects unauthenticated %s mutations', async (method) => {
    authenticate.mockResolvedValue({ status: 'unauthenticated' });
    const path = method === 'post' ? '/api/admin/articles' : '/api/admin/articles/42';
    await request(app)[method](path).send({}).expect(401, { error: 'Unauthorized' });
    expect(service.create).not.toHaveBeenCalled();
    expect(service.update).not.toHaveBeenCalled();
    expect(service.delete).not.toHaveBeenCalled();
  });

  it('authenticates before parsing an oversized body', async () => {
    authenticate.mockResolvedValue({ status: 'unauthenticated' });
    await request(app).post('/api/admin/articles')
      .set('Content-Type', 'application/json')
      .send(`{"description":"${'x'.repeat(70_000)}"}`).expect(401);
  });

  it('rejects a user without the admin role', async () => {
    authenticate.mockResolvedValue({ status: 'forbidden' });
    await request(app).get('/api/admin/articles').expect(403, { error: 'Forbidden' });
    expect(service.list).not.toHaveBeenCalled();
  });

  it('maps unexpected errors to a generic 500 response', async () => {
    service.list.mockRejectedValue(new Error('SQL details'));
    await authorized(request(app).get('/api/admin/articles'))
      .expect(500, { error: 'Internal server error' });
  });
});
