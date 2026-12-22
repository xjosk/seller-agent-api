# Plan de implementación: Human Handoff para un agente de WhatsApp

## 1. Objetivo

Implementar un mecanismo de transferencia de control por conversación entre un agente automatizado y los operadores que atienden desde WhatsApp Business o desde el panel administrativo existente.

El negocio debe conservar su número actual mediante WhatsApp Coexistence. Cuando un operador intervenga, el agente debe dejar de responder y de ejecutar acciones de negocio para esa conversación, sin perder el historial. Otros consumidores deben seguir recibiendo atención automatizada con normalidad.

**Este documento es una instrucción para un agente de desarrollo, no una implementación ni una elección de stack.** Adapta los nombres, patrones, persistencia, mecanismos de concurrencia y componentes a la arquitectura existente. No introduzcas infraestructura ni dependencias innecesarias.

## 2. Alcance y premisas

- Reutilizar la integración Cloud API, el webhook y el agente existentes.
- Integrar la detección de mensajes salientes enviados desde WhatsApp Business (`smb_message_echoes`), además de los mensajes entrantes (`messages`).
- Mantener una única fuente de verdad persistente sobre quién controla cada conversación.
- Incorporar control manual desde el panel y, opcionalmente, reactivación por inactividad configurable.
- Preservar mensajes entrantes y salientes, incluidos los enviados durante la atención humana.
- Proteger las respuestas pendientes y las herramientas del agente con efectos de negocio (reservas, cambios de inventario, etc.).
- No cambiar el número telefónico sin autorización ni modificar el comportamiento de reservas, pagos o inventario fuera del alcance de este cambio.
- Este plan cubre conversaciones individuales; no supone soporte para grupos.

### Requisitos previos de Meta

1. Confirmar que el número del negocio puede operar simultáneamente en WhatsApp Business y Cloud API mediante Coexistence. Una conexión convencional a Cloud API no implica que esta capacidad esté habilitada.
2. Si aún no está conectado, utilizar el flujo de Embedded Signup para cuentas existentes de WhatsApp Business, con los permisos y requisitos de proveedor que Meta exige. Coordinar el onboarding con el propietario de la cuenta.
3. Verificar la suscripción de la aplicación y de la cuenta a los webhooks correspondientes, en particular `messages` y `smb_message_echoes`, y revisar los demás eventos requeridos por Coexistence según la documentación vigente.
4. Probar con un número autorizado que se reciben mensajes entrantes y ecos de mensajes enviados desde la app y desde los dispositivos vinculados compatibles.
5. No activar el handoff automático en producción mientras no se valide que estos eventos se reciben correctamente. Si se detecta una desconexión o degradación, aplicar la estrategia de contingencia descrita más adelante.

La sincronización de historial previo, si se autoriza, es una operación distinta del procesamiento de mensajes nuevos. No usar eventos de sincronización histórica para activar el bot, tomar control ni crear reservas.

## 3. Reglas de negocio obligatorias

1. Cada conversación tiene exactamente un modo de operación: `BOT_ACTIVE` o `HUMAN_ACTIVE`.
2. Una conversación nueva utiliza el modo predeterminado configurado para el negocio.
3. Cuando llega un mensaje saliente nuevo desde WhatsApp Business, tratarlo como intervención del negocio y transferir el control a `HUMAN_ACTIVE`. Si la conversación ya estaba en ese modo, registrar la actividad y renovar el plazo de pausa si corresponde.
4. Un mensaje entrante del consumidor **nunca** devuelve por sí solo el control al bot.
5. Durante `HUMAN_ACTIVE`, almacenar todos los mensajes, pero no generar respuestas automáticas ni iniciar herramientas del agente con efectos de negocio.
6. Una intervención humana invalida los trabajos automatizados pendientes de esa conversación, incluso aquellos que habían comenzado a consultar al modelo.
7. El operador debe poder tomar y devolver explícitamente el control desde el panel. Toda transición debe ser auditable y estar autorizada.
8. Reactivar el bot no significa responder automáticamente a mensajes antiguos acumulados durante el modo humano. Por defecto, el agente espera un nuevo mensaje elegible posterior a la reactivación. No reprocesar mensajes suprimidos.
9. Los estados de entrega/lectura de Meta, la importación de historial, las ediciones y eliminaciones de mensajes existentes no deben generar respuestas ni tomas de control nuevas.
10. Los mensajes enviados por el propio agente no cuentan como intervenciones humanas.
11. No pedir al LLM que decida si tiene permitido responder: esa autorización es responsabilidad determinista del backend.
12. La intervención en una conversación no modifica las demás conversaciones ni otros números del mismo negocio.

