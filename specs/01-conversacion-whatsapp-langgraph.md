# SPEC 01 — Conversación de WhatsApp con LangChain y LangGraph

> **Estado:** Implementado
> **Depende de:** Ninguna  
> **Fecha:** 2026-12-09  
> **Objetivo:** Integrar respuestas conversacionales de OpenAI en el webhook de WhatsApp usando LangChain y memoria persistente de LangGraph en SQLite, con un hilo independiente por remitente.

## Alcance

**Incluye:**

- Procesamiento conversacional de mensajes entrantes de texto.
- Uso de `createAgent` de LangChain sin herramientas externas.
- Uso de `ChatOpenAI` como proveedor del modelo.
- Persistencia del historial mediante `SqliteSaver` de LangGraph.
- Una conversación independiente por remitente de WhatsApp.
- Conservación del contexto entre reinicios del proceso.
- Limitación del contexto enviado al modelo a los últimos 20 mensajes.
- Serialización de mensajes simultáneos pertenecientes al mismo remitente.
- Respuesta fija para mensajes que no sean de texto.
- Configuración de OpenAI y SQLite mediante variables de entorno.
- Pruebas unitarias y de integración sin llamadas reales a OpenAI.
- Actualización de la documentación de configuración y operación.

**Fuera del alcance:**

- RAG, embeddings y bases de datos vectoriales.
- Guardrails, moderación o validación semántica de respuestas.
- Herramientas, catálogo, inventario, pagos o flujos comerciales.
- Procesamiento de imágenes, audio, video, documentos o ubicaciones.
- Resúmenes automáticos de conversaciones.
- Deduplicación de webhooks por `message.id`.
- Persistencia en PostgreSQL u otro servidor de bases de datos.
- Ejecución coordinada entre varias réplicas de la aplicación.
- Cola externa, outbox o procesamiento en segundo plano.
- Eliminación o retención programada de checkpoints antiguos.
- Cambios en la verificación de firma o en el esquema del webhook.

## Modelo de datos

No se modificará `WhatsAppMessage` ni se añadirán campos al payload de Meta.

LangGraph administrará sus propias tablas de checkpoints en SQLite. La aplicación no creará tablas comerciales ni consultará directamente el esquema interno del checkpointer.

### Identificador de conversación

El `thread_id` tendrá esta forma:

```text
whatsapp:${message.from_user_id ?? message.from}
```

Reglas:

- `from_user_id` tiene prioridad sobre `from`.
- Cada remitente tendrá un historial independiente.
- El prefijo `whatsapp:` evita colisiones con futuros canales.
- Si el mensaje no contiene ninguno de los dos identificadores, no se llamará a OpenAI y el error se propagará al manejador existente para su registro.

### Configuración

| Variable | Obligatoria | Valor predeterminado | Uso |
|---|---:|---|---|
| `OPENAI_API_KEY` | Sí | Ninguno | Autenticación del proveedor OpenAI |
| `OPENAI_MODEL` | Sí | Ninguno | Identificador del modelo utilizado por `ChatOpenAI` |
| `LANGGRAPH_SQLITE_PATH` | No | `./data/langgraph.sqlite` | Archivo local de checkpoints |

La ruta relativa de SQLite se resolverá desde el directorio de trabajo del proceso. Su directorio padre se creará recursivamente durante el arranque.

### Historial

- El historial activo contendrá como máximo los últimos 20 mensajes de la conversación.
- El límite incluye mensajes humanos y respuestas del asistente.
- La instrucción del sistema no cuenta dentro de esos 20 mensajes.
- No se generarán resúmenes de los mensajes descartados del contexto activo.
- Los checkpoints permanecerán en SQLite después de reiniciar el proceso.

### Instrucción del sistema

El agente utilizará una instrucción fija que lo defina como un asistente general útil y conciso. Responderá en el idioma del usuario y adaptará sus respuestas a mensajes breves apropiados para WhatsApp.

### Mensajes no admitidos

Un mensaje sin contenido de texto procesable recibirá exactamente:

```text
Por ahora solo puedo responder mensajes de texto.
```

Estos mensajes no se enviarán a OpenAI ni se añadirán al historial conversacional.

## Plan de implementación

Todos los pasos seguirán el flujo TDD del proyecto: prueba fallida, implementación mínima y refactorización con las pruebas activas.

1. **Incorporar dependencias y configuración base.**
   - Actualizar `package.json` y `pnpm-lock.yaml` con `langchain`, `@langchain/core`, `@langchain/openai`, `@langchain/langgraph` y `@langchain/langgraph-checkpoint-sqlite`.
   - Permitir la compilación de `better-sqlite3` en `pnpm-workspace.yaml`, conservando la configuración existente de `esbuild`.
   - Añadir las nuevas variables a `.env.example`.
   - Añadir `data/` a `.gitignore` sin alterar las reglas actuales.
   - Verificar que instalación, tipado y pruebas existentes sigan funcionando.

