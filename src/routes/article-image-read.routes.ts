import { Router } from 'express';
import { z } from 'zod';
import { articleIdSchema } from '../models/article.model.js';
import type { AdminAuthService } from '../services/auth/admin-auth.service.js';
import {
  ArticleImageObjectNotFoundError,
  ArticleImageStorageUnavailableError,
} from '../services/articles/images/article-image-storage.js';

export interface ArticleImageReader {
  download(key: string): Promise<Buffer>;
}

export const articleImageFilenameSchema = z.templateLiteral([z.uuid(), '.webp']);

export function createArticleImageReadRouter(
  authentication: Pick<AdminAuthService, 'authenticate'>,
  images: ArticleImageReader,
): Router {
  const router = Router();

  router.use((_request, response, next) => {
    response.set('Cache-Control', 'private, no-store');
    next();
  });

  // Express also serves HEAD through this GET handler.
  router.get('/:articleId/:fileName', async (request, response) => {
    const cookie = request.headers.cookie;
    if (!cookie) {
      response.status(401).json({ error: 'Unauthorized' });
      return;
    }
    const authenticationResult = await authentication.authenticate({ cookie });
    if (authenticationResult.status !== 'authenticated') {
      const forbidden = authenticationResult.status === 'forbidden';
      response.status(forbidden ? 403 : 401).json({ error: forbidden ? 'Forbidden' : 'Unauthorized' });
      return;
    }

    const articleId = articleIdSchema.safeParse(request.params.articleId);
    const fileName = articleImageFilenameSchema.safeParse(request.params.fileName);
    if (!articleId.success || !fileName.success) {
      response.status(400).json({ error: 'Invalid article image path' });
      return;
    }

    let image: Buffer;
    try {
      image = await images.download(`articles/${articleId.data}/${fileName.data}`);
    } catch (error) {
      if (error instanceof ArticleImageObjectNotFoundError) {
        response.status(404).json({ error: 'Image not found' });
        return;
      }
      if (error instanceof ArticleImageStorageUnavailableError) {
        response.status(503).json({ error: 'Image storage unavailable' });
        return;
      }
      throw error;
    }

    response.set({
      'Content-Type': 'image/webp',
      'Content-Length': String(image.length),
      'X-Content-Type-Options': 'nosniff',
    });
    response.end(request.method === 'HEAD' ? undefined : image);
  });

  return router;
}
