import express, { Router } from 'express';
import multer from 'multer';
import { z } from 'zod';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { articleInferenceInputSchema } from '../models/article-inference.model.js';
import {
  articleIdSchema,
  articleListQuerySchema,
  articleStatusSchema,
  createArticleSchema,
  updateArticleSchema,
} from '../models/article.model.js';
import type { ArticleStatus } from '../models/article.model.js';
import { toPublicArticle, toPublicArticlePage } from '../models/article-public.model.js';
import type { AdminAuthService } from '../services/auth/admin-auth.service.js';
import {
  ArticleNotFoundError,
  ArticleTypeChangeError,
  type ArticleAdministrationService,
} from '../services/articles/article-administration.service.js';
import {
  ArticleIdConflictError,
  ArticleImageLimitError,
  ArticleImageNotFoundError,
} from '../services/articles/article-repository.js';
import { articleImageUpload } from './article-image-upload.js';
import { InvalidArticleImageError } from '../services/articles/images/article-image-processor.js';
import { ArticleImageStorageUnavailableError } from '../services/articles/images/article-image-storage.js';
import { ArticleInferenceError, type ArticleInferenceService } from '../services/articles/article-inference.service.js';
import { ArticleReservationConflictError } from '../services/articles/postgres-article-repository.js';

const articleStatusLabels: Record<ArticleStatus, string> = {
  available: 'Disponible',
  reserved: 'Reservado',
  sold: 'Vendido',
  unavailable: 'No disponible',
};

