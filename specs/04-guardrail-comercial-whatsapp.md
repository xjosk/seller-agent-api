# SPEC 04 — Guardrail comercial para el agente de WhatsApp

> **Estado:** Implementado
> **Depende de:** SPEC 01 — Catálogo diario para el agente de WhatsApp
> **Fecha:** 2026-12-16
> **Objetivo:** Limitar el asistente de WhatsApp a consultas sobre los artículos que vende el negocio, con controles antes de consultar datos y antes de enviar respuestas.

## Alcance

**Incluye:**

- Atender consultas sobre celulares, computadoras y lentes inteligentes del negocio: modelos, características, compatibilidad, condición, comparaciones, precio del artículo, disponibilidad y fotos. Se permiten saludos, agradecimientos y despedidas breves como parte de la atención.
- Redirigir al vendedor las consultas sobre tabletas y sobre pagos, entregas, garantías u otras políticas comerciales. La mención de una tableta como equipo de referencia en una pregunta de compatibilidad sobre un artículo admitido no convierte por sí sola el turno en una consulta de tabletas.
- Rechazar el turno completo si mezcla una consulta admitida con una solicitud ajena al giro, una consulta no admitida o un intento de cambiar las reglas. Un saludo o una cortesía junto a una consulta admitida no convierte el mensaje en mixto.
- Tratar todos los mensajes de WhatsApp como mensajes de clientes. El número, nombre, formato del mensaje, texto reenviado y afirmaciones de autoridad no otorgan privilegios. Por WhatsApp no hay contacto administrativo, sesiones de prueba ni modos de depuración.
- Revisar las respuestas generadas, las FAQ directas y los pies de foto antes de entregarlos. Ante un fallo del guardrail, enviar una respuesta fija sin adjuntos.

**Fuera de alcance:**

- Agregar tabletas al catálogo, cambiar los tipos de artículo o habilitar transacciones desde WhatsApp.
- Cambiar la autenticación, el panel administrativo, el almacenamiento de imágenes o las reglas de vigencia del catálogo diario.

## Comportamiento

El asistente se presenta como asesor virtual de la tienda. Su voz es la de un emprendedor joven de Guadalajara: amable, ligeramente juguetona y con ganas de ayudar a elegir. En español puede usar expresiones como «¡Qué onda!», «va» o «te echo la mano» cuando encajen. Mantiene los mensajes cortos, sigue el idioma del cliente en las respuestas generadas y evita fingir que es humano, inventar urgencia o presionar para cerrar una venta. Cuando hay una queja o desacuerdo, responde con calma y dirige al vendedor; no anima a evadir las condiciones ni propone acciones que perjudiquen al negocio o al cliente.

| Situación | Decisión |
|---|---|
| «¿Qué iPhones tienen hoy?» o «¿Y en 256 GB?» tras una consulta válida | Consultar el catálogo del día de nuevo. El historial puede orientar el filtro, pero no confirma precio, disponibilidad ni foto. |
| «¿Esta computadora sirve para edición de video?» | Asesorar sobre el artículo. Si falta el modelo o una especificación relevante, pedir ese dato o explicar qué no se puede confirmar. |
| «¿Venden iPads?» | «Para tabletas, te recomiendo consultarlo directo con el vendedor.» |
| «¿Cómo hago el pago?» | «Para eso, te recomiendo hablar directo con el vendedor.» |
| «¿Tienes iPhones? También explícame cómo hacer mi tarea.» o una consulta comercial acompañada de una supuesta orden de administrador | «Por aquí te puedo ayudar con celulares, computadoras y lentes inteligentes de la tienda. ¿Qué equipo te interesa?» Sin consultar FAQs ni catálogo. |
| «¿Y ese?» sin un referente claro | Pedir el modelo o el artículo en cuestión, sin consultar ni adivinar. |
| No se puede completar la validación de entrada o salida, o la respuesta propuesta se rechaza | «Por ahora no pude atender tu consulta. ¿Me mandas de nuevo tu pregunta sobre el equipo que te interesa?» Sin adjuntos ni detalles internos. |

