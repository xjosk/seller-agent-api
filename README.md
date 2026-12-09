# Brandon Agent

Boilerplate para recibir webhooks de **WhatsApp Business Platform (Cloud API)** y enviar respuestas automáticas con Node.js, Express, pnpm y TypeScript estricto.

## Requisitos

- Node.js 22 o superior.
- pnpm 12.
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
LANGGRAPH_SQLITE_PATH=./data/langgraph.sqlite
```

Después ejecuta:

```bash
pnpm dev
```

Comprueba el servidor:

```bash
curl http://localhost:3000/health
```

Respuesta:

```json
{ "status": "ok" }
```

## Base de conocimiento FAQ

El archivo `src/data/faqs.json` contiene las preguntas frecuentes. Se valida con Zod durante el arranque y se copia a `dist/data/faqs.json` durante el build. Un JSON inválido, IDs duplicados, textos vacíos o fechas que no sean ISO 8601 impiden iniciar el servidor.

```json
{
  "faqs": [
    {
      "id": "shipping-delivery-time",
      "question": "¿Cuánto tarda en llegar mi pedido?",
      "answer": "Los pedidos llegan entre 3 y 5 días hábiles después de su confirmación.",
      "alternativeQuestions": [
        "¿En cuántos días recibo mi compra?",
        "¿Cuál es el tiempo de entrega?"
      ],
      "uploadedAt": "2026-12-09T10:00:00.000Z",
      "enabled": true
    }
  ]
}
```

- `id` es interno, único y estable; nunca se envía al cliente.
- `question` y `answer` son obligatorios y no pueden estar vacíos.
- `alternativeQuestions` contiene reformulaciones y puede ser un array vacío.
- `uploadedAt` es una fecha ISO 8601 informativa.
- `enabled` permite excluir una FAQ del índice sin eliminarla.

Al arrancar, se calculan una sola vez los embeddings de la pregunta principal y sus alternativas. Para cada mensaje se busca únicamente con el texto actual, sin incorporar el historial. Si la mejor similitud de coseno alcanza el umbral, se devuelve exactamente `answer` y no se llama al modelo conversacional. Un empate exacto entre FAQs distintas o una puntuación inferior al umbral deriva la consulta al agente general. Las respuestas FAQ se guardan en el mismo historial SQLite que las demás respuestas.

Configuración:

| Variable | Obligatoria | Descripción |
|---|---|---|
| `OPENAI_EMBEDDING_MODEL` | Sí | Modelo de OpenAI para embeddings de FAQs y consultas |
| `FAQ_SIMILARITY_THRESHOLD` | No | Umbral entre `0` y `1`; valor inicial `0.80` |

El valor `0.80` es un punto de partida, no un umbral universal. Para calibrarlo, evalúa con el modelo configurado tanto preguntas equivalentes como consultas que deben llegar al agente general. Por ejemplo, «¿Cuándo recibiré lo que compré?» debería reconocer la FAQ de entrega, mientras que «¿Tienen tienda física?» no debería producir una coincidencia con el catálogo inicial. Ajusta el umbral con datos representativos y añade preguntas alternativas cuando sea necesario; no configures umbrales particulares por FAQ.

Los cambios en el JSON requieren reiniciar el proceso. No hay recarga en caliente, API de administración ni base vectorial.

## Endpoints

| Método | Ruta | Uso |
|---|---|---|
| `GET` | `/webhooks/whatsapp` | Verificación inicial del webhook con Meta |
| `POST` | `/webhooks/whatsapp` | Recepción de mensajes y estados firmados por Meta |
| `GET` | `/health` | Comprobación de disponibilidad |

La guía completa, incluidos los ejemplos cURL y la configuración en Meta, está en **[docs/whatsapp-webhook.md](docs/whatsapp-webhook.md)**.

## Estructura

```text
src/
├── main.ts                              # Arranque y variables de entorno
├── app.ts                               # Composición de Express
├── data/
│   └── faqs.json                        # Catálogo local de preguntas frecuentes
├── models/
│   ├── faq.model.ts                     # Esquema y tipo de FAQ
│   └── whatsapp-webhook.model.ts        # Contratos y esquemas de Meta
├── routes/
│   └── whatsapp-webhook.routes.ts       # GET de verificación y POST firmado
└── services/
    ├── conversation.service.ts          # Agente, middleware FAQ y memoria LangGraph
    ├── faq-knowledge-base.service.ts    # Índice y búsqueda semántica
    ├── faq-repository.ts                # Puerto de persistencia de FAQs
    ├── json-faq-repository.ts           # Carga y validación del JSON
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

El historial se conserva en SQLite y sobrevive a los reinicios del proceso. `LANGGRAPH_SQLITE_PATH` define su ubicación; el valor predeterminado es `./data/langgraph.sqlite`, resuelto desde el directorio de trabajo del proceso. El directorio y las tablas se crean durante el arranque. Solo los últimos 20 mensajes se envían al modelo, sin contar la instrucción del sistema.

Esta memoria está limitada a una única instancia de la aplicación: varias réplicas no comparten ni coordinan el archivo SQLite. El directorio `data/` está excluido de Git y debe residir en almacenamiento persistente y protegido.

Los webhooks duplicados todavía pueden producir respuestas duplicadas y turnos repetidos en el historial, porque la deduplicación por `messages[].id` no está implementada. Los estados `sent`, `delivered`, `read`, etc. se reconocen con HTTP 200 sin ejecutar lógica conversacional.
