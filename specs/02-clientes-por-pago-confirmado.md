# SPEC 02 — Clientes a partir de pagos confirmados

> **Estado:** Aprobado  
> **Fecha:** 2026-12-21  
> **Depende de:** SPEC 01 — Mensajes personalizados por evento  
> **Objetivo:** Crear una ficha de cliente al confirmar su primer pago de WhatsApp y permitir administrarla desde el panel, con un nombre opcional.

## Alcance

**Incluye:**

- En la revisión del comprobante principal, mostrar **Confirmar pago** y **Rechazar solicitud**. Cada acción abre su propio diálogo de confirmación, sin campos obligatorios. Cerrar ese diálogo no envía ninguna solicitud.
- **Confirmar pago** registra la venta y crea, reutiliza o reactiva la ficha del remitente. El importe se toma del total de los artículos del apartado.
- Solo después de que la API confirme el pago, y solo si la ficha aún no tiene nombre personalizado, abrir un segundo diálogo para escribir un nombre o elegir **Omitir**. Guardar el nombre es una operación independiente. Si falla, la venta permanece confirmada y el nombre se puede reintentar.
- **Rechazar solicitud** rechaza el comprobante principal, cancela el apartado y libera los artículos. No pide motivo ni abre el diálogo de nombre.
- Añadir **Clientes** al panel: listado paginado de clientes activos, ficha individual, edición o eliminación del nombre personalizado y archivo de la ficha.
- Mantener las acciones de los demás estados, incluida la conciliación, y conservar el aviso de WhatsApp de la SPEC 01.

**Fuera de alcance:** alta manual de clientes, historial de compras en la ficha, restauración manual, migración de datos antiguos y cambios en la conciliación.

## Modelo de datos y contrato de API

La tabla `customers` tendrá `id`, `whatsapp_sender_id`, `custom_name`, `created_at`, `updated_at` y `archived_at`. `whatsapp_sender_id` será único y referenciará `whatsapp_senders`. La ficha leerá de esa tabla el nombre de perfil y el teléfono, sin duplicarlos. El nombre visible se resolverá en este orden: **nombre personalizado → nombre del perfil de WhatsApp → teléfono → «Sin nombre»**.

| Endpoint administrativo | Contrato |
|---|---|
| `POST /api/admin/reservations/:folio/confirm` | Recibe solo `operationId` y `paymentId`. Devuelve el detalle actualizado de la reserva y `customer: { id, customName }`. |
| `POST /api/admin/reservations/:folio/reject` | Recibe solo `operationId` y `paymentId`. Registra un motivo interno de auditoría y devuelve el detalle actualizado de la reserva. |
| `GET /api/admin/customers` | Lista clientes activos con `page` y `pageSize`. |
| `GET /api/admin/customers/:id` | Devuelve la ficha activa con `id`, `customName`, `displayName` y `phoneNumber`. |
| `PATCH /api/admin/customers/:id/name` | Recibe `{ "name": "Ana" }` para asignar o cambiar el nombre y `{ "name": null }` para quitarlo. Recorta espacios y rechaza texto vacío. Devuelve la ficha actualizada. |
| `DELETE /api/admin/customers/:id` | Archiva la ficha y la oculta de las consultas activas. Una nueva compra confirmada reactiva la misma ficha y conserva su nombre personalizado. |

`operationId` y `paymentId` son identificadores técnicos que la web ya maneja; el administrador no los introduce. La confirmación no recibe `bankTransactionId`, `amount`, `currency` ni `receivingAccountId`. La API calcula el importe de la venta en MXN, sin registrarlo como un monto comprobado contra el banco.

## Plan de implementación

1. Crear `migrations/012_customers.sql` para añadir `customers` y adaptar las restricciones de `whatsapp_reservation_payments` a la confirmación administrativa sin datos bancarios. Verificar las migraciones desde una base vacía, sin carga retroactiva.
2. Actualizar `src/models/reservation-admin.model.ts`, `src/routes/reservation-admin.routes.ts` y `src/services/reservations/postgres-whatsapp-reservation-repository.ts`. Confirmar la venta, actualizar inventario, crear o reactivar la ficha y encolar el aviso en una sola transacción. Adaptar el rechazo para que registre un motivo interno y conserve la liberación de inventario.
3. Añadir `src/models/customer-admin.model.ts`, `src/routes/customer-admin.routes.ts` y `src/services/customers/postgres-customer-admin-repository.ts`. Registrar las rutas con la autenticación administrativa existente en `src/app.ts` y `src/main.ts`; documentar los contratos en `src/openapi.ts` y `README.md`.
4. Actualizar `../seller-agent-web/lib/features/reservations/`, en particular `presentation/reservation_detail_page.dart`, para simplificar los dos diálogos y ofrecer el nombre tras una confirmación exitosa. Enviar el nombre por la API de clientes, sin volver a confirmar el pago.
5. Incorporar el listado y la ficha en `../seller-agent-web/lib/features/customers/`. Añadir el acceso desde `../seller-agent-web/lib/core/router/app_router.dart` y `../seller-agent-web/lib/features/dashboard/presentation/widgets/dashboard_navigation.dart`. Ajustar las pruebas de reservas y cubrir el alta automática, el archivo y la reactivación.

## Criterios de aceptación

- [ ] Con una base vacía, recibir un mensaje o un comprobante de WhatsApp no crea un cliente. Confirmar el primer pago sí lo crea.
- [ ] La revisión del comprobante principal muestra **Confirmar pago** y **Rechazar solicitud**. Los diálogos no piden datos bancarios, importe ni motivo. Volver desde cualquiera deja el apartado intacto.
- [ ] Si la confirmación falla o el administrador rechaza la solicitud, no se abre el diálogo de nombre. Un rechazo exitoso cancela el apartado, libera los artículos y no crea ni reactiva una ficha.
- [ ] Si la confirmación tiene éxito y falta un nombre personalizado, se abre el segundo diálogo. Omitirlo deja la compra confirmada. Un fallo al guardar permite reintentar el nombre sin repetir la confirmación.
- [ ] Una segunda compra del mismo remitente reutiliza la ficha. Si ya tiene nombre personalizado, lo conserva y omite el segundo diálogo.
- [ ] Desde **Clientes** se puede paginar el listado, abrir una ficha y asignar, cambiar o quitar su nombre. Al quitarlo, se usa el perfil de WhatsApp o el teléfono.
- [ ] Archivar oculta la ficha sin borrar compras ni comprobantes. Una nueva compra confirmada reactiva la misma ficha.
- [ ] Reintentar la misma confirmación no duplica la ficha, la venta ni el aviso. Las confirmaciones concurrentes del mismo remitente tampoco crean dos fichas.

## Decisiones

- **Alta automática y archivo lógico.** Una compra confirmada convierte al remitente en cliente. Archivar mantiene su vínculo con la actividad previa.
- **Nombre después de confirmar.** La decisión de nombrar al cliente y cualquier fallo al guardar ese dato son independientes de la venta.
- **Confirmación administrativa.** El total del apartado registra el importe de venta y los identificadores técnicos conservan la protección contra reintentos de una misma operación.

## Riesgos

Sin un identificador bancario, el sistema ya no puede detectar que el mismo movimiento se usó para dos comprobantes distintos.

## Qué queda fuera

Alta manual, historial de compras en **Clientes**, restauración manual, verificación bancaria y recuperación de datos de bases anteriores.
