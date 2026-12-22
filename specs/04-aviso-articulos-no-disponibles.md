# SPEC 04 — Aviso por artículos no disponibles al aprobar un apartado

> **Estado:** Aprboado  
> **Fecha:** 2026-12-22  
> **Depende de:** SPEC 01 — Mensajes personalizados por evento; SPEC 03 — Aviso de rechazo de solicitud por WhatsApp  
> **Objetivo:** Dar prioridad al aviso de pago del cliente aprobado y avisar por WhatsApp a los demás clientes cuyas solicitudes pendientes ya no pueden completarse porque comparten un artículo no disponible.

## Alcance

**Incluye:**

- Registrar la aprobación como **Esperando comprobante** y responder sin esperar el envío de WhatsApp ni la búsqueda de solicitudes afectadas.
- Intentar primero el aviso de pago en segundo plano. La búsqueda se habilita cuando termina el intento, incluso si falla o se omite. Si el proceso se interrumpe durante el envío, se recupera el trabajo sin reenviar a ciegas el aviso de resultado incierto.
- Buscar por ID exacto de artículo entre solicitudes que ya existían al aprobar, siguen pendientes y pertenecen a otros clientes. Excluir las selecciones de catálogo sin confirmar y todos los folios del cliente aprobado.
- Cancelar la solicitud completa si al procesarla al menos uno de los artículos compartidos sigue sin estar disponible. Si todos vuelven a estar disponibles antes de procesar el folio, conservar la solicitud sin enviar aviso.
- Encolar un aviso por folio cancelado con su folio, los nombres de los artículos compartidos que no están disponibles y una invitación a consultar el catálogo. Texto base: «No pudimos completar tu solicitud de apartado #‹folio›. Ya no están disponibles: ‹artículos›. Vuelve a consultar el catálogo para hacer una nueva solicitud».
- Si la ventana de WhatsApp está cerrada o no hay un destino válido, omitir el aviso y conservar la cancelación.
- Volver a comprobar la disponibilidad al confirmar una selección guardada. Si algún artículo ya no está disponible, invitar a consultar el catálogo sin crear un folio.

**Fuera de alcance:** cambios en el panel o en los endpoints, cancelación parcial, reapertura automática de folios, plantillas fuera de la ventana de WhatsApp, avisos retroactivos y actualización de bases que ya aplicaron la migración `008`.

## Modelo de datos y contrato de API

Se conservan los estados y endpoints actuales. La búsqueda usa `whatsapp_reservation_orders.article_ids`. La cancelación se registra en `whatsapp_reservation_transitions` como una transición de `pending` a `cancelled` con el motivo interno `article_unavailable`.

La tabla `whatsapp_reservation_conflict_jobs` guarda un trabajo por folio aprobado, la hora de aprobación y el progreso de la búsqueda por lotes. El trabajo se registra en la misma transacción que la aprobación y no se procesa mientras el aviso `payment_authorized` esté pendiente o su intento siga en curso.

`whatsapp_reservation_outbox` incorpora el evento `article_unavailable`, con importe nulo y los nombres de los artículos afectados en `custom_text`. Se conserva la clave `(folio, event_type)` para deduplicar avisos.

## Plan de implementación

1. Actualizar `migrations/008_whatsapp_reservation_admin_statuses.sql` para crear la cola persistente, indexar el solapamiento de artículos de solicitudes pendientes y admitir el nuevo evento de aviso. Verificar la secuencia completa de migraciones desde una base vacía.
2. En `src/services/reservations/postgres-whatsapp-reservation-repository.ts`, comprobar la disponibilidad al confirmar una selección guardada y coordinar esa comprobación con aprobaciones concurrentes. Registrar el trabajo de búsqueda en la transacción de aprobación sin consultar otros folios.
3. En el mismo repositorio, buscar coincidencias por lotes y volver a comprobar el estado de cada folio y la disponibilidad de los artículos compartidos antes de cancelar. Registrar la cancelación, la transición y el aviso en una sola transacción.
4. En `src/services/reservations/whatsapp-reservation-jobs.ts` y `src/main.ts`, conectar la búsqueda al procesamiento en segundo plano, habilitarla después del intento de aviso de pago y recuperar trabajos interrumpidos. Enviar el aviso por indisponibilidad con las reglas de destino y ventana existentes. Extender las pruebas en `tests/routes/reservation-admin.integration.test.ts` y `tests/services/whatsapp/whatsapp-reservations.integration.test.ts`.

## Criterios de aceptación

- [ ] Todas las migraciones se aplican desde una base vacía sin añadir una migración `013`.
- [ ] La API responde con **Esperando comprobante** aunque el aviso de pago siga en curso o la búsqueda esté detenida. La búsqueda comienza después del intento de aviso de pago.
- [ ] Un aviso de pago fallido u omitido no impide procesar las solicitudes afectadas. Un reinicio durante el envío permite recuperar la búsqueda sin reenviar automáticamente el aviso de resultado incierto.
- [ ] Una solicitud pendiente de otro cliente con dos artículos compartidos no disponibles se cancela completa y genera un solo aviso con su folio y ambos artículos, aunque incluya otros que siguen disponibles.
- [ ] Se excluyen todos los folios del cliente aprobado, las solicitudes sin coincidencias, los folios que ya no estén pendientes y las selecciones sin confirmar.
- [ ] Si todos los artículos compartidos vuelven a estar disponibles antes de procesar el folio, la solicitud queda pendiente y no se encola un aviso.
- [ ] Confirmar una selección guardada con un artículo no disponible no crea un folio y devuelve la invitación a consultar el catálogo.
- [ ] Con ventana cerrada o destino inválido, el aviso queda como `skipped` y la cancelación permanece registrada.
- [ ] Reintentar una aprobación, ejecutar dos procesos concurrentes o reiniciar el servicio no duplica las cancelaciones ni los avisos.

## Decisiones

- **Primero el intento de aviso de pago.** El cliente aprobado tiene prioridad. La búsqueda continúa aunque WhatsApp no acepte el aviso.
- **Cancelar por folio completo.** Los artículos que siguen disponibles se pueden solicitar de nuevo desde el catálogo.
- **Comprobar la disponibilidad al procesar.** Un artículo liberado mientras el trabajo espera en la cola no provoca una cancelación innecesaria.
- **Reutilizar la cola de avisos de WhatsApp.** Se mantienen las reglas de ventana, destino y deduplicación.
- **Consolidar el esquema en la migración `008`.** La base del prototipo se recreará, así que no se necesita una migración incremental.

## Riesgos

- Un trabajo interrumpido debe poder continuar sin volver a cancelar ni avisar sobre folios ya procesados. La cancelación y su aviso se guardan juntos y se deduplican por folio.
- Un envío interrumpido puede haber llegado a WhatsApp sin que se conozca el resultado. La recuperación distingue un intento activo de uno interrumpido y evita reenviar el aviso incierto automáticamente.

## Qué queda fuera

Cambios en el panel o en los endpoints, cancelación parcial, reapertura automática, plantillas fuera de la ventana de WhatsApp, avisos retroactivos y actualización de bases que ya aplicaron la migración `008`.
