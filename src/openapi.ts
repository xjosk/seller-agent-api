import { z } from 'zod';
import {
  agentMessageIdSchema,
  agentMessageListSchema,
  agentMessageSchema,
  createAgentMessageBatchSchema,
  createAgentMessageSchema,
  updateAgentMessageBatchSchema,
  updateAgentMessageSchema,
} from './models/agent-message.model.js';
import { articleInferenceInputSchema, articleInferenceSchema } from './models/article-inference.model.js';
import { articleImageFilenameSchema } from './routes/article-image-read.routes.js';
import {
  articleIdSchema,
  articleListQuerySchema,
  articleStatusSchema,
  cellPhoneArticleSchema,
  computerArticleSchema,
  createArticleSchema,
  smartGlassesArticleSchema,
  updateArticleSchema,
} from './models/article.model.js';
import type { ArticleType, CreateArticleInput } from './models/article.model.js';
import { publicArticleImagesSchema } from './models/article-image.model.js';
import { customerIdSchema, customerNameSchema, customerPageSchema, customerSchema } from './models/customer-admin.model.js';
import { createFaqSchema, faqCollectionSchema, faqSchema, updateFaqSchema } from './models/faq.model.js';
import {
  paymentConfirmationSchema, paymentErrorSchema, paymentResolutionSchema, reservationApprovalSchema, reservationCancellationSchema,
  paymentRejectionSchema, reservationConfirmationSchema, reservationFolioSchema, reservationPageSchema, reservationSchema,
  reservationStatusSchema,
} from './models/reservation-admin.model.js';
import { whatsAppWebhookSchema } from './models/whatsapp-webhook.model.js';
import {
  conversationCommandResultSchema, conversationCommandSchema, conversationDetailSchema, conversationHistorySchema,
  conversationIdSchema, conversationMessageSchema, conversationPageSchema, conversationSummarySchema,
} from './models/whatsapp-conversation-admin.model.js';
import { MAX_IMAGE_FILE_BYTES } from './services/articles/images/article-image-processor.js';

function schema(model: z.ZodType, io: 'input' | 'output' = 'output') {
  const definition = z.toJSONSchema(model, { io });
  delete definition.$schema;
  return definition;
}

type JsonExample = { summary: string; value: object };

function json(definition: object, examples?: Record<string, JsonExample>) {
  return { content: { 'application/json': { schema: definition, ...(examples && { examples }) } } };
}

function body(definition: object, description: string, examples?: Record<string, JsonExample>) {
  return { required: true, description, ...json(definition, examples) };
}

function response(description: string, definition?: object) {
  return { description, ...(definition && json(definition)) };
}

function error(description: string) {
  return response(description, {
    type: 'object',
    required: ['error'],
    properties: { error: { type: 'string' } },
  });
}

const adminSecurity = [{ bearerSession: [] }, { cookieSession: [] }];
const serverError = error('Error interno del servidor.');
const missingResource = error('El recurso no existe.');
const payloadTooLarge = error('El cuerpo excede el límite permitido.');
const adminErrors = {
  401: error('Sesión ausente, inválida, expirada o revocada.'),
  403: error('La sesión no tiene el rol admin.'),
  500: serverError,
};

