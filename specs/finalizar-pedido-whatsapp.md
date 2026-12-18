# Finalizar un pedido desde WhatsApp

## Comportamiento esperado

- Al mostrar la lista de artículos agregados, tanto al consultar el carrito como después de agregar un artículo, preguntar: «¿Quieres finalizar tu pedido?». Una consulta que solo pide la cantidad o un carrito vacío no muestra esta pregunta.
- Reconocer estas confirmaciones explícitas y sus variantes inequívocas:
  - «Deseo finalizar mi pedido»
  - «Deseo continuar con mi pedido»
  - «Hagamos mi pedido»
  - «Pasemos a concluir mi pedido»
  - «Quiero concluir mi pedido»
- Aceptar un «sí» breve solo como respuesta directa a la última pregunta de cierre. Las negativas, las preguntas sobre cómo finalizar y las respuestas ambiguas no confirman el pedido.
- Tras confirmar, enviar un solo mensaje reenviable con la lista completa de artículos del pedido confirmado. Su última línea debe ser exactamente:

  > Reenvia este mensaje al vendedor para la compra

## Plan de implementación

1. **Actualizar el flujo del carrito** en `src/services/whatsapp/whatsapp-conversation.service.ts`. Agregar la pregunta a los dos flujos que muestran el listado y registrar cuándo queda pendiente la respuesta de cierre. Invalidar esa espera si el usuario cambia de tema o recibe otra pregunta, para distinguirla de los seguimientos de catálogo y fotos.
2. **Enrutar la confirmación a una herramienta de cierre** dentro de la cola de turnos del remitente, antes del flujo de FAQ o catálogo. La herramienta obtiene la identidad desde el mensaje entrante y busca el pedido pendiente de ese remitente. Si no hay uno con artículos, informa al usuario sin borrar el contexto.
3. **Confirmar el pedido con la lógica existente** de `OrderService.confirm`, que verifica la disponibilidad de los artículos. Conservar el pedido y sus renglones. Si un artículo dejó de estar disponible, informar al usuario y mantener el carrito y el contexto para que pueda ajustarlo.
4. **Limpiar el estado de la conversación** únicamente para el remitente: borrar el historial persistido de su hilo en `src/services/conversation/conversation.service.ts` y eliminar su registro en `src/services/whatsapp/postgres-whatsapp-catalog-selection-repository.ts`, incluidos la selección y el seguimiento pendiente. Hacer que los reintentos del mismo mensaje puedan completar la limpieza o recuperar el resumen del mismo pedido sin confirmar un pedido posterior.
5. **Enviar el resumen de cierre** a partir del pedido confirmado, mediante un solo envío de texto. Preparar un formato compacto y comprobar antes de confirmar que la lista completa y la frase final caben en un mensaje. Si no caben, informar que el resumen no puede enviarse completo en un solo mensaje y conservar el pedido pendiente.

## Verificación

- La pregunta aparece al consultar el listado y al agregar un artículo; no aparece en el catálogo general, el conteo o el carrito vacío.
- Cada una de las cinco frases activa el cierre. Un «sí» solo lo activa tras la pregunta correspondiente y sigue funcionando como respuesta a una oferta de foto cuando esa fue la última pregunta.
- El pedido queda en `confirmed`, conserva todos sus artículos y una compra posterior puede empezar con un pedido nuevo.
- Se envía un único mensaje con todos los artículos y la frase final literal. Un resumen demasiado largo no se corta ni confirma el pedido.
- El historial, los seguimientos y las selecciones del remitente desaparecen; los de otros usuarios se conservan.
- Un artículo no disponible, una limpieza interrumpida y un evento duplicado no provocan una confirmación errónea ni afectan otro pedido.
