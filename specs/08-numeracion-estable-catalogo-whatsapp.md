# SPEC 08 — Numeración estable y reserva de artículos en WhatsApp

> **Estado:** Aprobado  
> **Depende de:** Ninguna spec activa; se reutilizan el catálogo, los pedidos y el hilo de WhatsApp existentes.  
> **Fecha:** 2026-12-20  
> **Objetivo:** Conservar los números del catálogo de WhatsApp entre consultas y reservar los registros exactos seleccionados al confirmar el pedido.

## Por qué se realiza

El número es la referencia visual que el cliente usa para identificar un artículo durante la conversación. Si el cliente vio `3. Pixel`, el `3` debe seguir apuntando al mismo registro después de filtrar o pedir más opciones. Esta relación 1:1 prepara una futura reserva en un solo mensaje, sin que el cliente tenga que llevar el seguimiento de un carrito. El carrito actual se conserva en esta entrega.

## Alcance

**Incluido:**

- Mantener una numeración independiente por remitente de WhatsApp y fecha de catálogo. Abrir de nuevo el catálogo o iniciar otro hilo el mismo día no reinicia la numeración. Al cambiar la fecha de catálogo, se empieza en `1`.
- Aplicar la numeración al catálogo de bienvenida, «Ver catálogo», las búsquedas filtradas y «más opciones», tanto en texto como en pies de foto. Los artículos ya numerados conservan su número. Cada artículo nuevo recibe el siguiente número después del mayor asignado. Cada lista muestra solo los resultados de esa consulta, ordenados por número ascendente, aunque queden huecos.
- Conservar el comportamiento de paginación. «Más opciones» no retoma automáticamente una página del catálogo general si la última lista fue filtrada.
- Resolver los números de detalles, fotos y pedidos contra el ID persistido del artículo. Con una referencia de catálogo accesible en el hilo actual, se puede seleccionar un artículo anterior aunque no aparezca en la última lista filtrada. La selección numérica nunca se resuelve por nombre, similitud ni posición en esa última lista.
- Si el hilo actual ya no conserva una referencia accesible a un catálogo mostrado de la fecha vigente, pedir al cliente que vuelva a abrir el catálogo antes de actuar sobre un número. Por ejemplo: «Para asegurarme de elegir el artículo correcto, vuelve a abrir el catálogo y dime el número». Al reabrirlo, los artículos ya numerados conservan sus números del día.
- Mantener los pedidos pendientes. Agregar un artículo no lo reserva. Al confirmar el pedido, verificar que todos los registros exactos sigan disponibles y pasarlos a `reserved` en la misma transacción que confirma el pedido. Si uno no está disponible, no se reserva ninguno y el pedido sigue pendiente.

**Fuera de alcance:**

- Eliminar el carrito o habilitar una reserva directa en un solo mensaje, como «Quiero reservar el 1». Esa frase ilustra el caso de una referencia perdida; no introduce un comando de reserva.
- Cambiar otros canales, los filtros, las reglas de paginación o el flujo de preguntas frecuentes.
- Recuperar referencias de listas sobrescritas antes del despliegue.

## Modelo de datos y contratos

- `whatsapp_catalog_selections.numbered_article_ids` guarda los IDs asignados durante la fecha de catálogo. La posición más uno es el número visible. Cada ID aparece una sola vez y una posición asignada nunca se reutiliza durante esa fecha.
- `whatsapp_catalog_selections.article_ids` sigue representando la última lista enviada por completo y se usa para la paginación. La migración inicializa `numbered_article_ids` con los IDs ya guardados, en el mismo orden, para preservar sus referencias.
- La asignación persistida y la referencia del catálogo en el hilo cumplen funciones distintas. La primera determina el ID exacto; la segunda permite saber si se puede aceptar una selección numérica en ese hilo. El contexto puede ayudar a interpretar la referencia, pero reconstruir los números a partir del historial o pedir al modelo que los deduzca no es un requisito.
- El pedido persistido conserva los IDs exactos seleccionados. La confirmación usa esos IDs, incluso si el catálogo cambió después de agregar los artículos.

## Plan de implementación

