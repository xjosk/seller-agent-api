import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import type { Auth } from '../src/auth.js';
import type { AdminAuthService } from '../src/services/auth/admin-auth.service.js';
import type { ArticleAdministrationService } from '../src/services/articles/article-administration.service.js';
import type { CatalogFeatureOptions } from '../src/services/articles/catalog/catalog-feature.js';
import type { ConversationService } from '../src/services/conversation/conversation.service.js';
import { AgentMessageAdministrationService } from '../src/services/agent-messages/agent-message-administration.service.js';
import { postWhatsAppMessage } from './helpers/webhook-test.helper.js';

function authHandler(handle: (request: Request) => Promise<Response>) {
  const handler = vi.fn(handle);
  return { auth: { handler } as unknown as Auth, handler };
}

const whatsApp = { verifyToken: 'verify-token', appSecret: 'app-secret' };

it('reads configured greetings directly from the administration service for a WhatsApp webhook', async () => {
  const list = vi.fn().mockResolvedValue([{
    id: '00000000-0000-4000-8000-000000000001',
    text: 'Gracias por escribirnos',
    showWhen: 'greeting',
    position: 0,
    createdAt: '2026-12-20T12:00:00Z',
    updatedAt: '2026-12-20T12:00:00Z',
  }]);
  const administration = new AgentMessageAdministrationService({
    list, findById: vi.fn(), create: vi.fn(), createBatch: vi.fn(),
    update: vi.fn(), updateBatch: vi.fn(), delete: vi.fn(),
  });
  const authenticate = vi.fn();
  const sendTextReply = vi.fn();
  const app = createApp({
    whatsApp,
    agentMessageAdmin: { administration, authentication: { authenticate } as unknown as AdminAuthService },
    whatsAppConversation: {
      conversation: {
        generateFallbackReplyWithMedia: vi.fn().mockResolvedValue({ text: 'Sí, tenemos iPhone 15.' }),
        openWelcomeCatalog: vi.fn(),
        tryKnowledgeReply: vi.fn().mockResolvedValue(null),
        hasActiveThread: vi.fn().mockResolvedValue(false),
        ensureThread: vi.fn(),
        deleteThread: vi.fn(),
      },
      messages: { sendTextReply, sendImageReply: vi.fn() },
      images: { download: vi.fn() },
      agentMessages: administration,
    },
  });

  await postWhatsAppMessage(app, whatsApp.appSecret, {
    from: '16505551234', id: 'wamid.greeting', timestamp: String(Math.floor(Date.now() / 1000)),
    type: 'text', text: { body: '¿Tienen iPhone 15?' },
  }).expect(200);

  expect(list).toHaveBeenCalledTimes(1);
  expect(authenticate).not.toHaveBeenCalled();
  expect(sendTextReply).toHaveBeenCalledTimes(2);
  expect(sendTextReply).toHaveBeenNthCalledWith(1, expect.anything(), 'Gracias por escribirnos');
  expect(sendTextReply).toHaveBeenNthCalledWith(2, expect.anything(), expect.stringContaining('Puedes usar estas sugerencias'));
});

