# Especificación funcional y técnica: agente de ventas para WhatsApp e Instagram

- **Negocio:** venta de celulares y tecnología
- **Canales:** WhatsApp Business Platform (Cloud API) e Instagram Messaging API
- **Estado:** propuesta para validación
- **Fecha:** 7 de diciembre de 2026
- **Idioma inicial:** español
- **Alcance del documento:** discovery, comportamiento conversacional, integraciones, estrategia del número de WhatsApp, criterios de aceptación y plan de entrega

## 1. Resumen ejecutivo

Se implementará **un único servicio de conversación y lógica comercial con dos adaptadores de canal**, no dos agentes independientes. WhatsApp e Instagram compartirán inventario, carrito, pedidos, reglas de recomendación, pagos y seguimiento; cada adaptador se encargará de las diferencias de formato y políticas de Meta.

El agente podrá:

1. Dar la bienvenida y presentar el inventario disponible.
2. Identificar si el cliente busca una recomendación por presupuesto o un equipo concreto.
3. Recomendar productos reales y disponibles; si no hay una opción dentro del presupuesto, ofrecer explícitamente el equipo más económico disponible.
4. Ayudar a seleccionar y confirmar uno o varios productos.
5. Crear el pedido y compartir los datos bancarios configurados y/o un enlace de pago.
6. Esperar una confirmación de pago emitida por la plataforma externa y, solo después, solicitar contacto y entrega.
7. Informar cambios de estado del envío y permitir consultas de seguimiento.

El agente **no decidirá que un pago fue realizado** a partir de una captura, un comprobante o un mensaje como “ya pagué”. Esa transición dependerá de un evento autenticado de la plataforma de pagos o del sistema comercial autorizado.

### Decisión recomendada sobre el número actual

La primera alternativa es **mantener el número que los clientes ya reconocen**, migrarlo de WhatsApp personal a WhatsApp Business App y conectarlo a Cloud API mediante el flujo de **Coexistence** con un Solution Partner o Tech Provider compatible. Esto permite conservar el número, seguir usando la aplicación para conversaciones individuales y habilitar la automatización por API.

Antes de elegir esta vía se deben validar la elegibilidad real de la cuenta y aceptar limitaciones: las listas de difusión quedan de solo lectura, se desactivan ciertos tipos de mensajes en chats individuales, los dispositivos vinculados se desvinculan durante el alta y la API no incorpora los chats grupales ni las llamadas de la aplicación.

Si se necesita conservar WhatsApp personal sin cambios, o las limitaciones no son aceptables, se recomienda **adquirir un número empresarial dedicado** y ejecutar una transición comunicada. Meta permite registrar y verificar números, pero **no sustituye a una operadora telefónica ni proporciona una línea permanente de producción**; su número de prueba sirve para desarrollo, no como identidad comercial definitiva.

## 2. Objetivos y resultados

### 2.1 Objetivos

- Reducir el tiempo de primera respuesta en ambos canales.
- Mostrar únicamente precios y existencias obtenidos de la fuente comercial vigente.
- Convertir consultas en pedidos confirmados sin perder el contexto de la conversación.
- Mantener trazabilidad entre canal, cliente, carrito, pedido, pago y envío.
- Permitir que el vendedor retome cualquier conversación sin que el agente compita con él.
- Automatizar notificaciones transaccionales sin inventar estados de pago o logística.

### 2.2 Indicadores iniciales

- Tiempo de primera respuesta automática.
- Porcentaje de conversaciones con recomendación de producto.
- Conversión de recomendación a pedido y de pedido a pago confirmado.
- Tasa de transferencia a atención humana y motivo.
- Pedidos con datos de entrega completos después del pago.
- Notificaciones de envío entregadas, fallidas y reintentadas.
- Errores de sincronización de inventario y de webhooks.

No se fijan metas comerciales numéricas hasta disponer de una línea base.

## 3. Alcance

### 3.1 Incluido en el MVP

- Atención de mensajes directos entrantes de WhatsApp e Instagram.
- Bienvenida, catálogo resumido, búsqueda y detalle de productos.
- Recomendación por presupuesto y búsqueda por marca, modelo o características.
- Carrito con uno o varios productos y cantidades.
- Creación de pedido, datos bancarios y generación/uso de enlace de pago externo.
- Recepción idempotente de confirmación de pago externa.
- Captura posterior al pago de nombre, teléfono y datos de entrega.
- Consulta y notificaciones de estado del envío.
- Transferencia a una persona y pausa de la automatización.
- Registro auditable de eventos, mensajes y transacciones.
- Manejo de ventanas de mensajería, consentimiento y plantillas de WhatsApp.

### 3.2 Fuera del MVP

