import express, { Router } from 'express';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { createFaqSchema, updateFaqSchema } from '../models/faq.model.js';
import type { AdminAuthService } from '../services/auth/admin-auth.service.js';
import {
  FaqConflictError,
  FaqNotFoundError,
  type FaqAdministrationService,
} from '../services/faq/faq-administration.service.js';
import { FaqIndexPreparationError } from '../services/faq/faq-repository.js';
import { InvalidFaqSlugError } from '../services/faq/faq-slug.js';

function errorStatus(error: unknown): number {
  if (error instanceof InvalidFaqSlugError) {
    return 400;
  }
  if (error instanceof FaqConflictError) {
    return 409;
  }
  if (error instanceof FaqNotFoundError) {
    return 404;
  }
  if (error instanceof FaqIndexPreparationError) {
    return 503;
  }
  if (typeof error === 'object' && error !== null && 'status' in error) {
    const status: unknown = error.status;
    if (status === 400 || status === 413) {
      return status;
    }
  }
  return 500;
}

export function createFaqAdminRouter(
  administration: FaqAdministrationService,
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

  router.get('/', (_request, response, next) => {
    administration.list().then(
      (faqs) => {
        response.status(200).json({ faqs });
      },
      (error: unknown) => {
        next(error);
      },
    );
  });

  router.post('/', (request, response, next) => {
    const input = createFaqSchema.safeParse(request.body as unknown);
    if (!input.success) {
      response.status(400).json({ error: 'Invalid FAQ payload' });
      return;
    }
    administration.create(response.locals['actor'] as string, input.data).then(
      (faq) => {
        response.status(201).json(faq);
      },
      (error: unknown) => {
        next(error);
      },
    );
  });

  router.get('/:id', (request, response, next) => {
    administration.findById(request.params.id).then(
      (faq) => {
        response.status(200).json(faq);
      },
      (error: unknown) => {
        next(error);
      },
    );
  });

  router.patch('/:id', (request, response, next) => {
    const input = updateFaqSchema.safeParse(request.body as unknown);
    if (!input.success) {
      response.status(400).json({ error: 'Invalid FAQ payload' });
      return;
    }
    administration.update(response.locals['actor'] as string, request.params.id, input.data).then(
      (faq) => {
        response.status(200).json(faq);
      },
      (error: unknown) => {
        next(error);
      },
    );
  });

  router.delete('/:id', (request, response, next) => {
    administration.delete(response.locals['actor'] as string, request.params.id).then(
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
    const status = errorStatus(error);
    const message = status === 400
      ? 'Invalid FAQ payload'
      : status === 401
        ? 'Unauthorized'
        : status === 404
          ? 'FAQ not found'
          : status === 409
            ? 'FAQ already exists'
            : status === 413
              ? 'Request body too large'
              : status === 503
                ? 'FAQ index unavailable'
                : 'Internal server error';
    response.status(status).json({ error: message });
  });

  return router;
}