const agentMessages = { tags: ['Mensajes del agente'], security: adminSecurity };
const agentMessageId = { name: 'id', in: 'path', required: true, schema: schema(agentMessageIdSchema) };
const agentMessage = schema(agentMessageSchema);
const agentMessageArray = schema(z.array(agentMessageSchema).min(1));
const agentMessageWriteErrors = {
  ...adminErrors,
  400: error('JSON, ID o datos del mensaje inválidos.'),
  413: payloadTooLarge,
};
const agentMessagePaths = {
  '/api/admin/agent-messages': {
    get: {
      ...agentMessages,
      summary: 'Listar mensajes del agente',
      responses: {
        200: response(
          'Mensajes ordenados por posición ascendente y, en caso de empate, por ID. El catálogo showWhen se incluye aunque no haya mensajes.',
          schema(agentMessageListSchema),
        ),
        ...adminErrors,
      },
    },
    post: {
      ...agentMessages,
      summary: 'Crear uno o varios mensajes del agente',
      requestBody: body({
        oneOf: [schema(createAgentMessageSchema, 'input'), schema(createAgentMessageBatchSchema, 'input')],
      }, 'Envía un objeto o un arreglo no vacío. Cada texto debe contener un carácter distinto de espacio en blanco. El lote se guarda de forma atómica.'),
      responses: {
        201: response('Mensaje o arreglo de mensajes creados en el orden de la solicitud.', {
          oneOf: [agentMessage, agentMessageArray],
        }),
        ...agentMessageWriteErrors,
      },
    },
    patch: {
      ...agentMessages,
      summary: 'Actualizar un lote de mensajes del agente',
      requestBody: body({
        ...schema(updateAgentMessageBatchSchema, 'input'),
        items: { ...schema(updateAgentMessageBatchSchema.element, 'input'), minProperties: 2 },
      }, 'Cada elemento requiere un ID no repetido y al menos un campo editable. Cualquier fallo revierte el lote completo.'),
      responses: {
        200: response('Mensajes actualizados en el orden de la solicitud.', agentMessageArray),
        ...agentMessageWriteErrors,
        404: error('Al menos un ID del lote no existe.'),
      },
    },
  },
  '/api/admin/agent-messages/{id}': {
    get: {
      ...agentMessages, summary: 'Consultar un mensaje del agente', parameters: [agentMessageId],
      responses: {
        200: response('Mensaje del agente.', agentMessage),
        ...adminErrors,
        400: error('ID inválido.'),
        404: missingResource,
      },
    },
    patch: {
      ...agentMessages, summary: 'Actualizar un mensaje del agente', parameters: [agentMessageId],
      requestBody: body(
        { ...schema(updateAgentMessageSchema, 'input'), minProperties: 1 },
        'Incluye al menos un campo editable. Cambiar la posición no desplaza otros mensajes.',
      ),
      responses: {
        200: response('Mensaje actualizado.', agentMessage),
        ...agentMessageWriteErrors,
        404: missingResource,
      },
    },
    delete: {
      ...agentMessages, summary: 'Eliminar un mensaje del agente', parameters: [agentMessageId],
      responses: {
        204: response('Mensaje eliminado.'),
        ...adminErrors,
        400: error('ID inválido.'),
        404: missingResource,
      },
    },
  },
};

const publicArticle = schema(z.discriminatedUnion('type', [
  cellPhoneArticleSchema.extend({ images: publicArticleImagesSchema }),
  computerArticleSchema.extend({ images: publicArticleImagesSchema }),
  smartGlassesArticleSchema.extend({ images: publicArticleImagesSchema }),
]));
const articleRef = { $ref: '#/components/schemas/Article' };
const articleResponse = response('Artículo con sus imágenes.', articleRef);
const articleId = { name: 'id', in: 'path', required: true, schema: schema(articleIdSchema) };
const imageId = { name: 'imageId', in: 'path', required: true, schema: schema(z.uuid()) };
const articleImageRead = {
  tags: ['Artículos'],
  security: [{ cookieSession: [] }],
  parameters: [
    { ...articleId, name: 'articleId' },
    { name: 'fileName', in: 'path', required: true, schema: schema(articleImageFilenameSchema) },
  ],
};
const articleImageReadErrors = {
  ...adminErrors,
  400: error('Ruta de imagen inválida.'),
  404: missingResource,
  503: error('Almacenamiento de imágenes no disponible.'),
};
const articleImageReadPaths = {
  '/media/files/articles/{articleId}/{fileName}': {
    get: {
      ...articleImageRead,
      summary: 'Descargar una imagen privada de un artículo',
      responses: {
        ...articleImageReadErrors,
        200: {
          description: 'Imagen WebP sin caché pública.',
          content: { 'image/webp': { schema: { type: 'string', format: 'binary' } } },
        },
      },
    },
    head: {
      ...articleImageRead,
      summary: 'Consultar las cabeceras de una imagen privada',
      responses: {
        ...Object.fromEntries(Object.entries(articleImageReadErrors).map(([status, value]) =>
          [status, response(value.description)])),
        200: response('Cabeceras de la imagen WebP.'),
      },
    },
  },
};
const faqId = { name: 'id', in: 'path', required: true, schema: { type: 'string' } };
const articleFilters = articleListQuerySchema.shape;
const articleQuery = [
  { name: 'page', schema: { type: 'integer', minimum: 1, default: 1 } },
  { name: 'pageSize', schema: { type: 'integer', minimum: 1, maximum: 100, default: 20 } },
  { name: 'type', schema: schema(articleFilters.type.unwrap()) },
  { name: 'status', schema: schema(articleFilters.status.unwrap()) },
  { name: 'brand', schema: schema(articleFilters.brand.unwrap()) },
  { name: 'model', schema: schema(articleFilters.model.unwrap()) },
].map((parameter) => ({ in: 'query', ...parameter }));

