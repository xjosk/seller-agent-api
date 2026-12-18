import type { BaseChatModel } from '@langchain/core/language_models/chat_models';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../../src/app.js';
import type {
  AdminAuthenticationResult,
  AdminAuthService,
} from '../../src/services/auth/admin-auth.service.js';
import type { ArticleAdministrationService } from '../../src/services/articles/article-administration.service.js';
import { ArticleInferenceService } from '../../src/services/articles/article-inference.service.js';

const path = '/api/admin/articles/infer';
const common = {
  brand: null,
  productLine: null,
  generation: null,
  model: null,
  variant: null,
  priceMxn: null,
  status: null,
};
const phone = {
  ...common,
  storageGb: null,
  ramGb: null,
  carrier: null,
  simType: null,
  batteryPercentage: null,
  screenSizeInches: null,
};
const input = { type: 'cell_phone', description: 'Un celular' };

function setup(auth: AdminAuthenticationResult = { status: 'authenticated', actor: 'admin@example.com' }) {
  const invoke = vi.fn().mockResolvedValue(phone);
  const withStructuredOutput = vi.fn().mockReturnValue({ invoke });
  const model = { withStructuredOutput } as unknown as BaseChatModel;
  const authenticate = vi.fn().mockResolvedValue(auth);
  const app = createApp({
    whatsApp: { verifyToken: 'test', appSecret: 'test' },
    articleAdmin: {
      administration: {} as unknown as ArticleAdministrationService,
      authentication: { authenticate } as unknown as AdminAuthService,
      inference: new ArticleInferenceService(model),
    },
  });
  return { app, invoke, withStructuredOutput };
}

describe('POST /api/admin/articles/infer', () => {
  it.each([
    {
      type: 'cell_phone',
      description: '  iPhone 15 liberado de 128 GB con batería al 92 %. $11,500 MXN.\n',
      fields: {
        ...phone, brand: 'Apple', productLine: 'iPhone', generation: '15', model: 'iPhone 15',
        storageGb: 128, carrier: 'unlocked', batteryPercentage: 92, priceMxn: '11500.00',
      },
    },
    {
      type: 'computer',
      description: 'Computadora con SSD de 512 GB',
      fields: {
        ...common, ramGb: null, storageGb: 512, storageType: 'ssd', processor: null,
        gpu: null, screenSizeInches: null, operatingSystem: null, modelYear: null,
        batteryCycles: null, batteryPercentage: null,
      },
    },
    {
      type: 'smart_glasses',
      description: 'Lentes inteligentes',
      fields: {
        ...common, connectivity: null, cameraResolution: null, batteryMah: null,
        batteryLifeHours: null, storageGb: null, hasAudio: null,
      },
    },
  ] as const)('returns the exact draft fields for $type', async ({ type, description, fields }) => {
    const { app, invoke, withStructuredOutput } = setup();
    invoke.mockResolvedValue(fields);
    const payload = { type, description };

    await request(app).post(path).send(payload).expect(200, { ...fields, ...payload });
    expect(withStructuredOutput).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        type: 'object',
        required: Object.keys(fields),
        additionalProperties: false,
      }),
      { method: 'jsonSchema', strict: true },
    );
    const schema: unknown = withStructuredOutput.mock.calls[0]?.[0];
    expect(JSON.stringify(schema)).not.toContain('"$ref"');
    if ('batteryPercentage' in fields) {
      expect(schema).toHaveProperty('properties.batteryPercentage', {
        anyOf: [{ type: 'integer', minimum: 0, maximum: 100 }, { type: 'null' }],
      });
    }
    expect(invoke).toHaveBeenCalledExactlyOnceWith([
      expect.anything(),
      { role: 'user', content: JSON.stringify(payload) },
    ]);
  });

  it.each([
    {},
    { type: 'cell_phone' },
    { description: 'Un celular' },
    { ...input, type: 'tablet' },
    { ...input, description: 123 },
    { ...input, description: '' },
    { ...input, description: ' \n\t ' },
    { ...input, brand: 'Apple' },
    [input],
  ].map((payload) => ({ payload })))('rejects invalid input without choosing a model schema: $payload', async ({ payload }) => {
    const { app, withStructuredOutput } = setup();
    await request(app).post(path).send(payload).expect(400);
    expect(withStructuredOutput).not.toHaveBeenCalled();
  });

  it('rejects malformed JSON before inference', async () => {
    const { app, withStructuredOutput } = setup();
    await request(app).post(path).type('json').send('{"type":').expect(400);
    expect(withStructuredOutput).not.toHaveBeenCalled();
  });

  it.each([
    { status: 'unauthenticated', code: 401 },
    { status: 'forbidden', code: 403 },
  ] as const)('rejects $status sessions before inference', async ({ status, code }) => {
    const { app, withStructuredOutput } = setup({ status });
    await request(app).post(path).send(input).expect(code);
    expect(withStructuredOutput).not.toHaveBeenCalled();
  });

  it.each([
    null,
    { ...phone, status: undefined },
    { ...phone, batteryPercentage: 101 },
    { ...phone, screenSizeInches: '6.1' },
    { ...phone, storageType: 'ssd' },
  ])('rejects provider output that does not match the selected schema: %j', async (result) => {
    const { app, invoke } = setup();
    invoke.mockResolvedValue(result);
    await request(app).post(path).send(input).expect(502, { error: 'Article inference failed' });
  });

  it('returns 502 when the provider rejects the request', async () => {
    const { app, invoke } = setup();
    invoke.mockRejectedValue(new Error('Upstream failure'));
    await request(app).post(path).send(input).expect(502, { error: 'Article inference failed' });
  });

  it('publishes the authenticated inference contract in OpenAPI', async () => {
    const { app } = setup();
    const response = await request(app).get('/openapi.json').expect(200);
    expect(response.body).toMatchObject({
      paths: {
        [path]: {
          post: {
            security: [{ bearerSession: [] }, { cookieSession: [] }],
            requestBody: {
              content: {
                'application/json': {
                  schema: { required: ['type', 'description'], additionalProperties: false },
                },
              },
            },
            responses: {
              200: { content: { 'application/json': {} } },
              400: { content: { 'application/json': {} } },
              401: { content: { 'application/json': {} } },
              403: { content: { 'application/json': {} } },
              502: { content: { 'application/json': {} } },
            },
          },
        },
      },
    });
  });
});
