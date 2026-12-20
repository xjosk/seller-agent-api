# SPEC 03 — CRUD administrativo de mensajes del agente

> **Estado:** Aprobado  
> **Fecha:** 2026-12-20  
> **Objetivo:** Permitir que un administrador gestione mensajes configurables del agente mediante un CRUD con creación y actualización individual o por lote atómico.

## Alcance

**Incluido:**

- Ruta protegida `/api/admin/agent-messages`, servicio administrativo, persistencia en PostgreSQL y documentación en OpenAPI.
- Configuración de varios mensajes para `showWhen: 'greeting'` con un orden editable.

**Fuera de alcance:**

- Aplicar los mensajes al chat de WhatsApp o cambiar el saludo actual.
- Agregar otros eventos, habilitar o deshabilitar mensajes y borrar por lote.

## Modelo de datos y contratos

La tabla `agent_messages` tiene las siguientes columnas:

| Columna | Contrato |
| --- | --- |
| `id` | UUID generado por el servidor. |
| `text` | Texto obligatorio. No puede estar vacío ni contener solo espacios. |
| `show_when` | Enum obligatorio `agent_message_show_when`, con el único valor `greeting`. |
| `position` | Entero obligatorio mayor o igual a cero. Admite valores repetidos. |
| `created_at`, `updated_at` | Fechas gestionadas por el servidor. |

La API expone `showWhen`, `createdAt` y `updatedAt`. Cada creación requiere `text`, `showWhen` y `position`. Cada actualización debe incluir al menos uno de esos campos. El listado ordena por `position` ascendente y desempata por `id`. Cambiar una posición no desplaza otros mensajes.

| Método y ruta | Contrato |
| --- | --- |
| `GET /api/admin/agent-messages` | `200` con `{ messages: [...], showWhen: [{ value: "greeting", label: "Saludando" }] }`. El catálogo incluye todos los valores permitidos, incluso si `messages` está vacío. Cada mensaje conserva `showWhen` como texto. |
| `GET /api/admin/agent-messages/:id` | `200` con el mensaje o `404` si no existe. |
| `POST /api/admin/agent-messages` | Acepta un objeto o un arreglo no vacío. Devuelve `201` con el objeto o el arreglo creado, respectivamente. |
| `PATCH /api/admin/agent-messages/:id` | Actualiza parcialmente un mensaje. Devuelve `200` con el mensaje actualizado o `404` si no existe. |
| `PATCH /api/admin/agent-messages` | Acepta un arreglo no vacío de actualizaciones parciales con `id`. Devuelve `200` con los mensajes actualizados. |
| `DELETE /api/admin/agent-messages/:id` | Elimina un mensaje. Devuelve `204` o `404` si no existe. |

Las respuestas de escritura por lote conservan el orden de la solicitud. Los datos inválidos, las actualizaciones vacías y los IDs repetidos en un lote devuelven `400`. Si un ID válido del lote no existe, devuelve `404`. Cualquier fallo revierte la escritura completa. Todas las operaciones reutilizan `AdminAuthService`: `401` sin sesión y `403` sin permisos administrativos.

## Plan de implementación

1. **Agregar la persistencia.** Crear `migrations/011_agent_messages.sql` con el enum, la tabla y sus restricciones. La migración no carga mensajes iniciales.
2. **Crear el modelo y el servicio.** Agregar `src/models/agent-message.model.ts`, `src/services/agent-messages/agent-message-administration.service.ts` y `src/services/agent-messages/postgres-agent-message-repository.ts`. Reutilizar `withTransaction` para que cada lote confirme todos sus cambios juntos.
3. **Publicar el CRUD.** Crear `src/routes/agent-message-admin.routes.ts`, montar la ruta en `src/app.ts`, conectar el servicio al arranque en `src/main.ts` y documentar los contratos en `src/openapi.ts`.

## Criterios de aceptación

- [ ] Un administrador puede listar, consultar, crear, editar y eliminar mensajes. Las mismas operaciones devuelven `401` sin sesión y `403` sin permisos.
- [ ] La API y la base de datos rechazan valores de `showWhen` distintos de `greeting`.
- [ ] El listado incluye el catálogo `showWhen` aunque no haya mensajes guardados.
- [ ] Se pueden crear varios saludos con la misma posición. La lista mantiene un orden determinista por posición e ID después de cada edición.
- [ ] `POST` y `PATCH` aceptan escrituras individuales y por lote. Un texto vacío, una posición inválida, un PATCH vacío o un ID repetido devuelve `400` sin aplicar cambios parciales.
- [ ] Si el último ID de un PATCH en lote no existe, la respuesta es `404` y los mensajes anteriores conservan sus valores.
- [ ] OpenAPI documenta ambos formatos de creación y ambos modos de actualización.
- [ ] `tests/routes/agent-message-admin.integration.test.ts` verifica el CRUD y la reversión de lotes con PostgreSQL. `pnpm check` pasa.

## Decisiones

- **Lotes atómicos.** El administrador puede reordenar varios mensajes en una sola operación sin dejar posiciones actualizadas a medias.
- **Posición explícita con desempate por ID.** El administrador controla el orden sin renumeración automática ni restricción de unicidad.
- **CRUD primero.** El uso de los mensajes en el chat queda para otra spec. Cuando se integre, `greeting` se activará ante un saludo sin otra petición y los mensajes se enviarán en el orden configurado.

## Qué queda fuera

- Integración con WhatsApp y cambios al saludo actual.
- Otros valores de `showWhen`, estado activo/inactivo y borrado por lote.