- Campañas promocionales masivas o remarketing.
- Respuesta a comentarios públicos, grupos, llamadas de voz o video.
- Procesamiento de tarjetas dentro del chat o almacenamiento de datos bancarios del cliente.
- Conciliación automática de transferencias basada en capturas o IA.
- Gestión completa de inventario, facturación, devoluciones, garantías o logística.
- Generación de guías si no la proporciona la plataforma logística existente.
- Interpretación de mensajes de voz y búsqueda por imágenes.
- Catálogo multilingüe o multimoneda.

Estas funciones pueden agregarse posteriormente sin cambiar el núcleo del pedido.

## 4. Supuestos y decisiones necesarias

### 4.1 Supuestos del diseño

- Existe o existirá una fuente única de inventario con precio, moneda y existencias consultables.
- La moneda inicial será única y estará configurada por negocio.
- Los enlaces de pago y la confirmación serán proporcionados por una plataforma externa con API o webhooks.
- El estado logístico será proporcionado por una plataforma externa o por un operador autorizado.
- El cliente inicia la conversación o ha otorgado el consentimiento requerido para recibir mensajes.
- El precio final antes del pago debe incluir todos los cargos conocidos.

**Supuesto comercial importante:** para el MVP, el envío es gratuito, está incluido o tiene una tarifa fija publicada. Si el costo depende del domicilio, será necesario solicitar al menos código postal/zona **antes** de generar el cobro; no se debe cobrar un total y descubrir después un recargo de envío.

### 4.2 Preguntas por cerrar antes de implementar

1. ¿En qué país opera el negocio, con qué moneda y bajo qué reglas fiscales?
2. ¿El número actual usa WhatsApp personal o WhatsApp Business App y en qué versión?
3. ¿El vendedor depende de listas de difusión, mensajes temporales, grupos o dispositivos vinculados?
4. ¿Dónde se administra hoy el inventario y con qué frecuencia cambia?
5. ¿Qué atributos definen un producto: nuevo/usado, almacenamiento, color, garantía, IMEI, accesorios?
6. ¿El stock se reserva al crear el pedido? ¿Durante cuánto tiempo expira una reserva sin pago?
7. ¿Qué proveedor genera enlaces de pago y qué eventos de webhook ofrece?
8. ¿Cómo se confirman las transferencias bancarias y quién tiene permiso para hacerlo?
9. ¿El envío tiene costo fijo o variable? ¿Qué datos mínimos exige la paquetería?
10. ¿Qué plataforma o persona actualiza los estados y el número de guía?
11. ¿Qué datos de contacto son obligatorios y cuál es la política de retención/privacidad?
12. ¿Quién atiende escalaciones y en qué horario?

Estas preguntas no impiden definir la arquitectura, pero sí condicionan la configuración de producción.

## 5. Actores

- **Cliente:** consulta, selecciona, paga externamente, proporciona entrega y consulta su pedido.
- **Vendedor/agente humano:** interviene conversaciones, resuelve excepciones y administra el negocio.
- **Agente conversacional:** ejecuta el flujo y consulta servicios; no es fuente de verdad transaccional.
- **Plataforma de inventario:** informa productos, precios y existencias.
- **Plataforma de pagos/comercial:** crea cobros y confirma pagos.
- **Plataforma logística:** informa guía, estados, incidencias y entrega.
- **Meta:** transporta mensajes y eventos de WhatsApp e Instagram.

## 6. Arquitectura propuesta

```text
WhatsApp Cloud API ───┐
                      ├─> Webhooks Meta -> validación -> normalización -> cola
Instagram Messaging ──┘                                      │
                                                             v
                                                Orquestador de conversación
                                                   (máquina de estados)
                                                             │
                  ┌──────────────────────┬───────────────────┼──────────────────┐
                  v                      v                   v                  v
              Inventario             Pedidos             Pagos              Envíos
                  │                      │                   │                  │
                  └──────────────────────┴──────> Base de datos <──────────────┘
                                                             │
                                      ┌──────────────────────┴─────────────────┐
                                      v                                        v
                            Adaptador WhatsApp                       Adaptador Instagram
                                                             │
                                                  Atención humana / operación
```

### 6.1 Componentes

1. **Conectores Meta**
   - Reciben mensajes, respuestas interactivas, estados de entrega y errores.
   - Verifican la firma del webhook y responden rápidamente; el procesamiento pesado es asíncrono.
   - Convierten cada evento a un formato interno común.
   - Envían texto, imágenes y elementos interactivos según las capacidades del canal.

2. **Orquestador de conversación**
   - Mantiene el estado y las transiciones permitidas.
   - Usa reglas determinísticas para importes, disponibilidad, confirmación y cobro.
   - Puede usar lenguaje natural para entender intenciones y redactar respuestas, pero nunca como fuente de precio, stock, pago o envío.

3. **Servicios de dominio**
   - Inventario, recomendaciones, carrito, pedidos, pagos, direcciones y envíos.
   - Toda operación externa usa identificadores y claves de idempotencia.