2. **Crear el servicio conversacional.**
   - Crear `src/services/conversation.service.ts`.
   - Exponer una interfaz pequeña con una operación equivalente a `generateReply(threadId, text)`.
   - Construir `ChatOpenAI` con `OPENAI_API_KEY` y `OPENAI_MODEL`.
   - Inicializar `SqliteSaver.fromConnString()` y ejecutar `setup()` antes de aceptar mensajes.
   - Crear el agente con `createAgent`, `tools: []`, la instrucción general y el checkpointer.
   - Invocar el agente con el nuevo mensaje y `configurable.thread_id`.
   - Extraer la última respuesta textual y rechazar respuestas vacías o sin texto utilizable.
   - Crear `tests/services/conversation.service.test.ts` con un modelo determinista y SQLite temporal, sin acceso de red.

3. **Limitar y validar la memoria.**
   - Añadir middleware de LangChain para conservar únicamente los últimos 20 mensajes del estado activo antes de llamar al modelo.
   - Probar que dos invocaciones con el mismo `thread_id` comparten contexto.
   - Probar que dos `thread_id` diferentes no comparten mensajes.
   - Probar que una nueva instancia del servicio recupera el historial usando el mismo archivo SQLite.
   - Probar que, después de superar el límite, el modelo recibe solamente los últimos 20 mensajes.

4. **Crear el adaptador conversacional de WhatsApp.**
   - Crear `src/services/whatsapp-conversation.service.ts`.
   - Inyectar el servicio conversacional y `WhatsAppMessageService`.
   - Para mensajes de texto, derivar el `thread_id`, generar la respuesta y enviarla mediante `sendTextReply()`.
   - Para otros tipos, enviar el mensaje fijo de texto no admitido sin invocar al agente.
   - Mantener el contenido de los mensajes fuera de los logs.
   - Crear `tests/services/whatsapp-conversation.service.test.ts` para texto, fallback de `from`, aislamiento por remitente, mensajes no admitidos y errores de generación.

5. **Serializar los turnos por remitente.**
   - Añadir una cola de promesas en memoria indexada por `thread_id`.
   - Ejecutar en orden la generación y el envío de mensajes del mismo remitente.
   - Permitir que remitentes diferentes continúen procesándose en paralelo.
   - Continuar con el siguiente turno aunque el anterior falle.
   - Eliminar las entradas de la cola cuando terminen para evitar crecimiento indefinido.
   - Probar el orden, la recuperación después de errores y la limpieza de la cola.

6. **Conectar el agente al arranque actual.**
   - Actualizar `src/main.ts` para validar `OPENAI_API_KEY` y `OPENAI_MODEL`.
   - Leer `LANGGRAPH_SQLITE_PATH` con su valor predeterminado y crear el directorio padre antes de abrir SQLite.
   - Inicializar el checkpointer antes de llamar a `listen()`.
   - Sustituir la respuesta fija `Hola bienvenido` por el nuevo adaptador conversacional.
   - Conservar los eventos `whatsapp.message.received`, `whatsapp.message.reply.sent` y `whatsapp.message.reply.failed`.
   - Mantener el manejo actual de errores: registrar el fallo sin exponer detalles técnicos al usuario y reconocer el webhook.

7. **Actualizar la documentación.**
   - Documentar en `README.md` las variables de OpenAI y SQLite, la ubicación del archivo y el límite de 20 mensajes.
   - Explicar que SQLite conserva memoria entre reinicios, pero la solución está limitada a una instancia.
   - Actualizar `docs/whatsapp-webhook.md` con el nuevo flujo conversacional.
   - Documentar expresamente que los webhooks duplicados todavía pueden producir respuestas duplicadas.

## Criterios de aceptación

