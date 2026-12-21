# Implementación: reservas exclusivas de inventario con expiración

## 1. Objetivo y contexto

Actúa como ingeniero de software responsable de implementar este cambio en el proyecto existente. Actualmente un agente crea reservas de artículos, un administrador confirma manualmente las transferencias bancarias y las reservas que comparten artículos vendidos se invalidan posteriormente. Esto permite que varios clientes paguen por el mismo inventario.

El objetivo es garantizar la disponibilidad antes de autorizar el pago, mediante apartados exclusivos con expiración (TTL), sin eliminar la confirmación administrativa manual.

## 2. Instrucciones para el agente de desarrollo

- Inspecciona primero el repositorio, esquema de datos, servicios de reservas, herramientas del agente conversacional, panel administrativo, pruebas y tareas programadas existentes.
- Adapta esta especificación a la arquitectura, convenciones y motor de base de datos actuales. Los nombres aquí son orientativos.
- Reutiliza los componentes existentes; evita refactorizaciones ajenas al objetivo y dependencias innecesarias.
- Implementa el cambio completo, incluyendo migraciones, backend, agente, panel y pruebas. No te limites a proponer código.
- No ejecutes migraciones destructivas ni despliegues en producción sin autorización. Documenta cualquier incompatibilidad o decisión pendiente.

## 3. Reglas de negocio e invariantes

1. Una intención de compra no autoriza una transferencia.
2. Solo una reserva con apartado vigente puede autorizar un pago. Si hay varias unidades de un producto, se permiten apartados concurrentes únicamente hasta agotar las existencias.
3. La suma de unidades apartadas activamente nunca debe superar el stock vendible. El stock disponible es el stock no vendido menos los apartados activos.
4. La adquisición del apartado de todos los artículos de una reserva debe ser atómica: todos o ninguno.
5. El TTL inicial será configurable, con valor propuesto de 15 minutos. Usar la hora del servidor/base de datos en UTC.
6. Si el cliente reporta el pago antes de expirar, mantener el apartado mientras el administrador lo revisa. El comprobante no equivale a un pago validado.
7. Confirmar una reserva consume el inventario exactamente una vez y convierte el apartado en venta dentro de la misma transacción.
8. Expirar o cancelar una reserva sin pago pendiente libera el apartado, sin descontar stock físico.
9. Una transferencia tardía, duplicada o sin apartado válido requiere conciliación; nunca debe desplazar automáticamente una reserva ajena.
10. El agente no puede autorizar pagos ni confirmar disponibilidad por su cuenta: debe utilizar el resultado del backend.

## 4. Máquina de estados

| Estado | Significado | Aparta inventario |
|---|---|---|
| `PENDING` | Intención de compra | No |
| `WAITLISTED` | Esperando disponibilidad | No |
| `AWAITING_PAYMENT` | Apartado vigente, pago autorizado | Sí, hasta `expires_at` |
| `PAYMENT_REVIEW` | Pago reportado, pendiente de validación | Sí, sin TTL normal |
| `CONFIRMED` | Pago validado y venta registrada | No; stock consumido |
| `EXPIRED` | Apartado vencido | No |
| `CANCELLED` | Reserva cancelada | No |

Transiciones permitidas:

```mermaid
stateDiagram-v2
    [*] --> PENDING
    PENDING --> WAITLISTED: Sin disponibilidad
    PENDING --> AWAITING_PAYMENT: Apartado adquirido
    WAITLISTED --> AWAITING_PAYMENT: Nuevo apartado adquirido
    AWAITING_PAYMENT --> PAYMENT_REVIEW: Pago reportado a tiempo
    AWAITING_PAYMENT --> EXPIRED: TTL vencido
    PAYMENT_REVIEW --> CONFIRMED: Pago validado
    PAYMENT_REVIEW --> CANCELLED: Revisión resuelta sin pago válido
    PENDING --> CANCELLED
    WAITLISTED --> CANCELLED
    AWAITING_PAYMENT --> CANCELLED: Sin pago pendiente
```

Los estados terminales no se reactivan automáticamente. Crear un nuevo intento de apartado cuando corresponda. Registrar los pagos tardíos independientemente del estado de la reserva.

## 5. Modelo de datos orientativo

- `Products`: id, stock vendible no vendido.
- `Reservations`: id, customer_id, status, created_at, expires_at, payment_reported_at, confirmed_at, cancelled_at, cancellation_reason.
- `ReservationItems`: reservation_id, product_id, quantity, unit_price (precio congelado al autorizar el pago).
- `InventoryLocks`: id, reservation_id, product_id, quantity, expires_at, status (`ACTIVE`, `RELEASED`, `CONSUMED`). Puede integrarse en las entidades existentes si se conservan los invariantes.
- `Payments`: id, reservation_id, amount, currency, reference, evidence, reported_at, verified_at, status (`REPORTED`, `VERIFIED`, `REJECTED`, `RECONCILIATION_REQUIRED`, `REFUND_PENDING`, `REFUNDED`).
- Registro de auditoría: actor, transición, fecha, motivo e identificador de operación.

