# SPEC 01 — Pedidos como feature opcional

> **Estado:** Aprobado  
> **Fecha:** 2026-12-18  
> **Objetivo:** Desacoplar el flujo completo de pedidos de WhatsApp y permitir activarlo u omitirlo desde `createApp`.

**Referencia de comportamiento:** [Finalizar un pedido desde WhatsApp](finalizar-pedido-whatsapp.md).

## Alcance

**Incluido:**

- Agregar `orders` como opción de `CreateAppOptions` en `src/app.ts`. Omitirla deja la aplicación sin la feature de pedidos. `src/main.ts` la pasa explícitamente en el arranque actual.
- Mover a la feature la detección de intenciones, la selección para agregar artículos, la consulta y el conteo del carrito, el resumen, la finalización y la cancelación. La feature también será dueña de sus textos, sugerencias, preguntas de confirmación y reglas para interpretar respuestas breves.
- Mantener WhatsApp como adaptador. Proporciona los identificadores de cliente, conversación y evento, así como el acceso al catálogo vigente, el envío de respuestas y la limpieza del contexto. La feature no importa clases ni tipos de WhatsApp.
- Con pedidos desactivados, un número válido de la lista vigente abre directamente la ficha y conserva la oferta de foto cuando corresponda. Las solicitudes explícitas de pedido pasan al flujo general. El guardrail general, el catálogo y las FAQ siguen funcionando.

**Fuera de alcance:**

- Migrar datos o rediseñar las tablas existentes.
- Añadir una variable de entorno, rutas de pedidos, pagos, otro canal o comandos nuevos para modificar el carrito.
- Garantizar continuidad para pedidos, preguntas pendientes o intentos de cierre creados antes del refactor. El flujo no está en producción y los datos de esas tablas se eliminan regularmente.

## Modelo de datos y contratos

No se introducen estructuras persistentes nuevas. Se reutilizan `orders`, `order_items`, `whatsapp_order_close_prompts`, `whatsapp_order_close_attempts` y `whatsapp_catalog_selections`.

`OrdersFeature` será el contrato opcional que recibe `createApp`. La feature trabaja con identificadores de cliente, conversación y evento independientes del canal. Los adaptadores traducen esos identificadores a las claves de las tablas existentes. El canal indica el límite para enviar el resumen en un solo mensaje; la feature valida que el resumen completo quepa antes de confirmar.

## Plan de implementación

1. **Separar la persistencia de cierre del catálogo.** Extraer las operaciones de confirmación pendiente, intentos y limpieza de `src/services/whatsapp/postgres-whatsapp-catalog-selection-repository.ts` a un adaptador de persistencia de pedidos. Actualizar el cableado para mantener operativo el flujo actual.
2. **Neutralizar el contrato de cierre.** Actualizar `src/services/orders/order-repository.ts`, `order.service.ts` y `postgres-order-repository.ts` para que el dominio no dependa de tipos ni tablas específicas de WhatsApp. Mantener el cambio de estado, el registro de la respuesta y el marcador de limpieza dentro de la misma transacción.
3. **Extraer la conversación de pedidos.** Crear `src/services/orders/orders-feature.ts` y trasladar desde `src/services/whatsapp/whatsapp-conversation.service.ts` las reglas y respuestas del carrito, la finalización y la cancelación. Conservar en WhatsApp la cola por conversación y la adaptación de mensajes. Mantener la precedencia de las confirmaciones y distinguirlas de las respuestas a una oferta de foto.
4. **Componer la feature desde la aplicación.** Agregar `orders` a `CreateAppOptions`, pasarla desde `src/main.ts` y conectar el catálogo al comportamiento sin pedidos cuando se omita. Una selección numérica válida abre la ficha en ese modo, aunque la lista tenga un seguimiento previo para agregar artículos.

## Criterios de aceptación

- [ ] Sin `orders`, el webhook procesa mensajes y siguen disponibles el catálogo, las fichas, las fotos y las FAQ. Las solicitudes de pedidos pasan al flujo general sin consultar ni modificar pedidos ni ofrecer comandos del carrito.
- [ ] Sin `orders`, un número válido de la lista vigente abre la ficha y ofrece una foto cuando corresponde. Una selección vencida o inválida no abre una ficha incorrecta.
- [ ] Con `orders`, se puede agregar, listar y contar artículos. El listado y la incorporación ofrecen finalizar; el conteo y el carrito vacío no lo ofrecen.
- [ ] Las frases explícitas de cierre documentadas siguen funcionando. Un «Sí» breve solo confirma la acción de pedido que corresponda a la pregunta pendiente. Una negativa, una respuesta ambigua o una respuesta a la oferta de foto no cierra un pedido.
- [ ] Al finalizar, se envía un solo mensaje con todos los artículos y la última línea exacta `Reenvia este mensaje al vendedor para la compra`. Si falta disponibilidad o el resumen completo no cabe, el pedido sigue pendiente.
- [ ] Cancelar requiere confirmación. Tanto al finalizar como al cancelar, se conservan el pedido y sus artículos; solo se limpia el historial y la selección del cliente correspondiente.
- [ ] Con datos creados por la nueva implementación, reintentar un cierre puede recuperar su respuesta o completar una limpieza interrumpida sin cerrar otro pedido ni volver a enviar una respuesta ya marcada como enviada.
- [ ] Las pruebas ejercitan `createApp` con y sin `orders` y verifican el cierre y sus reintentos con una base limpia. `pnpm check` pasa.

## Decisiones

- **Inyección opcional desde `createApp`.** La configuración en código basta para integrar u omitir el flujo; no hace falta una variable de entorno.
- **Tablas existentes, contratos neutrales.** Los adaptadores encapsulan los nombres y claves actuales. El desacoplamiento no necesita una migración ni una estrategia de transición de datos.
- **Flujo general en ausencia de pedidos.** No se agrega un detector de solicitudes de pedidos deshabilitados. El catálogo interpreta el número como una solicitud de detalle.
- **Reglas específicas dentro de la feature.** Se extraen las intenciones, confirmaciones y respuestas de pedidos. El guardrail general permanece en conversación porque no contiene reglas específicas del carrito.

## Riesgos

| Riesgo | Mitigación |
| --- | --- |
| Un fallo deja el pedido cerrado sin una respuesta recuperable. | Registrar el cierre, la respuesta y el marcador de limpieza en la misma transacción. |
| Un «Sí» activa una acción distinta de la que esperaba el cliente. | Conservar la precedencia de las preguntas y verificar confirmación, cancelación y oferta de foto por separado. |

## Qué queda fuera

- Migraciones, compatibilidad con datos anteriores al refactor y continuidad de producción.
- Nuevas rutas, pagos, canales, comandos y variables de entorno.