4. **Persistencia**
   - Guarda conversaciones, identidades por canal, mensajes, carritos, pedidos y eventos procesados.
   - Conserva el precio mostrado como instantánea, pero vuelve a validar disponibilidad y total al confirmar.

5. **Salida confiable de mensajes**
   - Registra cada notificación antes de enviarla y procesa reintentos con una cola/outbox.
   - Evita duplicados cuando Meta, pagos o logística repiten un evento.

6. **Control humano**
   - Permite pausar/reanudar el agente por conversación.
   - Con Coexistence, procesa los mensajes enviados desde WhatsApp Business App (`smb_message_echoes`) para mantener el historial y evitar respuestas duplicadas.

## 7. Modelo conceptual de datos

| Entidad | Información mínima |
|---|---|
| `Customer` | ID interno, nombre, teléfono normalizado, consentimientos |
| `ChannelIdentity` | canal, ID externo del usuario, ID de cuenta comercial, cliente asociado |
| `Conversation` | canal, estado, carrito/pedido activo, última interacción, modo humano |
| `Message` | ID externo, dirección, tipo, contenido, fecha, entrega/error |
| `Product` | SKU, marca, modelo, variante, atributos, moneda, precio, activo |
| `InventorySnapshot` | SKU, cantidad disponible, fecha de actualización, origen |
| `CartItem` | SKU, cantidad, precio unitario mostrado |
| `Order` | número, artículos, subtotal/cargos/total, moneda, estado, expiración |
| `Payment` | ID externo, método, enlace, estado, importe, fecha de confirmación |
| `DeliveryDetails` | destinatario, contacto, dirección, referencias, coordenadas opcionales |
| `Shipment` | transportista, guía, URL de seguimiento, estado, fecha estimada confirmada |
| `ProcessedEvent` | origen, ID de evento, hash, fecha de procesamiento, resultado |

Las identidades de WhatsApp e Instagram no se fusionarán solo porque tengan nombres parecidos. La vinculación requerirá un dato verificable, como el pedido y teléfono, o una acción del operador.

## 8. Flujo conversacional

### 8.1 Estados principales

| Estado | Entrada o acción | Salida esperada |
|---|---|---|
| `WELCOME` | Primer mensaje o nuevo diálogo | Bienvenida, identificación del asistente y opciones |
| `BROWSING` | Cliente pide inventario | Categorías/productos paginados |
| `SELECT_INTENT` | Cliente aún no define búsqueda | “Tengo un presupuesto” / “Busco un equipo” |
| `BUDGET_INPUT` | Elige presupuesto | Importe validado y preferencias opcionales |
| `PRODUCT_SEARCH` | Elige equipo concreto | Marca/modelo/características normalizados |
| `RECOMMENDATION` | Resultado de inventario | Hasta tres opciones reales o alternativa económica |
| `PRODUCT_DETAIL` | Selecciona un producto | Precio, atributos, disponibilidad y cantidad |
| `CART_CONFIRMATION` | Agrega/modifica/elimina artículos | Resumen y confirmación expresa |
| `PENDING_PAYMENT` | Pedido creado | Datos bancarios y/o enlace único |
| `PAYMENT_CONFIRMED` | Webhook externo válido | Confirmación y solicitud de contacto |
| `COLLECT_CONTACT` | Pago confirmado | Nombre y teléfono validados |
| `COLLECT_DELIVERY` | Contacto completo | Dirección y ubicación/referencias |
| `READY_FOR_DISPATCH` | Datos completos | Pedido listo para operación |
| `SHIPPING` | Pedido logístico activo | Consulta y avisos de estado |
| `COMPLETED` | Entrega confirmada | Cierre y canal de soporte |
| `HUMAN_HANDOFF` | Solicitud o excepción | Automatización pausada |
| `CANCELLED` | Cancelación/expiración | Cierre sin afirmar pago o envío |

Un mensaje fuera de contexto no debe reiniciar el pedido. El orquestador decidirá si responde una pregunta lateral y vuelve al estado previo o solicita confirmación antes de cambiar de intención.

### 8.2 Bienvenida e inventario

Mensaje orientativo:

> Hola, soy el asistente virtual de **[Negocio]**. Puedo ayudarte a encontrar celulares y tecnología disponibles. ¿Qué prefieres: **“Tengo un presupuesto”** o **“Busco un equipo”**? También puedes escribir **“Ver inventario”** o **“Asesor”**.

Reglas:

- Presentar inicialmente un resumen, no una lista extensa de todo el catálogo.
- Permitir explorar por categoría, marca y rango de precio con paginación.
- Cada tarjeta incluye nombre, variante relevante, precio, moneda y disponibilidad.
- Si el inventario no está sincronizado o está vacío, no presentar productos almacenados como si estuvieran disponibles; informar y ofrecer asesor.
- En Instagram usar respuestas rápidas o texto equivalente. La experiencia no dependerá de botones que no estén disponibles en todos sus clientes.