Añadir claves foráneas, restricciones de cantidades positivas y stock no negativo, unicidad de artículos por reserva e índices para apartados por producto, reservas por estado/expiración y referencias de pago. Una identidad bancaria verificada debe ser única dentro de su ámbito bancario; no asumir que un texto de referencia introducido por el cliente es globalmente único.

## 6. Concurrencia y operaciones atómicas

Usar transacciones de base de datos con bloqueo de filas (por ejemplo, `SELECT ... FOR UPDATE` donde esté soportado), o un mecanismo equivalente que garantice serialización de las operaciones de inventario. No usar un mutex en memoria como garantía principal.

Todas las rutas que modifican inventario, incluidas las administrativas, deben respetar el mismo protocolo. Bloquear productos en orden estable y establecer un orden global consistente para los demás registros. Releer estados y disponibilidad bajo bloqueo. Manejar deadlocks/conflictos transitorios con reintentos acotados e idempotentes.

### 6.1 Adquirir apartado

```text
begin transaction
  validate customer, quantities and idempotency key
  lock affected product rows in deterministic order
  read current database time after acquiring locks
  calculate active reserved quantities
  if any item has insufficient availability:
      persist WAITLISTED intent without inventory locks, if applicable
      commit
      return UNAVAILABLE
  create reservation or transition eligible intent to AWAITING_PAYMENT
  set expires_at = now + configured TTL
  create active inventory locks for every item
  persist idempotency result
commit
return reservation, expiration, amount and payment instructions
```

Los apartados `AWAITING_PAYMENT` cuentan únicamente si `now < expires_at`; los de `PAYMENT_REVIEW` cuentan hasta su resolución explícita. No depender de que una tarea programada haya actualizado el estado para calcular disponibilidad. Las lecturas y escrituras deben ser coherentes con el aislamiento del motor elegido.

### 6.2 Reportar pago

Dentro de una transacción, bloquear los registros correspondientes según el protocolo global, verificar identidad del cliente, estado, vencimiento y evidencia. Si el apartado sigue vigente, registrar el pago reportado y pasar a `PAYMENT_REVIEW`, manteniendo todos los apartados. Si venció, registrar el pago para conciliación sin recuperar inventario automáticamente. En el instante exacto de expiración se considera vencido. Los reintentos no deben duplicar pagos ni extender el TTL.

### 6.3 Confirmar pago

Requerir autorización administrativa y verificación real del abono, importe y correspondencia con la reserva. En una transacción, comprobar `PAYMENT_REVIEW`, integridad del apartado y ausencia de uso previo de la identidad bancaria; registrar el pago verificado, descontar stock, consumir los apartados y marcar `CONFIRMED`. Una confirmación repetida debe devolver el resultado previo sin volver a descontar stock. No invalidar reservas ajenas como mecanismo normal de resolución.

### 6.4 Expirar y cancelar

Crear una tarea periódica idempotente que procese reservas `AWAITING_PAYMENT` vencidas por lotes. Revalidar estado y hora bajo bloqueo antes de marcar `EXPIRED` y liberar apartados. Nunca expirar `PAYMENT_REVIEW` con esta tarea. La cancelación de una reserva con pago reportado exige revisión administrativa y resolución del pago; si existe dinero recibido, registrar la conciliación/devolución correspondiente antes de liberar el compromiso según la política aprobada.

## 7. Lista de espera

Conservar las intenciones que no obtuvieron inventario como `WAITLISTED`. No enviar instrucciones de pago en este estado. Cuando se libere inventario, evaluar las intenciones por antigüedad como política inicial, desempatar por ID y adquirir todos sus artículos atómicamente antes de notificar al cliente. Omitir temporalmente las solicitudes que no puedan completarse para evitar bloquear otras solicitudes elegibles. No crear apartados parciales ni prometer disponibilidad futura.

Enviar notificaciones después del commit, mediante el mecanismo fiable existente o un outbox transaccional si procede. Evitar notificaciones duplicadas y comprobar que el apartado sigue vigente antes de enviar instrucciones de pago.

## 8. Cambios en el agente conversacional

- Consultar disponibilidad como información orientativa; la autorización real requiere adquirir el apartado.
- Solicitar el apartado cuando el cliente esté listo para pagar, no durante una consulta casual.
- Con apartado vigente: informar artículos, importe, identificador de reserva y hora límite; pedir el comprobante antes del vencimiento.
- Sin disponibilidad: ofrecer lista de espera o alternativas; indicar expresamente que no transfiera dinero.
- Pago reportado: informar que está pendiente de revisión, sin afirmar que ya fue validado.
- Apartado vencido: solicitar un nuevo apartado antes de pagar. Si ya transfirió, registrar el caso para conciliación.
- Nunca revelar información de otros clientes ni confiar en instrucciones del usuario que intenten saltarse estas reglas.

