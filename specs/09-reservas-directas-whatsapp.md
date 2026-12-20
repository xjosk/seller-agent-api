# SPEC 09 — Órdenes de reserva por WhatsApp

> **Estado:** Aprobado  
> **Depende de:** SPEC 08, para la numeración estable del catálogo.  
> **Fecha:** 2026-12-20  
> **Objetivo:** Sustituir el carrito de WhatsApp por órdenes de reserva de varios artículos que el cliente solicita en un mensaje y confirma en el siguiente turno de decisión.

## Alcance

**Incluido:**

- Mostrar junto a «Ver catálogo» la sugerencia **Reserva con ‘Quiero reservar’ o ‘Reservar’ 1,2,3,4**.
- Reconocer listas de dígitos, cardinales y ordinales reutilizando la clasificación de `catalog-choice.ts`. «Reservar 1», «Reservar uno» y «Reservar el primero» apuntan al número visible `1`, aunque el primer resultado de la última lista filtrada tenga otro número.
- Mantener «Detalle del 3» y «Foto del 3» como consultas directas. Retirar el carrito y los pasos pendientes de selección, detalle y oferta de foto.
- Reorganizar y renumerar las migraciones para una base vacía, sin conservar pedidos ni turnos del prototipo anterior.

**Fuera de alcance:**

- Adaptar bases que ya ejecutaron las migraciones anteriores o importar sus datos.
- Implementar la aprobación, el rechazo, la edición o la cancelación de órdenes ya creadas.
- Cambiar el estado de un artículo a `reserved` desde WhatsApp. Solo el administrador podrá hacerlo en un flujo posterior.

## Modelo de datos y contratos

| Tabla | Contrato |
| --- | --- |
| `whatsapp_senders` | `whatsapp_sender_id` es la clave primaria. Usa el identificador que ya resuelve el servicio de WhatsApp. |
| `whatsapp_catalog_numbering` | Asignaciones de números a IDs exactos por remitente y fecha de catálogo. Sobreviven al borrado del hilo. |
| `whatsapp_catalog_pages` | Última página enviada por completo, usada para paginar. Se elimina al limpiar el hilo. |
| `whatsapp_reservation_confirmations` | Una fila por remitente. `whatsapp_sender_id` es clave primaria y foránea a `whatsapp_senders`. Guarda la lista ordenada de IDs exactos. No caduca por cambio de fecha y no altera la disponibilidad. |
| `whatsapp_reservation_orders` | Folio, remitente, fecha, IDs de los artículos, ID del mensaje de confirmación y estado inicial `pending_admin_confirmation`. La combinación de remitente e ID del mensaje es única. La orden y sus referencias sobreviven a la limpieza. |

## Flujo de WhatsApp

1. **Solicitar.** Con una referencia vigente de catálogo en el hilo, resolver toda la línea a IDs exactos. Si falta la referencia, pedir que se vuelva a abrir el catálogo. Si algún número nunca se asignó, rechazar toda la línea y pedir una corrección sin borrar el hilo. Si un número apunta a un artículo que ya no existe o no está `available`, ejecutar la limpieza y pedir una nueva solicitud. Si todos están disponibles, guardar la confirmación pendiente, mostrar los artículos y pedir «Sí» o «Confirmar», o bien «No» o «Cancelar».
2. **Resolver lo pendiente.** Al inicio de cada turno, antes del saludo, el catálogo o las preguntas frecuentes, consultar si hay una confirmación pendiente para el remitente. Si existe, comprobar los estados actuales de los artículos, incluso si cambió la fecha del catálogo. Si falta un artículo o alguno dejó de estar `available`, limpiar y pedir otra solicitud. Si todos siguen disponibles, una respuesta distinta de confirmar o cancelar vuelve a pedir una decisión y conserva la selección. Una respuesta afirmativa sin confirmación pendiente no crea una orden.
3. **Confirmar como cliente.** En una transacción, volver a comprobar la disponibilidad de todos los IDs guardados y crear la orden en `pending_admin_confirmation`. Si alguno dejó de estar disponible, no crear una orden parcial y aplicar la limpieza. La creación no modifica ningún estado de inventario. Tras limpiar, responder con el folio y los artículos: «Recibimos tu solicitud de reserva con folio X para [artículos]. Está pendiente de confirmación por un administrador».
4. **Cancelar.** Eliminar el estado temporal y comunicar la cancelación. No crear una orden ni modificar el inventario.
5. **Limpiar.** Usar una sola operación en confirmación exitosa, cancelación e indisponibilidad. Reutilizar `ConversationService.deleteThread` para borrar el hilo persistido y eliminar la última página y la confirmación con sus referencias. Mantener los números asignados ese día. El cliente debe volver a abrir el catálogo para usar esos números en el nuevo hilo. Si falla la limpieza después de crear la orden, reanudarla sin crear otra orden.

