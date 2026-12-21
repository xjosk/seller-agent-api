# SPEC 13 — Revisión de pagos, conciliación y panel

> **Estado:** Borrador  
> **Depende de:** SPEC 12. Reemplaza la confirmación directa de la SPEC 10.  
> **Fecha:** 2026-12-20  
> **Objetivo:** Registrar la venta exactamente una vez tras verificar el abono y conciliar los pagos que no correspondan a un apartado válido.

## Por qué existe esta spec

Un comprobante recibido no demuestra que un abono esté acreditado. La confirmación sigue siendo administrativa. Una transferencia tardía, duplicada o discrepante debe poder registrarse sin desplazar el apartado de otro cliente.

## Alcance

**Incluido:** reporte por WhatsApp con folio e imagen o PDF privado, revisión administrativa, confirmación de venta, rechazo con motivo, cancelación, conciliación, registro de devoluciones y cambios en `seller-agent-web`.

**Fuera de alcance:** integración con un banco o proveedor de pagos, devoluciones automáticas, confirmación con un pago parcial y migración de datos del prototipo. El negocio fija el SLA, el límite de apartados por cliente y las reglas para resolver discrepancias y devoluciones antes de habilitar transferencias.

## Modelo de datos y contratos

- `whatsapp_reservation_orders` agrega `payment_reported_at` y `confirmed_at`. `payment_review` mantiene el compromiso sin el TTL normal. Solo una confirmación verificada mueve la orden a `confirmed`; solo una resolución administrativa que permita liberar el compromiso mueve una orden en revisión a `cancelled`.
- `whatsapp_reservation_payments` relaciona cada reporte con su folio. Guarda ID del mensaje, identificador del comprobante privado, fecha de reporte, importe y moneda cuando se conocen, referencia bancaria, fechas y datos de resolución. Estados: `reported`, `verified`, `rejected`, `reconciliation_required`, `refund_pending` y `refunded`. La conciliación se registra aparte del estado de la reserva; también puede aparecer en un folio ya expirado, cancelado o confirmado.
- La identidad de un abono verificado es la combinación de **cuenta receptora configurada e identificador del movimiento que figura en el banco**. La restricción de unicidad sigue aplicando si luego se registra una devolución. La referencia escrita por un cliente no es una identidad verificada.
- La evidencia se guarda en almacenamiento privado, con acceso administrativo autorizado y sin URL pública. El agente conversacional no recibe el archivo ni puede afirmar que el pago fue validado.
- La auditoría persistente registra el actor, folio, transición de reserva o pago, fecha, motivo e identificador de operación, sin exponer el comprobante ni credenciales en los logs.

## Reglas de negocio

1. **Reporte.** Asociar una imagen o PDF explícitamente a un folio del remitente. Validar el archivo y deduplicar por ID de mensaje. Bajo bloqueo, verificar el estado y leer la hora de la base. Si el folio está en `awaiting_payment` y sigue vigente, registrar el pago y pasar a `payment_review`. En el instante exacto de expiración se considera vencido. Un reporte tardío, adicional o sin apartado válido se registra para conciliación sin tomar inventario ni ampliar el plazo. Reprocesar el mismo mensaje devuelve el resultado previo.
2. **Revisión.** Informar al cliente que el pago está pendiente de revisión o que fue registrado para conciliación, según el resultado del backend. Un comprobante sospechoso, un importe parcial o una discrepancia no liberan por sí solos el apartado. Si el administrador determina que no hubo abono válido, debe registrar el motivo de resolución. Si se recibió dinero, registrar y resolver la conciliación o devolución según la política aprobada antes de liberar el compromiso.
3. **Confirmación.** Exigir rol administrativo y verificación del abono real, la cuenta receptora, el identificador del movimiento, la moneda y el importe congelado. En la transacción, bloquear en el mismo orden de la SPEC 12, comprobar que la reserva sigue en `payment_review` y que todos los dispositivos están comprometidos para ese folio. Registrar el abono verificado, cambiar los dispositivos a `sold` y marcar la orden `confirmed`. No modificar reservas ajenas. Una confirmación repetida de la misma operación devuelve la venta ya registrada; intentar reutilizar el abono en otro folio devuelve `PAYMENT_ALREADY_USED`.
4. **Cancelación y devoluciones.** Una reserva sin pago en revisión puede cancelarse según la SPEC 12. El administrador puede resolver un rechazo y registrar una devolución realizada fuera del sistema. Registrar la devolución de un pago tardío no vuelve a abrir su reserva. El panel no ejecuta movimientos bancarios.

## Plan de implementación

