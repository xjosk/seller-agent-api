import express, { Router } from 'express';
import type { NextFunction, Request, Response } from 'express';
import {
  agentMessageIdSchema,
  agentMessageShowWhenCatalog,
  createAgentMessageBatchSchema,
  createAgentMessageSchema,
  updateAgentMessageBatchSchema,
  updateAgentMessageSchema,
} from '../models/agent-message.model.js';
import {
  AgentMessageNotFoundError,
  type AgentMessageAdministrationService,
} from '../services/agent-messages/agent-message-administration.service.js';
import type { AdminAuthService } from '../services/auth/admin-auth.service.js';

function invalidPayload(response: Response): void {
  response.status(400).json({ error: 'Invalid agent message payload or ID' });
}

export function createAgentMessageAdminRouter(
  administration: AgentMessageAdministrationService,
  authentication: AdminAuthService,
): Router {
  const router = Router();

  router.use(async (request, response, next) => {
    const result = await authentication.authenticate(request.headers);
    if (result.status === 'unauthenticated') {
      response.status(401).json({ error: 'Unauthorized' });
      return;
    }
    if (result.status === 'forbidden') {
      response.status(403).json({ error: 'Forbidden' });
      return;
    }
    next();
  });
  router.use(express.json({ limit: '64kb', strict: true }));

  router.get('/', async (_request, response) => {
    response.status(200).json({
      messages: await administration.list(),
      showWhen: agentMessageShowWhenCatalog,
    });
  });

  router.get('/:id', async (request, response) => {
    const id = agentMessageIdSchema.safeParse(request.params.id);
    if (!id.success) {
      invalidPayload(response);
      return;
    }
    response.status(200).json(await administration.findById(id.data));
  });

  router.post('/', async (request, response) => {
    const payload: unknown = request.body;
    if (Array.isArray(payload)) {
      const input = createAgentMessageBatchSchema.safeParse(payload);
      if (!input.success) {
        invalidPayload(response);
        return;
      }
      response.status(201).json(await administration.createBatch(input.data));
      return;
    }
    const input = createAgentMessageSchema.safeParse(payload);
    if (!input.success) {
      invalidPayload(response);
      return;
    }
    response.status(201).json(await administration.create(input.data));
  });

  router.patch('/', async (request, response) => {
    const input = updateAgentMessageBatchSchema.safeParse(request.body as unknown);
    if (!input.success) {
      invalidPayload(response);
      return;
    }
    response.status(200).json(await administration.updateBatch(input.data));
  });

  router.patch('/:id', async (request, response) => {
    const id = agentMessageIdSchema.safeParse(request.params.id);
    const input = updateAgentMessageSchema.safeParse(request.body as unknown);
    if (!id.success || !input.success) {
      invalidPayload(response);
      return;
    }
    response.status(200).json(await administration.update(id.data, input.data));
  });

  router.delete('/:id', async (request, response) => {
    const id = agentMessageIdSchema.safeParse(request.params.id);
    if (!id.success) {
      invalidPayload(response);
      return;
    }
    await administration.delete(id.data);
    response.status(204).end();
  });

  router.use((error: unknown, _request: Request, response: Response, next: NextFunction) => {
    if (error instanceof AgentMessageNotFoundError && !response.headersSent) {
      response.status(404).json({ error: error.message });
      return;
    }
    next(error);
  });

  return router;
}
