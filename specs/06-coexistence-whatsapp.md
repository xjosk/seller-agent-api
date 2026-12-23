# SPEC 06 — Handoff por ecos de WhatsApp Business Coexistence

> **Estado:** Aprobado  
> **Fecha:** 2026-12-22  
> **Depende de:** SPEC 05 — Control persistente de conversaciones de WhatsApp  
> **Objetivo:** Pausar al agente cuando el negocio envíe un mensaje nuevo desde WhatsApp Business, conservando el número y el historial de la conversación.

## Alcance

**Incluye:**

- Ingesta firmada y duradera de eventos del número y WABA autorizados. Clasificación individual en lotes y tratamiento idempotente de mensajes, ecos, estados, ediciones, eliminaciones e históricos.
- Resolución por identidad interna de la conversación a partir del destinatario del eco y de los alias verificados del consumidor.
- Validación física del número actual y de dispositivos vinculados compatibles. El propietario autoriza la prueba y el equipo técnico verifica los eventos, recibe alertas y opera la pausa general.
- Activación de un piloto de un negocio y un número por despliegue. Los controles manuales de la SPEC 07 son un requisito de activación, aunque el desarrollo de ambas specs puede avanzar en paralelo.

**Fuera de alcance:** cambio de número, incorporación de otros negocios desde el producto, grupos, importación retroactiva del historial, retorno por inactividad y control sobre las respuestas automáticas propias de la app.

## Modelo de datos y contrato de eventos

Reutilizar las conversaciones, alias, eventos, mensajes, trabajos, intentos y auditoría de la SPEC 05. El estado operativo persistente del número en `whatsapp_number_automation` distingue piloto sin validar, habilitado y bloqueado. Guarda negocio, WABA, número, versión operativa, motivo, actor y fecha del último cambio. Cada nuevo trabajo o intento del agente guarda la versión operativa esperada. Bloquear o rehabilitar el número incrementa esa versión e invalida los trabajos e intentos pendientes de la anterior, aunque la revisión de la conversación no haya cambiado.

| Evento | Identidad y efecto |
|---|---|
| Mensaje nuevo del consumidor (`messages`) | Resolver por el remitente usando el `phone_number_id` del cambio y el BSUID o alias telefónico verificado. Un evento con BSUID sin teléfono válido puede resolverse sin exigir número personal. |
| Eco nuevo de negocio (`smb_message_echoes`, `value.message_echoes`) | Resolver por el destinatario `to_user_id` o `to` y el `metadata.phone_number_id`. Registrar `BUSINESS_APP`; tratarlo como intervención humana aunque pueda proceder de una automatización de la app. |
| Mensaje propio del agente o estado de entrega | Correlacionar por identificador del proveedor y semántica del evento. Actualizar el intento o mensaje cuando corresponda; no tomar control. |
| Edición, eliminación e histórico | Aplicar solo el efecto correspondiente sobre la referencia existente o registrar el evento para diagnóstico. Nunca crear trabajo ni transferir el control por estos eventos. |

### Eventos retrasados y fuera de orden

- Registrar por separado la hora de proveedor, la recepción y el orden interno. Un eco duplicado sigue siendo duplicado después de devolver el control.
- Si hay evidencia fiable de que un eco nuevo ocurrió antes de la devolución, conservarlo sin reabrir la pausa. Si el orden es ambiguo, registrar el conflicto y conservar o tomar el control humano. La última actividad humana no puede retroceder.
- Un entrante posterior a la devolución solo se automatiza si se puede acreditar que es nuevo y posterior al intervalo humano. Si el orden es incierto, guardarlo como no elegible. Validar el criterio de orden con las garantías disponibles del proveedor durante el piloto; no inferirlo únicamente de la llegada ni comparar relojes sin una relación validada.

## Plan de implementación