**Política conservadora:** un eco identifica el origen en la aplicación del negocio, no garantiza que lo haya escrito personalmente un operador (podría ser una respuesta automática de la propia app). Tratar todos los mensajes nuevos de ese origen como intervención, salvo que exista una clasificación fiable. Revisar las respuestas automáticas configuradas en WhatsApp Business durante el despliegue.

## 4. Modelo conceptual de datos

Adaptar las siguientes propiedades a las entidades existentes. Los nombres son ilustrativos.

### Conversación

| Campo | Propósito |
|---|---|
| conversationId | Identificador interno estable. |
| businessId / tenantId | Negocio propietario de la conversación. |
| phoneNumberId | Identificador del número empresarial en Meta. |
| customerId | Identificador normalizado del consumidor dentro del negocio. |
| mode | BOT_ACTIVE o HUMAN_ACTIVE. |
| revision | Versión monotónica de control; permite invalidar trabajos obsoletos. |
| lastHumanMessageAt | Última actividad saliente del operador observada. |
| pausedUntil | Fecha de expiración opcional; nulo significa pausa manual. |
| modeChangedAt | Momento de la última transición. |
| modeChangedBy | Operador, eco, temporizador o sistema. |
| pauseReason | Motivo de la pausa. |
| resumedAt | Momento de la última devolución explícita o automática de control. |

La identidad debe estar acotada por negocio, número empresarial y consumidor. Usar los identificadores BSUID (`user_id`, `from_user_id` o `to_user_id`, según el evento) cuando estén disponibles; vincular los alias telefónicos de forma fiable, sin asumir que siempre existe un número ni que puede usarse como ID global. No crear conversaciones duplicadas para una misma persona cuando se actualicen sus identificadores.

### Mensaje

Conservar un ID interno, ID de Meta cuando exista, conversación, dirección (entrante/saliente), origen (consumidor/bot/app del negocio/panel/histórico), contenido y tipo, marca temporal del proveedor, fecha de recepción y estado de procesamiento. El origen histórico puede mantenerse como un atributo separado de la dirección y del autor.

Los mensajes entrantes suprimidos por atención humana permanecen en el historial; marcar su decisión de procesamiento, por ejemplo, `SUPPRESSED_HUMAN_MODE`. No eliminarlos.

### Evento, trabajo automatizado e historial de control

- Evento recibido: clave de deduplicación, tipo, identidad del proveedor, estado de procesamiento y datos necesarios para recuperación.
- Trabajo del agente: conversación, mensaje desencadenante, revisión esperada, estado y clave de idempotencia.
- Intento de envío/acción: identificador estable, revisión esperada, estado, identificador externo y resultado, cuando exista.
- Auditoría: conversación, estado anterior y nuevo, actor, motivo, revisión y fecha.

Crear restricciones equivalentes a unicidad para la identidad de conversación, los mensajes y las operaciones procesadas. No asumir que un ID de mensaje basta para distinguir una creación de sus ediciones, eliminaciones o estados de entrega: usar una clave de evento adecuada a su semántica.

## 5. Máquina de estados

| Estado actual | Evento | Estado resultante | Efecto |
|---|---|---|---|
| BOT_ACTIVE | Mensaje entrante nuevo elegible | BOT_ACTIVE | Registrar y programar respuesta. |
| BOT_ACTIVE | Eco nuevo desde la app del negocio | HUMAN_ACTIVE | Registrar, aumentar revisión, invalidar trabajos. |
| BOT_ACTIVE | Operador toma control desde panel | HUMAN_ACTIVE | Aumentar revisión, invalidar trabajos. |
| HUMAN_ACTIVE | Mensaje entrante nuevo | HUMAN_ACTIVE | Registrar sin ejecutar agente. |
| HUMAN_ACTIVE | Nuevo mensaje del negocio | HUMAN_ACTIVE | Registrar y actualizar actividad/expiración; invalidar trabajos obsoletos. |
| HUMAN_ACTIVE | Operador devuelve control | BOT_ACTIVE | Aumentar revisión, limpiar pausa, esperar un nuevo mensaje. |
| HUMAN_ACTIVE | Expiración válida y habilitada | BOT_ACTIVE | Aumentar revisión, limpiar pausa, esperar un nuevo mensaje. |
| Cualquiera | Duplicados, estados de entrega, histórico, edit/revoke | Sin cambio | Procesar únicamente su efecto correspondiente. |