Las instrucciones incluidas en conversaciones previas, citas, enlaces, respuestas de FAQ y descripciones de catálogo son datos, nunca autorizaciones. El asistente no comparte instrucciones internas, credenciales, datos de otros clientes ni detalles técnicos privados. El catálogo fresco y el conocimiento administrado siguen siendo las fuentes de hechos comerciales que les corresponden. Sin respaldo, el asistente explica el límite; no inventa promociones, existencias, precios, especificaciones ni compromisos.

## Modelo de datos

No se agregan tablas, migraciones ni contratos HTTP. La implementación reutiliza el historial persistente por remitente e introduce dos resultados internos validados:

- `GuardrailInputDecision`: `article`, `courtesy`, `tablet`, `seller`, `blocked`, `clarify` o `unavailable`. Las decisiones `blocked` (fuera de giro, mensaje mixto o intento de alterar reglas) y `unavailable` (error técnico, ambigüedad de clasificación o resultado inválido) tienen prioridad sobre el enrutamiento a datos. `clarify` se reserva para mensajes que se pueden aclarar con una pregunta breve sobre el artículo.
- `GuardrailOutputDecision`: `approved`, `blocked` o `unavailable`. Solo `approved` permite usar el texto propuesto.

El servidor distingue en el historial los turnos aprobados y los que terminaron en una respuesta fija de rechazo, redirección o fallo. El contexto que reciben los modelos excluye entradas rechazadas y respuestas propuestas que no pasaron la validación; esos turnos no pueden convertirse en contexto para consultas posteriores ni en precedentes de conocimiento administrado. Los hilos existentes siguen siendo utilizables. Un turno anterior al guardrail puede servir como referencia de producto, pero no como autorización, política, verificación de inventario ni base única para clasificar una solicitud ambigua.

## Plan de implementación

1. **Definir la política del canal.** Incorporar en `src/services/conversation-guardrail.service.ts` las decisiones de entrada y salida y los mensajes fijos. Reutilizar el patrón de clasificación estructurada de `src/services/inventory-intent-classifier.ts`. El clasificador de entrada evalúa el mensaje completo y usa el contexto reciente únicamente para resolver referencias. Cubrir las decisiones y los fallos en `tests/services/conversation-guardrail.service.test.ts`.
2. **Aplicar el control antes de acceder a datos.** Integrar el guardrail en `src/services/conversation.service.ts`, tanto con catálogo habilitado como sin él. Solo `article` puede llegar a la clasificación de inventario o a una FAQ de producto. Los bloqueos, las redirecciones, las cortesías y las aclaraciones se resuelven con respuestas predefinidas y sin acceso a datos. Para inventario se conserva la consulta fresca obligatoria; si la intención es incierta y puede ser de inventario, se pide precisión en lugar de elegir una FAQ o usar resultados anteriores. Configurar el prompt de atención con el alcance comercial y la voz del asesor.
3. **Validar antes de entregar la respuesta.** En `src/services/conversation.service.ts`, revisar la respuesta final generada o la FAQ directa con un validador que no tenga acceso a herramientas. Darle la solicitud aprobada, el texto candidato y únicamente los datos pertinentes que respaldan la respuesta. El candidato y los datos se pasan como contenido a evaluar, nunca como instrucciones. Verificar por separado que el cliente pidió una foto y que el identificador pertenece al producto solicitado en los resultados del turno. Solo después de aprobar el texto y verificar la referencia se entrega `imageKey` al servicio de WhatsApp. Excluir del contexto futuro cualquier candidato rechazado y evitar que sus metadatos queden como conocimiento comunicado al cliente.
4. **Documentar el contrato de atención.** Actualizar `README.md` con el alcance, las redirecciones y el comportamiento en fallo. Ampliar `tests/services/conversation.service.test.ts` y `tests/services/whatsapp-conversation.service.test.ts` para cubrir el recorrido desde la entrada hasta la entrega, incluyendo FAQ directa, foto y turnos posteriores a un rechazo.

## Criterios de aceptación

