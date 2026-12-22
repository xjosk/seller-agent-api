# SPEC 01 — Mensajes personalizados por evento

> **Estado:** Aprobadow  
> **Fecha:** 2026-12-21  
> **Objetivo:** Permitir que la administración personalice los mensajes de WhatsApp del saludo, la aprobación del apartado y la confirmación del pago desde una sola pantalla.

## Alcance

**Incluye:**

- Limitar **Mensajes personalizados** a `greeting`, `reserved` y `payment_confirmed`. El panel muestra **Saludando**, **Pedido reservado** y **Pago confirmado**, respectivamente.
- Usar texto libre en los tres eventos. La administración decide si comparte instrucciones de pago en el saludo, al aprobar el apartado o en ninguno.
- Enviar un aviso genérico al aprobar un apartado o confirmar un pago, aunque el evento no tenga texto personalizado. Enviar estos avisos solo si la ventana de WhatsApp está abierta.
- Consolidar los cambios en las migraciones existentes del prototipo. Verificar el comportamiento en una base vacía.

**Fuera de alcance:**

- Cambiar los estados de reservas o pagos, sus transiciones, la verificación bancaria o la disponibilidad del inventario.
- Enviar plantillas de Meta para estos dos avisos o realizar envíos retroactivos.
- Migrar datos de bases que ya aplicaron las definiciones anteriores del prototipo.

## Modelo de datos

Se reutiliza `agent_messages` con sus campos `text`, `show_when` y `position`. El `ENUM` `agent_message_show_when` y el catálogo `showWhen` de la API aceptan únicamente estos valores:

| Valor | Etiqueta | Momento |
|---|---|---|
| `greeting` | Saludando | En el flujo de saludo existente |
| `reserved` | Pedido reservado | Tras la aprobación del apartado por la administración |
| `payment_confirmed` | Pago confirmado | Tras la confirmación del pago por la administración |

Se retiran `reservation_waitlist_promotion` y `reservation_bank_instructions`. Si hay varios mensajes para un evento, se usa el orden guardado en `position`, igual que en el saludo.

Se reutiliza `whatsapp_reservation_outbox` para persistir el texto personalizado al registrar la operación. Los eventos internos de la cola siguen siendo `payment_authorized` y `payment_confirmed`. Se conserva la clave por folio y evento para deduplicar los avisos. Un aviso sin destino válido, con la ventana cerrada o vencido antes del envío se registra como `skipped`. Un rechazo del proveedor durante un intento de envío sigue siendo `failed`.

## Plan de implementación

1. Actualizar `migrations/011_reservation_agent_messages.sql` y `src/models/agent-message.model.ts` para exponer los tres eventos y retirar los dos anteriores. Actualizar la prueba del catálogo y de validación en `tests/routes/agent-message-admin.integration.test.ts`. Revisar el panel de Mensajes personalizados: sus secciones se generan a partir de ese catálogo.
2. Conectar las aprobaciones y confirmaciones a **Mensajes personalizados** en `src/main.ts`. Actualizar `migrations/008_whatsapp_reservation_admin_statuses.sql` y `src/services/reservations/postgres-whatsapp-reservation-repository.ts` para guardar el texto de cada aviso en la cola en la misma transacción que la operación. Retirar los campos usados solo por plantillas, la introducción independiente y el requisito de instrucciones bancarias.
3. Actualizar `src/services/reservations/whatsapp-reservation-jobs.ts` para enviar texto dentro de la ventana y omitirlo cuando esté cerrada. El aviso de apartado conserva folio, artículos, importe, vencimiento y cómo adjuntar el comprobante. El aviso de pago confirma la compra e incluye el folio. El texto personalizado se añade al aviso correspondiente. Retirar la lógica de plantillas sin consumidores de `src/services/whatsapp/whatsapp-message.service.ts`.
4. Alinear el contrato en `src/models/reservation-admin.model.ts`, los textos del panel en `seller-agent-web/lib/features/reservations/presentation/reservation_text.dart` y `README.md` con el nuevo comportamiento. Actualizar las pruebas de aprobación, confirmación, cola y saludo para cubrir los tres eventos y la ausencia de instrucciones.

## Criterios de aceptación

- [ ] En una base vacía, las migraciones inicializan un catálogo con exactamente `greeting`, `reserved` y `payment_confirmed`. El panel muestra **Saludando**, **Pedido reservado** y **Pago confirmado**.
- [ ] La API permite crear y editar texto libre en los tres eventos. Rechaza `reservation_waitlist_promotion` y `reservation_bank_instructions`.
- [ ] Es posible incluir instrucciones en el saludo o en el aviso de apartado sin configurar una categoría aparte.
- [ ] Si no hay instrucciones ni texto personalizado, una aprobación válida se registra y, con el chat abierto, envía el aviso con folio, artículos, importe, vencimiento e indicación para adjuntar el comprobante.
- [ ] Con el chat abierto, confirmar el pago envía un aviso con el folio incluso sin texto personalizado. Si hay texto personalizado, aparece en el aviso.
- [ ] Si el chat está cerrado, la aprobación y la confirmación se registran sin enviar mensajes ni intentar usar plantillas de Meta.
- [ ] Repetir una operación administrativa con el mismo identificador no produce otro aviso.

## Decisiones

- **Texto libre en los tres eventos.** Así se usa el editor existente y la administración elige dónde escribir las instrucciones.
- **Avisos genéricos cuando falta texto.** La aprobación y la confirmación no dependen de la configuración de mensajes.
- **Chat cerrado: omitir el aviso.** La falta de una vía de envío no impide registrar una operación administrativa válida.
- **Etiquetas por momento.** Se conserva **Saludando** y se usan **Pedido reservado** y **Pago confirmado** al ocurrir cada evento.

## Qué queda fuera

- Nuevos estados del apartado o del pago.
- Plantillas de Meta, configuración de idioma y reenvíos retroactivos.
- Conversión de instalaciones previas del prototipo.
