# SPEC 03 — Aviso de rechazo de solicitud por WhatsApp

> **Estado:** Aprobado  
> **Fecha:** 2026-12-22  
> **Depende de:** SPEC 01 — Mensajes personalizados por evento; SPEC 02 — Clientes a partir de pagos confirmados  
> **Objetivo:** Avisar al solicitante por WhatsApp cuando se rechace su solicitud desde el panel, incluyendo el folio y el motivo ingresado por la administración.

## Alcance

**Incluye:**

- Las dos acciones **Rechazar solicitud**: la de un apartado pendiente y la del comprobante principal en revisión.
- Un **Motivo** obligatorio de hasta 500 caracteres en ambos diálogos. El panel indica que el motivo se compartirá con el solicitante. Se recortan los espacios al inicio y al final sin modificar el resto del texto.
- Un aviso fijo: `Tu solicitud de apartado #<folio> fue rechazada. Motivo: <motivo>`.
- Un intento de envío después de registrar el rechazo. Si la ventana de WhatsApp está cerrada o no hay un destino válido, se omite el aviso. Un fallo de envío tampoco revierte el rechazo.

**Fuera de alcance:** avisos para **Cancelar apartado** después de aprobarlo, **Resolver conciliación**, expiraciones o cancelaciones solicitadas por el usuario. Tampoco se incluyen plantillas, edición del texto base, avisos retroactivos ni actualización de bases que ya aplicaron la migración `008`.

## Modelo de datos y contrato de API

| Operación | Contrato |
|---|---|
| `POST /api/admin/reservations/:folio/cancel` | Conserva `operationId` y `reason`. Encola el aviso solo si la transición parte de `pending`, según el estado leído dentro de la transacción. |
| `POST /api/admin/reservations/:folio/reject` | Recibe `operationId`, `paymentId` y `reason`. Guarda el motivo en el historial existente y encola el aviso junto con el rechazo del comprobante. |

Se agrega el evento interno `request_rejected` a `whatsapp_reservation_outbox`. Se reutiliza `custom_text` para guardar el motivo y la clave `(folio, event_type)` para deduplicar. `amount_mxn` es `NULL` para el rechazo y sigue siendo obligatorio y positivo para `payment_authorized` y `payment_confirmed`.

## Plan de implementación

1. Modificar `migrations/008_whatsapp_reservation_admin_statuses.sql` para admitir el nuevo evento y aplicar las restricciones de importe por evento. Verificar las migraciones desde una base vacía.
2. Actualizar `src/models/reservation-admin.model.ts`, `src/routes/reservation-admin.routes.ts`, `src/openapi.ts` y `src/services/reservations/postgres-whatsapp-reservation-repository.ts`. Validar el motivo, distinguir el rechazo de la conciliación por la acción de la ruta y registrar el aviso en la misma transacción que el rechazo.
3. Extender `src/services/reservations/whatsapp-reservation-jobs.ts` y `src/main.ts` para intentar el envío tras registrar el rechazo y permitir que el proceso existente recoja avisos pendientes. Aplicar la misma validación de destino y ventana que usan los otros avisos.
4. Actualizar `../seller-agent-web/lib/features/reservations/presentation/reservation_detail_page.dart` para pedir el motivo en ambos rechazos y advertir que se comparte. Extender las pruebas existentes en `tests/routes/reservation-admin.integration.test.ts` y `tests/services/whatsapp/whatsapp-reservations.integration.test.ts`.

## Criterios de aceptación

- [ ] Desde una base vacía, las migraciones permiten encolar los tres tipos de aviso. El rechazo exige un importe nulo; la aprobación y la confirmación exigen un importe positivo.
- [ ] Con la ventana abierta y un destino válido, cada acción **Rechazar solicitud** envía al solicitante un solo WhatsApp con el folio y el motivo ingresado.
- [ ] Ambos diálogos indican que el motivo se comparte. El panel y la API rechazan motivos ausentes, en blanco o de más de 500 caracteres. Elegir **Volver** no registra ni envía nada.
- [ ] Rechazar un comprobante conserva la cancelación del apartado y la liberación de los artículos. **Cancelar apartado** después de aprobarlo y **Resolver conciliación** no generan el nuevo aviso.
- [ ] Si la ventana está cerrada o no hay destino válido, el aviso queda como `skipped`. Si el proveedor rechaza el envío, queda como `failed`. En ambos casos el rechazo permanece registrado.
- [ ] Repetir la misma operación o procesar el aviso de forma concurrente no genera otro envío. Si la transacción del rechazo falla, no queda un aviso encolado.
- [ ] La aprobación de apartados y la confirmación de pagos conservan sus avisos actuales.

## Decisiones

- **Mismo aviso para ambos rechazos.** Las acciones tienen la misma etiqueta en el panel y comunican al solicitante que su apartado fue rechazado.
- **Motivo obligatorio y texto base fijo.** El aviso incluye el motivo de cada solicitud sin depender de **Mensajes personalizados**.
- **Reutilizar la cola y la regla de ventana de la SPEC 01.** Si no se puede enviar el aviso, la decisión administrativa sigue siendo válida.
- **Modificar la migración `008`.** El prototipo se reiniciará con una base vacía y no requiere conservar datos existentes ni una migración incremental.

## Qué queda fuera

Plantillas de WhatsApp, texto base editable, reenvíos manuales o retroactivos, avisos para otras cancelaciones o conciliaciones y actualización de bases que ya aplicaron la migración `008`.