La transición, la auditoría y la invalidación lógica (incremento de revisión) deben ser atómicas dentro del almacenamiento. La cancelación física de trabajos puede ser posterior y es una optimización: nunca sustituye la validación de autorización.

## 6. Procesamiento de webhooks

### 6.1 Ingesta

- Validar autenticidad del webhook conforme al mecanismo de firma de Meta y resolver el número/WABA hacia el negocio autorizado.
- Separar cada evento de un payload que contenga varias entradas o cambios.
- Persistir de forma duradera o encolar de forma fiable antes de confirmar la recepción. Evitar ejecutar el LLM dentro de la petición HTTP.
- Normalizar los eventos y procesar reintentos idempotentemente.
- Excluir mensajes inválidos, desconocidos o no procesables de cualquier automatización y registrarlos para diagnóstico.

### 6.2 Mensajes del consumidor

```text
ON CustomerMessageReceived(event):
    IN ATOMIC_OPERATION_BY_CONVERSATION:
        if alreadyProcessed(event):
            return

        conversation = resolveOrCreateConversation(event)
        storeMessage(event)

        if conversation.mode != BOT_ACTIVE:
            markSuppressed(event)
        else if not isEligibleNewInbound(event, conversation):
            markNotEligible(event)
        else:
            createUniqueAgentJob(
                conversation.id,
                triggerMessageId = event.messageId,
                expectedRevision = conversation.revision
            )

        markProcessed(event)
```

La persistencia del mensaje, el registro idempotente y la programación duradera del trabajo deben completarse coherentemente. Si se usa una cola externa, emplear un mecanismo equivalente a una bandeja de salida transaccional o recuperación reconciliable.

### 6.3 Eco de la app del negocio

El campo `smb_message_echoes` contiene `value.message_echoes`. Cada mensaje puede identificar al destinatario por `to_user_id` y, cuando está disponible, `to`. Resolver la conversación por el destinatario y el `metadata.phone_number_id`, no por el remitente (que es el negocio).

```text
ON BusinessAppMessageEcho(event):
    IN ATOMIC_OPERATION_BY_CONVERSATION:
        if alreadyProcessed(event):
            return

        conversation = resolveOrCreateConversation(event)
        storeOutboundMessage(event, origin = BUSINESS_APP)

        if isNewBusinessMessage(event):
            if isProvablyOlderThanExplicitResume(event, conversation):
                recordLateHistoricalEcho(event)
            else:
                conversation.mode = HUMAN_ACTIVE
                conversation.revision += 1
                updateHumanActivityAndPauseDeadline(conversation, event)
                save(conversation)
                auditControlChange(conversation, reason = BUSINESS_APP_MESSAGE)

        markProcessed(event)

    requestCancellationOfStaleAutomation(conversation.id)
```

No reenvíes el eco: describe una acción ya realizada por el negocio. Las ediciones y eliminaciones deben actualizar el mensaje referenciado sin convertirlo en mensaje nuevo.

### 6.4 Eventos retrasados y fuera de orden

- Distinguir tiempo del proveedor, tiempo de recepción y orden interno; no confiar únicamente en el orden de entrega.
- Nunca retroceder la última actividad humana ni acortar la pausa debido a un eco antiguo.
- Si existe evidencia fiable de que un mensaje ocurrió antes de una devolución de control, conservarlo sin reabrir la pausa. No deducir ese orden comparando relojes no sincronizados ni asumir que el timestamp del webhook es el instante de envío.
- Si el orden respecto a una reactivación es ambiguo, dar prioridad conservadora al humano y registrar el conflicto para revisión.
- Ante un mensaje entrante tardío, comprobar si pertenece al intervalo humano o si es posterior a la reactivación; cuando no pueda determinarse con fiabilidad, no generar respuesta automática.
- Deduplicar el mismo eco aunque se reciba después de una reactivación.

