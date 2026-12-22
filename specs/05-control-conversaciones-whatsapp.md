# SPEC 05 — Control persistente de conversaciones de WhatsApp

> **Estado:** Aprobado  
> **Fecha:** 2026-12-22  
> **Depende de:** SPEC 01 — Mensajes personalizados por evento  
> **Objetivo:** Permitir que un operador tome y devuelva el control de una conversación de WhatsApp sin perder el historial ni ejecutar trabajos obsoletos del agente.

## Alcance

**Incluye:**

- Una única fuente persistente de modo, revisión y auditoría por negocio, número empresarial y consumidor. El piloto se limita a un negocio y un número por despliegue.
- Historial de mensajes nuevos con autor, dirección, tipo, contenido o referencia y estado de procesamiento. El historial y el contexto previamente guardados por el agente se conservan.
- Recepción duradera de mensajes entrantes y ejecución del agente en segundo plano, con guardas para generación, efectos de negocio y cada envío.
- Operaciones de dominio para tomar y devolver el control. Los ecos de Coexistence y la interfaz del panel se conectan en las SPEC 06 y 07, respectivamente.
- Avisos transaccionales originados por acciones administrativas o sus consecuencias, como pago, rechazo e indisponibilidad. Conservan su flujo actual durante `HUMAN_ACTIVE` y se identifican como `ADMIN_NOTIFICATION` en el historial.

**Fuera de alcance:** reactivación por inactividad, grupos, importación del historial de Meta, operación multinegocio en un mismo despliegue y cambios a las reglas de reservas, pagos o inventario. Resolver «Ver foto» sin número por el último producto visto tampoco forma parte de este cambio.

## Modelo de datos y contrato de dominio

| Estructura propuesta | Datos e invariantes |
|---|---|
| `whatsapp_conversations` | `id`, `business_id`, `phone_number_id`, `customer_id`, `mode`, `revision`, `mode_changed_at`, `mode_changed_by`, `pause_reason`, `resumed_at` y `last_human_message_at`. Clave única por `(business_id, phone_number_id, customer_id)`. La revisión crece de forma monotónica. |
| `whatsapp_conversation_aliases` | Alias tipados `BSUID` y `PHONE` vinculados al consumidor de la conversación. Cada alias validado pertenece como máximo a una identidad dentro de su negocio y número. El hilo existente se vincula cuando la correspondencia es fiable. |
| `whatsapp_conversation_messages` | ID interno, conversación, ID de Meta si existe, dirección, origen `CUSTOMER`, `BOT`, `BUSINESS_APP` o `ADMIN_NOTIFICATION`, tipo, contenido o referencia, hora del proveedor, recepción y decisión de procesamiento. `SUPPRESSED_HUMAN_MODE` es terminal para la automatización de ese mensaje. |
| `whatsapp_conversation_events` | Tipo, clave semántica única dentro del ámbito autorizado, referencia o datos necesarios para recuperación y resultado de procesamiento. Una creación, una edición y un estado de entrega del mismo mensaje son eventos distintos. |
| `whatsapp_agent_jobs` | Conversación, mensaje disparador único, revisión esperada, estado y datos de reclamación y recuperación. Dos workers no pueden ejecutar a la vez el mismo trabajo ni turnos concurrentes de una misma conversación. |
| `whatsapp_agent_attempts` | Identidad estable de cada acción o fragmento, revisión, estado, resultado e ID externo cuando exista. Distingue intentos preparados, iniciados, confirmados, descartados e inciertos. |
| `whatsapp_conversation_control_history` | Modo anterior y nuevo, revisión, actor, motivo, fecha e ID de operación para deduplicar comandos manuales. La transición y su registro se confirman juntos. |

### Máquina de estados

| Estado actual | Evento y condición | Resultado |
|---|---|---|
| Sin estado | Activación del piloto o primera resolución de identidad | Un chat nuevo empieza en `BOT_ACTIVE`. Un chat existente identificable se inicializa en `HUMAN_ACTIVE`. Si no se puede descartar una correspondencia con un chat previo, se guarda lo que pueda atribuirse con certeza y se bloquea la automatización de ese evento hasta resolverlo. |
| `BOT_ACTIVE` | Mensaje nuevo elegible del cliente | Se guarda y se crea un único trabajo para la revisión vigente. |
| `BOT_ACTIVE` | Toma desde el panel o eco nuevo elegible | Pasa a `HUMAN_ACTIVE`, aumenta la revisión e invalida los trabajos previos. |
| `HUMAN_ACTIVE` | Mensaje nuevo del cliente | Se guarda como suprimido y no crea trabajo. |
| `HUMAN_ACTIVE` | Nuevo eco elegible de la app | Conserva el modo, registra actividad y aumenta la revisión. |
| `HUMAN_ACTIVE` | Devolución por un administrador autorizado con revisión vigente | Pasa a `BOT_ACTIVE`, aumenta la revisión, limpia el motivo de pausa y registra la devolución. Espera un mensaje nuevo elegible. |
| Cualquiera | Comando repetido, evento duplicado, estado de entrega, edición, eliminación o historial | Sin cambio de modo. Un comando repetido con el mismo ID y datos recupera su resultado; una nueva solicitud para el mismo modo no agrega otra transición. |

Las tomas y devoluciones manuales exigen autorización y revisión esperada. Un ID de operación reutilizado con datos diferentes o una revisión obsoleta se rechaza. Un bloqueo general del número es una condición adicional de autorización: no modifica los modos individuales.

## Plan de implementación