const imageBody = {
  required: true,
  description: `Un archivo JPEG, PNG o WebP de hasta ${String(MAX_IMAGE_FILE_BYTES / 1024 ** 2)} MiB.`,
  content: {
    'multipart/form-data': {
      schema: {
        type: 'object',
        required: ['image'],
        properties: { image: { type: 'string', format: 'binary' } },
      },
    },
  },
};
const imageErrors = {
  ...adminErrors,
  400: error('Identificador o archivo multipart inválido.'),
  404: missingResource,
  413: payloadTooLarge,
  415: error('Imagen inválida o formato no admitido.'),
  503: error('Almacenamiento de imágenes temporalmente no disponible.'),
};

const articles = { tags: ['Artículos'], security: adminSecurity };
const articleErrors = {
  ...adminErrors,
  400: error('ID, filtros o datos del artículo inválidos.'),
};
const articleConflict = error('ID de artículo ambiguo o intento de cambiar su tipo.');
const articleInferencePaths = {
  '/api/admin/articles/infer': {
    post: {
      ...articles,
      summary: 'Inferir datos de un artículo',
      description: 'Genera un borrador a partir de texto libre sin crear ni modificar artículos.',
      requestBody: body(
        schema(articleInferenceInputSchema, 'input'),
        'Incluye únicamente type y description. La descripción debe contener al menos un carácter que no sea un espacio en blanco.',
      ),
      responses: {
        200: response(
          'Borrador del tipo solicitado. Conserva type y description; los campos desconocidos o ambiguos son null.',
          schema(articleInferenceSchema),
        ),
        ...adminErrors,
        400: error('JSON inválido, campos faltantes o adicionales, tipo no admitido o descripción vacía.'),
        413: payloadTooLarge,
        502: error('El proveedor de inferencia falló o devolvió datos que no cumplen el esquema.'),
      },
    },
  },
};
const createArticleExamples = {
  cell_phone: {
    summary: 'Celular',
    value: {
      type: 'cell_phone',
      brand: 'Apple',
      model: 'iPhone 17 Pro',
      priceMxn: '25999.00',
      storageGb: 256,
      carrier: 'unlocked',
      batteryPercentage: 98,
    },
  },
  computer: {
    summary: 'Computadora',
    value: {
      type: 'computer',
      brand: 'Apple',
      model: 'MacBook Air 13 M4',
      priceMxn: '28999.00',
      ramGb: 16,
      storageGb: 512,
      storageType: 'ssd',
      processor: 'Apple M4',
    },
  },
  smart_glasses: {
    summary: 'Lentes inteligentes',
    value: {
      type: 'smart_glasses',
      brand: 'Ray-Ban',
      model: 'Ray-Ban Meta Wayfarer',
      priceMxn: '8999.00',
      connectivity: 'both',
      cameraResolution: '12MP',
      hasAudio: true,
    },
  },
} satisfies {
  [Type in ArticleType]: { summary: string; value: Extract<CreateArticleInput, { type: Type }> };
};