### 8.3 Recomendación por presupuesto

1. Solicitar importe y confirmar moneda cuando no sea evidente.
2. Rechazar importes vacíos, no numéricos, cero o negativos con una explicación breve.
3. Preguntar preferencias opcionales: marca, almacenamiento, condición o tipo de uso.
4. Filtrar productos activos con stock real mayor o igual a la cantidad solicitada.
5. Seleccionar candidatos cuyo precio sea menor o igual al presupuesto.
6. Ordenar por coincidencia de preferencias y cercanía al presupuesto, sin excederlo.
7. Presentar hasta tres opciones y permitir ajustar preferencias.
8. Si no existe ningún candidato dentro del presupuesto:
   - Decir claramente que no hay opciones disponibles dentro de ese importe.
   - Ofrecer el **producto disponible más económico**, indicando su precio y la diferencia respecto al presupuesto.
   - No presentarlo como si cumpliera el presupuesto ni agregarlo automáticamente al carrito.
9. Si no existe inventario disponible, escalar o registrar la solicitud sin simular una recomendación.

Cuando el cliente menciona un equipo de referencia, “similar” significa misma categoría y máxima coincidencia posible en marca, almacenamiento, condición y características; cualquier sustitución debe explicarse.

### 8.4 Equipo concreto y confirmación del carrito

- Aceptar consultas por marca, modelo, SKU y atributos.
- Si hay varias variantes, pedir una aclaración específica.
- Si no existe, mostrar alternativas reales sin afirmar equivalencias no verificadas.
- Permitir agregar varios artículos, cambiar cantidades y eliminar productos.
- Antes de crear el pedido, mostrar artículos, cantidades, precios, cargos conocidos, total y moneda.
- Revalidar precio y stock justo antes de la confirmación final.
- Si cambió algo, mostrar el nuevo resumen y exigir otra confirmación.
- La frase de confirmación debe ser inequívoca; “me interesa” no equivale a confirmar un pedido.

### 8.5 Pago

Después de la confirmación:

1. Crear el pedido en estado `PENDING_PAYMENT` y, si el sistema lo soporta, reservar stock por un tiempo configurable.
2. Compartir uno o ambos métodos configurados:
   - Datos bancarios del negocio obtenidos de configuración protegida.
   - Enlace de pago único asociado al pedido, importe y moneda.
3. Mostrar referencia del pedido, importe, vigencia y pasos siguientes.
4. No solicitar números completos de tarjeta, CVV, contraseñas ni códigos OTP.
5. Si el cliente dice que pagó o envía un comprobante, responder que está pendiente de validación. No avanzar a datos de entrega por esa evidencia.
6. Avanzar únicamente al recibir `payment.confirmed` de una fuente autorizada, validando:
   - Firma/autenticidad y ausencia de replay.
   - Pedido, importe y moneda coincidentes.
   - Estado final de pago.
   - Idempotencia por ID de evento y de pago.
7. Si el pago llega después de expirar la reserva, marcar una excepción para operación; no prometer automáticamente un producto inexistente.
8. Un pago rechazado, cancelado o reembolsado no equivale a confirmado.

### 8.6 Contacto y localización después del pago

Solicitar secuencialmente:

- Nombre completo de quien recibe.
- Teléfono de contacto con código de país cuando corresponda.
- Calle y número, colonia/barrio, ciudad, estado/provincia, código postal, país y referencias según configuración local.
- Ubicación geográfica o enlace de mapa como complemento opcional, salvo que la operación logística lo defina como sustituto válido.

Reglas:

- Informar para qué se usarán los datos y enlazar el aviso de privacidad.
- No volver a pedir datos ya confirmados; permitir corregirlos antes del despacho.
- Validar campos y pedir solo el dato faltante o ambiguo.
- En WhatsApp se pueden aprovechar formatos de ubicación soportados; en Instagram siempre debe existir una alternativa de dirección escrita o enlace de mapa.
- Al completar, mostrar un resumen y solicitar confirmación.
- Cambios posteriores al despacho se transfieren a operación; el agente no garantiza que sean posibles.

### 8.7 Estados de envío

Estados internos mínimos:

- `PREPARING`: pedido en preparación.
- `SHIPPED`: entregado al transportista, con guía si existe.
- `IN_TRANSIT`: en tránsito.
- `OUT_FOR_DELIVERY`: en reparto.
- `DELIVERED`: entrega confirmada.
- `EXCEPTION`: retraso, dirección problemática o incidencia; requiere mensaje prudente y posible intervención.
- `CANCELLED` / `RETURNED`: cancelado o devuelto, sin confundirlos con entregado.

Reglas:

- Toda actualización proviene de una fuente autorizada y se procesa de forma idempotente.
- Ignorar o alertar transiciones regresivas inválidas; no notificar estados obsoletos fuera de orden.
- Incluir número de pedido, estado comprensible, guía/URL cuando exista y próximo paso.
- No inventar fechas estimadas; mostrar solo las proporcionadas por logística y etiquetarlas como estimadas.
- Permitir “¿Dónde está mi pedido?” dentro de la conversación vinculada.
- No exponer dirección, guía o pedido a otra identidad sin verificar la relación con la compra.

## 9. Requisitos funcionales trazables

| ID | Requisito | Necesidad original |
|---|---|---|
| `FR-01` | Recibir y contestar mensajes de ambos canales mediante APIs oficiales | Base |
| `FR-02` | Dar bienvenida, identificar al asistente y ofrecer inventario vigente | 1 |
| `FR-03` | Ofrecer recorrido por presupuesto o por equipo concreto | 2 |
| `FR-04` | Ejecutar el algoritmo de presupuesto y alternativa más económica | 3 |
| `FR-05` | Mantener contexto, detalle, carrito múltiple y confirmación expresa | 4 |
| `FR-06` | Crear pedido y compartir configuración bancaria y/o enlace de pago | 5 |
| `FR-07` | Esperar confirmación externa autenticada antes de avanzar | 5 y 6 |
| `FR-08` | Capturar contacto y localización después del pago | 6 |
| `FR-09` | Consultar y emitir actualizaciones logísticas | 7 |
| `FR-10` | Transferir a una persona y pausar el agente | Transversal |
| `FR-11` | Deduplicar webhooks y registrar una auditoría completa | Transversal |
| `FR-12` | Aplicar consentimiento, ventanas y formatos de cada canal | Transversal |

## 10. Reglas específicas de Meta

### 10.1 WhatsApp

- Usar una WhatsApp Business Account y un número registrado en Cloud API.
- Configurar portafolio empresarial, nombre visible, perfil, usuario del sistema, token de acceso de mínimos privilegios, PIN de verificación en dos pasos y webhooks HTTPS.
- Verificar `X-Hub-Signature-256` con el secreto de la aplicación y almacenar IDs para deduplicación.
- Suscribirse a mensajes y estados; con Coexistence agregar `account_update`, `history`, `smb_app_state_sync` y `smb_message_echoes`.
- Una conversación entrante abre/reinicia una ventana de atención de 24 horas para mensajes libres enviados por Cloud API. Fuera de esa ventana se requiere una plantilla permitida.
- Preparar plantillas de utilidad para confirmación de pedido/pago y actualizaciones de envío, sujetas a aprobación y a las políticas vigentes.
- Obtener opt-in para mensajes iniciados por el negocio. Importar contactos o conservar su historial **no equivale** a permiso para campañas.
- Respetar baja/revocación de consentimiento, calidad del número, límites y tarifas vigentes por mercado/categoría.

### 10.2 Instagram

- La cuenta debe ser profesional (Business o Creator) y estar autorizada a la aplicación.
- Para una integración nueva, utilizar **Instagram API with Unified Login**, recomendada por Meta; permite autenticación con Instagram o Facebook y no exige una página de Facebook.
- Solicitar únicamente permisos necesarios de mensajería y completar revisión/acceso avanzado cuando corresponda.
- Suscribirse a webhooks de mensajes, respuestas rápidas y errores aplicables.
- Usar adaptadores de contenido: las respuestas rápidas de Instagram son de texto, tienen límites de longitud/cantidad y no funcionan igual en todos los clientes.
- No suponer que toda funcionalidad interactiva de WhatsApp existe en Instagram.
- Las actualizaciones proactivas solo se enviarán cuando las reglas y la ventana de Instagram lo permitan. Si no es posible, registrar el fallo y usar WhatsApp u otro canal autorizado por el cliente; no reintentar indefinidamente.

## 11. Estrategia para el número de WhatsApp del vendedor

### 11.1 Opción A — Conservar el número con Coexistence (recomendada)

**Adecuada cuando:** el número ya es un activo comercial y el vendedor acepta pasar a WhatsApp Business App y las limitaciones del modo compartido.

Proceso propuesto:

1. Confirmar país, tipo de cuenta, estado del número, versión de la app y dependencia de funciones incompatibles.
2. Hacer una copia de seguridad y documentar dispositivos vinculados, difusión y operación actual.
3. Mover el número de WhatsApp personal a **WhatsApp Business App**, si todavía usa la versión personal.
4. Elegir un **Solution Partner/Tech Provider que soporte alta de números de Business App** y validar la elegibilidad antes del cambio.
5. Preparar primero los webhooks de Coexistence y la importación idempotente.
6. Ejecutar Embedded Signup con alta de WhatsApp Business App y verificar el número mediante el flujo de Meta.
7. Autorizar expresamente qué historial/contactos se compartirán.
8. Iniciar la sincronización inmediatamente: Meta exige realizarla dentro de las 24 horas posteriores al alta.
9. Mantener Business App abierta y conectada durante la sincronización, conforme al procedimiento oficial.
10. Marcar los mensajes importados como históricos: **nunca deben disparar bienvenidas, cotizaciones o cobros automáticos**.
11. Verificar que el número figure simultáneamente en Business App y Cloud API antes del piloto.
12. Reenlazar únicamente dispositivos compatibles y probar atención humana, ecos y pausa del agente.