1. Verificar con la documentación vigente de Meta la elegibilidad del número, el flujo de Embedded Signup, los permisos, las suscripciones de aplicación y cuenta y los contratos de eventos y BSUID. Coordinar con el propietario el onboarding, si hace falta, y revisar las respuestas automáticas de su app antes del piloto.
2. Adaptar `src/models/whatsapp-webhook.model.ts`, `src/routes/whatsapp-webhook.routes.ts` y `src/services/whatsapp/whatsapp-webhook.service.ts`. Conservar la verificación de firma del cuerpo original, validar el WABA y número del cambio y clasificar cada evento por separado. Un evento desconocido o inválido se registra de forma segura y no descarta los eventos válidos del mismo lote.
3. Extender `src/services/whatsapp/postgres-whatsapp-conversation-control-repository.ts` con resolución de alias y deduplicación por identidad semántica del evento. Vincular teléfono y BSUID solo con evidencia fiable. Registrar el eco, el cambio de control, la revisión y la auditoría en una transacción, priorizando la ingesta de ecos sin esperar a generaciones en curso.
4. Añadir `migrations/014_whatsapp_number_automation.sql` y conectar el estado operativo en `src/main.ts` y en las guardas de la SPEC 05. Registrar latencia de ecos, conflictos de orden, fallos de ingesta y posibles solapamientos. Exponer al equipo técnico el procedimiento para bloquear el número y alertar cuando se confirme una degradación.
5. Documentar en `README.md` la configuración por despliegue, cómo validar las suscripciones, quién autoriza la prueba, cómo revalidar después de una desconexión y cómo aplicar un rollback. El rollback empieza por bloquear la automatización del número; si la versión anterior no respeta ese bloqueo, mantener el procesamiento del agente detenido antes de reemplazarla. Conservar el control persistente y la auditoría.
6. Ejecutar el piloto con un número autorizado y dos consumidores. Verificar mensajes entrantes, ecos desde la app y dispositivos vinculados compatibles, transiciones manuales de la SPEC 07 y pausa general con recuperación. Habilitar en producción solo después de esa validación y del visto bueno del propietario.

## Criterios de aceptación

- [ ] Una firma inválida o un WABA/número ajeno no registra mensajes procesables, no cambia el control y no crea trabajos.
- [ ] Un lote mixto conserva todos los eventos válidos. Si falla la persistencia necesaria, la recepción no se confirma como correcta y el reintento no duplica lo ya registrado.
- [ ] Un eco nuevo de la app pausa solo la conversación de su destinatario, aparece una vez en el historial y no se reenvía. El segundo consumidor mantiene la automatización.
- [ ] Un mensaje sin teléfono pero con BSUID resuelve la identidad. Una actualización de alias demostrable conserva el chat; un conflicto no fusiona identidades ni inicia automatización.
- [ ] Repetir el mismo eco después de devolver el control no vuelve a pausar. Editar, eliminar, importar histórico o actualizar un estado de entrega no dispara una transición ni una respuesta.
- [ ] Un eco demostrablemente anterior a la devolución se conserva sin reabrir la pausa. Un eco ambiguo prioriza al humano y deja trazabilidad. Un entrante de orden incierto queda guardado sin respuesta.
- [ ] Las pruebas con un número autorizado verifican los ecos desde la app y los dispositivos vinculados compatibles, además de la toma y devolución desde el panel.
- [ ] Una pérdida de ecos confirmada bloquea los nuevos envíos y efectos del agente para el número, se notifica al operador y se mantiene el bloqueo hasta revalidar. Restablecer el número no devuelve chats en `HUMAN_ACTIVE` ni rehabilita trabajos invalidados.
- [ ] Un rollback no deja un agente activo sobre conversaciones que estaban en `HUMAN_ACTIVE`.

## Decisiones

- **El eco es una señal de intervención del negocio.** No se intenta identificar si lo escribió una persona.
- **La escritura desde la app toma efecto local al procesar el eco.** El operador que necesite pausar antes de escribir usa el panel y espera confirmación.
- **El bloqueo por número es operativo y separado del modo por chat.** Reactivar el número no equivale a devolver el control de cada conversación.

## Riesgos

- Una conexión existente de Cloud API no valida por sí sola Coexistence. La activación depende de verificar la elegibilidad, las suscripciones y los eventos con el número real autorizado.
- Un eco puede llegar después de un despacho. Registrar el solapamiento y bloquear los fragmentos siguientes cuando la revisión haya cambiado.
- La ausencia de ecos, por sí sola, también puede indicar que nadie escribió desde la app. Confirmar la degradación con señales operativas o una prueba del propietario antes de declarar una desconexión.

## Qué queda fuera

Cambio de número, importación histórica, grupos, gestión multinegocio, cambios a las respuestas nativas de la app y devolución automática al bot.

## Referencias para la validación

