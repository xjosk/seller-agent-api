# SPEC 02 — Comportamiento configurable del catálogo de WhatsApp

> **Estado:** Aprobado  
> **Fecha:** 2026-12-19  
> **Objetivo:** Configurar desde `createApp` cuándo se abre el catálogo de WhatsApp y cómo se presenta, conservando el detalle y la paginación desde el chat.

## Alcance

**Incluido:**

- `CreateAppOptions` acepta `catalogBehavior?: CatalogBehavior` en `src/app.ts`. Si se omite, se conserva el flujo actual: catálogo en texto bajo petición.
- `CatalogBehaviorShowOnFirstTurn` recibe un solo formato: `'photo'` o `'text'`. Abre automáticamente la primera página si el primer turno del hilo es un saludo sin otra petición. Una FAQ, una consulta de pedido o una búsqueda por modelo conserva su respuesta habitual.
- `CatalogBehaviorOnUserRequest(commands)` abre el catálogo general en texto cuando el mensaje completo coincide con un comando configurado. La comparación ignora mayúsculas, acentos y puntuación. Las búsquedas por modelo, el detalle y la paginación conservan su ruta actual.
- Se reutilizan las frases de apertura existentes: «Ver catálogo», «Muestra el catálogo», «Quiero ver el catálogo», «Deseo ver los productos» y «¿Qué dispositivo tienen disponibles?». También se reutilizan las palabras clave existentes `catálogo`, `disponibles hoy` y `en stock`. «Más opciones» y «Muéstrame más opciones» siguen siendo seguimientos de paginación.
- El formato `photo` envía un mensaje de imagen por dispositivo, usando su primera imagen. El pie se forma como `${numero}. ${formatArticleHeading(article)}` con `formatArticleHeading` de `src/services/articles/article-heading.ts`. Si falta la imagen o no se puede enviar, el mismo encabezado numerado se envía como mensaje de texto individual.
- El formato `text` conserva la lista numerada actual. El formato elegido se mantiene al paginar.

**Fuera de alcance:**

- Añadir comandos, variables de entorno o migraciones.
- Cambiar el catálogo administrativo o el flujo de pedidos.

## Modelo de datos y contratos

- `CatalogBehavior` expone el formato del listado (`'photo' | 'text'`) y las decisiones de apertura: `shouldShowOnFirstTurn(...)` para decidir según el estado del hilo y la clasificación del turno, y `matchesOpenCommand(text)` para decidir según el comando configurado.
- `CatalogBehaviorShowOnFirstTurn` implementa la apertura automática. Los turnos posteriores conservan las solicitudes explícitas y los seguimientos del flujo actual.
- `CatalogBehaviorOnUserRequest` implementa la coincidencia de comandos. Recibe `readonly string[]` y reutiliza la normalización del catálogo. Una coincidencia no sustituye la validación del mensaje completo.
- No se introducen estructuras persistentes. Se reutilizan `DailyArticleCatalogService` y `WhatsAppCatalogSelection`. La numeración comienza en `1` en cada página y el orden de `articleIds` corresponde al orden presentado en el chat.

## Plan de implementación

1. **Definir las estrategias.** Crear `src/services/articles/catalog/catalog-behavior.ts` con el contrato y sus dos implementaciones. Reutilizar la normalización de `src/services/articles/catalog/catalog-choice.ts`. El flujo en ejecución sigue igual en este paso.
2. **Conectar la apertura al chat.** Pasar `catalogBehavior` desde `src/app.ts` a `src/services/whatsapp/whatsapp-conversation.service.ts`. Detectar el primer turno por el estado del hilo, independientemente de la configuración de FAQ. Reutilizar el catálogo de artículos disponibles y registrar la página automática en el contexto de `src/services/conversation/conversation.service.ts` para los seguimientos. Mantener la precedencia de pedidos y la validación del turno.
3. **Presentar la página en el formato configurado.** Conservar el listado actual para `text`. Para `photo`, reutilizar el envío de imágenes de WhatsApp y `formatArticleHeading` tanto en los pies como en las alternativas en texto. Guardar la selección numerada después de enviar la página completa. Si una página adicional está vacía o no se puede enviar completa, conservar la última selección.

## Criterios de aceptación

- [ ] `createApp` acepta ambas estrategias. Si se omite `catalogBehavior`, el catálogo sigue disponible bajo petición con el listado de texto actual.
- [ ] Con `CatalogBehaviorShowOnFirstTurn`, un saludo inicial abre una sola página con hasta 20 artículos vigentes, incluso sin FAQ configuradas. Un saludo posterior del mismo hilo no vuelve a abrirla.
- [ ] Una primera consulta de FAQ, pedido o modelo conserva su respuesta sin añadir automáticamente el catálogo general.
- [ ] Con `CatalogBehaviorOnUserRequest`, un comando configurado abre el catálogo general en texto. También coincide si solo cambian mayúsculas, acentos o puntuación. Una coincidencia parcial no activa la apertura.
- [ ] En modo `photo`, cada dispositivo con imagen recibe un mensaje separado con el encabezado numerado de `formatArticleHeading`. Si falta la imagen o falla su envío, el texto alternativo muestra exactamente el mismo encabezado numerado.
- [ ] «Más opciones» consulta una página nueva del inventario vigente y conserva el formato. Si no hay más resultados, el detalle sigue apuntando a la última página mostrada.
- [ ] «Detalle del 1» abre la ficha del artículo `1` de la última página en ambos formatos. La selección numérica y la oferta de foto conservan sus reglas actuales, también con pedidos habilitados.
- [ ] Las pruebas de `tests/app.test.ts` y `tests/services/whatsapp/whatsapp-conversation.service.test.ts` cubren la configuración, la apertura, la alternativa en texto y la navegación. `pnpm check` pasa.

## Decisiones

- **Un formato por instancia.** La paginación mantiene la presentación de la apertura.
- **Apertura automática en un saludo inicial.** Las consultas concretas conservan su respuesta.
- **Encabezado reutilizado.** El pie y su alternativa en texto usan `formatArticleHeading` para mantener el mismo formato comercial que el listado actual.
- **Alternativa individual en texto.** Una foto fallida no cambia el número ni obliga a repetir toda la página.
- **Compatibilidad al omitir la opción.** Los consumidores actuales conservan su comportamiento sin modificar la configuración.

## Riesgos

| Riesgo | Mitigación |
| --- | --- |
| La página automática no queda en el historial y «Más opciones» repite la primera página. | Registrar la página automática en el contexto que usa el seguimiento actual. |
| Una foto fallida hace que el número visible apunte a otro artículo. | Mantener el orden de la página y usar el mismo encabezado numerado en la alternativa de texto. |
| El envío automático de una foto se extiende a otros flujos. | Limitarlo a páginas vigentes en modo `photo` y conservar la validación actual de las fotos solicitadas desde la ficha. |

## Qué queda fuera

- Comandos nuevos, variables de entorno, migraciones y cambios al catálogo administrativo o al flujo de pedidos.