Beneficios:

- Los prospectos siguen escribiendo al mismo número.
- El vendedor conserva conversaciones individuales desde Business App.
- Los mensajes nuevos se reflejan entre app y API.
- Con autorización, se pueden sincronizar contactos y hasta 180 días de historial individual según la documentación vigente.

Limitaciones que deben explicarse y aprobarse por escrito:

- Throughput fijo de 20 mensajes por segundo en números con Coexistence.
- Grupos permanecen en la app, pero no se sincronizan con Cloud API.
- Llamadas de voz/video permanecen en la app y no pasan a la API.
- Listas de difusión existentes quedan de solo lectura y no se pueden crear nuevas.
- En chats individuales se desactivan mensajes temporales, mensajes de visualización única y ubicación en vivo.
- Los dispositivos vinculados se desvinculan al dar de alta; se pueden volver a vincular los compatibles. WhatsApp para Windows y WearOS figuran como no compatibles en la documentación consultada.
- Las herramientas comerciales y de mensajería propias de Business App no se administran mediante Cloud API.
- La sincronización de historial requiere consentimiento y tiene límites temporales; no es una copia ilimitada.

### 11.2 Opción B — Número empresarial nuevo y dedicado

**Adecuada cuando:** se quiere separar la vida personal del negocio, evitar las limitaciones de Coexistence o conservar intacta la cuenta personal actual.

- Adquirir una SIM/eSIM o una línea elegible que pueda recibir SMS o llamada de verificación.
- Registrar ese número en Cloud API y dedicarlo al agente y a atención comercial.
- Mantener temporalmente el número anterior para responder y comunicar el cambio.
- Actualizar perfil, estado, tarjetas, sitio web, Instagram, anuncios y enlaces `wa.me`.
- Informar a prospectos activos de forma gradual y con base en consentimiento; no hacer difusión promocional indiscriminada.

**Impacto:** los contactos deberán empezar a usar el número nuevo. WhatsApp no ofrece aquí una “redirección automática” transparente de todos los chats del número anterior; debe planificarse una transición y atención paralela.

### 11.3 Opción C — Cloud API directo con el número actual, sin Coexistence

Meta indica que un número ya usado por WhatsApp debe eliminar la cuenta antes del registro tradicional. Esta vía:

- Hace perder el historial existente de la app según la documentación de migración.
- Impide volver a usar ese número en Business App mientras esté registrado de forma tradicional en Cloud API.
- Exige una migración controlada y comunicación previa.

**No se recomienda** para este vendedor por el reconocimiento y valor operativo del número actual, salvo que Coexistence no sea elegible y se acepte expresamente el impacto.

### 11.4 ¿Meta da de alta o proporciona el número?

- Meta sí permite **agregar, verificar y registrar** un número propio en una cuenta comercial.
- El número debe pertenecer al negocio, incluir código de país y poder recibir SMS o llamada; no debe estar sancionado.
- Meta genera un **número de prueba** al comenzar con Cloud API, útil para desarrollo y pruebas limitadas.
- Ese número de prueba no reemplaza una línea propia de producción. Para un número nuevo se debe acudir a una operadora o proveedor de telefonía elegible.
- Un número móvil puede seguir recibiendo llamadas y SMS normales; la compatibilidad con WhatsApp/Business App depende de si se utiliza registro tradicional o Coexistence.

### 11.5 Cómo conservar la confianza de los prospectos

- Mantener el número actual siempre que sea viable.
- Configurar el nombre comercial y perfil reconocibles.
- Presentar el asistente como parte del negocio, sin simular que es una persona.
- No contestar automáticamente conversaciones históricas importadas.
- Incorporar “Asesor” como salida visible y permitir continuidad humana.
- Evitar mensajes promocionales a todos los contactos solo porque fueron sincronizados.
- Hacer un piloto con supervisión, horario acotado y un interruptor para pausar toda la automatización.

## 12. Contratos de integración

Los nombres siguientes son lógicos; la API concreta dependerá de los proveedores elegidos.

### 12.1 Inventario

Operaciones necesarias:

- `listAvailable(filters, cursor)`
- `searchProducts(query, filters)`
- `recommendByBudget(amount, currency, preferences)`
- `getProduct(sku)`
- `validateAvailability(items)`
- `reserve(items, orderId, ttl)` y `release(orderId)`, si existe reserva

Toda respuesta debe incluir moneda y marca temporal de actualización. Un error de inventario no se convierte en “sin stock”.

### 12.2 Pedidos y pagos

Operaciones necesarias:

