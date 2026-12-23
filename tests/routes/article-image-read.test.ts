import express from 'express';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createArticleImageReadRouter } from '../../src/routes/article-image-read.routes.js';
import {
  ArticleImageObjectNotFoundError,
  ArticleImageStorageUnavailableError,
} from '../../src/services/articles/images/article-image-storage.js';
import type { AdminAuthenticationResult, AdminAuthService } from '../../src/services/auth/admin-auth.service.js';

const prefix = '/media/files/articles';
const fileName = 'a90aef78-bed8-4353-9852-da635a57854e.webp';
const path = `${prefix}/2/${fileName}`;
const cookie = 'better-auth.session_token=test';

function setup(status: AdminAuthenticationResult = { status: 'authenticated', actor: 'admin@example.com' }) {
  const authenticate = vi.fn<AdminAuthService['authenticate']>().mockResolvedValue(status);
  const image = Buffer.from('webp');
  const download = vi.fn<(key: string) => Promise<Buffer>>().mockResolvedValue(image);
  const app = express();
  app.use(prefix, createArticleImageReadRouter({ authenticate }, { download }));
  return { app, authenticate, download, image };
}

describe('private article images', () => {
  it('rejects an anonymous or bearer-only request before contacting storage', async () => {
    const { app, authenticate, download } = setup();
    await request(app).get(path).set('Authorization', 'Bearer test').expect(401)
      .expect('Cache-Control', 'private, no-store');
    await request(app).head(path).expect(401);
    expect(authenticate).not.toHaveBeenCalled();
    expect(download).not.toHaveBeenCalled();
  });

  it.each([
    { status: 'unauthenticated', code: 401 },
    { status: 'forbidden', code: 403 },
  ] as const)('returns $code for a $status cookie', async ({ status, code }) => {
    const { app, authenticate, download } = setup({ status });
    await request(app).get(path).set('Cookie', cookie).set('Authorization', 'Bearer test').expect(code);
    expect(authenticate).toHaveBeenCalledWith({ cookie });
    expect(download).not.toHaveBeenCalled();
  });

  it('returns only authorized WebP data and supports HEAD without a body', async () => {
    const { app, download, image } = setup();
    const response = await request(app).get(path).set('Cookie', cookie)
      .expect(200).expect('Content-Type', 'image/webp').expect('Cache-Control', 'private, no-store');
    expect(response.body).toEqual(image);
    const head = await request(app).head(path).set('Cookie', cookie).expect(200)
      .expect('Content-Length', String(image.length));
    expect(head.text).toBeUndefined();
    expect(download).toHaveBeenNthCalledWith(1, `articles/2/${fileName}`);
  });

  it('rejects malformed filenames and distinguishes missing objects from service failures', async () => {
    const { app, download } = setup();
    await request(app).get(`${prefix}/2/other.webp`).set('Cookie', cookie).expect(400);
    expect(download).not.toHaveBeenCalled();
    download.mockRejectedValueOnce(new ArticleImageObjectNotFoundError())
      .mockRejectedValueOnce(new ArticleImageStorageUnavailableError());
    await request(app).get(path).set('Cookie', cookie).expect(404);
    await request(app).get(path).set('Cookie', cookie).expect(503);
  });
});
