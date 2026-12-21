# SPEC 11 — Mensaje personalizado al confirmar una solicitud de reserva

> **Estado:** Aprobado  
> **Depende de:** SPEC 09, para el flujo de reservas por WhatsApp.  
> **Fecha:** 2026-12-20  
> **Objetivo:** Permitir que el cliente reciba los mensajes personalizados `reserved` al confirmar su solicitud por WhatsApp, con el mensaje actual como respaldo.

## Alcance

**Incluido:** admitir `reserved` en la base de datos y en la API administrativa de mensajes; enviarlo cuando el cliente responde «Sí» o «Confirmar» y su solicitud queda registrada en `pending_admin_confirmation`.

**Fuera de alcance:** cambios en el panel, variables de plantilla, cambios de inventario y notificaciones por la confirmación posterior del administrador.

## Modelo de datos y contratos

- Agregar `reserved` al enum `agent_message_show_when` de `agent_messages.show_when` con una migración incremental. Los registros `greeting` existentes se conservan y no se crean mensajes `reserved` automáticamente.
- `GET /api/admin/agent-messages` incluye `{ "value": "reserved", "label": "Solicitud de reserva recibida" }` en el catálogo `showWhen`, incluso si no hay mensajes configurados. Las operaciones existentes de creación y actualización, individuales y por lote, aceptan `showWhen: "reserved"`. Se mantienen las reglas actuales de texto, posición y permisos.
- Se permiten varios mensajes `reserved`. Se envían por `position` ascendente, con desempate por `id`.

## Comportamiento en WhatsApp

1. Tras guardar la orden y completar la limpieza del turno, enviar el resumen actual: «Recibimos tu solicitud de reserva con folio X para [artículos]. Está pendiente de confirmación por un administrador.»
2. Si hay mensajes `reserved`, enviarlos después del resumen en el orden configurado, usando el mecanismo actual de envío de textos largos.
3. Si no hay mensajes `reserved` o falla la lectura de la configuración, enviar únicamente el mensaje predeterminado, con el mismo texto de hoy.
4. No enviar `reserved` al pedir confirmación, al cancelar, si algún artículo deja de estar disponible, si se responde «Sí» sin una solicitud pendiente, ni al confirmar desde el panel. Se conserva el comportamiento actual de reintentos: reprocesar la misma confirmación no crea otra orden.

## Plan de implementación

1. Crear `migrations/009_agent_message_reserved.sql` para ampliar el enum. El backend actual sigue funcionando después de aplicar la migración.
2. Ampliar el tipo y su etiqueta en `src/models/agent-message.model.ts`. Reutilizar las rutas, el repositorio y el contrato OpenAPI derivados de los esquemas existentes. Actualizar `tests/routes/agent-message-admin.integration.test.ts`.
3. Identificar explícitamente la confirmación exitosa en `src/services/reservations/whatsapp-reservation.service.ts` y consumir ese resultado en `src/services/whatsapp/whatsapp-conversation.service.ts`. Reutilizar el lector de mensajes ya conectado para `greeting`. Ampliar `tests/services/whatsapp/whatsapp-reservations.integration.test.ts` para cubrir el envío personalizado y el respaldo.

## Criterios de aceptación

- [ ] La migración se aplica tanto en una base vacía como en una base con mensajes `greeting`, sin modificar los registros existentes.
- [ ] La API publica ambos tipos, permite crear y editar `reserved` individualmente y por lote, y conserva la validación y los permisos actuales.
- [ ] Una confirmación exitosa conserva el folio, los artículos y el aviso de aprobación pendiente. Si hay varios `reserved`, el cliente recibe todos después del resumen, en el orden pactado.
- [ ] Si no hay `reserved` o falla la consulta, el cliente recibe únicamente el texto predeterminado exacto y la orden permanece guardada.
- [ ] Los saludos no incluyen textos `reserved`. Las cancelaciones, los artículos indisponibles, las respuestas afirmativas sin solicitud pendiente y las confirmaciones administrativas tampoco los disparan.
- [ ] Reprocesar la misma confirmación no duplica la orden ni modifica el inventario.

## Decisiones y riesgos

- **Conservar el resumen fijo.** El folio y el estado siguen disponibles para el cliente aunque el texto personalizado no los mencione.
- **Reutilizar la configuración de mensajes.** `reserved` comparte almacenamiento, orden y administración con `greeting`.
- **Usar el texto predeterminado si falla la lectura.** Un fallo de configuración no impide que el cliente reciba el comprobante de una solicitud ya registrada.

## Qué no incluye esta spec

- Cambios en la interfaz administrativa ni variables de plantilla.
- Cambios de inventario ni notificaciones por decisiones del administrador.