export function createArticleAdminRouter(
  administration: ArticleAdministrationService,
  authentication: AdminAuthService,
  inference?: ArticleInferenceService,
): Router {
  const router = Router();

  const authorize: RequestHandler = (request, response, next) => {
    authentication.authenticate(request.headers).then(
      (result) => {
        if (result.status === 'unauthenticated') {
          response.status(401).json({ error: 'Unauthorized' });
          return;
        }
        if (result.status === 'forbidden') {
          response.status(403).json({ error: 'Forbidden' });
          return;
        }
        response.locals['actor'] = result.actor;
        next();
      },
      (error: unknown) => {
        next(error);
      },
    );
  };

  router.use(authorize);
  router.use(express.json({ limit: '64kb', strict: true }));

  if (inference) {
    router.post('/infer', async (request, response) => {
      const input = articleInferenceInputSchema.safeParse(request.body as unknown);
      if (!input.success) {
        response.status(400).json({ error: 'Invalid article inference payload' });
        return;
      }
      const draft = await inference.infer(input.data);
      response.status(200).json(draft);
    });
  }

  router.get('/', (request, response, next) => {
    const query = articleListQuerySchema.safeParse(request.query);
    if (!query.success) {
      response.status(400).json({ error: 'Invalid article query' });
      return;
    }
    const { page, pageSize, type, status, brand, model } = query.data;
    administration.list({
      page,
      pageSize,
      ...(type === undefined ? {} : { type }),
      ...(status === undefined ? {} : { status }),
      ...(brand === undefined ? {} : { brand }),
      ...(model === undefined ? {} : { model }),
    }).then(
      (articles) => {
        response.status(200).json(toPublicArticlePage(articles));
      },
      (error: unknown) => {
        next(error);
      },
    );
  });

  router.post('/', (request, response, next) => {
    const input = createArticleSchema.safeParse(request.body as unknown);
    if (!input.success) {
      response.status(400).json({ error: 'Invalid article payload' });
      return;
    }
    administration.create(response.locals['actor'] as string, input.data).then(
      (article) => {
        response.status(201).json(toPublicArticle(article));
      },
      (error: unknown) => {
        next(error);
      },
    );
  });

  router.get('/statuses', (_request, response) => {
    response.status(200).json({
      statuses: articleStatusSchema.options.map((value) => ({ value, label: articleStatusLabels[value] })),
    });
  });

  router.get('/:id', (request, response, next) => {
    const id = articleIdSchema.safeParse(request.params['id']);
    if (!id.success) {
      response.status(400).json({ error: 'Invalid article ID' });
      return;
    }
    administration.findById(id.data).then(
      (article) => {
        response.status(200).json(toPublicArticle(article));
      },
      (error: unknown) => {
        next(error);
      },
    );
  });

  router.patch('/:id', (request, response, next) => {
    const id = articleIdSchema.safeParse(request.params['id']);
    if (!id.success) {
      response.status(400).json({ error: 'Invalid article ID' });
      return;
    }
    const input = updateArticleSchema.safeParse(request.body as unknown);
    if (!input.success) {
      response.status(400).json({ error: 'Invalid article payload' });
      return;
    }
    administration.update(response.locals['actor'] as string, id.data, input.data).then(
      (article) => {
        response.status(200).json(toPublicArticle(article));
      },
      (error: unknown) => {
        next(error);
      },
    );
  });

  router.post('/:id/images', articleImageUpload, (request, response, next) => {
    const id = articleIdSchema.safeParse(request.params['id']);
    if (!id.success) {
      response.status(400).json({ error: 'Invalid article ID' });
      return;
    }
    if (!request.file) {
      response.status(400).json({ error: 'Image file is required' });
      return;
    }
    administration.addImage(response.locals['actor'] as string, id.data, request.file.buffer).then(
      (article) => response.status(201).json(toPublicArticle(article)),
      (error: unknown) => {
        next(error);
      },
    );
  });

  router.put('/:id/images/:imageId', articleImageUpload, (request, response, next) => {
    const id = articleIdSchema.safeParse(request.params['id']);
    const imageId = z.uuid().safeParse(request.params['imageId']);
    if (!id.success || !imageId.success) {
      response.status(400).json({ error: 'Invalid article or image ID' });
      return;
    }
    if (!request.file) {
      response.status(400).json({ error: 'Image file is required' });
      return;
    }
    administration.replaceImage(response.locals['actor'] as string, id.data, imageId.data, request.file.buffer).then(
      (article) => response.status(200).json(toPublicArticle(article)),
      (error: unknown) => {
        next(error);
      },
    );
  });

  router.delete('/:id/images/:imageId', (request, response, next) => {
    const id = articleIdSchema.safeParse(request.params['id']);
    const imageId = z.uuid().safeParse(request.params['imageId']);
    if (!id.success || !imageId.success) {
      response.status(400).json({ error: 'Invalid article or image ID' });
      return;
    }
    administration.removeImage(response.locals['actor'] as string, id.data, imageId.data).then(
      (article) => response.status(200).json(toPublicArticle(article)),
      (error: unknown) => {
        next(error);
      },
    );
  });

  router.delete('/:id', (request, response, next) => {
    const id = articleIdSchema.safeParse(request.params['id']);
    if (!id.success) {
      response.status(400).json({ error: 'Invalid article ID' });
      return;
    }
    administration.delete(response.locals['actor'] as string, id.data).then(
      () => {
        response.status(204).end();
      },
      (error: unknown) => {
        next(error);
      },
    );
  });

  router.use((error: unknown, _request: Request, response: Response, next: NextFunction) => {
    if (response.headersSent) {
      next(error);
      return;
    }
    if (error instanceof multer.MulterError) {
      response.status(error.code === 'LIMIT_FILE_SIZE' ? 413 : 400).json({
        error: error.code === 'LIMIT_FILE_SIZE' ? 'Image file is too large' : 'Invalid multipart payload',
      });
      return;
    }
    if (error instanceof InvalidArticleImageError) {
      response.status(415).json({ error: 'Unsupported or invalid image' });
      return;
    }
    if (error instanceof ArticleImageStorageUnavailableError) {
      response.status(503).json({ error: 'Image storage is temporarily unavailable' });
      return;
    }
    if (error instanceof ArticleInferenceError) {
      response.status(502).json({ error: 'Article inference failed' });
      return;
    }
    if (error instanceof ArticleImageLimitError) {
      response.status(409).json({ error: 'Article image limit reached' });
      return;
    }
    if (error instanceof ArticleImageNotFoundError) {
      response.status(404).json({ error: 'Article image not found' });
      return;
    }
    if (typeof error === 'object' && error !== null && 'status' in error) {
      const status: unknown = error.status;
      if (status === 400) {
        response.status(400).json({ error: 'Invalid article payload' });
        return;
      }
      if (status === 413) {
        response.status(413).json({ error: 'Request body too large' });
        return;
      }
    }
    if (error instanceof ArticleNotFoundError) {
      response.status(404).json({ error: 'Article not found' });
      return;
    }
    if (error instanceof ArticleTypeChangeError) {
      response.status(409).json({ error: 'Article type cannot be changed' });
      return;
    }
    if (error instanceof ArticleIdConflictError) {
      response.status(409).json({ error: 'Article ID conflict' });
      return;
    }
    if (error instanceof ArticleReservationConflictError) {
      response.status(409).json({ error: error.message });
      return;
    }
    response.status(500).json({ error: 'Internal server error' });
  });

  return router;
}