const articlePaths = {
  '/api/admin/articles': {
    get: {
      ...articles, summary: 'Listar artículos', parameters: articleQuery,
      responses: {
        200: response('Página de artículos.', {
          type: 'object',
          required: ['articles', 'total', 'page', 'pageSize'],
          properties: {
            articles: { type: 'array', items: articleRef },
            total: { type: 'integer', minimum: 0 },
            page: { type: 'integer', minimum: 1 },
            pageSize: { type: 'integer', minimum: 1, maximum: 100 },
          },
        }),
        ...articleErrors,
      },
    },
    post: {
      ...articles, summary: 'Crear un artículo',
      requestBody: body(
        schema(createArticleSchema, 'input'),
        'El campo type determina los atributos admitidos. En celulares, carrier: "unlocked" significa liberado, null indica que se desconocen el operador y el bloqueo, y los demás valores identifican al operador. En lentes, cameraResolution omitido o null significa sin cámara, "unknown" significa cámara de resolución desconocida y un valor como "12MP" indica la resolución conocida.',
        createArticleExamples,
      ),
      responses: { 201: articleResponse, ...articleErrors, 413: payloadTooLarge },
    },
  },
  '/api/admin/articles/statuses': {
    get: {
      ...articles, summary: 'Listar los estados de los artículos',
      responses: {
        200: response('Opciones del selector, incluso si el inventario está vacío.', schema(z.object({
          statuses: z.array(z.object({
            value: articleStatusSchema,
            label: z.string(),
          })),
        }))),
        ...adminErrors,
      },
    },
  },
  '/api/admin/articles/{id}': {
    parameters: [articleId],
    get: {
      ...articles, summary: 'Consultar un artículo',
      responses: { 200: articleResponse, ...articleErrors, 404: missingResource, 409: articleConflict },
    },
    patch: {
      ...articles, summary: 'Actualizar un artículo',
      requestBody: body(
        { ...schema(updateArticleSchema, 'input'), minProperties: 2 },
        'Incluye el type actual y al menos un campo mutable. En lentes, omitir cameraResolution conserva su valor; enviar null indica que el artículo no tiene cámara.',
      ),
      responses: {
        200: articleResponse, ...articleErrors, 404: missingResource, 409: articleConflict, 413: payloadTooLarge,
      },
    },
    delete: {
      ...articles, summary: 'Eliminar un artículo',
      responses: {
        204: response('Artículo eliminado.'), ...articleErrors, 404: missingResource,
        409: error('Conflicto de ID de artículo.'),
      },
    },
  },
  '/api/admin/articles/{id}/images': {
    parameters: [articleId],
    post: {
      ...articles, summary: 'Agregar una imagen', requestBody: imageBody,
      responses: {
        201: articleResponse, ...imageErrors, 409: error('Conflicto de ID de artículo o límite de imágenes alcanzado.'),
      },
    },
  },
  '/api/admin/articles/{id}/images/{imageId}': {
    parameters: [articleId, imageId],
    put: {
      ...articles, summary: 'Reemplazar una imagen', requestBody: imageBody,
      responses: { 200: articleResponse, ...imageErrors, 409: articleConflict },
    },
    delete: {
      ...articles, summary: 'Eliminar una imagen',
      responses: { 200: articleResponse, ...articleErrors, 404: missingResource, 409: articleConflict },
    },
  },
};

const faqs = { tags: ['FAQs'], security: adminSecurity };
const faqResponse = response('FAQ persistida.', schema(faqSchema));
const faqWriteErrors = {
  ...adminErrors,
  400: error('Datos de FAQ inválidos.'),
  409: error('Ya existe una FAQ con ese identificador.'),
  413: payloadTooLarge,
  503: error('Índice de FAQs temporalmente no disponible.'),
};
const faqPaths = {
  '/api/admin/faqs': {
    get: {
      ...faqs, summary: 'Listar FAQs',
      responses: { 200: response('Colección de FAQs.', schema(faqCollectionSchema)), ...adminErrors },
    },
    post: {
      ...faqs, summary: 'Crear una FAQ',
      requestBody: body(schema(createFaqSchema, 'input'), 'El identificador se genera a partir de la pregunta.'),
      responses: { 201: faqResponse, ...faqWriteErrors },
    },
  },
  '/api/admin/faqs/{id}': {
    parameters: [faqId],
    get: {
      ...faqs, summary: 'Consultar una FAQ',
      responses: { 200: faqResponse, ...adminErrors, 404: missingResource },
    },
    patch: {
      ...faqs, summary: 'Actualizar una FAQ',
      requestBody: body({ ...schema(updateFaqSchema, 'input'), minProperties: 1 }, 'Incluye al menos un campo.'),
      responses: { 200: faqResponse, ...faqWriteErrors, 404: missingResource },
    },
    delete: {
      ...faqs, summary: 'Eliminar una FAQ',
      responses: { 204: response('FAQ eliminada.'), ...adminErrors, 404: missingResource },
    },
  },
};