- `createOrder(cart, channelIdentity, idempotencyKey)`
- `createPaymentLink(orderId, amount, currency)`
- `getOrder(orderId)`
- `getPaymentStatus(orderId)`

Evento mínimo esperado:

```json
{
  "event_id": "evt_...",
  "type": "payment.confirmed",
  "order_id": "ord_...",
  "payment_id": "pay_...",
  "status": "confirmed",
  "amount": 0,
  "currency": "XXX",
  "paid_at": "ISO-8601"
}
```

El contenido exacto puede variar, pero la autenticación, idempotencia y validación del importe son obligatorias.

### 12.3 Logística

- `createOrUpdateShipment(orderId, deliveryDetails)` si corresponde.
- `getShipment(orderId)`.
- Webhook con `event_id`, `order_id`, `status`, `occurred_at`, `tracking_number`, `tracking_url` y `estimated_delivery_at` opcional.

### 12.4 Fallos y reintentos

- Reintentar únicamente errores temporales con espera exponencial y límite.
- Enviar errores definitivos a una cola de fallos para revisión.
- No repetir cobros ni crear pedidos ante un timeout: primero consultar por clave de idempotencia.
- Si Meta rechaza un mensaje fuera de ventana, usar una plantilla válida en WhatsApp o canal autorizado; no ignorar el error.

## 13. Seguridad, privacidad y operación

- Tokens y claves en un gestor de secretos; nunca en mensajes, repositorio o logs.
- HTTPS, cifrado en reposo y acceso por roles con mínimo privilegio.
- Validación de firmas en Meta, pagos y logística; protección contra replay.
- Datos bancarios del negocio administrados por configuración y con auditoría de cambios.
- No registrar secretos ni datos completos de tarjetas; redactar datos sensibles en logs.
- Retención y eliminación configurables conforme al aviso de privacidad y legislación local.
- Consentimiento y baja auditables por canal e identidad.
- Pausa global y pausa por conversación para incidentes.
- Alertas para webhooks acumulados, inventario desactualizado, pagos inconsistentes y notificaciones fallidas.
- Backups y procedimiento de recuperación de base de datos.

Objetivos técnicos propuestos para validar:

- Disponibilidad mensual del servicio propio: 99.5 %, excluyendo fallos de terceros pero registrándolos.
- Respuesta automática en el percentil 95 en menos de 10 segundos cuando las integraciones respondan normalmente.
- Ningún evento duplicado debe generar pedidos, cobros o notificaciones duplicadas.

## 14. Criterios de aceptación

### Canal y bienvenida

1. **Dado** un mensaje entrante válido de WhatsApp o Instagram, **cuando** se procesa, **entonces** se responde por el mismo canal y se conserva una única conversación.
2. **Dado** un cliente nuevo, **cuando** inicia el diálogo, **entonces** recibe bienvenida, identificación del asistente, opciones de búsqueda y acceso a inventario/asesor.
3. **Dado** un webhook repetido, **cuando** llega nuevamente, **entonces** no se duplica la respuesta ni el estado.

### Inventario y presupuesto

4. **Dado** inventario disponible, **cuando** el cliente lo solicita, **entonces** los productos y precios provienen de la fuente vigente y se puede paginar.
5. **Dado** un presupuesto con candidatos disponibles, **cuando** se recomienda, **entonces** ninguna opción excede el presupuesto.
6. **Dado** un presupuesto inferior al producto más barato, **cuando** no hay candidatos, **entonces** se explica la situación y se ofrece el más económico con su diferencia de precio, sin agregarlo automáticamente.
7. **Dado** un fallo del servicio de inventario, **cuando** se consulta, **entonces** el agente no afirma que no hay stock ni inventa productos.

### Carrito y pago

8. **Dado** uno o varios artículos, **cuando** el cliente confirma, **entonces** se revalida stock/precio y se crea un solo pedido con el total confirmado.
9. **Dado** un cambio de precio o stock, **cuando** se detecta, **entonces** se presenta un nuevo resumen y se requiere otra confirmación.
10. **Dado** un pedido pendiente, **cuando** se generan los cobros, **entonces** el enlace y/o referencia corresponden al pedido, importe y moneda correctos.
11. **Dado** “ya pagué” o una captura, **cuando** no existe webhook válido, **entonces** el pedido sigue pendiente y no se solicitan datos de entrega.
12. **Dado** un pago confirmado duplicado, **cuando** se procesa dos veces, **entonces** solo se envía una confirmación y se avanza una vez.
13. **Dado** un webhook con importe incorrecto o firma inválida, **cuando** se recibe, **entonces** se rechaza y alerta sin marcar el pedido como pagado.

### Entrega y seguimiento

