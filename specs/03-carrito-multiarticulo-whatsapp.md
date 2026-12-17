# SPEC 03 — Carrito de varios artículos por WhatsApp

> **Estatus:** Implementado
> **Depende de:** SPEC 02\
> **Fecha:** 2026-12-17

## Objetivo

Permitir que el usuario agregue artículos de un listado numerado a un único pedido pendiente mediante `OrderService`.

## Alcance

**Incluye:** numerar las opciones del catálogo, guardar el último listado por remitente, interpretar selecciones numéricas, crear y ampliar un pedido pendiente, y mostrar el resumen del carrito.

**Fuera de alcance:** confirmar, cancelar, quitar o reemplazar artículos por WhatsApp; exponer rutas HTTP para pedidos; reservar inventario; cobrar o gestionar pagos.

## Flujo de conversación

- Cada listado muestra una opción por línea con el formato `1. iPhone`, `2. Samsung`. Al final, el agente pregunta si el usuario quiere consultar más artículos o agregar uno indicando su número.
- Cada página o búsqueda empieza en `1`. Una selección apunta al último listado mostrado, en el mismo orden, incluso si el catálogo cambió después.
- «El primero», «el uno», «1.», «el número 1» y variantes numéricas inequívocas seleccionan la opción `1`. Si el usuario intenta agregar por nombre, da varios números o elige uno fuera de rango, el agente pide un único número válido. El pedido queda intacto.
- Si una consulta falla o no devuelve resultados, el agente indica que aún se puede elegir de la lista anterior si sigue vigente. Sin una lista vigente, pide una nueva consulta.
- La primera selección válida crea el pedido pendiente. Las siguientes agregan artículos al mismo pedido. Si el artículo ya está agregado, el agente avisa y muestra el resumen sin duplicarlo. Si el artículo elegido dejó de estar disponible, el agente lo comunica sin modificar el pedido.
- Después de agregar, el agente muestra el nombre y el precio vigente de cada artículo, así como el total en MXN. Los artículos que dejaron de estar disponibles se identifican como tales y se excluyen del total.
- Después del resumen, el agente pregunta si el usuario quiere agregar otro artículo. El usuario puede responder con otro número de la lista vigente o pedir más opciones. Si dice que no, el pedido queda pendiente.

## Modelo de datos

- `orders` conserva la cabecera, el remitente, el estado y las fechas. El índice de la SPEC 02 mantiene un único pedido pendiente por remitente.
- `order_items` guarda `id`, `order_id` y una referencia a exactamente un artículo mediante `cell_phone_article_id`, `computer_article_id` o `smart_glasses_article_id`. Las claves foráneas restringen el borrado de artículos referenciados. Cada artículo aparece como máximo una vez por pedido.
- `Order.items` contiene las líneas en orden de alta. Cada línea expone `id` y `articleId`. Los pedidos existentes se convierten en pedidos de una línea conservando su ID, remitente, estado y fechas.
- `whatsapp_catalog_selections` guarda el último listado por `whatsapp_sender_id`, su fecha de catálogo (`catalog_date`) y los IDs ordenados que se mostraron (`article_ids`). La posición en la colección, empezando en `1`, es el número visible. El listado sobrevive a reinicios y vence al cambiar el día en `America/Mexico_City`; el pedido pendiente no vence con él.

## Implementación y verificación

1. Añadir `migrations/005_order_items.sql` para migrar las referencias de `orders` a `order_items`. En el mismo paso, adaptar `src/models/order.model.ts`, `src/services/order-repository.ts` y `src/services/postgres-order-repository.ts` al nuevo modelo. Conservar el acceso por remitente y el historial. Mantener el `409` de borrado administrativo en `src/services/postgres-article-repository.ts`.
2. Ampliar `src/services/order.service.ts` y su repositorio con `addToPending(senderId, articleId)`. Crear o ampliar el pendiente en una sola transacción, validando la disponibilidad y evitando duplicados incluso con selecciones simultáneas. Extender `changeArticle` para identificar qué artículo se reemplaza y mantener la llamada actual para pedidos de una línea. La confirmación interna verifica la disponibilidad de todos los artículos.
3. Añadir `migrations/006_whatsapp_catalog_selections.sql` y `src/services/postgres-whatsapp-catalog-selection-repository.ts` para guardar y recuperar la lista vigente. En `src/services/daily-article-catalog-tool.ts` y `src/services/conversation.service.ts`, usar el resultado estructurado del catálogo para generar el texto numerado y su asociación con los IDs. En `src/services/whatsapp-conversation.service.ts`, guardar como lista activa la que se envió correctamente.
4. Conectar las dependencias desde `src/main.ts`. Resolver la selección contra la lista vigente del remitente en el flujo de WhatsApp y llamar a `OrderService` con el ID resuelto. Generar el resumen a partir del pedido persistido y del catálogo vigente, y conservar la atención existente para mensajes que no son selecciones.

## Criterios de aceptación

- [ ] Cada listado no vacío usa `1.`, `2.`, etc., con una opción por línea, y ofrece consultar más artículos o agregar uno por número.
- [ ] Después de mostrar `1. iPhone` y `2. Samsung`, «el primero», «el uno», «1.» y «el número 1» seleccionan el iPhone. Responder después «2» agrega el Samsung al mismo pedido y devuelve un resumen con ambos.
- [ ] Un nombre sin número en una solicitud de alta, una selección ambigua o un número fuera de rango no modifican el pedido.
- [ ] Una nueva página sustituye la anterior y reinicia la numeración. Una consulta fallida o vacía conserva la última lista si sigue vigente y el agente lo indica.
- [ ] Reiniciar el servicio conserva el carrito y la lista vigente. Pasada la medianoche de Ciudad de México, un número de la lista vencida no modifica el pedido.
- [ ] Repetir una selección no duplica el artículo. Dos altas válidas simultáneas para el mismo remitente terminan en un único pedido pendiente con ambos artículos.
- [ ] Elegir un artículo que dejó de estar disponible no modifica el pedido. Si un artículo ya agregado dejó de estar disponible, el resumen lo indica y no suma su precio al total.
- [ ] Los pedidos anteriores se recuperan con su línea original. Se mantiene el aislamiento entre remitentes y el `409` al intentar borrar un artículo referenciado.
- [ ] `changeArticle` conserva su comportamiento para pedidos de una línea y, en pedidos de varias líneas, solo reemplaza el artículo indicado. Confirmar internamente falla si alguna línea dejó de estar disponible.
- [ ] Si el usuario dice que no quiere agregar más, el pedido sigue pendiente.

## Decisiones y riesgos

- **Un pedido multítem desde la primera selección.** Se descarta un carrito separado porque la primera alta ya debe persistir como pedido.
- **Numeración por listado.** Se descarta numerar de forma continua entre páginas. La aplicación resuelve el número contra los IDs guardados para evitar que un cambio en el catálogo lo reasigne.
- **Migración incremental.** Aunque `004_orders.sql` puede reescribirse porque no está en producción, una migración nueva permite actualizar bases locales donde ya se aplicó, sin descartar pedidos.
- **Disponibilidad vigente.** El precio del resumen se consulta en el catálogo y no se guarda en el pedido. Agregar un artículo no reserva inventario ni fija el precio.

## Qué queda fuera de esta spec

- Confirmación, cancelación, retiro o reemplazo de artículos por WhatsApp.
- Rutas HTTP de pedidos, reservas, cambios de inventario y pagos.