const auth = { tags: ['Sesión'] };
const authPaths = {
  '/api/auth/ok': {
    get: {
      ...auth, summary: 'Comprobar disponibilidad de autenticación',
      responses: { 200: response('Autenticación disponible.', schema(z.object({ ok: z.boolean() }))) },
    },
  },
  '/api/auth/sign-in/email': {
    post: {
      ...auth, summary: 'Iniciar sesión por correo',
      requestBody: body(schema(z.object({
        email: z.email(),
        password: z.string().meta({ format: 'password' }),
        rememberMe: z.boolean().default(true),
        callbackURL: z.string().optional(),
      }), 'input'), 'Credenciales de una cuenta existente.'),
      responses: {
        200: {
          ...response('Sesión iniciada.', schema(z.object({
            redirect: z.boolean(), token: z.string(), url: z.string().optional(), user: z.looseObject({}),
          }))),
          headers: {
            'set-auth-token': { description: 'Token para Authorize (Bearer).', schema: { type: 'string' } },
            'Set-Cookie': { description: 'Cookie de sesión.', schema: { type: 'string' } },
          },
        },
        400: response('Cuerpo inválido.'),
        401: response('Correo o contraseña incorrectos.'),
        403: response('Inicio de sesión no permitido.'),
      },
    },
  },
  '/api/auth/get-session': {
    get: {
      ...auth, summary: 'Consultar la sesión actual', security: [...adminSecurity, {}],
      responses: {
        200: response('Sesión y usuario, o null si no hay sesión activa.', {
          anyOf: [
            {
              type: 'object',
              required: ['session', 'user'],
              properties: { session: { type: 'object' }, user: { type: 'object' } },
            },
            { type: 'null' },
          ],
        }),
      },
    },
  },
  '/api/auth/sign-out': {
    post: {
      ...auth, summary: 'Cerrar la sesión actual', security: [...adminSecurity, {}],
      responses: { 200: response('Sesión cerrada.', schema(z.object({ success: z.boolean() }))) },
    },
  },
};

const reservationAdmin = { tags: ['Reservas'], security: adminSecurity };
const reservationFolio = { name: 'folio', in: 'path', required: true, schema: schema(reservationFolioSchema) };
const reservationPaths = {
  '/api/admin/reservations': {
    get: {
      ...reservationAdmin,
      summary: 'Listar reservas',
      parameters: [
        { name: 'page', schema: { type: 'integer', minimum: 1, default: 1 } },
        { name: 'pageSize', schema: { type: 'integer', minimum: 1, maximum: 100, default: 20 } },
        { name: 'status', schema: schema(reservationStatusSchema) },
        { name: 'queue', schema: { type: 'string', enum: ['reconciliation'] } },
      ].map((parameter) => ({ in: 'query', required: false, ...parameter })),
      responses: {
        200: response('Reservas por fecha y folio descendentes, con el total filtrado.', schema(reservationPageSchema)),
        400: error('Consulta inválida.'),
        ...adminErrors,
      },
    },
  },
  '/api/admin/reservations/statuses': {
    get: {
      ...reservationAdmin,
      summary: 'Consultar el catálogo de estados',
      responses: {
        200: response('Estados y etiquetas.', schema(z.object({
          statuses: z.array(z.object({ value: reservationStatusSchema, label: z.string() })),
        }))),
        ...adminErrors,
      },
    },
  },
  '/api/admin/reservations/{folio}': {
    get: {
      ...reservationAdmin,
      summary: 'Consultar una reserva por folio',
      parameters: [reservationFolio],
      responses: {
        200: response('Detalle de la reserva.', schema(reservationSchema)),
        400: error('Folio inválido.'),
        404: missingResource,
        ...adminErrors,
      },
    },
  },
  ...Object.fromEntries([
    ['confirm', 'Confirmar pago y registrar la venta en MXN', schema(paymentConfirmationSchema, 'input')],
    ['reject', 'Rechazar la solicitud con un motivo, liberar el apartado y encolar el aviso por WhatsApp', schema(paymentRejectionSchema, 'input')],
    ['reconcile', 'Cerrar conciliación sin abono válido', schema(paymentResolutionSchema, 'input')],
    ['cancel', 'Cancelar la reserva con un motivo y encolar el aviso por WhatsApp si estaba pendiente', schema(reservationCancellationSchema, 'input')],
    ['approve', 'Aprobar el apartado y autorizar el pago', schema(reservationApprovalSchema, 'input')],
  ].map(([action, summary, input]) => [`/api/admin/reservations/{folio}/${action as string}`, {
    post: {
      ...reservationAdmin,
      summary,
      parameters: [reservationFolio],
      requestBody: body(input as ReturnType<typeof schema>, 'Reutiliza el identificador de operación al reintentar.'),
      responses: {
        200: response('Reserva resultante, incluso al repetir una transición ya aplicada.',
          schema(action === 'confirm' ? reservationConfirmationSchema : reservationSchema)),
        400: error('Folio o datos de operación inválidos.'),
        404: missingResource,
        409: response('Transición no viable.', schema(z.object({ error: paymentErrorSchema }))),
        413: payloadTooLarge,
        ...adminErrors,
      },
    },
  }])),
  '/api/admin/reservations/{folio}/payments/{paymentId}/evidence': {
    get: {
      ...reservationAdmin,
      summary: 'Descargar un comprobante privado',
      parameters: [reservationFolio, { ...reservationFolio, name: 'paymentId' }],
      responses: {
        200: {
          description: 'Comprobante privado: JPEG o PNG para nuevos registros. Los PDF se conservan para consultas históricas.',
          content: Object.fromEntries(['image/jpeg', 'image/png', 'application/pdf'].map(
            (type) => [type, { schema: { type: 'string', format: 'binary' } }],
          )),
        },
        400: error('Identificador inválido.'),
        404: missingResource,
        503: error('Comprobante no disponible.'),
        ...adminErrors,
      },
    },
  },
};