- [ ] El servidor no arranca si falta `OPENAI_API_KEY` u `OPENAI_MODEL`, e informa qué variable falta.
- [ ] Si no se define `LANGGRAPH_SQLITE_PATH`, se utiliza `./data/langgraph.sqlite`.
- [ ] El directorio de SQLite y las tablas del checkpointer se crean antes de aceptar tráfico.
- [ ] Un mensaje de texto válido genera una respuesta mediante LangChain y OpenAI y la envía por WhatsApp Cloud API.
- [ ] El agente se crea sin herramientas, RAG, embeddings ni bases vectoriales.
- [ ] Dos mensajes del mismo remitente utilizan el mismo `thread_id`.
- [ ] El agente puede utilizar en el segundo turno un dato proporcionado durante el primero.
- [ ] El historial sigue disponible después de reiniciar el proceso usando el mismo archivo SQLite.
- [ ] Dos remitentes diferentes tienen historiales independientes.
- [ ] Cuando el historial supera 20 mensajes, OpenAI recibe únicamente los últimos 20.
- [ ] Una imagen, audio u otro mensaje sin texto recibe el mensaje fijo de contenido no admitido.
- [ ] Los mensajes no admitidos no invocan a OpenAI ni modifican el historial.
- [ ] Dos webhooks simultáneos del mismo remitente ejecutan generación y envío secuencialmente.
- [ ] Un turno fallido no impide procesar el siguiente turno del mismo remitente.
- [ ] Remitentes diferentes no quedan serializados detrás de una única cola global.
- [ ] Un error de OpenAI se registra sin incluir la clave, el contenido completo del mensaje ni detalles técnicos en WhatsApp.
- [ ] Un error de OpenAI no produce una respuesta técnica al usuario.
- [ ] Las validaciones actuales de firma, payload y verificación del webhook permanecen intactas.
- [ ] Los archivos `data/` y las credenciales no quedan incluidos en Git.
- [ ] Las pruebas automatizadas no requieren credenciales reales ni acceso a OpenAI.
- [ ] `pnpm lint`, `pnpm typecheck`, `pnpm test` y `pnpm build` terminan correctamente mediante `pnpm check`.
- [ ] Una prueba manual con dos turnos y un reinicio intermedio demuestra continuidad de la conversación.

## Decisiones adoptadas y descartadas

- **Sí:** `SqliteSaver`. El usuario necesita conservar la memoria entre reinicios sin añadir una base vectorial.
- **No:** `MemorySaver`. Solo conserva checkpoints en RAM y los pierde al reiniciar.
- **Sí:** `createAgent` de LangChain con `tools: []`. Cubre el caso conversacional sin construir un grafo personalizado innecesario.
- **Sí:** `ChatOpenAI`. Es la integración elegida para el proveedor OpenAI.
- **Sí:** modelo obligatorio mediante `OPENAI_MODEL`. Evita fijar en código un modelo que pueda quedar obsoleto.
- **Sí:** un hilo por remitente. Mantiene el contexto sin mezclar conversaciones.
- **Sí:** últimos 20 mensajes. Limita el consumo de contexto sin incorporar resúmenes o RAG.
- **Sí:** serialización local por `thread_id`. Evita escrituras concurrentes del mismo historial dentro de la instancia.
- **Sí:** respuesta fija para mensajes no textuales. Hace explícita la limitación sin ampliar el alcance multimodal.
- **No:** deduplicación de `message.id`. Se mantiene como trabajo posterior, igual que en el boilerplate actual.
- **No:** PostgreSQL y coordinación entre réplicas. SQLite responde al alcance elegido de una sola instancia.
- **No:** guardrails, moderación o reglas comerciales. No forman parte de esta versión.
- **No:** modificación del contrato del webhook o del servicio de envío de Cloud API. La integración reutiliza la infraestructura existente.

## Riesgos identificados

| Riesgo | Mitigación o comportamiento aceptado |
|---|---|
| Varias réplicas escriben en memorias SQLite distintas | La especificación limita expresamente el despliegue a una instancia |
| Meta reenvía el mismo mensaje | Se documenta que puede producir otra respuesta y otro turno en el historial; la deduplicación queda fuera |
| Una conversación supera 20 mensajes | Se conserva el contexto reciente y se acepta que el modelo pierda datos antiguos del contexto activo |
| El archivo SQLite se borra o el disco no es persistente | Se pierde la memoria; el archivo debe residir en almacenamiento persistente |
| Dos mensajes del mismo remitente llegan simultáneamente | Se serializan por `thread_id` dentro de la instancia |
| La generación de OpenAI supera el tiempo de respuesta del webhook | Se conserva el procesamiento actual; una cola externa queda fuera del alcance |
| El archivo contiene contenido conversacional sensible | Se excluye de Git y debe protegerse con permisos del sistema y almacenamiento adecuado |
| Los checkpoints antiguos crecen con el tiempo | No se añade retención automática en esta especificación; deberá tratarse posteriormente |

## Lo que **no** incluye esta especificación

- RAG o bases de datos vectoriales.
- Guardrails o moderación.
- Herramientas o integraciones comerciales.
- Deduplicación de webhooks.
- Persistencia distribuida.
- Soporte multimodal.
- Resúmenes de conversaciones.
- Retención o borrado automático de checkpoints.

Cada uno de esos puntos, si se necesita posteriormente, deberá definirse en su propia especificación.