14. **Dado** un pago confirmado, **cuando** comienza la captura, **entonces** se solicitan contacto y entrega y se puede corregir antes del despacho.
15. **Dado** un cambio logístico nuevo, **cuando** es auténtico, **entonces** se guarda y se notifica una vez con la guía disponible.
16. **Dado** una actualización fuera de secuencia o repetida, **cuando** se procesa, **entonces** no se envía un estado engañoso.
17. **Dado** una consulta desde una identidad no vinculada, **cuando** pide detalles privados, **entonces** se verifica la relación o se deriva a soporte.

### Atención humana

18. **Dado** “asesor”, una solicitud compleja o errores repetidos de comprensión, **cuando** se escala, **entonces** se pausa el agente y se conserva el contexto.
19. **Dado** un mensaje humano desde Business App en Coexistence, **cuando** llega su eco, **entonces** queda en el historial y no genera otra respuesta automática conflictiva.
20. **Dado** un evento histórico importado durante el alta, **cuando** se sincroniza, **entonces** no activa ningún flujo comercial.

## 15. Estrategia de pruebas

- **Unitarias:** presupuesto, alternativa económica, totales, validación de dirección y máquina de estados.
- **Contrato:** payloads de Meta, pagos, inventario y logística; firmas y esquemas inválidos.
- **Idempotencia:** repeticiones, desorden, timeouts y reintentos de todos los webhooks.
- **Canales:** texto, botones/respuestas rápidas, imágenes, mensajes no soportados y ventanas cerradas.
- **Concurrencia:** dos clientes por el último artículo, doble confirmación y pagos tardíos.
- **Seguridad:** acceso cruzado a pedidos, secretos en logs y enlaces de pago incorrectos.
- **Coexistence:** historial sin automatización, contactos, ecos humanos, desconexión y dispositivos compatibles.
- **Piloto:** casos reales supervisados y reconciliación diaria de pedidos/pagos/notificaciones.

## 16. Plan de entrega

### Fase 0 — Validación y preparación

- Cerrar preguntas comerciales y proveedores.
- Auditar número, Business App y funciones utilizadas.
- Aprobar la opción de número y el aviso de privacidad.
- Configurar activos Meta y ambientes de desarrollo/prueba.

### Fase 1 — Núcleo transaccional

- Modelo de estados, inventario, recomendaciones, carrito y pedidos.
- Enlaces/datos de pago y webhook de confirmación.
- Captura de entrega, logística, auditoría e idempotencia.
- Panel o mecanismo mínimo de escalación y pausa.

### Fase 2 — Canales

- WhatsApp con número de prueba y plantillas.
- Instagram profesional con Unified Login.
- Pruebas de paridad funcional y adaptación de componentes.

### Fase 3 — Alta del número y piloto

- Respaldo, alta por Coexistence o número dedicado.
- Sincronización controlada, pruebas de regresión y capacitación del vendedor.
- Activación supervisada, métricas y ajustes.

### Fase 4 — Producción

- Monitoreo, alertas, procedimiento de incidentes y recuperación.
- Revisión de costos Meta, calidad del número y embudo comercial.
- Activación completa solo después de cumplir todos los criterios críticos de pago, stock, privacidad y atención humana.

## 17. Definición de terminado

El MVP estará terminado cuando:

- Los siete recorridos solicitados funcionen de extremo a extremo en ambos canales.
- Ninguna respuesta transaccional dependa de información inventada por un modelo de lenguaje.
- Los criterios 1–20 estén automatizados o verificados con evidencia.
- Pago y envío solo cambien por eventos autorizados.
- El vendedor pueda pausar, intervenir y reanudar conversaciones.
- La estrategia del número esté aprobada, probada y tenga procedimiento de reversa/contingencia.
- Existan monitoreo, alertas, respaldo, aviso de privacidad y documentación operativa.

## 18. Referencias oficiales de Meta

Consultadas el 7 de diciembre de 2026. Las políticas, límites, costos y elegibilidad deben revalidarse antes del alta productiva.

1. [Business phone numbers](https://developers.facebook.com/docs/whatsapp/cloud-api/phone-numbers): requisitos, registro, número de prueba y verificación.
2. [Migrate an existing WhatsApp number to a business account](https://developers.facebook.com/docs/whatsapp/cloud-api/get-started/migrate-existing-whatsapp-number-to-a-business-account): migración tradicional y alternativa con Business App.
3. [Onboard WhatsApp Business app users — Coexistence](https://developers.facebook.com/documentation/business-messaging/whatsapp/embedded-signup/onboarding-business-app-users): requisitos, sincronización, ventanas, limitaciones y webhooks.
4. [Instagram Platform](https://developers.facebook.com/docs/instagram-platform): opciones de integración y mensajería.
5. [Instagram API with Unified Login](https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-unified-login): configuración recomendada para nuevas integraciones.
6. [Instagram Messaging — Quick replies](https://developers.facebook.com/docs/messenger-platform/instagram/features/quick-replies): capacidades y limitaciones de respuestas rápidas.
7. [WhatsApp Business Platform pricing y customer service window](https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing): ventana de 24 horas, opt-in y modelo de cobro vigente.
