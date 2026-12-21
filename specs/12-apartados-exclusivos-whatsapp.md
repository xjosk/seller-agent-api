# SPEC 12 — Apartados exclusivos y lista de espera por WhatsApp

> **Estado:** Aprobado  
> **Depende de:** SPEC 09 para la selección del catálogo. Reemplaza el mensaje `reserved` de la SPEC 11.  
> **Fecha:** 2026-12-20  
> **Objetivo:** Autorizar transferencias por WhatsApp únicamente después de apartar todos los dispositivos seleccionados durante un plazo configurable.

## Por qué existe esta spec

El flujo anterior acepta varias solicitudes para el mismo dispositivo y resuelve el conflicto al confirmar la venta. El nuevo flujo resuelve la competencia por inventario antes de indicar al cliente que puede transferir.

## Alcance

**Incluido:** intención de compra, adquisición atómica, consulta de disponibilidad, cancelación sin pago pendiente, vencimiento, lista de espera, avisos por WhatsApp y protección de los apartados frente a cambios administrativos de inventario.

**Fuera de alcance:** recepción y validación de comprobantes, conciliación y pantallas de pagos (SPEC 13); stock por SKU o cantidades mayores que uno por ID; migración de datos históricos. Las dos specs se activan juntas.

## Modelo de datos y contratos

- `articles` conserva el estado vendible de cada dispositivo usado. Cada ID representa exactamente una unidad con atributos y precio propios. Un apartado temporal no cambia el estado del artículo: la disponibilidad efectiva exige que esté `available` y no comprometido por otro apartado vigente.
- `whatsapp_reservation_orders` conserva el folio, el remitente de `whatsapp_senders` y la fecha de creación. Agrega `expires_at`, `cancelled_at` y `cancellation_reason`. La selección en `whatsapp_reservation_confirmations` mantiene el flujo de confirmación del chat; una consulta casual no crea un apartado.
- `whatsapp_reservation_items` guarda líneas únicas por `(folio, article_id)`, con el identificador y nombre del dispositivo y su precio `unit_price_mxn` congelado al adquirir el apartado. Las líneas tienen relación con su orden y un vínculo comprobable al registro del subtipo de artículo correspondiente. El esquema de artículos usa tablas heredadas; el vínculo no debe depender de una clave foránea al padre que no alcance los registros de los subtipos. Si una baja válida se ejecuta después de liberar el compromiso, la línea histórica conserva el ID y el nombre.
- Las líneas y el estado de la orden representan el compromiso. Indexar las líneas por artículo y las órdenes por estado, vencimiento y folio. Guardar las transiciones con actor, fecha, motivo e identificador de operación.
- Persistir el resultado de adquisición por operación. Para una confirmación de chat, reutilizar la identidad del remitente y el ID del mensaje. Un reintento devuelve el mismo folio sin extender el plazo; tampoco autoriza el pago si el apartado ya no está vigente.
- `whatsapp_reservation_outbox` guarda avisos por folio y tipo de evento, con clave única y estado de entrega. Un aviso de pago solo se puede preparar a partir de un apartado adquirido y un importe persistido.

| Estado | Significado | Compromete inventario |
|---|---|---|
| `pending` | Intención de compra | No |
| `waitlisted` | La selección no pudo apartarse | No |
| `awaiting_payment` | Pago autorizado hasta `expires_at` | Solo mientras `now < expires_at` |
| `payment_review` | Pago reportado a tiempo, pendiente de revisión (SPEC 13) | Sí, hasta resolución explícita |
| `confirmed` | Venta registrada (SPEC 13) | No; los artículos están vendidos |
| `expired` | Apartado vencido | No |
| `cancelled` | Orden cancelada | No |

Esta spec habilita `pending → waitlisted`, `pending → awaiting_payment`, `waitlisted → awaiting_payment`, `awaiting_payment → expired` y la cancelación desde `pending`, `waitlisted` o `awaiting_payment` vigente sin pago en revisión. Los estados finales no se reactivan; tras un vencimiento, el cliente puede iniciar otro intento. La SPEC 13 define las transiciones asociadas a un pago.

## Plan de implementación

