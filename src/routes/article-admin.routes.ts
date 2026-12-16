import express, { Router } from 'express';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import {
  articleIdSchema,
  articleListQuerySchema,
  createArticleSchema,
  updateArticleSchema,
} from '../models/article.model.js';
import type { AdminAuthService } from '../services/admin-auth.service.js';
import {
  ArticleNotFoundError,
  ArticleTypeChangeError,
  type ArticleAdministrationService,
} from '../services/article-administration.service.js';
import { ArticleIdConflictError } from '../services/article-repository.js';

export function createArticleAdminRouter(
  administration: ArticleAdministrationService,
  authentication: AdminAuthService,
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
        response.status(200).json(articles);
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
        response.status(201).json(article);
      },
      (error: unknown) => {
        next(error);
      },
    );
  });

  router.get('/:id', (request, response, next) => {
    const id = articleIdSchema.safeParse(request.params.id);
    if (!id.success) {
      response.status(400).json({ error: 'Invalid article ID' });
      return;
    }
    administration.findById(id.data).then(
      (article) => {
        response.status(200).json(article);
      },
      (error: unknown) => {
        next(error);
      },
    );
  });

  router.patch('/:id', (request, response, next) => {
    const id = articleIdSchema.safeParse(request.params.id);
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
        response.status(200).json(article);
      },
      (error: unknown) => {
        next(error);
      },
    );
  });

  router.delete('/:id', (request, response, next) => {
    const id = articleIdSchema.safeParse(request.params.id);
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
    response.status(500).json({ error: 'Internal server error' });
  });

  return router;
}