1. Crear `migrations/013_whatsapp_conversation_control.sql` y `src/services/whatsapp/postgres-whatsapp-conversation-control-repository.ts`. Añadir restricciones, transiciones auditadas y materialización idempotente del estado para chats existentes. Verificar tanto una actualización desde la migración `012` como una base vacía. Mantener la activación del piloto deshabilitada.
2. Adaptar `src/routes/whatsapp-webhook.routes.ts`, `src/services/whatsapp/whatsapp-webhook.service.ts`, `src/app.ts` y `src/main.ts`. En el flujo nuevo, confirmar la recepción solo tras persistir el evento, la decisión de procesamiento y el trabajo, cuando corresponda. Reutilizar los patrones de trabajo duradero y recuperación del repositorio de reservas; no agregar infraestructura de colas.
3. Conectar el worker en `src/services/whatsapp/whatsapp-agent-jobs.ts`. Autorizar antes de invocar al agente y serializar turnos por conversación entre instancias. La generación no retiene el bloqueo de control. Usar la revisión para cancelar el trabajo de forma lógica y propagar la cancelación cuando sea posible.
4. Aplicar la guarda a `src/services/whatsapp/whatsapp-conversation.service.ts`, `src/services/whatsapp/whatsapp-payment-report.service.ts` y a sus repositorios de catálogo y reservas. Cubrir las escrituras de selección, reservas y comprobantes, incluso las rutas deterministas que no pasan por el modelo. Cuando la escritura y el control comparten PostgreSQL, validar autorización dentro de la transacción de negocio. Verificar antes de iniciar efectos externos y reconciliar recursos temporales que no queden asociados tras una invalidación.
5. Centralizar el despacho automático en el límite de `src/services/whatsapp/whatsapp-message.service.ts`. Persistir la intención antes del intento y serializar la autorización final con la toma de control en el último punto controlable antes de iniciar la llamada; no mantener el bloqueo mientras se espera a Meta. Validar cada fragmento y volver a validar el envío de una foto tras preparar su medio. No reenviar a ciegas un intento iniciado de resultado incierto. Mantener separados los avisos administrativos de `src/services/reservations/whatsapp-reservation-jobs.ts` y registrarlos con su origen.
6. Integrar la conservación de contexto en `src/services/conversation/conversation.service.ts`. El handoff no invoca `deleteThread`; preservar el vínculo con el hilo anterior y la selección vigente cuando la identidad sea fiable. Impedir que una generación descartada quede como respuesta enviada en el contexto usado por el siguiente turno. Incorporar lo dicho durante la atención humana como contexto, sin convertirlo en trabajo pendiente.
7. Conectar métricas de transiciones, supresión, cancelación, despachos obsoletos e intentos inciertos en `src/main.ts`. Registrar identificadores internos y resultados, sin copiar contenido personal a los logs. Dejar el flujo preparado para activación únicamente tras los controles de las SPEC 06 y 07.

## Criterios de aceptación

- [ ] Las migraciones conservan las reservas, los perfiles, las selecciones y los hilos previos. Reiniciar no pierde modo, revisión, auditoría ni deduplicación.
- [ ] El estado de una conversación no afecta a otra del mismo número ni mezcla identidades con otro número o negocio.
- [ ] Un mensaje elegible en `BOT_ACTIVE` genera un trabajo. En `HUMAN_ACTIVE`, un mensaje o comprobante queda en el historial sin respuesta ni registro automático de evidencia.
- [ ] Los avisos administrativos de pago, rechazo e indisponibilidad conservan el comportamiento existente durante la atención humana y se distinguen en el historial.
- [ ] Con dos workers y un mismo evento solo se crea un trabajo. Una recuperación no duplica acciones ni envíos ya confirmados.
- [ ] Pruebas con barreras reproducen la toma de control durante generación, antes del despacho de un intento preparado, entre fragmentos y antes de una escritura de negocio. Ninguna operación nueva de la revisión obsoleta se inicia.
- [ ] Un envío ya iniciado puede terminar y queda trazado como potencial solapamiento. Un efecto de negocio ya confirmado permanece y no se repite ni se revierte por el handoff.
- [ ] Un timeout de Meta se registra como incierto y no se reenvía a ciegas. Si no se puede leer el control persistente, no se autorizan envíos ni efectos del agente.
- [ ] Tras devolver el control, no se reencolan mensajes suprimidos ni trabajos anteriores. La respuesta descartada no aparece como enviada.
- [ ] Si el cliente vio el detalle del producto 3 antes del handoff y escribe **«Foto del 3»** en un nuevo turno elegible, se conserva la referencia si la selección sigue vigente. **«Ver foto»** conserva el comportamiento actual de aclaración cuando hay una selección vigente y no se especifica el número.

## Decisiones

- **PostgreSQL como autoridad y cola duradera.** La coordinación local puede optimizar la ejecución, pero no autoriza efectos ni sustituye la revisión.
- **Invalidar trabajo, conservar conversación.** Una petición pendiente no se reanuda al devolver el control; una petición nueva puede usar el historial y la selección que sigan vigentes.
- **Inicialización conservadora.** Migración incremental, chats existentes identificables en modo humano y revisión de identidades ambiguas antes de automatizar.
- **Separar avisos administrativos de acciones del agente.** El handoff no cambia las consecuencias de decisiones tomadas por los administradores.

## Riesgos

- El checkpoint del agente puede actualizarse durante una generación que luego se invalida. Usar el historial de mensajes e intentos confirmados para distinguir lo que se generó de lo que realmente se mostró al cliente.
- La llamada a Meta cruza una frontera externa. El estado local distingue preparación, inicio y resultado incierto; no promete entrega única ni ausencia total de solapamiento.

## Qué queda fuera

Ecos y piloto físico de Coexistence (SPEC 06), interfaz del operador (SPEC 07), retorno automático, importación de historial, grupos y cambios al flujo de catálogo o reservas ajenos al handoff.
