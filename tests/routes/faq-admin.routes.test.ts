import express from 'express';
import type { Express } from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Faq } from '../../src/models/faq.model.js';
import { createFaqAdminRouter } from '../../src/routes/faq-admin.routes.js';
import type {
  AdminAuthenticationResult,
  AdminAuthService,
} from '../../src/services/admin-auth.service.js';
import {
  FaqConflictError,
  FaqNotFoundError,
  type FaqAdministrationService,
} from '../../src/services/faq-administration.service.js';

const faq: Faq = {
  id: 'shipping',
  question: 'Pregunta',
  answer: 'Respuesta',
  alternativeQuestions: [],
  uploadedAt: '2026-12-09T10:00:00.000Z',
  updatedAt: '2026-12-09T10:00:00.000Z',
  enabled: true,
  recordVersion: 1,
};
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
};

function setAuthorizationHeader(test: request.Test): request.Test {
  return test.set('Authorization', 'Bearer session-token');
}

beforeEach(() => {
  service = {
    list: vi.fn().mockResolvedValue([faq]),
    findById: vi.fn().mockResolvedValue(faq),
    create: vi.fn().mockResolvedValue(faq),
    update: vi.fn().mockResolvedValue(faq),
    delete: vi.fn().mockResolvedValue(undefined),
  };
  authenticate = vi.fn().mockResolvedValue(administrator);
  app = express();
  app.use(
    '/api/admin/faqs',
    createFaqAdminRouter(
      service as unknown as FaqAdministrationService,
      { authenticate } as unknown as AdminAuthService,
    ),
  );
  app.use((error: unknown, _request: express.Request, response: express.Response, next: express.NextFunction) => {
    if (response.headersSent) {
      next(error);
      return;
    }
    response.status(500).json({ error: 'Internal server error' });
  });
});

describe('FAQ administration authorization', () => {
  it.each(['get', 'post', 'patch', 'delete'] as const)('protects every %s endpoint', async (method) => {
    authenticate.mockResolvedValue({ status: 'unauthenticated' });
    const path = method === 'get' || method === 'post'
      ? '/api/admin/faqs'
      : '/api/admin/faqs/shipping';
    const response = await request(app)[method](path).expect(401);

    expect(response.body).toEqual({ error: 'Unauthorized' });
    expect(service.list).not.toHaveBeenCalled();
    expect(service.create).not.toHaveBeenCalled();
    expect(service.update).not.toHaveBeenCalled();
    expect(service.delete).not.toHaveBeenCalled();
  });

  it('returns 403 to an authenticated user without the admin role', async () => {
    authenticate.mockResolvedValue({ status: 'forbidden' });
    await request(app).get('/api/admin/faqs').expect(403, { error: 'Forbidden' });
    expect(service.list).not.toHaveBeenCalled();
  });

  it('authenticates before parsing an oversized body', async () => {
    authenticate.mockResolvedValue({ status: 'unauthenticated' });
    await request(app)
      .post('/api/admin/faqs')
      .set('Content-Type', 'application/json')
      .send(`{"answer":"${'x'.repeat(70_000)}"}`)
      .expect(401);
  });

  it('propagates unexpected authentication failures', async () => {
    authenticate.mockRejectedValue(new Error('database unavailable'));
    await request(app).get('/api/admin/faqs').expect(500, { error: 'Internal server error' });
    expect(service.list).not.toHaveBeenCalled();
  });
});

describe('FAQ administration CRUD', () => {
  it('lists and retrieves complete FAQs', async () => {
    await setAuthorizationHeader(request(app).get('/api/admin/faqs'))
      .expect(200, { faqs: [faq] });
    await setAuthorizationHeader(request(app).get('/api/admin/faqs/shipping'))
      .expect(200, faq);
  });

  it('creates a FAQ with defaults and returns 201', async () => {
    await setAuthorizationHeader(request(app).post('/api/admin/faqs'))
      .send({ id: 'shipping', question: 'Pregunta', answer: 'Respuesta' })
      .expect(201, faq);

    expect(service.create).toHaveBeenCalledWith('admin@example.com', {
      id: 'shipping', question: 'Pregunta', answer: 'Respuesta', alternativeQuestions: [], enabled: true,
    });
  });

  it('updates and deletes a FAQ with the authenticated actor', async () => {
    await setAuthorizationHeader(request(app).patch('/api/admin/faqs/shipping'))
      .send({ answer: 'Nueva' }).expect(200, faq);
    expect(service.update).toHaveBeenCalledWith('admin@example.com', 'shipping', { answer: 'Nueva' });

    const response = await setAuthorizationHeader(request(app).delete('/api/admin/faqs/shipping'))
      .expect(204);
    expect(response.text).toBe('');
    expect(service.delete).toHaveBeenCalledWith('admin@example.com', 'shipping');
  });

  it.each([
    { id: 'Invalid ID', question: 'Pregunta', answer: 'Respuesta' },
    { id: 'shipping', question: ' ', answer: 'Respuesta' },
    { id: 'shipping', question: 'Pregunta', answer: 'Respuesta', extra: true },
    { id: 'shipping', question: 'Pregunta', answer: 'Respuesta', recordVersion: 9 },
    { id: 'shipping', question: 'Pregunta', answer: 'Respuesta', alternativeQuestions: ['same', 'same'] },
  ])('rejects invalid creation payloads without calling the service', async (payload) => {
    await setAuthorizationHeader(request(app).post('/api/admin/faqs'))
      .send(payload).expect(400, { error: 'Invalid FAQ payload' });
    expect(service.create).not.toHaveBeenCalled();
  });

  it('rejects empty, unknown and immutable update fields', async () => {
    for (const payload of [
      {},
      { id: 'other' },
      { uploadedAt: '2026-01-01T00:00:00Z' },
      { recordVersion: 9 },
    ]) {
      await setAuthorizationHeader(request(app).patch('/api/admin/faqs/shipping'))
        .send(payload).expect(400);
    }
    expect(service.update).not.toHaveBeenCalled();
  });

  it('maps domain errors and embedding preparation failures', async () => {
    service.findById.mockRejectedValue(new FaqNotFoundError('missing'));
    await setAuthorizationHeader(request(app).get('/api/admin/faqs/missing')).expect(404);
    service.create.mockRejectedValue(new FaqConflictError('shipping'));
    await setAuthorizationHeader(request(app).post('/api/admin/faqs'))
      .send({ id: 'shipping', question: 'Pregunta', answer: 'Respuesta' }).expect(409);
    service.update.mockRejectedValue(new FaqNotFoundError('shipping'));
    await setAuthorizationHeader(request(app).patch('/api/admin/faqs/shipping'))
      .send({ enabled: false }).expect(404);
    service.delete.mockRejectedValue(new Error('Embeddings unavailable'));
    await setAuthorizationHeader(request(app).delete('/api/admin/faqs/shipping')).expect(500);
  });

  it('rejects malformed JSON and oversized authorized bodies', async () => {
    await setAuthorizationHeader(request(app).post('/api/admin/faqs'))
      .set('Content-Type', 'application/json').send('{"id":').expect(400);
    await setAuthorizationHeader(request(app).post('/api/admin/faqs'))
      .set('Content-Type', 'application/json')
      .send(`{"answer":"${'x'.repeat(70_000)}"}`).expect(413);
    expect(service.create).not.toHaveBeenCalled();
  });
});
