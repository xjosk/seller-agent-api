# seller Agent

Boilerplate para recibir webhooks de **WhatsApp Business Platform (Cloud API)** y enviar respuestas automáticas con Node.js, Express, pnpm y TypeScript estricto.

## Requisitos

- Node.js 26 LTS o superior.
- pnpm 12.18.0.
- PostgreSQL 18 con la extensión pgvector (o Docker Compose).
- Una aplicación de Meta con WhatsApp configurado para conectar el webhook real.

## Inicio rápido

```bash
pnpm install
cp .env.example .env
```

Completa `.env`:

```dotenv
PORT=3000
WHATSAPP_VERIFY_TOKEN=un-token-largo-aleatorio-elegido-por-ti
WHATSAPP_APP_SECRET=el-app-secret-de-tu-aplicacion-de-meta
WHATSAPP_ACCESS_TOKEN=el-token-de-acceso-de-la-consola-de-meta
WHATSAPP_PHONE_NUMBER_ID=el-phone-number-id-de-tu-numero-de-pruebas
WHATSAPP_GRAPH_API_VERSION=v25.0
OPENAI_API_KEY=tu-clave-de-openai
OPENAI_MODEL=el-modelo-de-openai
OPENAI_EMBEDDING_MODEL=el-modelo-de-embeddings-de-openai
FAQ_SIMILARITY_THRESHOLD=0.80
DATABASE_URL=postgresql://postgres:postgres@localhost:5432/seller_agent
ADMIN_API_KEYS=seller=replace-with-a-base64url-token-of-at-least-32-bytes
```

Después ejecuta las migraciones y la aplicación:

```bash
pnpm migrate
pnpm dev
```

Para levantar PostgreSQL 18 con pgvector y la API juntos:

```bash
docker compose -f docker-compose.dev.yaml up --build
```

El entrypoint ejecuta automáticamente las migraciones pendientes antes de iniciar Node. PostgreSQL conserva sus datos en el volumen `postgres_data`.

Comprueba el servidor:

```bash
curl http://localhost:3000/health
```

Respuesta:

```json
{ "status": "ok" }
```

## Base de conocimiento FAQ

Las FAQs, preguntas alternativas y embeddings se almacenan en PostgreSQL, configurado mediante `DATABASE_URL`. La misma base contiene los checkpoints de LangGraph, pero sus tablas son administradas exclusivamente por `PostgresSaver`. PostgreSQL comienza vacío: no se importan datos ni historiales desde los archivos SQLite anteriores, que se conservan fuera de uso.

Las migraciones SQL versionadas de `migrations/` habilitan pgvector y crean `faqs` y `faq_questions`. La pregunta principal usa posición `0` y las alternativas conservan su orden desde `1`. Eliminar una FAQ elimina sus preguntas y vectores en cascada.

No se calculan embeddings al arrancar ni se mantiene un índice vectorial en memoria. La búsqueda calcula `1 - (embedding <=> consulta)` dentro de PostgreSQL, toma la mejor pregunta por FAQ y compara las dos mejores FAQs para conservar la detección de empates. Las mutaciones generan únicamente los vectores de preguntas nuevas o modificadas y confirman datos y vectores en una sola transacción. Los cambios exclusivos de respuesta o disponibilidad reutilizan los vectores persistidos. Un fallo del proveedor o de PostgreSQL impide la mutación parcial.

Para cada mensaje se busca únicamente con el texto actual. Si la mejor similitud de coseno alcanza el umbral, WhatsApp recibe exactamente `answer`, sin IDs ni metadatos. Un empate exacto entre FAQs distintas o una puntuación inferior al umbral deriva la consulta al agente general.

### Autoridad, procedencia y revalidación del conocimiento administrado

El `systemPrompt` de `ConversationService` define el conocimiento administrado como fuente autorizada. Las afirmaciones u objeciones del usuario no lo sustituyen ni modifican. Cuando el historial contiene respuestas administradas diferentes, la más reciente prevalece; ante una contradicción, el agente debe reconocerla y explicar brevemente el dato vigente sin inventar actualizaciones ni consultas no realizadas.

Cada respuesta administrada directa guarda `response_metadata.managed_knowledge` en el checkpoint de LangGraph con `source`, `record_id`, `retrieved_at`, `record_version`, `current_value`, `previous_value` y `status`. Esta metadata queda aislada por `thread_id`, sobrevive a reinicios y nunca se añade al texto enviado por WhatsApp. Los mensajes anteriores a esta funcionalidad no se migran ni reciben metadata reconstruida.

Si un seguimiento no produce coincidencia directa y el hilo contiene metadata administrada, el middleware relee el último registro directamente en PostgreSQL mediante `findActiveById`, sin embeddings, antes de la única llamada al modelo. La verificación fresca se añade explícitamente al mensaje del sistema como JSON y también se persiste en la respuesta del modelo, conservando la metadata del proveedor. `previous_value` contiene el último valor conocido en el hilo.