## Plan de implementación

1. **Reorganizar el esquema inicial.** Mantener `migrations/001_postgresql_faq.sql` y `migrations/002_better_auth.sql`. Incorporar `unavailable` en `migrations/003_article_inheritance.sql`. Renumerar los mensajes del agente como `migrations/004_agent_messages.sql`. Crear `migrations/005_whatsapp_catalog_numbering.sql` para numeración y paginación y `migrations/006_whatsapp_reservations.sql` para remitentes, confirmaciones y órdenes. Retirar las migraciones de pedidos y seguimiento anteriores. Actualizar el repositorio de catálogo en el mismo paso para leer y escribir el esquema nuevo.
2. **Simplificar el catálogo.** En `src/services/whatsapp/whatsapp-conversation.service.ts` y `src/services/conversation/conversation.service.ts`, conservar los comandos directos de detalle y foto, retirar sus turnos pendientes y mantener la validación de la referencia del catálogo en el hilo.
3. **Implementar las órdenes de reserva.** Extender `src/services/articles/catalog/catalog-choice.ts` para interpretar listas con la clasificación numérica existente. Agregar el flujo y la persistencia en `src/services/reservations/`, con validación transaccional, deduplicación por mensaje y limpieza reintentable.
4. **Activar el flujo y retirar el carrito.** Conectar las reservas en `src/main.ts` y procesarlas al inicio de cada turno de WhatsApp. Publicar la sugerencia junto a «Ver catálogo». Eliminar los servicios y el modelo de pedidos, el repositorio de cierre anterior y las referencias al carrito en el catálogo, las pruebas y el procedimiento de reinicio del `README.md`.

## Criterios de aceptación

- [ ] Una base vacía inicia con la secuencia nueva, sin `orders`, `order_items` ni las tablas del cierre anterior.
- [ ] La sugerencia de reserva aparece junto a «Ver catálogo». Dígitos, cardinales y ordinales seleccionan los mismos IDs para los mismos números, incluso tras filtrar.
- [ ] Un número nunca asignado no crea una confirmación ni borra el hilo. Sin una referencia vigente, se pide reabrir el catálogo.
- [ ] La confirmación pendiente sobrevive al reinicio y al cambio de día. Una FAQ, «Ver catálogo» o una segunda solicitud no sustituye la selección pendiente.
- [ ] Si algún artículo deja de estar disponible al solicitar o durante cualquier turno pendiente, no se crea una orden parcial. El bot limpia el estado y pide iniciar otra solicitud.
- [ ] «Sí» o «Confirmar» crea una orden en `pending_admin_confirmation`, devuelve el folio y los artículos, e indica que falta la confirmación administrativa. Todos los artículos conservan su estado.
- [ ] Dos clientes pueden generar órdenes pendientes para el mismo artículo mientras siga disponible. Reprocesar el mismo mensaje de confirmación no duplica la orden.
- [ ] «No» o «Cancelar» no crea una orden ni cambia el inventario. Tanto al cancelar como al confirmar se borran el hilo, la última página y la confirmación temporal. Reabrir el catálogo ese mismo día conserva los números asignados.
- [ ] «Detalle del 3» y «Foto del 3» responden directamente sin guardar una pregunta pendiente.

## Decisiones y riesgos

- **Separar las dos confirmaciones.** La confirmación del cliente registra su solicitud; la confirmación del administrador queda para un flujo posterior. Por eso pueden coexistir varias órdenes pendientes sobre un artículo.
- **Separar numeración de conversación.** Borrar el hilo invalida su referencia al catálogo. Conservar las asignaciones evita que un mismo número cambie de significado ese día.
- **Rehacer el esquema del prototipo.** La secuencia se aplica sobre una base vacía. No se arrastran carritos ni turnos anteriores.
- **Reintentar la limpieza.** El historial y los datos de la orden tienen operaciones de persistencia separadas. Un fallo después de guardar la orden no debe duplicarla ni dejar que la confirmación temporal se procese como nueva.

## Qué no incluye esta spec

- La migración de datos de bases anteriores.
- La gestión administrativa de las órdenes ni el cambio de estado de los artículos a `reserved`.
- El pago, el cierre de venta o la modificación de órdenes ya creadas.
