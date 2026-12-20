# SPEC 04 — Saludos personalizados en WhatsApp

> **Estado:** Aprobado  
> **Depende de:** SPEC 03  
> **Fecha:** 2026-12-20  
> **Objetivo:** Enviar los mensajes `greeting` en el orden configurado antes de la primera respuesta habitual del agente de WhatsApp en un hilo sin conversación activa, sin consultar a OpenAI para decidir la bienvenida.

## Alcance

**Incluido:**

- El segundo turno es la primera respuesta del agente al primer mensaje de texto no vacío del usuario en un hilo sin conversación activa. Tanto «Hola» como «¿Tienen iPhone 15?» activan la bienvenida.
- La activación se decide con `hasActiveThread(threadId)` antes de procesar el mensaje. No requiere clasificación de intención ni ninguna llamada adicional a OpenAI.
- Cada saludo configurado se envía por separado y en secuencia. Si un registro supera el tamaño admitido para un envío, se usan los fragmentos del mecanismo existente antes de continuar con el siguiente registro.
- Los saludos personalizados sustituyen el saludo fijo de ese turno. Después se envían la respuesta, el catálogo y las sugerencias que correspondan en el flujo actual.
- Si no hay saludos configurados o falla su lectura, se conserva el flujo actual. Un mensaje sin texto no activa `greeting`.

**Fuera de alcance:**

- Agregar otros valores de `showWhen`, cambiar el CRUD o introducir migraciones.
- Cambiar la apertura del catálogo, las reglas de pedidos o las llamadas a OpenAI que ya realice la respuesta habitual.

## Modelo de datos y contratos

No se introducen estructuras persistentes. `ConversationService.hasActiveThread(threadId)` consulta el estado de conversación existente. `AgentMessageAdministrationService.list()` lee `agent_messages` directamente desde el proceso, sin llamar a `/api/admin/agent-messages`. WhatsApp toma solo los registros con `showWhen: 'greeting'` y conserva el orden de la consulta: `position` ascendente con desempate por `id`.

## Plan de implementación

1. **Conectar la lectura existente.** En `src/main.ts`, compartir la instancia de `AgentMessageAdministrationService` entre el CRUD y WhatsApp. En `src/app.ts`, pasar solo la dependencia de lectura a `WhatsAppConversationService`.
2. **Aplicar la bienvenida.** En `src/services/whatsapp/whatsapp-conversation.service.ts`, reutilizar `hasActiveThread` dentro de la cola por hilo, incluso cuando no haya FAQ ni apertura automática del catálogo. Para un primer texto elegible, leer y enviar los saludos de forma secuencial antes de la respuesta habitual. Omitir el saludo fijo solo si se enviaron saludos personalizados. Mantener `ensureThread` para las respuestas que no crean historial por sí mismas y preservar el flujo de cierre de pedidos.
3. **Verificar la integración.** Ampliar `tests/services/whatsapp/whatsapp-conversation.service.test.ts` y `tests/app.test.ts` para comprobar el envío, el orden, la conexión con el servicio y la compatibilidad con el flujo actual.

## Criterios de aceptación

- [ ] En un hilo sin conversación activa, «Hola» y «¿Tienen iPhone 15?» reciben los saludos personalizados antes de la respuesta que corresponda.
- [ ] El envío de la bienvenida se decide por el estado del hilo, antes de invocar el flujo de respuesta. No añade ninguna llamada de clasificación o generación a OpenAI.
- [ ] Tres saludos de longitud normal llegan como tres mensajes separados en el orden devuelto por el servicio. Si un registro se fragmenta, todos sus fragmentos salen antes del registro siguiente.
- [ ] Con saludos configurados, no aparece el saludo fijo en ese turno. La respuesta, el catálogo y las sugerencias se conservan cuando corresponden.
- [ ] Un hilo activo no vuelve a consultar ni a enviar `greeting`. Si llegan dos textos seguidos a un hilo nuevo, solo el primero activa la bienvenida.
- [ ] Una lista vacía o un fallo de lectura conserva la respuesta habitual. Un mensaje sin texto no activa `greeting`.
- [ ] La bienvenida funciona sin FAQ configuradas y con la apertura automática del catálogo desactivada. `pnpm check` pasa.

## Decisiones

- **El estado del hilo activa la bienvenida.** Esto actualiza la previsión de la SPEC 03 de activarla solo ante un saludo sin otra petición. No se necesita OpenAI para distinguir el primer intercambio.
- **El servicio existente determina el orden.** WhatsApp usa su listado directamente y no vuelve a ordenar los registros.
- **La bienvenida sustituye al saludo fijo.** El agente conserva la respuesta habitual al primer mensaje.

## Qué queda fuera

- Nuevos eventos `showWhen`, cambios administrativos o migraciones.
- Cambios a cuándo se abre el catálogo, a las reglas de pedidos o al uso de OpenAI que ya haga la respuesta habitual.