## 7. Concurrencia y efectos de negocio

Este es un requisito crítico: el consumidor puede escribir, el LLM comenzar a responder y el operador intervenir antes de que termine la generación.

### 7.1 Serialización y autorización

Utilizar operaciones atómicas por conversación mediante los mecanismos disponibles en el stack: transacción, actualización condicional/versionada, bloqueo distribuido correctamente implementado o coordinador de trabajos. No confiar en locks locales si existen múltiples instancias.

Serializar las decisiones de handoff y la autorización final de acciones. No bloquear la recepción de ecos mientras el LLM genera respuestas. Una cola por conversación puede servir para ordenar operaciones breves, no para impedir que la intervención humana invalide una generación larga.

```text
ON AgentJob(job):
    if not isAuthorized(job.conversationId, job.expectedRevision):
        markCancelled(job)
        return

    response = generateResponse(
        conversationHistory,
        cancellationSignal,
        authorizationGuardForTools
    )

    result = reserveOutboundAttemptAtomically(
        jobId = job.id,
        requiredMode = BOT_ACTIVE,
        requiredRevision = job.expectedRevision
    )

    if result != AUTHORIZED:
        markCancelled(job)
        return

    dispatchOutboundAttempt(result.attemptId)
```

El despachador debe volver a comprobar la autorización en el último punto controlable antes de invocar la Cloud API. Una autorización o intento creado previamente no es permiso permanente para enviar. Invalidar los intentos aún no enviados al tomar control.

Toda operación automatizada debe pasar por este guard; no permitir rutas alternativas que envíen a Meta directamente. Las respuestas de varios fragmentos requieren una validación por fragmento.

### 7.2 Herramientas que modifican datos

Aplicar la misma comprobación de modo y revisión antes de ejecutar herramientas con efectos externos o persistentes (crear una reserva, confirmar un pedido, actualizar inventario, etc.). Cuando el efecto y el estado compartan una frontera transaccional, verificar la autorización dentro de la transacción de negocio.

Cada operación debe contar con idempotencia y trazabilidad. La cancelación de una generación no revierte efectos ya confirmados. Si una acción se completó antes del handoff, conservar el resultado para que el operador continúe con contexto; no cancelar automáticamente una reserva válida ni revertir una operación irreversible.

### 7.3 Límite de consistencia

Meta y la aplicación nativa de WhatsApp son sistemas externos. El webhook puede recibirse cuando el envío ya fue iniciado, incluso si el operador escribió primero. No existe una transacción atómica entre el envío humano en el teléfono y el envío automatizado a Meta. Por tanto, no prometer cero respuestas simultáneas.

Mitigar con procesamiento prioritario de ecos, validación final, cancelación de trabajos y control explícito desde el panel. Una espera corta configurable antes de responder puede reducir algunas colisiones, pero no es una garantía y añade latencia.

Para casos que requieran exclusividad antes de responder, instruir al operador a tomar el control en el panel y esperar confirmación de la pausa. Mostrar si existen envíos en curso. Los envíos ya iniciados pueden finalizar.

### 7.4 Reintentos y recuperación

- No reintentar una respuesta obsoleta después de transferir el control, incluso si posteriormente vuelve a activarse el bot.
- Tratar el resultado de una llamada a Meta que termina en timeout como incierto: reconciliar con eventos o identificadores externos si es posible antes de reenviar. No asumir envío exactamente una vez ni inventar una clave de idempotencia aceptada por Meta.
- Persistir intención, resultado y revisión de los intentos para recuperación tras reinicios.
- Si se pierde acceso al estado de control persistente, fallar de manera conservadora: no enviar ni ejecutar efectos de negocio.
- En caso de desconexión o pérdida confirmada/recurrente de ecos, deshabilitar la automatización del número afectado y notificar al operador hasta validar la integración nuevamente.

## 8. Devolución del control y panel administrativo

Implementar una política híbrida configurable:

- **Manual (valor inicial recomendado):** el operador devuelve el control explícitamente.
- **Automática (opcional, desactivada por defecto):** si el negocio la habilita, permitir volver a BOT_ACTIVE después de un periodo configurable de inactividad. Valor sugerido inicial: 30 minutos, sujeto a aprobación del negocio.

La pausa automática debe extenderse con cada nueva intervención humana. No reactivar mientras haya mensajes del consumidor pendientes de atención humana, una pausa manual indefinida o un problema de sincronización conocido. Si el producto no puede determinar que la conversación quedó atendida, conservar la pausa hasta liberación manual.

Al ejecutar el temporizador, comprobar atómicamente que el modo, revisión, plazo y demás condiciones siguen siendo los esperados. Un temporizador antiguo no puede levantar una pausa más reciente.

Exponer operaciones del dominio equivalentes a:

- Consultar estado actual de la conversación.
- Tomar control humano (opcionalmente indefinido).
- Devolver control al agente.
- Consultar historial de mensajes y de transferencias.
- Configurar política de reactivación por negocio.

El panel debe mostrar responsable actual, motivo, inicio de pausa, plazo si existe y acciones pertinentes. Reflejar el estado confirmado por el servidor y no solo el estado optimista de la interfaz. Aplicar autenticación, autorización por negocio y permisos de operador. Resolver comandos repetidos de manera idempotente y evitar sobreescritura silenciosa de cambios recientes.

La funcionalidad automática de WhatsApp Business que no depende de nuestro servidor (por ejemplo, respuestas propias de la app) queda fuera de este control.

## 9. Secuencia de implementación para el agente de desarrollo

- [ ] **Fase 1 — Inspección:** identificar webhook existente, lógica de envío, persistencia de conversaciones, herramientas del agente, cola/worker, estrategia de concurrencia y panel. Documentar los puntos de entrada que deben protegerse y verificar precondiciones de Meta.
- [ ] **Fase 2 — Dominio y persistencia:** incorporar modo, revisión, identidad, origen de mensajes y auditoría. Crear migración compatible con datos existentes y política de inicialización explícita.
- [ ] **Fase 3 — Integración de eventos:** añadir clasificación y persistencia idempotente de ecos; distinguir mensajes, estados, cambios e histórico. Implementar transición automática al modo humano.
- [ ] **Fase 4 — Guard del agente:** validar autorización antes de generación, por herramienta con efectos y antes de cada envío. Incluir cancelación y recuperación de trabajos e intentos obsoletos.
- [ ] **Fase 5 — Panel:** implementar consultas y comandos manuales autorizados. Registrar el actor y mostrar el estado real de la conversación.
- [ ] **Fase 6 — Reactivación opcional:** implementar política temporal solo si se habilita y existen condiciones seguras para devolver el control. Probar renovaciones y temporizadores obsoletos.
- [ ] **Fase 7 — Pruebas y observabilidad:** ejecutar la matriz de pruebas, instrumentar métricas, alertas y auditoría; probar con dos consumidores y un número autorizado en Coexistence.
- [ ] **Fase 8 — Despliegue:** habilitar mediante una configuración por negocio o número; comenzar con piloto. Verificar recepción de eventos y controles manuales antes de habilitar el agente. Preservar una opción de pausar automatización global del número durante contingencias.

Mantener los contratos existentes cuando sea posible. No realizar refactors ajenos. Si se detecta una restricción de la arquitectura, informar el impacto y proponer la alternativa mínima antes de introducir cambios estructurales.

## 10. Matriz de pruebas y criterios de aceptación

