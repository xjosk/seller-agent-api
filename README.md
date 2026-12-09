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
├── models/
│   └── whatsapp-webhook.model.ts        # Contratos y esquemas de Meta
├── routes/
│   └── whatsapp-webhook.routes.ts       # GET de verificación y POST firmado
└── services/
    ├── conversation.service.ts          # Agente LangChain y memoria LangGraph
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

El servicio genera respuestas con OpenAI mediante LangChain y LangGraph. Cada remitente tiene un hilo independiente (`whatsapp:${from_user_id ?? from}`), y los turnos simultáneos del mismo remitente se procesan en orden. Los mensajes que no contienen texto reciben una respuesta fija sin llamar a OpenAI.

El historial se conserva en SQLite y sobrevive a los reinicios del proceso. `LANGGRAPH_SQLITE_PATH` define su ubicación; el valor predeterminado es `./data/langgraph.sqlite`, resuelto desde el directorio de trabajo del proceso. El directorio y las tablas se crean durante el arranque. Solo los últimos 20 mensajes se envían al modelo, sin contar la instrucción del sistema.

Esta memoria está limitada a una única instancia de la aplicación: varias réplicas no comparten ni coordinan el archivo SQLite. El directorio `data/` está excluido de Git y debe residir en almacenamiento persistente y protegido.

Los webhooks duplicados todavía pueden producir respuestas duplicadas y turnos repetidos en el historial, porque la deduplicación por `messages[].id` no está implementada. Los estados `sent`, `delivered`, `read`, etc. se reconocen con HTTP 200 sin ejecutar lógica conversacional.