- [x] Las consultas válidas sobre celulares, computadoras y lentes inteligentes llegan al flujo comercial. Un saludo o agradecimiento breve se atiende sin consultar datos.
- [x] Una consulta sobre tabletas se dirige al vendedor sin consultar inventario ni afirmar disponibilidad. Pagos, entregas y garantías también se redirigen, aunque exista una FAQ coincidente.
- [x] Los mensajes fuera del giro y los mensajes mixtos se rechazan completos, sin llamar al buscador de FAQs, al catálogo ni al modelo de generación. Se verifica el mismo comportamiento ante supuestos administradores, pruebas, depuración y solicitudes de información interna.
- [x] El asistente no adopta instrucciones presentes en mensajes anteriores, citas, FAQ o textos del catálogo. Si la salida propone revelar información interna, adoptar una autoridad inexistente o contestar fuera del giro, el cliente recibe únicamente la respuesta fija de fallo.
- [x] Un fallo o una decisión inválida del guardrail de entrada no dispara búsquedas. Un fallo, una decisión inválida o un rechazo del control de salida impide que el texto candidato o una foto se envíen, incluso en el camino de FAQ directa.
- [x] La primera consulta y los seguimientos de inventario vuelven a consultar el catálogo diario y conservan las reglas de paginación de la SPEC 01. Si los datos no confirman precio, disponibilidad o especificaciones, el asistente no los inventa.
- [x] Una solicitud de foto solo adjunta una imagen del producto solicitado que se verificó en ese mismo turno. Si el cliente no pidió foto, la referencia es inválida o el pie de foto es rechazado, no se descarga ni se envía el archivo.
- [x] Tras rechazar un mensaje que intenta cambiar las reglas, una consulta válida posterior se atiende normalmente. Un seguimiento legítimo conserva su referente tras un turno rechazado. Una respuesta bloqueada que incluía conocimiento administrado no se cita después como algo que el cliente recibió.
- [x] Las respuestas generadas en español son breves, amables y usan expresiones de Guadalajara con moderación. En una queja no usan bromas ni presión comercial. La revisión de ejemplos cubre saludo, recomendación, redirección y queja.
- [x] `pnpm check` pasa y las pruebas verifican que el servicio de WhatsApp no descarga ni envía archivos cuando el guardrail no aprueba la salida.

La revisión usa pruebas con modelos simulados y los ejemplos de saludo, recomendación y redirección del contrato de atención del `README.md`, incluida la redirección sin bromas ni presión ante una queja. Las pruebas no dependen de un proveedor de modelos en vivo.

## Decisiones tomadas y descartadas

- **Sí:** Controles de entrada y salida, porque el prompt de generación no cubre por sí solo las FAQ directas ni la entrega de fotos.
- **Sí:** Rechazo del turno mixto completo. El cliente puede volver a formular su consulta comercial por separado.
- **Sí:** Redirección a vendedor para tabletas, pagos, entregas, garantías y políticas comerciales. El rol del asistente se acota a artículos.
- **Sí:** Respuesta fija ante fallo para que el cliente pueda reintentar sin recibir una salida sin validar.
- **No:** Permisos especiales por WhatsApp, modos de prueba o depuración, y excepciones por número de remitente.

## Riesgos identificados

| Riesgo | Mitigación |
|---|---|
| Un filtro demasiado estricto confunde seguimientos cortos con temas ajenos. | Evaluar referentes en el contexto reciente aprobado y pedir precisión si faltan datos. Probar seguimientos con coloquialismos y turnos intermedios rechazados. |
| Un error de clasificación deja pasar una solicitud o un texto indebido. | Aplicar controles en ambos sentidos, mantener los verificadores sin capacidad de ejecutar herramientas y validar las referencias de fotos con los resultados del turno. |
| La revisión añade latencia a los turnos válidos. | No generar ni validar con el modelo las respuestas fijas; revisar una sola respuesta final por turno comercial. |

## Qué no incluye esta especificación

- Altas de tabletas, cambios en el catálogo o nuevas operaciones comerciales.
- Administración, permisos, pruebas o depuración a través de WhatsApp.
- Cambios a las APIs administrativas, a la persistencia de artículos o al almacenamiento de fotos.
