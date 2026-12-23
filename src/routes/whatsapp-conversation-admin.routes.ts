import express, { Router } from 'express';
import {
  conversationCommandSchema, conversationIdSchema, conversationPageQuerySchema,
} from '../models/whatsapp-conversation-admin.model.js';
import type { AdminAuthService } from '../services/auth/admin-auth.service.js';
import {
  WhatsAppControlError, type PostgresWhatsAppConversationControlRepository,
} from '../services/whatsapp/postgres-whatsapp-conversation-control-repository.js';

export function createWhatsAppConversationAdminRouter(
  repository: Pick<PostgresWhatsAppConversationControlRepository,
    'listAdminConversations' | 'findAdminConversation' | 'listAdminMessages' | 'listAdminControlHistory' | 'changeMode'>,
  authentication: AdminAuthService,
): Router {
  const router = Router();
  router.use(async (request, response, next) => {
    const session = await authentication.authenticate(request.headers);
    if (session.status === 'unauthenticated') {
      response.status(401).json({ error: 'Unauthorized' });
      return;
    }
    if (session.status === 'forbidden') {
      response.status(403).json({ error: 'Forbidden' });
      return;
    }
    response.locals['actor'] = session.actor;
    next();
  });

  router.get('/', async (request, response) => {
    const query = conversationPageQuerySchema.safeParse(request.query);
    if (!query.success) {
      response.status(400).json({ error: 'Invalid conversation query' });
      return;
    }
    response.json(await repository.listAdminConversations(query.data));
  });

  router.use('/:conversationId', (request, response, next) => {
    if (!conversationIdSchema.safeParse(request.params['conversationId']).success) {
      response.status(404).json({ error: 'Conversation not found' });
      return;
    }
    next();
  });

  router.get('/:conversationId', async (request, response) => {
    const detail = await repository.findAdminConversation(request.params.conversationId);
    if (detail === null) {
      response.status(404).json({ error: 'Conversation not found' });
      return;
    }
    response.json(detail);
  });

  for (const [path, read] of [
    ['messages', repository.listAdminMessages],
    ['control-history', repository.listAdminControlHistory],
  ] as const) {
    router.get(`/:conversationId/${path}`, async (request, response) => {
      const query = conversationPageQuerySchema.safeParse(request.query);
      if (!query.success) {
        response.status(400).json({ error: 'Invalid conversation query' });
        return;
      }
      const result = await read.call(repository, request.params.conversationId, query.data);
      if (result === null) {
        response.status(404).json({ error: 'Conversation not found' });
        return;
      }
      response.json(result);
    });
  }
  for (const [path, mode, reason] of [
    ['take-control', 'HUMAN_ACTIVE', 'MANUAL_TAKEOVER'],
    ['resume-bot', 'BOT_ACTIVE', 'MANUAL_RESUME'],
  ] as const) {
    router.post(`/:conversationId/${path}`, express.json({ limit: '64kb', strict: true }), async (request, response) => {
      const command = conversationCommandSchema.safeParse(request.body as unknown);
      if (!command.success) {
        response.status(400).json({ error: 'Invalid conversation command' });
        return;
      }
      const actor: unknown = response.locals['actor'];
      if (typeof actor !== 'string') throw new Error('Missing WhatsApp administrator identity');
      const conversationId = request.params.conversationId;
      try {
        const { id, mode: recordedMode, revision } = await repository.changeMode(
          { ...command.data, conversationId, actor, mode, reason },
          () => Promise.resolve(true), // The admin session is verified above; the repository owns the scope.
        );
        const current = await repository.findAdminConversation(conversationId);
        if (current === null) throw new WhatsAppControlError(404, 'WhatsApp conversation not found');
        response.json({ result: { id, mode: recordedMode, revision }, current });
      } catch (error) {
        if (!(error instanceof WhatsAppControlError)) throw error;
        response.status(error.status).json({ error: error.message });
      }
    });
  }
  return router;
}