const customerAdmin = { tags: ['Clientes'], security: adminSecurity };
const customerId = { name: 'id', in: 'path', required: true, schema: schema(customerIdSchema) };
const customerReadErrors = { 400: error('ID o datos inválidos.'), 404: missingResource, ...adminErrors };
const customerPaths = {
  '/api/admin/customers': {
    get: {
      ...customerAdmin,
      summary: 'Listar clientes activos',
      parameters: [
        { name: 'page', in: 'query', schema: { type: 'integer', minimum: 1, default: 1 } },
        { name: 'pageSize', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100, default: 20 } },
      ],
      responses: {
        200: response('Clientes activos y total.', schema(customerPageSchema)),
        400: error('Consulta inválida.'),
        ...adminErrors,
      },
    },
  },
  '/api/admin/customers/{id}': {
    get: {
      ...customerAdmin,
      summary: 'Consultar la ficha activa',
      parameters: [customerId],
      responses: { 200: response('Ficha del cliente.', schema(customerSchema)), ...customerReadErrors },
    },
    delete: {
      ...customerAdmin,
      summary: 'Archivar la ficha activa',
      parameters: [customerId],
      responses: { 204: response('Ficha archivada.'), ...customerReadErrors },
    },
  },
  '/api/admin/customers/{id}/name': {
    patch: {
      ...customerAdmin,
      summary: 'Cambiar el nombre personalizado',
      parameters: [customerId],
      requestBody: body(schema(customerNameSchema, 'input'), 'Usa null para quitar el nombre personalizado.'),
      responses: {
        200: response('Ficha actualizada.', schema(customerSchema)),
        413: payloadTooLarge,
        ...customerReadErrors,
      },
    },
  },
};

const conversationAdmin = { tags: ['Conversaciones de WhatsApp'], security: adminSecurity };
const conversationPath = '/api/admin/whatsapp/conversations';
const conversationId = { name: 'conversationId', in: 'path', required: true, schema: schema(conversationIdSchema) };
const conversationPagination = [
  { name: 'cursor', in: 'query', schema: schema(conversationIdSchema) },
  { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100, default: 20 } },
];
function conversationPageOperation(summary: string, item: z.ZodType, scoped = true) {
  return {
    ...conversationAdmin, summary,
    parameters: scoped ? [conversationId, ...conversationPagination] : conversationPagination,
    responses: {
      200: response('Página de resultados en orden interno descendente.', schema(conversationPageSchema(item))),
      400: error('Consulta inválida.'),
      ...(scoped ? { 404: missingResource } : {}),
      ...adminErrors,
    },
  };
}
function conversationCommandOperation(summary: string) {
  return {
    ...conversationAdmin, summary, parameters: [conversationId],
    requestBody: body(schema(conversationCommandSchema, 'input'), 'Revisión esperada e ID estable de la operación.'),
    responses: {
      200: response('Resultado registrado y estado vigente.', schema(conversationCommandResultSchema)),
      400: error('Comando inválido.'), 404: missingResource,
      409: error('Revisión obsoleta o ID de operación reutilizado.'), 413: payloadTooLarge,
      ...adminErrors,
    },
  };
}
const conversationPaths = {
  [conversationPath]: { get: conversationPageOperation('Listar conversaciones', conversationSummarySchema, false) },
  [`${conversationPath}/{conversationId}`]: {
    get: {
      ...conversationAdmin, summary: 'Consultar el estado confirmado', parameters: [conversationId],
      responses: { 200: response('Estado de la conversación.', schema(conversationDetailSchema)),
        404: missingResource, ...adminErrors },
    },
  },
  [`${conversationPath}/{conversationId}/messages`]: {
    get: conversationPageOperation('Consultar mensajes', conversationMessageSchema),
  },
  [`${conversationPath}/{conversationId}/control-history`]: {
    get: conversationPageOperation('Consultar auditoría de control', conversationHistorySchema),
  },
  [`${conversationPath}/{conversationId}/take-control`]: {
    post: conversationCommandOperation('Tomar control manual'),
  },
  [`${conversationPath}/{conversationId}/resume-bot`]: {
    post: conversationCommandOperation('Devolver el control al bot'),
  },
};