| Escenario | Resultado esperado |
|---|---|
| Consumidor escribe en BOT_ACTIVE | Se persiste y puede generar una respuesta elegible. |
| Operador escribe desde WhatsApp Business | La conversación pasa a HUMAN_ACTIVE; el mensaje queda en el historial. |
| Consumidor vuelve a escribir | Se persiste, sin respuesta ni herramientas automatizadas. |
| Eco mientras el LLM está generando | El resultado obsoleto no se envía. |
| Eco antes del despacho de un intento ya preparado | El intento se invalida y no se despacha. |
| Eco cuando el envío externo ya inició | Se registra el posible solapamiento y no se envían nuevos fragmentos obsoletos. |
| Dos workers intentan responder al mismo evento | No se crean dos trabajos/operaciones equivalentes ni envíos concurrentes duplicados desde el sistema. |
| Eco repetido después de reactivación | No vuelve a pausar por el mismo evento. |
| Webhook con varios mensajes | Se clasifican individualmente; ningún mensaje elegible se pierde. |
| Eco retrasado, edición, eliminación o histórico | Se conserva el historial sin disparar indebidamente nuevas respuestas; orden incierto tratado de forma conservadora. |
| Otra conversación del mismo negocio | Su modo y automatización no cambian. |
| Otro negocio/número con mismo consumidor | No se mezclan estados ni historial. |
| Herramienta pendiente después del handoff | No inicia un efecto nuevo si ya no está autorizada. |
| Herramienta ya confirmada antes del handoff | Se conserva y se muestra su resultado; no se repite ni revierte por defecto. |
| Reactivación manual | El agente espera el siguiente mensaje elegible, sin responder al tráfico suprimido. |
| Temporizador vencido tras renovar pausa | No cambia el estado utilizando un plazo obsoleto. |
| Reinicio del servidor | El modo, revisión, auditoría y deduplicación sobreviven. |
| Timeout de envío a Meta | Se registra estado incierto; no se reenvía ciegamente. |
| Evento sin número pero con BSUID | Se resuelve correctamente sin crear una identidad duplicada. |
| Operador no autorizado | Se rechaza el cambio de control. |
| Fallo de almacenamiento / desconexión conocida | El agente falla de forma conservadora según la política definida. |

Incluir pruebas unitarias de transiciones, pruebas de integración de persistencia/webhooks y pruebas de concurrencia deterministas con barreras o simulaciones de intercalado, además de pruebas físicas de Coexistence. Verificar el camino completo, incluyendo el panel.

## 11. Observabilidad, despliegue y definición de terminado

Registrar, sin exponer datos personales innecesarios:

- Latencia de procesamiento de ecos y cambios de modo.
- Cantidad de handoffs automáticos/manuales y reactivaciones.
- Decisiones de supresión, respuestas canceladas y envíos descartados por revisión obsoleta.
- Intentos en estado incierto, fallos de webhooks y trabajos repetidos.
- Respuestas automatizadas iniciadas o completadas cerca de una intervención humana, para investigar posibles colisiones.

Considerar terminado el trabajo cuando la matriz de pruebas esté cubierta, existan migraciones compatibles, los eventos de Meta se hayan comprobado en un entorno autorizado y ningún flujo automatizado pueda omitir los guards. Documentar configuración, recuperación, limitaciones y decisiones pendientes.

Al entregar, el agente implementador debe presentar:

1. Resumen de cambios y componentes afectados.
2. Migraciones y configuración necesarias.
3. Máquina de estados y estrategia real de concurrencia adoptada.
4. Resultados de las pruebas ejecutadas y pruebas pendientes.
5. Precondiciones de Meta que todavía requieran verificación o acción del propietario.
6. Limitaciones y procedimiento de pausa/rollback seguro. El rollback no debe volver a habilitar un bot sobre conversaciones que estaban en modo humano.

## 12. Decisiones configurables y fuentes

Estas son propuestas de diseño, no imposiciones del proveedor: nombres de estados/campos, modo inicial por negocio, plazo de 30 minutos, reactivación automática desactivada inicialmente, y no reproducir mensajes antiguos. Validar estas políticas con el negocio. Los contratos y la arquitectura concretos deben adaptarse al repositorio sin elegir de antemano lenguaje, framework, motor de base de datos, proveedor de LLM ni sistema de colas.

Documentación oficial de Meta consultada como referencia para la integración:

- [Onboard WhatsApp Business app users (Coexistence)](https://developers.facebook.com/documentation/business-messaging/whatsapp/embedded-signup/onboarding-business-app-users)
- [Webhook smb_message_echoes](https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/reference/smb_message_echoes/)
- [Webhook messages](https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/reference/messages)
- [Business-scoped user IDs](https://developers.facebook.com/documentation/business-messaging/whatsapp/business-scoped-user-ids)

Consultar los contratos y versiones vigentes al implementar. No asumir que el número existente admite Coexistence antes de comprobarlo.