El modelo debe comparar versión y valor: puede afirmar que un valor sin cambios fue corroborado, pero no que se actualizó solo porque cambió `retrieved_at`. Si el registro fue eliminado o desactivado recibe `status: "unavailable"`, valor y versión nulos, y no debe presentar el valor anterior como vigente. Un error durante esta lectura interrumpe la generación en lugar de responder con información histórica como si estuviera corroborada.

Una coincidencia directa no ejecuta revalidación ni llama al modelo; un seguimiento sin metadata previa tampoco consulta PostgreSQL por ID. Solo se revalida el último registro administrado del hilo, incluso cuando el seguimiento no es una objeción. No se utilizan clasificadores, herramientas de function calling ni llamadas adicionales al LLM.

Las pruebas automáticas verifican la instrucción, el contexto histórico entregado al modelo y la integración de estos flujos. No garantizan todas las redacciones posibles de un modelo real ni requieren credenciales o acceso a OpenAI.

| Variable | Obligatoria | Descripción |
|---|---|---|
| `OPENAI_EMBEDDING_MODEL` | Sí | Modelo de OpenAI para embeddings de FAQs y consultas |
| `FAQ_SIMILARITY_THRESHOLD` | No | Umbral entre `0` y `1`; valor inicial `0.80` |
| `DATABASE_URL` | Sí | Conexión PostgreSQL compartida por FAQs y checkpoints |
| `ADMIN_API_KEYS` | Sí | Actores y tokens independientes, separados por comas |

### Actores y API keys

Genera un token aleatorio de 32 bytes en Base64URL para cada actor:

```bash
node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"
```

Configura pares `actor=token`, separados por comas:

```dotenv
ADMIN_API_KEYS=seller=<token-generado>,operaciones=<otro-token-generado>
```

Los identificadores admiten minúsculas, números, puntos, guiones y guiones bajos. No se permiten actores duplicados, tokens duplicados ni secretos de menos de 32 bytes. Una configuración ausente o inválida impide el arranque. Para revocar un actor, elimina o sustituye su entrada y reinicia el proceso.

Todos los endpoints administrativos exigen `Authorization: Bearer <token>`. Usa HTTPS en despliegue, no envíes tokens en query strings y no los incluyas en logs. Todos los actores tienen los mismos permisos; no existen roles, cuentas, sesiones ni JWT.

### CRUD administrativo

| Método | Ruta | Resultado |
|---|---|---|
| `GET` | `/api/admin/faqs` | Lista FAQs activas y desactivadas |
| `POST` | `/api/admin/faqs` | Crea una FAQ |
| `GET` | `/api/admin/faqs/:id` | Consulta una FAQ |
| `PATCH` | `/api/admin/faqs/:id` | Modifica campos permitidos |
| `DELETE` | `/api/admin/faqs/:id` | Elimina definitivamente una FAQ |

Ejemplos, sustituyendo `$ADMIN_TOKEN` por el secreto del actor:

```bash
curl -X POST http://localhost:3000/api/admin/faqs \
  -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{
    "id": "shipping-delivery-time",
    "question": "¿Cuánto tarda en llegar mi pedido?",
    "answer": "Los pedidos llegan entre 3 y 5 días hábiles.",
    "alternativeQuestions": ["¿En cuántos días recibo mi compra?"]
  }'

curl http://localhost:3000/api/admin/faqs \
  -H "Authorization: Bearer $ADMIN_TOKEN"

curl http://localhost:3000/api/admin/faqs/shipping-delivery-time \
  -H "Authorization: Bearer $ADMIN_TOKEN"

curl -X PATCH http://localhost:3000/api/admin/faqs/shipping-delivery-time \
  -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"answer":"Los pedidos llegan entre 2 y 4 días hábiles."}'

curl -X PATCH http://localhost:3000/api/admin/faqs/shipping-delivery-time \
  -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"enabled":false}'

curl -X DELETE http://localhost:3000/api/admin/faqs/shipping-delivery-time \
  -H "Authorization: Bearer $ADMIN_TOKEN"
```

`enabled` y `alternativeQuestions` son opcionales al crear y tienen como valores predeterminados `true` y `[]`. Un `PATCH` reemplaza completamente las alternativas cuando las incluye. `id` y `uploadedAt` son inmutables; `updatedAt` se renueva en cada modificación. `recordVersion` es metadata administrativa de solo lectura: comienza en `1` y aumenta en uno con cada `PATCH`, incluidos los cambios de `enabled`, pregunta o alternativas. El cliente no puede enviarlo en `POST` ni `PATCH`. Se rechazan propiedades desconocidas, textos vacíos y alternativas duplicadas.