1. Definir el esquema inicial de pagos y auditoría en `migrations/`. Agregar las claves foráneas y restricciones de unicidad para mensajes, operaciones e identidades bancarias verificadas. Indexar los reportes por folio, estado y fecha de revisión. Validar importes con precisión monetaria, sin confiar en valores o estados proporcionados por el cliente.
2. Extender `src/models/whatsapp-webhook.model.ts` y `src/services/whatsapp/` para aceptar reportes con una imagen o PDF y un vínculo explícito al folio. Validar el tamaño y el tipo real de archivo. Comprobar que el folio pertenece al remitente antes de incorporar evidencia a la reserva. Mantener los fallos de descarga o almacenamiento fuera de la transición a revisión y limpiar los archivos que queden sin un reporte persistido.
3. Implementar reporte, revisión y venta en `src/services/reservations/`. Reusar el bloqueo de artículos de la SPEC 12 para coordinar reporte, expiración, cancelación y venta. Persistir el resultado y la auditoría dentro de la transacción. Mantener los reintentos acotados e idempotentes.
4. Actualizar `src/models/reservation-admin.model.ts`, `src/routes/reservation-admin.routes.ts` y `src/openapi.ts`. Conservar listado y detalle por folio, y agregar operaciones explícitas para confirmar, rechazar, cancelar y conciliar, además de acceso protegido a evidencia. Retirar la confirmación directa por cambio genérico de estado. Publicar `INVALID_TRANSITION`, `PAYMENT_ALREADY_USED` y `RESERVATION_EXPIRED` cuando se rechace una acción por el vencimiento; un reporte tardío que se guarda para conciliación devuelve ese resultado de dominio.
5. Actualizar `../seller-agent-web/lib/features/reservations/`: dominio, repositorio, listado, detalle y acciones. Separar espera de pago, pagos en revisión, ventas, reservas expiradas y conciliación. Mostrar dispositivos, importe, vigencia, evidencia, referencia bancaria, historial, antigüedad y alertas por demora o discrepancia. Solicitar los datos de verificación o el motivo según la acción. Las acciones inválidas se deshabilitan en la interfaz y se rechazan en el backend.
6. Documentar en `README.md` la cuenta receptora, almacenamiento privado, TTL, plantilla, SLA, límite de apartados por cliente y puesta en marcha desde una base nueva. Coordinar la activación de API, WhatsApp y panel con la SPEC 12, con el flujo anterior de autorización y confirmación retirado. Si debe suspenderse la autorización, detener los nuevos apartados de pago y conservar el acceso administrativo a pagos y ventas registrados.

## Criterios de aceptación

- [ ] Un reporte válido aceptado a tiempo conserva el apartado incluso después de su vencimiento original. La expiración periódica no modifica órdenes en `payment_review`.
- [ ] Con conexiones independientes, la carrera entre reporte y expiración termina en revisión con apartado o en conciliación sin apartado. En el instante exacto de vencimiento se registra para conciliación.
- [ ] Un reporte repetido no duplica el pago ni extiende el plazo. Un pago tardío o duplicado queda registrado sin modificar apartados ajenos.
- [ ] Un archivo inválido o un fallo de almacenamiento no mueve el folio a revisión. Un remitente no puede consultar ni reportar sobre el folio de otra persona.
- [ ] Confirmaciones concurrentes o repetidas sobre el mismo folio registran una sola venta. Un fallo intermedio no deja pagos verificados con dispositivos sin vender ni ventas sin pago verificado.
- [ ] La misma cuenta receptora e identidad bancaria no pueden confirmar dos reservas aunque los administradores actúen a la vez o el primer pago se haya devuelto.
- [ ] El comprobante por sí solo no permite confirmar. Un pago parcial o una discrepancia queda en revisión; el apartado no se libera sin una resolución administrativa válida.
- [ ] El panel muestra los estados, la cola de conciliación, el detalle de evidencia y las alertas de revisión. La API rechaza acciones inválidas aunque se invoquen fuera de la interfaz.
- [ ] Un usuario sin rol `admin` no puede descargar evidencia, confirmar pagos ni gestionar conciliaciones.
- [ ] Hay pruebas unitarias, de integración en PostgreSQL, de carreras con conexiones independientes y de flujos del panel en `../seller-agent-web/test/features/reservations/`. La prueba de arranque usa una base vacía.

## Decisiones y riesgos

- **Verificación manual contra el banco.** El comprobante indica que el cliente reportó un pago. La identidad y el importe acreditado los aporta el administrador al verificarlo.
- **Unicidad por cuenta e ID del banco.** Dos cuentas no comparten un ámbito supuesto de referencias. La identidad verificada queda reservada incluso después de una devolución.
- **Políticas configuradas antes de activar.** El backend aplica el límite por cliente y el panel usa el SLA para alertar, sin expirar revisiones automáticamente. La política financiera aprobada determina cuándo se resuelve una discrepancia y cuándo una devolución permite liberar el compromiso.
- **Transferencias tardías.** La cuenta compartida puede seguir recibiendo transferencias fuera de plazo. El backend las asocia para revisión y nunca las usa para retirar inventario a otro cliente.

## Qué no incluye esta spec

- Cobros bancarios, validación automatizada del abono, confirmación con pagos parciales ni ejecución automática de devoluciones.
- Migración o backfill de reservas, pagos e inventario de entornos anteriores del prototipo.
