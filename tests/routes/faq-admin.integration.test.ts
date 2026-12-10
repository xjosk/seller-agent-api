import express from 'express';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createFaqAdminRouter } from '../../src/routes/faq-admin.routes.js';
import { AdminAuthService } from '../../src/services/admin-auth.service.js';
import { FaqAdministrationService } from '../../src/services/faq-administration.service.js';
import { SemanticFaqKnowledgeBase } from '../../src/services/faq-knowledge-base.service.js';
import { SqliteFaqRepository } from '../../src/services/sqlite-faq-repository.js';

const token = createHash('sha256').update('integration').digest('base64url');
const authorization = `Bearer ${token}`;
const directories: string[] = [];
const repositories: SqliteFaqRepository[] = [];

afterEach(async () => {
  repositories.splice(0).forEach((repository) => {
    repository.close();
  });
  await Promise.all(directories.splice(0).map((directory) =>
    rm(directory, { recursive: true, force: true }),
  ));
});

describe('FAQ administration integration', () => {
  it('persists CRUD changes and publishes them immediately to semantic search', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'faq-admin-integration-'));
    directories.push(directory);
    const repository = new SqliteFaqRepository(join(directory, 'knowledge.sqlite'));
    repositories.push(repository);
    const vectors: Record<string, number[]> = {
      '¿Cuándo llega?': [1, 0],
      'Consulta de entrega': [1, 0],
    };
    const embedDocuments = vi.fn((texts: readonly string[]) =>
      Promise.resolve(texts.map((text) => vectors[text] ?? [0, 1])),
    );
    const knowledgeBase = await SemanticFaqKnowledgeBase.create(repository, {
      embedDocuments,
      embedQuery: (text) => Promise.resolve(vectors[text] ?? [0, 1]),
    });
    const administration = new FaqAdministrationService(repository, knowledgeBase);
    const app = express();
    app.use('/api/admin/faqs', createFaqAdminRouter(
      administration,
      new AdminAuthService(`brandon=${token}`),
    ));

    await request(app).post('/api/admin/faqs')
      .set('Authorization', authorization)
      .send({ id: 'shipping', question: '¿Cuándo llega?', answer: 'En tres días.' })
      .expect(201);
    await expect(knowledgeBase.findAnswer('Consulta de entrega')).resolves.toBe('En tres días.');

    await request(app).patch('/api/admin/faqs/shipping')
      .set('Authorization', authorization)
      .send({ answer: '  Respuesta literal.  ' })
      .expect(200);
    await expect(knowledgeBase.findAnswer('Consulta de entrega')).resolves.toBe('  Respuesta literal.  ');
    expect(embedDocuments).toHaveBeenCalledTimes(1);

    embedDocuments.mockClear();
    await request(app).patch('/api/admin/faqs/shipping')
      .set('Authorization', authorization)
      .send({ enabled: false })
      .expect(200);
    await expect(knowledgeBase.findAnswer('Consulta de entrega')).resolves.toBeNull();
    expect(embedDocuments).not.toHaveBeenCalled();

    await request(app).delete('/api/admin/faqs/shipping')
      .set('Authorization', authorization)
      .expect(204);
    await expect(repository.findById('shipping')).resolves.toBeNull();
    expect(embedDocuments).not.toHaveBeenCalled();
  });
});