describe('WhatsApp catalog behavior', () => {
  it.each<{ catalog?: CatalogFeatureOptions; body: string; context?: object }>([
    { body: 'Hola' },
    { body: '¡VÉR, CATÁLOGO!', context: { openCatalog: 'request' } },
    { catalog: { catalogFormat: 'photo' }, body: 'Ver catálogo', context: { openCatalog: 'request', catalogFormat: 'photo' } },
    { body: 'Ver catálogo de iPhone' },
  ])('passes the configured opening for "$body" on an active thread', async ({ catalog, body, context }) => {
    const generateFallbackReplyWithMedia = vi.fn().mockResolvedValue({ text: 'Respuesta' });
    const app = createApp({
      whatsApp,
      ...(catalog ? { catalog } : {}),
      whatsAppConversation: {
        conversation: {
          generateFallbackReplyWithMedia,
          openWelcomeCatalog: vi.fn(),
          tryKnowledgeReply: vi.fn().mockResolvedValue(null),
          hasActiveThread: vi.fn().mockResolvedValue(true),
          ensureThread: vi.fn(),
          deleteThread: vi.fn(),
        },
        messages: { sendTextReply: vi.fn(), sendImageReply: vi.fn() },
        images: { download: vi.fn() },
      },
    });
    await postWhatsAppMessage(app, whatsApp.appSecret, {
      from: '16505551234', id: 'wamid.catalog', timestamp: String(Math.floor(Date.now() / 1000)),
      type: 'text', text: { body },
    }).expect(200);
    expect(generateFallbackReplyWithMedia).toHaveBeenCalledWith(
      'whatsapp:16505551234', body, ...(context ? [context] : []),
    );
  });

  it('sends the empty catalog notice between the greeting and suggestions', async () => {
    const generateFallbackReplyWithMedia = vi.fn();
    const openWelcomeCatalog = vi.fn<ConversationService['openWelcomeCatalog']>(
      (_threadId, _options, deliver) => deliver({ text: 'Hoy no hay artículos disponibles.' }),
    );
    const sendTextReply = vi.fn();
    const app = createApp({
      whatsApp,
      catalog: { showOnFirstGreet: true },
      whatsAppConversation: {
        conversation: {
          generateFallbackReplyWithMedia, openWelcomeCatalog,
          tryKnowledgeReply: vi.fn(), hasActiveThread: vi.fn().mockResolvedValue(false),
          ensureThread: vi.fn(), deleteThread: vi.fn(),
        },
        messages: { sendTextReply, sendImageReply: vi.fn() },
        images: { download: vi.fn() },
      },
    });

    await postWhatsAppMessage(app, whatsApp.appSecret, {
      from: '16505551234', id: 'wamid.catalog', timestamp: String(Math.floor(Date.now() / 1000)),
      type: 'text', text: { body: '¿Tienen iPhone 15?' },
    }).expect(200);

    expect(openWelcomeCatalog).toHaveBeenCalledExactlyOnceWith(
      'whatsapp:16505551234', { catalogFormat: 'text', catalogListFollowUp: '' }, expect.any(Function),
    );
    expect(generateFallbackReplyWithMedia).not.toHaveBeenCalled();
    expect(sendTextReply).toHaveBeenCalledTimes(3);
    expect(sendTextReply).toHaveBeenNthCalledWith(2, expect.anything(), 'Hoy no hay artículos disponibles.');
    expect(sendTextReply).toHaveBeenNthCalledWith(3, expect.anything(), expect.stringContaining('Puedes usar estas sugerencias'));
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('Swagger documentation', () => {
  it('serves the UI, its assets and the matching OpenAPI document', async () => {
    const app = createApp({ whatsApp });

    await request(app).get('/api-docs').expect(301).expect('Location', '/api-docs/');
    await request(app).get('/api-docs/').expect(200).expect('Content-Type', /html/)
      .expect(/swagger-ui-bundle\.js/);
    await request(app).get('/api-docs/swagger-ui-bundle.js').expect(200);
    await request(app).get('/api-docs/swagger-ui-init.js').expect(200).expect(/"url": "\/openapi\.json"/);
    const spec = await request(app).get('/openapi.json').expect(200).expect('Content-Type', /json/);
    const document = spec.body as { paths: Record<string, unknown> };

    expect(document).toMatchObject({
      openapi: '3.1.0',
      paths: {
        '/health': { get: { responses: { 200: { description: 'Servidor disponible.' } } } },
        '/webhooks/whatsapp': { post: { security: [{ whatsAppSignature: [] }] } },
      },
    });
    expect(document.paths).not.toHaveProperty('/api/admin/articles');
    expect(document.paths).not.toHaveProperty('/api/auth/sign-in/email');
    expect(spec.text).not.toContain(whatsApp.appSecret);
    expect(spec.text).not.toContain(whatsApp.verifyToken);
  });
});

describe('CORS', () => {
  it('handles an allowed preflight before Better Auth with credentials, methods and headers', async () => {
    const { auth, handler } = authHandler(() => Promise.resolve(Response.json({ ok: true })));
    const app = createApp({
      whatsApp,
      auth,
      cors: { allowedOrigins: ['https://admin.example.com'] },
    });

    const response = await request(app)
      .options('/api/auth/sign-in/email')
      .set('Origin', 'https://admin.example.com')
      .set('Access-Control-Request-Method', 'POST')
      .set('Access-Control-Request-Headers', 'Content-Type, Accept')
      .expect(204);

    expect(response.headers['access-control-allow-origin']).toBe('https://admin.example.com');
    expect(response.headers['access-control-allow-credentials']).toBe('true');
    expect(response.headers['access-control-allow-methods']).toBe('GET,POST,PUT,PATCH,DELETE,OPTIONS');
    expect(response.headers['access-control-allow-headers']).toBe('Content-Type,Accept');
    expect(handler).not.toHaveBeenCalled();
  });

  it('allows credentials for an allowed origin without exposing set-auth-token', async () => {
    const { auth } = authHandler(() => Promise.resolve(new Response(null, {
      status: 200,
      headers: { 'set-auth-token': 'secret-session-token' },
    })));
    const app = createApp({
      whatsApp,
      auth,
      cors: { allowedOrigins: ['https://admin.example.com'] },
    });

    const response = await request(app)
      .get('/api/auth/ok')
      .set('Origin', 'https://admin.example.com')
      .expect(200);

    expect(response.headers['access-control-allow-origin']).toBe('https://admin.example.com');
    expect(response.headers['access-control-allow-origin']).not.toBe('*');
    expect(response.headers['access-control-allow-credentials']).toBe('true');
    expect(response.headers['access-control-expose-headers']).toBeUndefined();
    expect(response.headers['set-auth-token']).toBe('secret-session-token');
  });

  it('does not allow a rejected origin', async () => {
    const app = createApp({
      whatsApp,
      cors: { allowedOrigins: ['https://admin.example.com'] },
    });

    const response = await request(app)
      .get('/health')
      .set('Origin', 'https://rejected.example.com')
      .expect(200, { status: 'ok' });

    expect(response.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('does not treat a wildcard configuration as an allowed origin', async () => {
    const app = createApp({ whatsApp, cors: { allowedOrigins: ['*'] } });

    const response = await request(app)
      .get('/health')
      .set('Origin', '*')
      .expect(200);

    expect(response.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('parses CORS_ALLOWED_ORIGINS as a comma-separated allowlist', async () => {
    vi.stubEnv(
      'CORS_ALLOWED_ORIGINS',
      'https://one.example.com, https://two.example.com',
    );
    const app = createApp({ whatsApp });

    await request(app)
      .get('/health')
      .set('Origin', 'https://two.example.com')
      .expect('access-control-allow-origin', 'https://two.example.com')
      .expect(200);
  });
});

describe('article administration composition', () => {
  it('keeps the existing application behavior when articleAdmin is omitted', async () => {
    const app = createApp({ whatsApp });
    await request(app).get('/health').expect(200, { status: 'ok' });
    await request(app).get('/api/admin/articles').expect(404, { error: 'Not found' });
  });

  it('mounts the optional article administration router', async () => {
    const page = { articles: [], total: 0, page: 1, pageSize: 20 };
    const administration = { list: vi.fn().mockResolvedValue(page) };
    const authentication = {
      authenticate: vi.fn().mockResolvedValue({ status: 'authenticated', actor: 'admin@example.com' }),
    };
    const app = createApp({
      whatsApp,
      articleAdmin: {
        administration: administration as unknown as ArticleAdministrationService,
        authentication: authentication as unknown as AdminAuthService,
      },
    });

    await request(app).get('/api/admin/articles').expect(200, page);
    expect(administration.list).toHaveBeenCalledWith({ page: 1, pageSize: 20 });

    const spec = await request(app).get('/openapi.json').expect(200);
    expect(spec.body).toMatchObject({
      paths: {
        '/api/admin/articles/{id}/images': {
          post: {
            security: [{ bearerSession: [] }, { cookieSession: [] }],
            requestBody: {
              content: {
                'multipart/form-data': {
                  schema: { required: ['image'], properties: { image: { type: 'string', format: 'binary' } } },
                },
              },
            },
          },
        },
      },
    });
    expect(spec.text).not.toContain('"key"');
  });
});

describe('Better Auth HTTP handler', () => {
  it('mounts the catch-all handler under /api/auth', async () => {
    const { auth, handler } = authHandler((request) => Promise.resolve(Response.json({
      path: new URL(request.url).pathname,
    })));
    const app = createApp({ whatsApp, auth });

    await request(app).get('/api/auth/ok').expect(200, { path: '/api/auth/ok' });
    await request(app).get('/api/auth/not-a-real-route').expect(200, {
      path: '/api/auth/not-a-real-route',
    });
    expect(handler).toHaveBeenCalledTimes(2);
  });

  it('passes an unconsumed JSON request body to Better Auth', async () => {
    const { auth } = authHandler(async (request) => Response.json(await request.json()));
    const app = createApp({ whatsApp, auth });

    await request(app)
      .post('/api/auth/sign-in/email')
      .send({ email: 'admin@example.com', password: 'secret-password' })
      .expect(200, { email: 'admin@example.com', password: 'secret-password' });
  });

  it('leaves unrelated routes public and preserves the application 404', async () => {
    const { auth, handler } = authHandler(() => Promise.resolve(new Response(null, { status: 404 })));
    const app = createApp({ whatsApp, auth });

    await request(app).get('/health').expect(200, { status: 'ok' });
    await request(app).get('/not-found').expect(404, { error: 'Not found' });
    expect(handler).not.toHaveBeenCalled();
  });
});
