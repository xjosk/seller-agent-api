# SPEC 10 — Gestión administrativa de reservas

> **Estado:** Aprobado  
> **Depende de:** SPEC 09, para las órdenes generadas por WhatsApp.  
> **Fecha:** 2026-12-20  
> **Objetivo:** Permitir que el panel administrativo consulte, confirme y cancele reservas, recalculando la disponibilidad de las órdenes pendientes después de cada confirmación exitosa.

## Alcance

**Incluido:** listado paginado con filtro por estado, detalle por folio, catálogo de estados y cambio de estado. Todas las rutas reutilizan la autenticación administrativa de artículos: `401` sin sesión válida y `403` sin rol `admin`.

**Fuera de alcance:** crear, editar o borrar órdenes desde el panel; revertir órdenes resueltas; buscar por nombre o teléfono; enviar notificaciones por WhatsApp; modificar la interfaz del panel.

## Modelo de datos y contratos

Se reutiliza `whatsapp_reservation_orders`. Una migración nueva amplía la restricción de `status` sin modificar las órdenes existentes ni el estado inicial de las nuevas.

| Estado | Significado |
|---|---|
| `pending_admin_confirmation` | El cliente solicitó la reserva y está pendiente de revisión. |
| `confirmed` | El administrador confirmó la orden y apartó todos sus artículos. |
| `cancelled` | El administrador canceló la orden mientras estaba pendiente. |
| `unavailable` | Al menos un artículo ya no existe o dejó de estar `available`. |

El listado y el detalle devuelven el folio como texto, la fecha de creación, el estado, los IDs y nombres históricos de los artículos, y el nombre y teléfono guardados en `whatsapp_senders`. Los datos de contacto faltantes se devuelven como `null`. Los identificadores internos de WhatsApp y del mensaje no se exponen.

| Método y ruta | Contrato |
|---|---|
| `GET /api/admin/reservations` | Devuelve `reservations`, `total`, `page` y `pageSize`. Acepta `page` (predeterminado `1`), `pageSize` (predeterminado `20`, máximo `100`) y `status` opcional. Ordena por fecha y folio descendentes. |
| `GET /api/admin/reservations/statuses` | Devuelve `statuses` con el valor y la etiqueta de cada estado. |
| `GET /api/admin/reservations/:folio` | Devuelve la orden o `404` si no existe. |
| `PATCH /api/admin/reservations/:folio/status` | Acepta únicamente `{ "status": "confirmed" }` o `{ "status": "cancelled" }`. Devuelve `200` con la orden resultante, `400` por entrada inválida, `404` si no existe o `409` si la transición no es viable. El `409` informa el estado actual. |

## Reglas de negocio

1. **Confirmar una orden pendiente.** Verificar todos sus artículos por ID exacto. Si todos existen y están `available`, cambiarlos a `reserved`, confirmar la orden y marcar como `unavailable` **todas las demás órdenes pendientes** que referencien al menos un artículo ausente o no disponible. Eso incluye artículos que ya estaban vendidos antes de la confirmación. Los tres cambios se guardan en una sola transacción.
2. **Intentar confirmar sin disponibilidad.** Si falta un artículo o su estado no es `available`, guardar solo la orden solicitada como `unavailable`, sin apartar ningún artículo ni actualizar otras órdenes. Devolver `409` después de guardar el cambio.
3. **Cancelar una orden pendiente.** Cambiarla a `cancelled` sin modificar el inventario ni otras órdenes.
4. **Proteger los estados finales.** Una orden resuelta no puede pasar a otro estado por este endpoint. Repetir una confirmación o cancelación ya aplicada devuelve la orden actual, sin repetir la operación ni la revisión global.
5. **Auditar.** Registrar el actor autenticado, la fecha, el folio y el resultado en el log administrativo, siguiendo el patrón de artículos. No se envían mensajes al cliente.

## Plan de implementación

1. Agregar `migrations/008_whatsapp_reservation_admin_statuses.sql` para ampliar los estados permitidos y preservar las reservas existentes.
2. Agregar `src/models/reservation-admin.model.ts`, `src/services/reservations/reservation-admin-repository.ts` y `src/services/reservations/postgres-reservation-admin-repository.ts` para los contratos, el listado, el detalle y las transiciones transaccionales. Coordinar confirmaciones concurrentes y bloquear los artículos seleccionados para evitar que dos órdenes los aparten.
3. Agregar `src/services/reservations/reservation-administration.service.ts` y `src/routes/reservation-admin.routes.ts`. Conectar las rutas y el registro de auditoría en `src/app.ts` y `src/main.ts`, siguiendo el patrón administrativo de artículos.
4. Publicar el contrato en `src/openapi.ts` y `README.md`. Agregar pruebas de integración en `tests/routes/reservation-admin.integration.test.ts` para las transiciones y la concurrencia.

## Criterios de aceptación

- [ ] El listado filtra por estado, pagina de forma estable y devuelve el total filtrado. El detalle se consulta por folio; los datos de contacto ausentes se devuelven como `null`.
- [ ] Las rutas requieren rol `admin`. No existe una ruta de creación, edición general ni borrado de reservas.
- [ ] Confirmar una orden con X reserva X, confirma la orden e invalida tanto una pendiente que contiene X como otra pendiente que contiene un artículo previamente vendido. Las pendientes con todos sus artículos disponibles y las órdenes ya resueltas conservan su estado.
- [ ] Si un artículo de la orden solicitada fue borrado o dejó de estar disponible, la confirmación devuelve `409`, guarda esa orden como `unavailable` y no reserva artículos ni actualiza otras órdenes.
- [ ] Cancelar una pendiente no cambia el inventario. Los reintentos no repiten efectos y las transiciones entre estados finales devuelven `409`.
- [ ] Si dos administradores intentan confirmar órdenes con un artículo en común, solo una se confirma. Si falla la transacción, no quedan artículos apartados ni órdenes actualizadas a medias.
- [ ] WhatsApp sigue creando órdenes en `pending_admin_confirmation` y la migración conserva las ya existentes.

## Decisiones y riesgos

- **Distinguir cancelación e indisponibilidad.** Los estados separados permiten al panel mostrar si la decisión fue manual o se debió al inventario.
- **Revisar todas las pendientes tras confirmar.** La revisión global detecta artículos que ya estaban indisponibles antes de la confirmación. Un intento fallido solo resuelve la orden solicitada.
- **Confirmar en una transacción.** Coordinar las confirmaciones concurrentes y verificar los artículos dentro de la transacción evita que dos órdenes aparten el mismo registro o que queden cambios parciales.
- **Usar un endpoint exclusivo para el estado.** El panel puede decidir sobre la reserva sin alterar su contenido. La auditoría reutiliza el registro administrativo existente.

## Qué no incluye esta spec

- Crear, editar o borrar órdenes desde el panel, ni revertir órdenes resueltas.
- Buscar por nombre o teléfono, enviar notificaciones por WhatsApp o modificar la interfaz del panel.