1. **Persistir las asignaciones.** Agregar `migrations/013_whatsapp_catalog_numbering.sql` y actualizar `src/services/whatsapp/postgres-whatsapp-catalog-selection-repository.ts`. Guardar las asignaciones de forma atómica por remitente y fecha para que los reintentos conserven los números y las consultas concurrentes no asignen el mismo número a distintos IDs.
2. **Publicar los números estables.** Actualizar `src/services/conversation/conversation.service.ts` y `src/services/whatsapp/whatsapp-conversation.service.ts` para reservar las asignaciones antes del primer envío y usar los mismos números en el texto, los pies de foto y el historial. Si el envío se interrumpe, conservar las asignaciones; actualizar la referencia de paginación solo al completar el envío.
3. **Validar las selecciones numéricas.** En `src/services/whatsapp/whatsapp-conversation.service.ts` y `src/services/orders/orders-feature.ts`, comprobar que el hilo conserva una referencia de catálogo vigente y resolver el número al ID persistido. Si falta el contexto, el número no existe o el artículo ya no está disponible, pedir que se vuelva a consultar el catálogo o que se elija otro número, según corresponda.
4. **Reservar al confirmar el pedido.** En `src/services/orders/postgres-order-repository.ts`, bloquear los registros exactos y verificar su disponibilidad dentro de la transacción existente de confirmación. Actualizar su estado a `reserved` de forma atómica con la confirmación. Enviar el éxito solo después de completar la transacción y conservar el manejo de reintentos del cierre.

## Criterios de aceptación

- [ ] Tras mostrar `1. iPhone`, `2. Samsung` y `3. Pixel`, «solo Pixel» muestra únicamente `3. Pixel`. Con una referencia de catálogo vigente en el hilo, «Detalle del 1» y «Agrega el 1» siguen apuntando al iPhone exacto, si está disponible.
- [ ] Si una búsqueda devuelve primero un Motorola nuevo y luego el Pixel, la respuesta muestra `3. Pixel` y `4. Motorola`, en ese orden, tanto en texto como en pies de foto.
- [ ] Una búsqueda vacía, un fallo de consulta o un artículo que deja de estar disponible no libera números. Tras un envío parcial, un reintento conserva las asignaciones y no avanza la página por el envío fallido.
- [ ] «Ver catálogo» y «más opciones» respetan los números. Una búsqueda filtrada no hace que «más opciones» retome automáticamente una página anterior del catálogo general.
- [ ] Cada remitente tiene su propia numeración. Un nuevo hilo el mismo día conserva las asignaciones; una fecha de catálogo nueva comienza en `1`. Tras desplegar, la última lista vigente conserva sus asignaciones.
- [ ] Si el cliente vio el catálogo, consultó varias FAQ y la referencia a la lista quedó fuera del contexto accesible del hilo, una selección por número provoca una petición para volver a abrir el catálogo. No se agrega ni se reserva ningún artículo. Al volver a abrir el catálogo, se muestran los mismos números para los artículos ya asignados.
- [ ] Agregar un artículo al pedido pendiente no cambia su disponibilidad. Al confirmar, el registro exacto pasa a `reserved` y deja de aparecer como disponible. Un número inválido o un artículo no disponible no provoca una sustitución.
- [ ] Si dos clientes confirman al mismo tiempo pedidos que incluyen el mismo registro, solo uno logra reservarlo. Si el otro pedido tiene más artículos, ninguno se reserva por ese intento y el pedido sigue pendiente.

## Decisiones y riesgos

- **Persistir antes de enviar:** un envío parcial puede dejar números asignados que el cliente no alcanzó a ver. Se conservan para evitar que una referencia ya publicada termine apuntando a otro artículo.
- **Separar identidad y contexto:** un número puede seguir asociado al mismo ID aunque ya no se pueda usar en el hilo actual. Volver a mostrar el catálogo recupera una referencia visible sin renumerar artículos.
- **Confirmar todo o nada:** la disponibilidad vista al agregar un artículo puede cambiar antes de la confirmación. Verificarla al reservar evita confirmar pedidos parciales o reservar el mismo registro dos veces.