1. Adaptar `migrations/006_whatsapp_reservations.sql` y `migrations/008_whatsapp_reservation_admin_statuses.sql` para inicializar el esquema en una base nueva del prototipo. Ajustar las pruebas que preparan el esquema desde cero. No agregar backfill ni pasos para actualizar instalaciones existentes.
2. Implementar adquisición y consulta en `src/services/reservations/postgres-whatsapp-reservation-repository.ts`. Dentro de la transacción, bloquear los artículos por ID en orden estable, luego los registros de reserva y operación que correspondan. Releer disponibilidad y estado, y tomar la hora actual de la base después de adquirir los bloqueos. Congelar los precios y calcular `expires_at` en la misma transacción, con un plazo configurable de 15 minutos por defecto. Si falta algún artículo, registrar `waitlisted` y devolver `INSUFFICIENT_STOCK` sin adquirir ninguna línea.
3. Implementar cancelación y vencimiento por lotes en `src/services/reservations/`. Revalidar estado y hora bajo el mismo protocolo de bloqueos. La consulta de disponibilidad aplica el vencimiento sin depender del proceso periódico. Proteger cambios de estado y bajas en `src/services/articles/postgres-article-repository.ts` para que no rompan apartados vigentes ni ventas registradas. Reintentar de forma acotada los conflictos transitorios de la base.
4. Adaptar `src/services/reservations/whatsapp-reservation.service.ts`, `src/services/whatsapp/whatsapp-conversation.service.ts` y `src/services/conversation/conversation.service.ts`. Mostrar los dispositivos exactos antes de pedir «Sí» o «Confirmar». Explicar que la respuesta solicita un plazo para pagar. Con apartado vigente, informar dispositivos, importe en MXN, folio, hora límite, instrucciones bancarias y cómo reportar el comprobante. En espera, indicar que no se transfiera dinero. Tras el vencimiento, indicar que se necesita un nuevo apartado u ofrecer el flujo de conciliación de la SPEC 13 si ya se transfirió.
5. Retirar el texto libre `reserved` del flujo y del catálogo administrativo de mensajes. Ajustar `migrations/009_agent_message_reserved.sql`, `src/models/agent-message.model.ts`, los contratos derivados y el selector de mensajes de `../seller-agent-web`. Las respuestas libres, las FAQ y los textos configurables no autorizan pagos ni prometen disponibilidad.
6. Conectar en `src/main.ts` el procesamiento de expiraciones, lista de espera y avisos. Evaluar solicitudes por antigüedad y luego por folio. Pasar a la siguiente si la selección completa no es viable. Sin un turno en el que se pueda responder ni una plantilla aprobada configurada para el aviso, mantener la solicitud en espera sin iniciar el TTL. Registrar el aviso de promoción en la transacción de adquisición, enviarlo después del *commit* y comprobar la vigencia antes de cada intento. Si el resultado del envío es incierto, conservarlo como tal y evitar reenvíos ciegos.
7. Documentar en `README.md` el arranque desde una base nueva, la configuración del TTL y la plantilla. Dejar habilitada la autorización de pagos solo cuando esté disponible también el flujo de la SPEC 13.

## Criterios de aceptación

- [ ] Consultar o elegir números de catálogo no autoriza el pago. «Sí» o «Confirmar», después del resumen, solicita el apartado de los IDs exactos.
- [ ] Dos clientes que compiten por el mismo ID, desde conexiones independientes, producen exactamente un apartado vigente y una autorización de pago.
- [ ] Con N dispositivos distintos, las solicitudes concurrentes nunca comprometen más de N unidades ni asignan dos veces el mismo ID.
- [ ] Una solicitud de varios dispositivos queda en espera sin apartados parciales si falta cualquiera de ellos.
- [ ] Un apartado deja de contar en el instante de su vencimiento aunque no se haya ejecutado la tarea periódica. Cancelar o expirar no marca dispositivos como vendidos.
- [ ] Un reintento del mensaje conserva el folio y el vencimiento. Una operación revertida no deja líneas comprometidas ni avisos listos para enviar.
- [ ] La lista de espera ordena por antigüedad y folio, omite solicitudes inviables, y solo autoriza al adquirir todos los artículos y disponer de un canal para avisar.
- [ ] Ningún aviso se inicia con un apartado ya vencido. No se vuelve a enviar una autorización ya despachada al reprocesar el mismo evento.
- [ ] Las bajas y cambios de estado administrativos no rompen apartados vigentes ni liberan artículos vendidos mediante el flujo de reservas.
- [ ] El esquema arranca sobre una base PostgreSQL vacía. Las pruebas cubren el flujo de WhatsApp, las operaciones administrativas de inventario y la concurrencia con conexiones independientes.

## Decisiones y riesgos

- **Una unidad por ID.** Los dispositivos usados difieren en estado, vida útil y características físicas. No se agrupan como unidades intercambiables.
- **Confirmación explícita en el chat.** Se conserva «Sí» o «Confirmar» después de explicar su efecto. La selección anterior se mantiene como intención sin autorización.
- **Compromiso derivado de la orden.** Se evita duplicar la vigencia entre dos registros. Se bloquea en la base de datos; un mutex en memoria no protege operaciones entre instancias.
- **Mensaje fijo y plantilla aprobada.** Las instrucciones salen de datos verificados por el backend. La plantilla permite avisar cuando no hay un turno en el chat. Sin canal disponible, el plazo aún no corre.
- **Entrega externa.** Un *outbox* evita publicar avisos de transacciones revertidas. Un aviso que sale a tiempo puede llegar tarde; debe mostrar la hora límite y el backend vuelve a comprobarla al recibir el reporte.

## Qué no incluye esta spec

- Revisión de pagos, conciliación, registro de devoluciones ni incorporación de un proveedor de pagos.
- Inventario agrupado por productos equivalentes, sustitución automática de dispositivos o apartados parciales.
- Migración, backfill o traslado de las reservas anteriores del prototipo.