- [Onboarding de cuentas de WhatsApp Business](https://developers.facebook.com/documentation/business-messaging/whatsapp/embedded-signup/onboarding-business-app-users)
- [Webhook `smb_message_echoes`](https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/reference/smb_message_echoes/)
- [Webhook `messages`](https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/reference/messages)
- [Business-scoped user IDs](https://developers.facebook.com/documentation/business-messaging/whatsapp/business-scoped-user-ids)

## Verificación documental de Meta (paso 1)

- **Elegibilidad.** El número debe estar en uso en WhatsApp Business app (versión 2.24.17 o posterior) y el integrador debe ser Tech Provider o Solution Partner. Para una conexión existente, comprobar `is_on_biz_app=true` y `platform_type=CLOUD_API` en el `phone_number_id` autorizado. Aun con esos valores, la recepción de ecos se verifica con el número real.
- **Embedded Signup, si hace falta.** Usar session logging. En v4, seleccionar `whatsapp_business_app_onboarding`; en v5 está habilitado por defecto. El propietario confirma la conexión en la app. En `FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING`, comprobar los IDs devueltos y canjear el código en el servidor; omitir el registro del número porque ya está registrado. Si se requiere un alta nueva, revisar con el propietario el plazo de 24 horas que documenta Meta para iniciar la sincronización y su opción de no compartir historial; la SPEC 06 no lo importa.
- **Permisos y suscripciones.** La [guía de Embedded Signup](https://developers.facebook.com/documentation/business-messaging/whatsapp/embedded-signup/overview#permissions) indica `whatsapp_business_management` y `whatsapp_business_messaging`, con acceso avanzado aprobado para uso con clientes en modo live. En App Dashboard, revisar `messages` y los campos adicionales `smb_message_echoes`, `history`, `smb_app_state_sync` y `account_update`. Suscribir también la app a la cuenta autorizada (`POST /<WABA_ID>/subscribed_apps`) y comprobar su presencia y el callback efectivo (`GET /<WABA_ID>/subscribed_apps` y configuración de overrides, si los hay).
- **Eventos e identidad.** En `messages`, distinguir `messages[]` de `statuses[]`. El eco usa `message_echoes[]`, `metadata.phone_number_id` y el destinatario `to_user_id` o `to`, que puede omitirse si el teléfono no está disponible. `edit` y `revoke` apuntan al mensaje afectado mediante `original_message_id`; un `message_echoes[]` dentro de `history` sigue siendo histórico. Los cambios de BSUID llegan como mensajes `system` (`user_changed_number` o `user_changed_user_id`, con el BSUID previo cuando está disponible), no como una suscripción separada. `account_update` puede informar `PARTNER_REMOVED` mediante `value.waba_info.waba_id` sin los metadatos de número del flujo de mensajes.
- **Orden.** El contrato de ecos describe `timestamp` como la hora en que se disparó el webhook. La documentación revisada no establece una garantía que permita compararlo con la hora local de una devolución de control. Hasta validar una evidencia fiable en el piloto, aplicar la regla conservadora de eventos de orden ambiguo.

**Pendiente con el propietario:** confirmar la elegibilidad y si necesita onboarding, revisar los mensajes nativos de saludo y ausencia, identificar y volver a vincular los dispositivos compatibles si el alta los desvincula, y autorizar la prueba con el número real y dos consumidores. Meta excluye WhatsApp para Windows y WearOS de los clientes vinculados compatibles.

## Validación del panel (SPEC 07)

**Validación local completada.** Se probó el panel Flutter contra la API HTTP real y PostgreSQL desechable, con una sesión de administrador de prueba y transporte de WhatsApp simulado. Desde la bandeja se abrió una conversación con un envío iniciado y se tomó el control. Al perder la respuesta, el panel conservó el modo anterior hasta que el reintento con el mismo ID y revisión confirmó el cambio. El envío iniciado terminó durante la pausa y el mensaje recibido en ese intervalo quedó visible como suprimido. Al devolver el control, el panel mostró el bot activo, la espera de un nuevo mensaje elegible y el bloqueo del número todavía vigente.

Las pruebas de integración de control verifican también que no se inicia el siguiente fragmento del envío invalidado, no se reprocesan los mensajes de la pausa y un eco nuevo invalida la revisión del panel. El resultado local no valida el orden de eventos de Meta ni habilita la automatización posterior a una devolución sin evidencia de que el mensaje es nuevo. **El piloto con WhatsApp Business real sigue pendiente** de autorización del propietario, de la verificación del orden y del recorrido con dos consumidores en el número autorizado.