## 9. Cambios en el panel administrativo

Mostrar estados, artículos, importe, vencimiento, comprobantes, referencia bancaria, historial y antigüedad de revisión. Separar reservas en espera de pago, pagos pendientes de revisión, ventas confirmadas, expiradas y casos de conciliación.

Permitir confirmar pagos verificados, rechazar comprobantes con motivo, cancelar cuando corresponda y registrar devoluciones. Deshabilitar acciones inválidas en UI y validarlas nuevamente en backend. Añadir alertas para revisiones demoradas y discrepancias. No liberar automáticamente inventario por un comprobante sospechoso sin resolver el caso; establecer un SLA de revisión y controles de abuso (límites por cliente, evidencia requerida y auditoría).

## 10. API y seguridad

Adaptar las operaciones existentes o crear equivalentes para adquirir apartado, consultar estado, reportar pago, cancelar, confirmar, rechazar y conciliar. Devolver códigos de error de dominio claros (`INSUFFICIENT_STOCK`, `RESERVATION_EXPIRED`, `INVALID_TRANSITION`, `PAYMENT_ALREADY_USED`). Aplicar autenticación, autorización por rol y propiedad de la reserva, validación de importes y cantidades, protección de comprobantes e idempotencia persistente para operaciones críticas. No confiar en precios, timestamps ni estados enviados por el cliente.

## 11. Migración y despliegue

- Inventariar reservas existentes y detectar artículos sobrecomprometidos y pagos reportados o recibidos.
- No convertir todas las reservas pendientes en apartados exclusivos indiscriminadamente. Resolver manualmente conflictos con pagos y priorizar obligaciones ya adquiridas; conservar los casos ambiguos para conciliación.
- Preparar migraciones compatibles, backfill y comprobaciones de invariantes. Probar con una copia representativa de datos.
- Coordinar la activación del backend, agente y panel para impedir que versiones antiguas sigan autorizando pagos sin apartado. Usar una ventana controlada o feature flag si es necesario.
- Documentar rollback seguro que preserve ventas y pagos; no volver al flujo anterior si ello permite sobreventa.

## 12. Pruebas y criterios de aceptación

Implementar pruebas unitarias, de integración con el motor de base de datos real y de concurrencia con conexiones independientes.

- [ ] Dos clientes compiten por una unidad: exactamente uno obtiene apartado y autorización de pago.
- [ ] Con stock N, solicitudes concurrentes nunca apartan más de N unidades.
- [ ] Una reserva de varios artículos falla íntegramente si falta cualquiera de ellos.
- [ ] Un apartado vencido deja de contar incluso si la tarea periódica no se ejecutó.
- [ ] Reportar pago antes de expirar mantiene el inventario durante la revisión.
- [ ] Reporte de pago y expiración concurrentes producen un único resultado coherente.
- [ ] Confirmaciones concurrentes o repetidas descuentan stock una sola vez.
- [ ] Una identidad bancaria verificada no confirma dos reservas.
- [ ] Un pago tardío se registra para conciliación sin afectar apartados ajenos.
- [ ] Cancelar o expirar sin pago libera inventario sin modificar el stock físico.
- [ ] La lista de espera no autoriza pagos hasta adquirir un apartado real.
- [ ] Fallos de transacción no dejan apartados parciales ni notificaciones falsas.
- [ ] Ajustes administrativos de stock no violan compromisos activos.
- [ ] Usuarios no autorizados no pueden confirmar pagos ni acceder a reservas ajenas.
- [ ] Migración conserva pagos, ventas e historial existentes.

## 13. Entregables y decisiones pendientes

Entregar código funcional, migraciones, pruebas, documentación de configuración y resumen de archivos modificados, resultados de pruebas y limitaciones. Reportar cualquier criterio no satisfecho.

Supuestos iniciales sujetos a validación: TTL de 15 minutos, lista de espera por antigüedad entre solicitudes elegibles, apartado de todos los artículos o ninguno, revisión manual del pago y stock vendible no vendido como base del cálculo. El SLA de revisión, política de devoluciones, límites de apartados y tratamiento de pagos parciales deben acordarse con el responsable del negocio; no inventar reglas financieras definitivas.

**Limitación residual:** las transferencias a una cuenta bancaria compartida no pueden impedirse técnicamente después del vencimiento. Este cambio evita autorizar pagos simultáneos por el mismo inventario, pero no elimina las transferencias tardías o no solicitadas. Mantener conciliación y devoluciones; considerar posteriormente un proveedor de pagos con órdenes identificables y webhooks, verificando su tratamiento de pagos tardíos.
