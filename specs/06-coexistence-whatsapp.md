# SPEC 06 — Handoff por ecos de WhatsApp Business Coexistence

> **Estado:** Borrador  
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
