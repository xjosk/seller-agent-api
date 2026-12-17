# SPEC 02 — Pedidos internos por conversación de WhatsApp

> **Estatus:** Implementado\
> **Depende de:** El catálogo existente de artículos; no depende de SPEC 01.\
> **Fecha:** 2026-12-17

## Objetivo

Persistir pedidos de un solo artículo por remitente de WhatsApp mediante un servicio interno que el agente pueda usar más adelante.

## Alcance

**Incluye:** crear, consultar, cambiar de artículo, confirmar y cancelar pedidos. Cada remitente puede tener un solo pedido pendiente y consultar su historial. El borrado administrativo de un artículo referenciado devuelve `409 Conflict` en la ruta existente.

**Fuera de alcance:** endpoints para pedidos, integración con el agente o el webhook, dinámica de conversación, reservas, cambios de inventario, pagos y copias del precio o de los datos del artículo.

## Modelo de datos

La tabla `orders` almacena `id`, `whatsapp_sender_id`, `status`, `created_at`, `updated_at` y la referencia al artículo. El servicio devuelve esos datos como `id`, `whatsappSenderId`, `status`, `createdAt`, `updatedAt` y `articleId`. Los identificadores se devuelven como texto y las fechas en formato ISO 8601.

- `whatsappSenderId` es el identificador del remitente: `from_user_id` o, si falta, `from`. El servicio recibe el valor ya resuelto, rechaza valores vacíos y no añade el prefijo `whatsapp:`.
- `status` admite `pending`, `confirmed` y `cancelled`. Un índice único parcial garantiza un solo `pending` por remitente, incluso con altas simultáneas.
- La tabla tiene tres columnas de referencia: `cell_phone_article_id`, `computer_article_id` y `smart_glasses_article_id`. Exactamente una debe tener valor. Cada columna tiene una clave foránea a la tabla concreta de su tipo, con borrado restringido. Así se conserva el catálogo actual, cuyas filas viven en las tablas hijas de `articles`.

## Contrato interno

Todas las operaciones se acotan al remitente. Un ID que pertenece a otro remitente se trata igual que uno inexistente.

| Operación | Comportamiento |
| --- | --- |
| `create(senderId, articleId)` | Crea un `pending` si el artículo existe y está `available`. Si ya hay un pendiente, devuelve un conflicto. |
| `getPending(senderId)` | Devuelve el pendiente o `null`. |
| `getById(senderId, orderId)` | Devuelve el pedido del remitente o `null`. |
| `list(senderId)` | Devuelve todos los pedidos del remitente, del más reciente al más antiguo por fecha de creación, con el ID en orden descendente como desempate. Sin pedidos, devuelve una lista vacía. |
| `changeArticle(senderId, orderId, articleId)` | Cambia la referencia de un pedido pendiente a otro artículo existente y `available`. |
| `confirm(senderId, orderId)` | Pasa de `pending` a `confirmed` tras comprobar que el artículo sigue `available`. |
| `cancel(senderId, orderId)` | Pasa de `pending` a `cancelled` y conserva el registro. Funciona aunque el artículo ya no esté disponible. |

El servicio distingue los errores de pedido inexistente, pedido pendiente ya existente, estado incompatible, artículo inexistente y artículo no disponible. Repetir el mismo cierre devuelve el registro sin escribir ni modificar `updatedAt`. Cerrar en el estado contrario o cambiar el artículo de un pedido cerrado devuelve un conflicto. Confirmar y cancelar liberan el cupo de pedido pendiente.

## Implementación y verificación

1. Añadir `migrations/004_orders.sql` con la tabla, las tres claves foráneas, la regla de exactamente una referencia y el índice de pedido pendiente. Verificar que la migración se aplica sobre una base con artículos de los tres tipos.
2. Añadir `src/models/order.model.ts`, `src/services/order-repository.ts`, `src/services/postgres-order-repository.ts` y `src/services/order.service.ts`. Implementar primero alta y consultas. Reutilizar la resolución de artículos del catálogo y los auxiliares de transacción existentes.
3. Completar el cambio de artículo, la confirmación y la cancelación. Serializar las escrituras sobre el mismo pedido y comprobar la disponibilidad dentro de la transacción que crea, cambia o confirma el pedido. La comprobación no reserva el artículo después de la transacción.
4. En `src/services/article-repository.ts` y `src/services/postgres-article-repository.ts`, traducir el bloqueo de las claves foráneas de pedidos a un error de dominio. En `src/routes/article-admin.routes.ts` y `src/openapi.ts`, reflejar el `409` del `DELETE /api/admin/articles/{id}` existente. La operación rechazada debe dejar intactos el artículo y sus imágenes.

## Criterios de aceptación

- [x] Un pedido para cualquiera de los tres tipos de artículo se puede recuperar después de reiniciar el proceso.
- [x] No se puede crear un pedido con cero, dos o tres referencias, ni con una referencia a un artículo inexistente.
- [x] Dos altas simultáneas para el mismo remitente producen un pendiente y un conflicto. Después de confirmar o cancelar, se puede abrir otro pendiente.
- [x] Un remitente no puede leer ni modificar pedidos de otro. El historial mantiene el orden indicado e incluye pedidos confirmados y cancelados.
- [x] Crear, cambiar o confirmar falla si el artículo correspondiente no está `available`, sin dejar cambios parciales. Dos remitentes pueden elegir el mismo artículo disponible sin modificar el catálogo.
- [x] Si se confirma y cancela simultáneamente el mismo pedido, solo prevalece un cierre. Repetir el cierre que prevaleció devuelve el mismo registro y la misma fecha de actualización.
- [x] El borrado administrativo devuelve `409` si cualquier pedido referencia el artículo, incluso si está cerrado. El artículo y sus imágenes se conservan. El borrado de artículos sin pedidos sigue funcionando.
- [x] No se registran rutas HTTP para pedidos ni se cambia el agente o el webhook.

## Decisiones y riesgos

- **Conservar el historial:** cancelar es el borrado lógico del pedido. Se descarta el borrado físico porque eliminaría el registro de la selección.
- **Consultar el catálogo vigente:** el pedido conserva la referencia, sin copiar precios ni reservar inventario. Una confirmación registra la elección; no garantiza exclusividad sobre el artículo.
- **Proteger la referencia en la base:** se usan claves foráneas a las tablas concretas, porque [una clave foránea a la tabla padre no cubre las filas de sus hijas](https://www.postgresql.org/docs/current/ddl-inherit.html). El borrado en cascada eliminaría historial y queda descartado.

## Qué queda fuera de esta spec

- Rutas HTTP para gestionar pedidos.
- Integración con el agente o el webhook y diseño del diálogo con el usuario.
- Reservas de artículos, cambios de inventario, pagos y copias de precios o datos del catálogo.