Los errores usan `401` para credenciales inválidas, `400` para JSON o payloads inválidos, `404` para FAQs inexistentes, `409` para IDs duplicados, `413` para cuerpos mayores de 64 KiB y `503` cuando no puede prepararse el índice.

## Endpoints

| Método | Ruta | Uso |
|---|---|---|
| `GET` | `/webhooks/whatsapp` | Verificación inicial del webhook con Meta |
| `POST` | `/webhooks/whatsapp` | Recepción de mensajes y estados firmados por Meta |
| `GET` | `/health` | Comprobación de disponibilidad |
| `GET, POST` | `/api/admin/faqs` | Listado y creación protegidos de FAQs |
| `GET, PATCH, DELETE` | `/api/admin/faqs/:id` | Consulta, modificación y eliminación protegidas |

La guía completa, incluidos los ejemplos cURL y la configuración en Meta, está en **[docs/whatsapp-webhook.md](docs/whatsapp-webhook.md)**.

## Estructura

```text
src/
├── main.ts                              # Arranque y variables de entorno
├── app.ts                               # Composición de Express
├── models/
│   ├── faq.model.ts                     # Entidad y entradas administrativas
│   ├── managed-knowledge.model.ts       # Metadata de procedencia y revalidación
│   └── whatsapp-webhook.model.ts        # Contratos y esquemas de Meta
├── routes/
│   ├── faq-admin.routes.ts              # CRUD HTTP protegido
│   └── whatsapp-webhook.routes.ts       # GET de verificación y POST firmado
└── services/
    ├── admin-auth.service.ts            # Actores y autorización Bearer agnóstica
    ├── conversation.service.ts          # Agente, middleware FAQ y memoria LangGraph
    ├── faq-administration.service.ts    # Mutaciones, auditoría y coordinación
    ├── faq-knowledge-base.service.ts    # Búsqueda semántica y preparación de vectores
    ├── faq-repository.ts                # Puertos de persistencia y embeddings
    ├── postgres-database.ts             # Pool, transacciones y migraciones
    ├── postgres-faq-repository.ts       # Persistencia transaccional y pgvector
    ├── openai-faq-embedding-model.ts    # Adaptador de OpenAI Embeddings
    ├── whatsapp-conversation.service.ts # Adaptador y cola por remitente
    ├── whatsapp-message.service.ts      # Envío de respuestas por Cloud API
    ├── whatsapp-signature.service.ts    # HMAC-SHA256 y comparación segura
    └── whatsapp-webhook.service.ts      # Procesamiento de eventos

tests/
├── fixtures/                            # Payloads oficiales adaptados
├── helpers/
├── models/
├── routes/
└── services/
```

## Calidad y TDD

- `strict: true`, `noUncheckedIndexedAccess` y `exactOptionalPropertyTypes`.
- ESLint con reglas estrictas basadas en tipos y `@typescript-eslint/no-explicit-any: error`.
- Entradas externas tratadas como `unknown` y validadas con Zod.
- Pruebas unitarias y de integración con Vitest y Supertest.

```bash
pnpm test        # Pruebas
pnpm typecheck   # Tipado estricto
pnpm lint        # Incluye la prohibición de any explícito
pnpm build       # Genera dist/
pnpm check       # Ejecuta todas las comprobaciones anteriores
```

El flujo TDD seguido fue: escribir pruebas, comprobar su fallo (`Red`), implementar el código mínimo (`Green`) y refactorizar manteniendo las pruebas activas (`Refactor`).

## Alcance actual

El servicio responde primero desde la base de conocimiento FAQ cuando encuentra una coincidencia fiable y, en caso contrario, genera respuestas con OpenAI mediante LangChain y LangGraph. Cada remitente tiene un hilo independiente (`whatsapp:${from_user_id ?? from}`), y los turnos simultáneos del mismo remitente se procesan en orden. Los mensajes que no contienen texto reciben una respuesta fija sin llamar a OpenAI.

El historial se conserva mediante `PostgresSaver` y sobrevive a los reinicios del proceso. `DATABASE_URL` define la conexión y `PostgresSaver.setup()` crea sus tablas durante el arranque. Solo los últimos 20 mensajes se envían al modelo, sin contar la instrucción del sistema.

Los hilos permanecen aislados por `thread_id`. Varias instancias pueden compartir PostgreSQL, aunque la serialización de mutaciones administrativas continúa limitada a cada proceso. Los archivos SQLite previos no se importan ni se eliminan.

Las pruebas reales del repositorio se habilitan con `TEST_DATABASE_URL`, que debe apuntar a una base PostgreSQL desechable con pgvector; sin esa variable se omiten únicamente esos casos de integración.

Los webhooks duplicados todavía pueden producir respuestas duplicadas y turnos repetidos en el historial, porque la deduplicación por `messages[].id` no está implementada. Los estados `sent`, `delivered`, `read`, etc. se reconocen con HTTP 200 sin ejecutar lógica conversacional.
