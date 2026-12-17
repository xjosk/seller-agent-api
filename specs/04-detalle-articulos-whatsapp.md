# SPEC 04 — Detalle de artículos por número en WhatsApp

> **Estatus:** Aprobado
> **Depende de:** SPEC 03\
> **Fecha:** 2026-12-17

## Objetivo

Permitir que el usuario consulte el detalle de un artículo del catálogo por su número y decida después si quiere ver su foto o hacer otra petición.

## Alcance

**Incluye:** listar artículos, agregar un artículo por número, consultar su detalle por número y responder preguntas frecuentes mediante la búsqueda semántica existente en la base vectorial. Se conservan las consultas de conteo y resumen del carrito. La foto se ofrece como parte del flujo de detalle.

**Fuera de alcance:** cambiar el índice o el umbral de similitud de las preguntas frecuentes, modificar la gestión de pedidos o enviar fotos directamente desde el listado.

## Flujo de conversación

1. **Al mostrar un listado**, el agente pregunta: «¿Quieres consultar más artículos, agregar uno o ver su detalle? Para agregarlo o ver su detalle, dime su número».
2. **Si el usuario dice solo «2» y la acción no está clara**, el agente pregunta: «¿Quieres ver el detalle del 2 o agregarlo?». El carrito queda intacto mientras espera la respuesta. «Detalle del 2» y «Agrega el 2» se resuelven directamente. Si el agente ya preguntó por el número para ver detalle o agregar otro artículo, «2» ejecuta esa acción.
3. **Si el usuario pide un detalle, una característica o una foto por nombre**, el agente exige un número. Si hay un listado vigente, pide elegir de ese listado. Si no lo hay, muestra opciones numeradas y pide elegir, aunque haya una sola opción. Se aceptan referencias inequívocas como «el primero» o «el número 2». Una selección múltiple o fuera de rango se corrige pidiendo un único número válido.
4. **Al entregar el detalle**, el agente muestra nombre, variante, precio vigente en MXN, descripción y especificaciones registradas para el tipo de artículo. Omite campos vacíos. Si el artículo ya no está disponible, lo indica y permite elegir otro número. Consultar el detalle nunca agrega el artículo al carrito.
5. **Después del detalle**, el agente pregunta: «¿Quieres ver la foto del producto o continuar con otra petición?». «Sí», «foto» o «ver foto» envían una imagen del artículo recién consultado sin pedir el número otra vez. Si el artículo no tiene foto, se indica al dar el detalle y se invita a continuar. Si falla el envío, se informa y se permite continuar. Una nueva petición se atiende directamente y cierra la oferta de foto anterior.

## Modelo de datos

Se amplía `whatsapp_catalog_selections` para guardar, por remitente, el paso pendiente: elegir acción, elegir número para detalle, elegir número para alta o responder a la oferta de foto. Cuando ya se resolvió un número, se guarda el ID exacto del artículo para que una respuesta posterior no apunte a otro producto.

La lista y el paso pendiente sobreviven a reinicios y vencen al cambiar el día en `America/Mexico_City`. Un nuevo listado sustituye la selección anterior y reinicia la numeración. Una búsqueda vacía o fallida conserva la lista anterior si sigue vigente. Los registros existentes siguen siendo válidos sin un paso pendiente.

## Implementación y verificación

1. Añadir `migrations/007_whatsapp_catalog_follow_up.sql` y ampliar `src/services/postgres-whatsapp-catalog-selection-repository.ts` para persistir el seguimiento junto al listado existente. Verificar que los registros previos se siguen leyendo.
2. Actualizar el cierre del listado en `src/services/conversation.service.ts` y resolver primero la acción y luego el número en `src/services/whatsapp-conversation.service.ts`. Reutilizar la lista vigente y `OrderService` para las altas. Ajustar el enrutamiento para que una consulta específica de producto no responda por nombre ni se confunda con una FAQ.
3. En `src/services/whatsapp-conversation.service.ts`, recuperar el artículo por ID, comprobar que sigue disponible en el catálogo vigente y preparar la ficha con los datos registrados. Conectar la consulta desde `src/main.ts` y reutilizar el envío de imágenes de `src/services/whatsapp-message.service.ts` para la foto confirmada.

## Criterios de aceptación

- [ ] Un listado no vacío ofrece consultar más artículos, agregar uno por número o ver su detalle por número.
- [ ] Tras un listado, «2» sin una acción pendiente pide aclaración y no modifica el carrito. Si el usuario contesta «detalle», recibe la ficha del 2.
- [ ] «Agrega el 2» y «Detalle del 2» ejecutan acciones distintas sobre el mismo artículo. Si el agente acaba de preguntar si se quiere agregar otro artículo, «2» agrega directamente.
- [ ] Un nombre sin número, varios números o un número fuera de rango no seleccionan ningún artículo. Si se pide un detalle sin lista vigente, se muestran opciones y se exige elegir por número.
- [ ] La ficha muestra datos vigentes, omite campos vacíos y no modifica el carrito. Si el artículo dejó de estar disponible, el agente lo indica.
- [ ] Tras recibir el detalle, «sí» envía una sola foto de ese artículo. Si no hay foto o falla el envío, el agente informa y permite continuar. Una nueva petición invalida la oferta anterior.
- [ ] Reiniciar el servicio conserva el paso pendiente. Cambiar de listado o llegar a la medianoche de Ciudad de México impide resolver respuestas usando la lista anterior.
- [ ] Una pregunta frecuente formulada con otras palabras recupera la respuesta activa mediante similitud semántica cuando supera el umbral vigente. Las consultas de conteo y resumen del carrito siguen funcionando.

## Decisiones y riesgos

- **Preguntar antes de actuar si el número es ambiguo.** Así, pedir un detalle no se convierte accidentalmente en un alta.
- **Vincular la foto al ID del detalle.** La aplicación comprueba la disponibilidad antes de enviar la imagen y evita que una nueva numeración cambie el producto elegido.
- **Reutilizar la búsqueda semántica actual.** Las respuestas administradas siguen viniendo de la base vectorial.

## Qué queda fuera de esta spec

- Seleccionar por nombre, enviar una foto sin pasar por el detalle o enviar galerías.
- Cambiar el funcionamiento interno del carrito, los pedidos o el índice de preguntas frecuentes.