export function createOpenApiDocument(options: {
  readonly auth: boolean;
  readonly articles: boolean;
  readonly articleInference?: boolean;
  readonly articleImageRead?: boolean;
  readonly faqs: boolean;
  readonly agentMessages?: boolean;
  readonly reservations?: boolean;
  readonly customers?: boolean;
  readonly whatsAppConversations?: boolean;
}) {
  return {
    openapi: '3.1.0',
    info: { title: 'Seller Agent API', version: '0.1.0' },
    paths: {
      '/health': {
        get: {
          tags: ['Estado'], summary: 'Comprobar el estado del servidor',
          responses: { 200: response('Servidor disponible.', schema(z.object({ status: z.literal('ok') }))) },
        },
      },
      '/webhooks/whatsapp': {
        get: {
          tags: ['WhatsApp'], summary: 'Verificar el webhook',
          parameters: [
            { name: 'hub.mode', schema: { type: 'string', const: 'subscribe' } },
            { name: 'hub.verify_token', schema: { type: 'string' } },
            { name: 'hub.challenge', schema: { type: 'string', minLength: 1 } },
          ].map((parameter) => ({ in: 'query', required: true, ...parameter })),
          responses: {
            200: { description: 'Valor de hub.challenge.', content: { 'text/plain': { schema: { type: 'string' } } } },
            403: error('Verificación rechazada.'),
          },
        },
        post: {
          tags: ['WhatsApp'], summary: 'Recibir eventos de WhatsApp',
          requestBody: body(schema(whatsAppWebhookSchema, 'input'), 'Evento JSON firmado por Meta (hasta 3 MiB).'),
          security: [{ whatsAppSignature: [] }],
          responses: {
            200: response('Evento recibido.', schema(z.object({
              status: z.literal('received'), messagesProcessed: z.number().int().nonnegative(),
            }))),
            400: error('JSON o evento inválido.'),
            401: error('Firma ausente o inválida.'),
            413: payloadTooLarge,
            500: serverError,
          },
        },
      },
      ...(options.auth && authPaths),
      ...(options.articles && articlePaths),
      ...(options.articles && options.articleInference && articleInferencePaths),
      ...(options.articleImageRead && articleImageReadPaths),
      ...(options.faqs && faqPaths),
      ...(options.agentMessages && agentMessagePaths),
      ...(options.reservations && reservationPaths),
      ...(options.customers && customerPaths),
      ...(options.whatsAppConversations && conversationPaths),
    },
    components: {
      schemas: options.articles ? { Article: publicArticle } : {},
      securitySchemes: {
        bearerSession: { type: 'http', scheme: 'bearer' },
        cookieSession: {
          type: 'apiKey', in: 'cookie', name: 'better-auth.session_token',
          description: 'El navegador envía la cookie al iniciar sesión en el mismo origen. En HTTPS lleva el prefijo __Secure-.',
        },
        whatsAppSignature: {
          type: 'apiKey', in: 'header', name: 'X-Hub-Signature-256',
          description: 'Firma HMAC-SHA256 del cuerpo original con el prefijo sha256=.',
        },
      },
    },
  };
}
