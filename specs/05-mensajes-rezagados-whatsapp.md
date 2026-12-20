# SPEC 05 — Descartar mensajes rezagados de WhatsApp

> **Estado:** Aprobado  
> **Fecha:** 2026-12-20  
> **Objetivo:** Impedir que un mensaje de WhatsApp con más de 120 segundos de antigüedad llegue al manejador del webhook.

## Alcance

**Incluido:**

- Al entrar al servicio del webhook, tomar una sola lectura del reloj del servidor para todo el lote. Comparar cada `message.timestamp` con ese instante.
- Procesar los mensajes de hasta 120 segundos de antigüedad, incluido el límite exacto. Si el timestamp está adelantado, tolerar hasta 120 segundos, también inclusive.
- Descartar cada mensaje fuera de la ventana antes de llamar al manejador. Un descarte no genera respuestas, llamadas al agente, escrituras en el historial ni logs nuevos.
- Conservar el orden del lote. Si dos mensajes del mismo chat llegan fuera de orden, procesar ambos siempre que estén dentro de la ventana.

**Fuera de alcance:**

- Reordenar mensajes, deduplicar entregas, agregar logs o modificar los flujos del agente.

## Modelo de datos y contratos

Se reutiliza `message.timestamp`, expresado en segundos Unix. No se incorpora persistencia ni configuración. Las entregas válidas siguen devolviendo HTTP `200` con `{ status: 'received', messagesProcessed }`; el contador incluye solo los mensajes procesados. Se conserva la validación actual del webhook.

## Plan de implementación

1. **Filtrar en `src/services/whatsapp/whatsapp-webhook.service.ts`.** Capturar el instante de referencia al iniciar `process` y aplicar la ventana a cada mensaje antes de llamar al manejador o incrementar el contador.
2. **Cubrir el filtro y su integración.** Ampliar `tests/services/whatsapp/whatsapp-webhook.service.test.ts` y `tests/routes/whatsapp-webhook.routes.test.ts` con un reloj controlado. Actualizar las fechas fijas de los casos que esperan procesar mensajes en `tests/fixtures/whatsapp-webhook.fixture.ts`, `tests/app.test.ts`, `tests/services/whatsapp/whatsapp-conversation.service.test.ts` y `tests/services/whatsapp/whatsapp-order-close.integration.test.ts`.

## Criterios de aceptación

- [ ] Un mensaje con 120 segundos de antigüedad llega al manejador; uno con 121 segundos no.
- [ ] Un mensaje adelantado 120 segundos llega al manejador; uno adelantado 121 segundos no.
- [ ] En un lote mixto, solo los mensajes dentro de la ventana llegan al manejador y cuentan en `messagesProcessed`.
- [ ] Un lote válido con todos sus mensajes vencidos devuelve HTTP `200` con `messagesProcessed: 0`.
- [ ] La demora al procesar un mensaje no hace vencer otro del mismo lote que era válido al recibirlo.
- [ ] Dos mensajes recientes del mismo chat se procesan en el orden recibido, aunque sus timestamps estén en orden inverso.
- [ ] Las notificaciones de estado conservan su comportamiento y `pnpm check` pasa.

## Decisiones

- **Una referencia por lote.** La demora interna del webhook no determina la antigüedad del mensaje.
- **Ventana de tiempo por mensaje.** No se guarda un último timestamp por chat, porque un mensaje reciente sigue siendo válido aunque llegue fuera de orden.

## Qué queda fuera

Reordenar mensajes, deduplicar entregas, agregar logs o modificar los flujos del agente.
