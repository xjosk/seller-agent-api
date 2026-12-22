# SPEC 07 — Bandeja y control de conversaciones de WhatsApp

> **Estado:** Borrador  
> **Fecha:** 2026-12-22  
> **Depende de:** SPEC 05 — Control persistente de conversaciones de WhatsApp  
> **Objetivo:** Permitir que un administrador consulte una conversación y tome o devuelva su control desde el panel existente.

## Alcance

**Incluye:**

- Sección **Conversaciones de WhatsApp** en la navegación del panel, con listado paginado y detalle.
- Modo confirmado por el servidor, motivo e inicio de la pausa, historial de mensajes, historial de cambios de control y envíos en curso.
- Acciones **Tomar control** y **Devolver al bot**, con autorización por negocio, auditoría, deduplicación y control de revisión.
- Fotos y documentos como referencias en el historial: mostrar tipo, origen, hora y leyenda si existe. El operador abre el contenido y envía sus mensajes desde WhatsApp Business.

**Fuera de alcance:** envío de WhatsApp desde el panel, descarga o vista previa de adjuntos, nuevos roles, selector multinegocio, controles generales del número en el panel y reactivación por inactividad.

## Modelo de datos y contrato de API

Reutilizar el modelo de la SPEC 05. La API toma el negocio y el número permitidos desde la configuración autorizada del despliegue y la sesión; no acepta que el cliente de la API elija ese ámbito. Solo el rol administrador existente puede consultar o cambiar estas conversaciones.

| Operación | Contrato |
|---|---|
| `GET /api/admin/whatsapp/conversations` | Listado paginado por cursor: ID interno, etiqueta disponible del consumidor, modo, última actividad y resumen de envíos en curso. |
| `GET /api/admin/whatsapp/conversations/:conversationId` | Modo, revisión, motivo e inicio de pausa, última actividad humana, última devolución, bloqueo operativo del número y número de envíos del agente ya iniciados sin resultado. Mostrar por separado los intentos en estado incierto. |
| `GET /api/admin/whatsapp/conversations/:conversationId/messages` | Historial paginado por cursor con orden interno estable: hora, dirección, origen, tipo, texto o leyenda disponible y estado. No expone credenciales, URLs privadas ni cuerpos de webhooks. |
| `GET /api/admin/whatsapp/conversations/:conversationId/control-history` | Auditoría paginada por cursor: modo anterior y nuevo, revisión, actor, motivo y fecha. |
| `POST /api/admin/whatsapp/conversations/:conversationId/take-control` | Recibe `operationId` y `expectedRevision`. Registra el actor de la sesión y el motivo de toma manual. Devuelve el resultado registrado y el estado confirmado actual. |
| `POST /api/admin/whatsapp/conversations/:conversationId/resume-bot` | Mismo contrato de concurrencia. El bot espera un mensaje nuevo elegible; si el número está bloqueado, la conversación puede quedar en `BOT_ACTIVE`, pero el bloqueo sigue impidiendo la automatización. |

Las consultas y comandos devuelven `401` si no hay sesión, `403` si el usuario no es administrador y `404` si la conversación no existe en el ámbito autorizado. Los comandos devuelven `409` ante una revisión obsoleta o un `operationId` reutilizado con datos diferentes. Reintentar con el mismo ID y los mismos datos recupera el resultado de la operación, sin repetirla ni sobrescribir un cambio posterior. El panel muestra el estado vigente devuelto por la API.

## Plan de implementación

1. Añadir `src/models/whatsapp-conversation-admin.model.ts` y `src/routes/whatsapp-conversation-admin.routes.ts`. Reutilizar `src/services/auth/admin-auth.service.ts` y el repositorio de la SPEC 05 para servir las consultas acotadas al despliegue. Registrar las rutas y sus contratos en `src/app.ts`, `src/main.ts` y `src/openapi.ts`.
2. Conectar los comandos manuales a las transiciones versionadas de la SPEC 05. Extender las pruebas de integración para permisos, ámbito, operaciones repetidas y carreras entre dos operadores o entre un operador y un eco.
3. En `../seller-agent-web`, añadir `lib/features/whatsapp_conversations/data/whatsapp_conversation_repository.dart` y `lib/features/whatsapp_conversations/presentation/whatsapp_conversation_list_page.dart`. Integrar el listado en `lib/core/router/app_router.dart` y `lib/features/dashboard/presentation/widgets/dashboard_navigation.dart` mediante el patrón de navegación existente.
4. Añadir `../seller-agent-web/lib/features/whatsapp_conversations/presentation/whatsapp_conversation_detail_page.dart`. Mostrar el modo y la última actividad confirmados, el historial paginado, la auditoría y el estado de los envíos. Al ejecutar un comando, mantener el estado anterior hasta confirmación. Ante un conflicto, recargar el estado y pedir al operador que vuelva a decidir; no reenviar el comando con una revisión nueva de forma automática.
5. Verificar el recorrido completo desde el panel: tomar control antes de escribir en la app, consultar los mensajes recibidos durante la pausa y devolver el control. Mostrar que el bot espera un nuevo mensaje y que un envío ya iniciado puede terminar. Incorporar el resultado a la validación de piloto de la SPEC 06.

## Criterios de aceptación

- [ ] Un administrador del negocio autorizado puede entrar desde el menú, abrir un chat y consultar sus mensajes y cambios de control.
- [ ] Peticiones sin sesión, sin rol administrador o con IDs de otro ámbito no permiten leer datos ni cambiar el modo.
- [ ] **Tomar control** muestra `HUMAN_ACTIVE` solo tras la confirmación del servidor. Los envíos ya iniciados y los intentos inciertos se distinguen de los trabajos invalidados.
- [ ] **Devolver al bot** muestra el estado confirmado. Los mensajes suprimidos siguen en el historial y el bot espera un mensaje elegible nuevo; un bloqueo del número sigue visible y vigente.
- [ ] Si dos operadores actúan con la misma revisión o llega un nuevo eco antes del comando, el panel muestra el estado actualizado en lugar de sobrescribirlo.
- [ ] Si se pierde la respuesta a un comando y se reintenta con el mismo ID, no aparece otra transición ni otra entrada de auditoría.
- [ ] La lista y el detalle manejan carga, falta de resultados y errores. Los adjuntos se identifican por tipo y leyenda sin exponer contenido descargable.
- [ ] El flujo se comprueba contra la API real en un entorno autorizado antes de habilitar el piloto.

## Decisiones

- **Bandeja y control, con atención desde la app.** El panel coordina la propiedad de la conversación; el operador sigue usando WhatsApp Business para escribir y abrir adjuntos.
- **Administradores del despliegue.** Se reutilizan las sesiones y el rol existente con ámbito limitado al negocio y número piloto.
- **Cambios confirmados y versionados.** El panel refleja la decisión del servidor y deja al operador resolver los conflictos con información actualizada.

## Riesgos

- El modo puede cambiar mientras el operador lee el detalle. Actualizar al abrir y al recuperar el foco, y volver a consultar después de comandos y conflictos. La autorización siempre usa el estado persistente del servidor.
- La confirmación de pausa puede coincidir con un envío iniciado. Mostrar ese envío para que el operador pueda decidir cuándo escribir desde la app.

## Qué queda fuera

Composición de mensajes, vista previa o descarga de adjuntos, nuevos roles, configuración multinegocio, pausa general desde el panel y temporizadores de reactivación.
