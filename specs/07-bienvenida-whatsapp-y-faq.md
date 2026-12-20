# SPEC 07 — Bienvenida de WhatsApp y validación de FAQ

> **Estado:** Aprobado  
> **Depende de:** SPEC 02, SPEC 04, SPEC 06  
> **Fecha:** 2026-12-20  
> **Objetivo:** Reservar la primera respuesta del agente para la bienvenida y evaluar la primera posible FAQ cuando el cliente vuelva a escribir.

## Alcance

**Incluido:**

- **Turno 1 — Cliente:** El primer texto no vacío de un hilo sin conversación activa inicia la bienvenida, aunque sea una pregunta de FAQ, un comando o una búsqueda por modelo. Ese texto no se clasifica ni queda pendiente de respuesta.
- **Turno 2 — Agente:** Envía, en este orden: saludos, catálogo si `showOnFirstGreet` está activo y sugerencias iniciales. Los saludos personalizados se envían por separado y en el orden configurado, con la fragmentación existente. Si no existen o falla su lectura, se usa el saludo fijo. Si el catálogo está vacío, se muestra el aviso existente antes de las sugerencias.
- Las sugerencias iniciales incluyen los comandos y los ejemplos de FAQ existentes. Listar esos ejemplos no implica evaluar si el mensaje de apertura coincide con una FAQ.
- **Turno 3 — Cliente:** Al responder, el agente evalúa únicamente el nuevo texto antes de pasar al flujo habitual. Si coincide con una FAQ disponible, envía su respuesta registrada. Si no coincide, continúa el flujo habitual. El cierre de pedidos y las respuestas esperadas a una oferta de foto conservan su prioridad. Las sugerencias posteriores siguen el flujo habitual sin volver a listar ejemplos de FAQ.

**Fuera de alcance:**

- Cambiar el CRUD, el criterio de coincidencia de FAQ, otros canales, el formato del catálogo o las reglas de pedidos.

## Modelo de datos y contratos

No se agregan estructuras ni migraciones. Se reutilizan el estado del hilo, los mensajes `greeting` y `WhatsAppCatalogSelection`. Al completar la bienvenida, el hilo queda activo incluso si la apertura automática está desactivada o el catálogo está vacío. Cuando se muestra una página, se conserva la selección numerada y el contexto necesario para consultar detalles y pedir «Más opciones».

## Plan de implementación

1. **Desacoplar la apertura automática del texto inicial.** En `src/services/conversation/conversation.service.ts`, reutilizar la generación de la primera página y registrar sus datos para la paginación sin clasificar el mensaje de apertura. Conservar la ruta de apertura por comando para los turnos posteriores.
2. **Enviar la bienvenida como un turno independiente.** En `src/services/whatsapp/whatsapp-conversation.service.ts`, usar la cola existente para enviar los bloques en orden, registrar el hilo y terminar el turno sin pasar el texto inicial al procesamiento habitual. Reutilizar `tryKnowledgeReply` en los turnos posteriores con las excepciones actuales.
3. **Actualizar las pruebas existentes.** Ajustar `tests/services/whatsapp/whatsapp-conversation.service.test.ts`, `tests/services/whatsapp/whatsapp-order-close.integration.test.ts` y `tests/app.test.ts` al nuevo contrato de bienvenida, catálogo y precedencia de FAQ y pedidos.

## Criterios de aceptación

- [ ] «Hola», «¿Hacen envíos?» y «¿Tienen iPhone 15?» producen la misma secuencia de bienvenida en un hilo nuevo. Ninguno activa la búsqueda de FAQ ni recibe una respuesta a su contenido.
- [ ] Los saludos personalizados se envían en orden. Todos los fragmentos de un saludo se envían antes del siguiente. Con una lista vacía o un fallo de lectura, el saludo fijo ocupa su lugar.
- [ ] Con `showOnFirstGreet` activo, el catálogo sale después de los saludos en el formato configurado. Si está vacío, aparece el aviso antes de las sugerencias. Con la opción desactivada, se omite el catálogo.
- [ ] Las sugerencias iniciales incluyen ejemplos si hay FAQ activas. Las sugerencias posteriores no los repiten.
- [ ] Si el cliente abre con «¿Hacen envíos?» y después escribe «Sí, gracias», el agente no contesta la pregunta anterior. Si el cliente vuelve a preguntar «¿Hacen envíos?», recibe la respuesta de la FAQ cuando hay coincidencia.
- [ ] Sin coincidencia, el nuevo texto continúa por el flujo habitual. El cierre de pedidos y las respuestas a una oferta de foto conservan su prioridad.
- [ ] Dos textos consecutivos en un hilo nuevo generan una sola bienvenida. Un mensaje sin texto no la activa.
- [ ] «Detalle del 1» y «Más opciones» funcionan sobre el catálogo de bienvenida.
- [ ] `pnpm check` pasa.

## Decisiones

- **La bienvenida es un turno propio.** El texto de apertura activa la secuencia; no se arrastra como consulta pendiente.
- **El catálogo respeta `showOnFirstGreet`.** Si está habilitado, se abre con cualquier texto inicial válido.
- **Mostrar ejemplos y validar una FAQ son acciones distintas.** Los ejemplos pertenecen a las sugerencias iniciales; la validación empieza con el siguiente texto del cliente.

## Qué queda fuera

Nuevos ajustes administrativos, cambios al motor de FAQ, migraciones y nuevas reglas de catálogo o pedidos.
