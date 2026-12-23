# PostgreSQL en Seller Agent: guía de estudio

Esta guía parte de lo que ya conoces —llaves, normalización, joins y CRUD— y explica las construcciones que aparecen en las [migraciones](migrations/) y en las consultas de [`src/services/`](src/services/). Algunas son SQL estándar y otras son propias de PostgreSQL o de una extensión. El proyecto usa **PostgreSQL 18** y **pgvector 0.8.1**, según [`Dockerfile.postgres`](Dockerfile.postgres).

| Si quieres entender… | Empieza por… |
| --- | --- |
| Por qué las reglas de negocio también viven en la base | [Tipos, restricciones e índices](#1-tipos-restricciones-e-índices) |
| Cómo se guardan teléfonos, computadoras y lentes | [Herencia, secuencias y triggers](#2-herencia-secuencias-y-triggers) |
| Cómo leer el SQL de TypeScript | [Parámetros, expresiones y consultas](#3-parámetros-expresiones-y-consultas) |
| Cómo se mantiene el número de cada artículo en WhatsApp | [Arrays y upserts](#4-arrays-y-upserts) |
| Cómo se leen fotos, mensajes y perfiles | [JSONB y consultas laterales](#5-jsonb-y-consultas-laterales) |
| Cómo se evitan duplicados y carreras | [Transacciones, bloqueos y versiones](#6-transacciones-bloqueos-y-versiones) |
| Cómo el agente encuentra una respuesta de FAQ | [Búsqueda vectorial](#7-búsqueda-vectorial-en-faqs) |
| Cómo se registran y aplican los cambios de esquema | [Migraciones](#8-migraciones-y-operaciones-de-esquema) |

Los bloques son fragmentos del repositorio o versiones recortadas, indicadas como tales. `$1`, `$2`, etc. son parámetros que el código proporciona al ejecutar la consulta. Los resultados ilustrativos usan datos ficticios.

## 1. Tipos, restricciones e índices

### Tipos y valores por defecto

| Sintaxis | Qué significa y para qué la usamos |
| --- | --- |
| `CREATE TYPE … AS ENUM (…)` | Define un tipo con un conjunto cerrado de valores. `article_status` admite `available`, `reserved`, `sold` y `unavailable`. En cambio, las órdenes usan `TEXT CHECK (status IN (…))`: la lista de estados se restringe en esa tabla. [Artículos](migrations/003_article_inheritance.sql), [órdenes](migrations/008_whatsapp_reservation_admin_statuses.sql). |
| `ALTER TYPE … ADD VALUE` | Amplía un enum existente. Se agregaron `reserved` y `payment_confirmed` a `agent_message_show_when`, que originalmente solo tenía `greeting`. [Migración 011](migrations/011_reservation_agent_messages.sql). |
| `BIGINT`, `INTEGER`, `SMALLINT` | Enteros con distinto rango. Aquí `BIGINT` se usa para folios, `INTEGER` para posiciones y `SMALLINT` para datos como el porcentaje de batería. [Reservas](migrations/006_whatsapp_reservations.sql), [FAQs](migrations/001_postgresql_faq.sql), [artículos](migrations/003_article_inheritance.sql). |
| `TEXT`, `VARCHAR(n)`, `BOOLEAN` | Texto sin un límite declarado, texto con un máximo de caracteres y verdadero/falso. Por ejemplo: descripción, marca (`VARCHAR(50)`) y si unos lentes tienen audio (`has_audio`). [Artículos](migrations/003_article_inheritance.sql). |
| `NUMERIC(10,2)` / `NUMERIC` | Decimal exacto. `(10,2)` fija diez dígitos en total y dos decimales en el valor almacenado; `price_mxn` lo usa para el precio. `payments.amount` usa `NUMERIC` con reglas separadas: importe positivo, límite superior y `scale(amount) <= 2` para la cantidad de decimales. [Artículos](migrations/003_article_inheritance.sql), [pagos](migrations/010_whatsapp_reservation_payments.sql). |
| `DATE`, `TIMESTAMPTZ`, `INTERVAL` | `DATE` guarda un día, como `catalog_date`; `TIMESTAMPTZ` representa un instante, como `expires_at` (no conserva la zona original); `INTERVAL` expresa una duración, como `interval '24 hours'` para calcular si sigue abierta la ventana de chat. `make_interval(mins => $4::integer)` construye una duración con minutos pasados como argumento nombrado. [Catálogo](migrations/005_whatsapp_catalog_numbering.sql), [repositorio de reservas](src/services/reservations/postgres-whatsapp-reservation-repository.ts). |
| `DEFAULT`, `NOW()`, `CURRENT_TIMESTAMP`, `statement_timestamp()`, `clock_timestamp()` | `DEFAULT` aplica al omitir un valor al insertar; no modifica la columna en cada `UPDATE`. `NOW()` y `CURRENT_TIMESTAMP` representan el inicio de la transacción (artículos y autenticación); `statement_timestamp()` fija el inicio de la sentencia (estado efectivo del panel); `clock_timestamp()` devuelve la hora del momento de llamarlo (creación de órdenes y decisiones de vencimiento). [Autenticación](migrations/002_better_auth.sql), [migración 008](migrations/008_whatsapp_reservation_admin_statuses.sql), [panel de reservas](src/services/reservations/postgres-reservation-admin-repository.ts). |
| `GENERATED ALWAYS AS IDENTITY` | Es el autoincremento que ya conoces, declarado en la columna. Al insertar una orden, PostgreSQL asigna `folio` y el `INSERT` lo devuelve con `RETURNING folio::text`. `PRIMARY KEY` es lo que garantiza su unicidad. Los valores pueden tener huecos. [Migración 006](migrations/006_whatsapp_reservations.sql), [`createRequest`](src/services/reservations/postgres-whatsapp-reservation-repository.ts). |
| `UUID DEFAULT gen_random_uuid()` | Otra generación de identificadores, sin contador visible. Los mensajes configurables del agente reciben un UUID al crearse. [Migración 004](migrations/004_agent_messages.sql). |

### Reglas que la base hace cumplir

- **`NOT NULL` y `CHECK`**: `NOT NULL` exige un valor; `CHECK` evalúa una condición. `CHECK (battery_percentage BETWEEN 0 AND 100)` admite ambos extremos y también admite `NULL` si la columna es opcional: un `CHECK` rechaza `FALSE`, pero acepta `UNKNOWN`. Por eso `price_mxn` combina `NOT NULL` y `CHECK (price_mxn > 0)`. [Artículos](migrations/003_article_inheritance.sql).
- **`IN` / `NOT IN`, `<>`, `btrim()`, `~` / `!~`**: `IN` comprueba pertenencia a una lista y `NOT IN` la niega; `<>` significa «distinto». `btrim()` quita espacios de los extremos en `CHECK (btrim(whatsapp_sender_id) <> '')`. `~` prueba una expresión regular y `!~` la niega: `currency ~ '^[A-Z]{3}$'` comprueba la forma de la moneda, y el resolvedor de alias usa `!~ '^[0-9]+$'` para detectar IDs no puramente numéricos. [Pagos](migrations/010_whatsapp_reservation_payments.sql), [conversaciones](src/services/whatsapp/postgres-whatsapp-conversation-control-repository.ts).
- **`IS NULL`, `IS NOT NULL`, `IS [NOT] DISTINCT FROM`**: `NULL` representa ausencia. Usa `IS NULL` en vez de `= NULL`. `IS DISTINCT FROM` compara con un resultado siempre booleano: `NULL IS DISTINCT FROM 'confirmed'` es verdadero, `NULL IS NOT DISTINCT FROM NULL` también. El trigger de artículos compara el tipo recibido con el tipo de la tabla hija; la confirmación temporal exige `confirmation_message_id` exactamente cuando `cleanup_reason IS NOT DISTINCT FROM 'confirmed'`. [Artículos](migrations/003_article_inheritance.sql), [reservas](migrations/006_whatsapp_reservations.sql).
- **`num_nonnulls(…)`** cuenta valores presentes. En pagos se exige que la cuenta receptora, el identificador bancario y `verified_at` estén todos ausentes o todos presentes: `CHECK (num_nonnulls(…) IN (0, 3))`. [Pagos](migrations/010_whatsapp_reservation_payments.sql).
- **`UNIQUE` / `CONSTRAINT nombre`**: un `UNIQUE` añade otra regla de unicidad además de la llave primaria. Por ejemplo, `(whatsapp_sender_id, confirmation_message_id)` identifica una confirmación repetida sin usar `folio`. Se puede nombrar la regla con `CONSTRAINT`; `whatsapp_reservation_payments_bank_identity_key` impide registrar dos veces la misma transacción bancaria para la misma cuenta receptora. Por defecto un `UNIQUE` permite varios `NULL`, como ocurre con `meta_message_id` cuando todavía falta el ID del proveedor. [Reservas](migrations/006_whatsapp_reservations.sql), [pagos](migrations/010_whatsapp_reservation_payments.sql), [conversaciones](migrations/013_whatsapp_conversation_control.sql).
- **`FOREIGN KEY (a, b) REFERENCES … (x, y)`**: valida la pareja completa. `(folio, payment_id)` impide registrar para la orden 21 una operación sobre un pago que pertenece a la orden 20, aunque cada valor exista por separado. `UNIQUE (folio, id)` en pagos ofrece la clave que necesita esa referencia. Otro ejemplo es la FK de `(conversation_id, reply_to_message_id)` a la misma tabla de mensajes: una respuesta solo puede apuntar a un mensaje de su conversación. [Pagos](migrations/010_whatsapp_reservation_payments.sql), [conversaciones](migrations/013_whatsapp_conversation_control.sql).
- **`ON DELETE CASCADE` / `ON DELETE SET NULL`**: definen qué hacer con las referencias al borrar. Al borrar una FAQ se eliminan sus preguntas y sus embeddings (`CASCADE`). Al borrar un teléfono, el `cell_phone_id` del ítem de reserva pasa a `NULL` (`SET NULL`); se conservan `article_id`, `article_name` y `unit_price_mxn` como datos históricos. El trigger exige exactamente un vínculo al **insertar** el ítem, mientras que el `CHECK` permite cero vínculos después de una baja. [FAQs](migrations/001_postgresql_faq.sql), [ítems](migrations/008_whatsapp_reservation_admin_statuses.sql).

### Índices

| Construcción | Ejemplo real y motivo |
| --- | --- |
| `CREATE INDEX … ON tabla (columna)` | Las tablas hijas de artículos tienen un índice en `status`. Un índice ofrece al planificador una ruta alternativa para buscar u ordenar; cuesta espacio y mantenimiento al escribir. Sin `USING`, los índices de estos ejemplos son B-tree. [Artículos](migrations/003_article_inheritance.sql). |
| Índice compuesto `(a, b, c)` | `(status, expires_at, folio)` ayuda a encontrar órdenes `awaiting_payment` vencidas y recorrerlas por `expires_at, folio`. El orden de las columnas importa: este índice está alineado con la consulta que filtra primero por `status`. [Migración 008](migrations/008_whatsapp_reservation_admin_statuses.sql), [repositorio de reservas](src/services/reservations/postgres-whatsapp-reservation-repository.ts). |
| Índice parcial `… WHERE …` | `customers_active_idx ON customers (id DESC) WHERE archived_at IS NULL` indexa solo clientes activos. Archivar es `UPDATE … SET archived_at = NOW()`, así el registro sigue existiendo pero sale del listado y del índice. `DESC` indica orden descendente en la definición. [Migración 012](migrations/012_customers.sql), [clientes](src/services/customers/postgres-customer-admin-repository.ts). |
| `USING GIN` | Aquí es un índice invertido sobre `article_ids` de órdenes `pending`: permite buscar por elementos del array. El worker filtra `orders.article_ids && $4::text[]` para encontrar órdenes que comparten al menos un artículo con la aprobada. Una intersección detectada aún se revalida antes de cancelar. [Migración 008](migrations/008_whatsapp_reservation_admin_statuses.sql), [`processConflictBatch`](src/services/reservations/postgres-whatsapp-reservation-repository.ts). |

## 2. Herencia, secuencias y triggers

### `INHERITS (articles)` y `CREATE SEQUENCE`

`articles` define las columnas comunes (`id`, marca, modelo, precio, etc.). `cell_phone_articles`, `computer_articles` y `smart_glasses_articles` las heredan y agregan sus columnas propias. Un teléfono existe físicamente **una sola vez**, en `cell_phone_articles`. Un `SELECT … FROM articles` ve las columnas comunes de las filas hijas: el flujo de reservas lo usa para consultar artículos de cualquier tipo. `SELECT … FROM ONLY articles` es una variante útil para estudiar la diferencia: excluye las hijas y normalmente devolvería cero filas en este esquema. `ONLY` es ilustrativo aquí.

`CREATE SEQUENCE article_id_seq AS BIGINT` crea un contador compartido. Las hijas usan el mismo `DEFAULT nextval('article_id_seq')`, así un teléfono y una computadora reciben IDs distintos cuando la base los genera. Esto **no** crea una llave primaria global: se declaran `PRIMARY KEY`, `FOREIGN KEY` e índices en cada hija porque no se heredan. Los `CHECK` y `NOT NULL` del padre sí se heredan en este esquema. Por el mismo motivo, los ítems de reserva apuntan a las tablas hijas concretas: una FK al padre no encontraría la fila que vive en una hija.

Fuentes: [migración 003](migrations/003_article_inheritance.sql), [migración 008](migrations/008_whatsapp_reservation_admin_statuses.sql), [`selectedArticles`](src/services/reservations/postgres-whatsapp-reservation-repository.ts).

### `CREATE FUNCTION` y `CREATE TRIGGER`

Fragmento real que valida el tipo al insertar un teléfono:

```sql
CREATE TRIGGER cell_phone_articles_validate_insert_type
BEFORE INSERT ON cell_phone_articles
FOR EACH ROW EXECUTE FUNCTION validate_article_type('cell_phone');
```

- **`CREATE TRIGGER … BEFORE INSERT/UPDATE … FOR EACH ROW EXECUTE FUNCTION`**: ejecuta una función automáticamente antes de escribir cada fila afectada. `BEFORE UPDATE OF type` se activa si el `UPDATE` incluye `type` en su lista de columnas. `set_updated_at()` actualiza la fecha al editar una fila hija. En el padre, `reject_direct_article_insert()` impide que se inserten artículos directamente.
- **`RETURNS trigger` / `LANGUAGE plpgsql` / `AS $$ … $$`**: la función está escrita en PL/pgSQL y devuelve el tipo especial de los triggers. `$$` delimita el cuerpo; `BEGIN … END` delimita el bloque de código y no abre una transacción.
- **`NEW`, `TG_ARGV[0]`, `IF … THEN … END IF`, `RETURN NEW`**: `NEW` es la fila propuesta; `TG_ARGV[0]` es el primer argumento del trigger (`'cell_phone'`). `validate_article_type()` los compara y devuelve `NEW` cuando corresponde guardar la fila. Un `BEFORE` puede modificar `NEW`, como hace `set_updated_at()`.
- **`RAISE EXCEPTION … USING ERRCODE`**: lanza un error que hace fallar la sentencia. Por ejemplo, insertar en `cell_phone_articles` con `type = 'computer'` produce un error en vez de almacenar un registro contradictorio.

Las funciones también pueden invocarse explícitamente. `set_whatsapp_number_automation(…) RETURNS BIGINT` declara una variable con `DECLARE`, captura el valor de la fila actualizada con `RETURNING version INTO new_version` y devuelve la nueva versión con `RETURN new_version`. Su propósito es cambiar el estado de automatización de un número y cancelar trabajos de versiones anteriores. [Triggers de artículos](migrations/003_article_inheritance.sql), [función de automatización](migrations/014_whatsapp_number_automation.sql).

## 3. Parámetros, expresiones y consultas

| Sintaxis | Cómo leerla en esta aplicación |
| --- | --- |
| `$1`, `$2`, `::tipo`, `AS`, `"alias"` | `WHERE id = $1` usa un valor enviado aparte en `[id]`. `id::text` convierte el ID en texto para transportarlo sin perder precisión numérica en JavaScript; `$1::bigint[]` tipa un array recibido. `AS` asigna un alias: `custom_name AS "customName"` conserva las mayúsculas. En SQL, `"customName"` es un identificador y `'Sin nombre'` es texto. Los nombres de tabla no son parámetros: el repositorio de artículos los elige del mapa fijo `articleTables`. [Clientes](src/services/customers/postgres-customer-admin-repository.ts), [artículos](src/services/articles/postgres-article-repository.ts). |
| `ILIKE`, `%`, `||` | `brand ILIKE '%' || $3 || '%'` concatena comodines para buscar una marca por fragmento, sin distinguir mayúsculas de minúsculas. `LIKE` aparece en la resolución de remitentes antiguos, por ejemplo `NOT LIKE 'conversation:%'`. [Artículos](src/services/articles/postgres-article-repository.ts), [conversaciones](src/services/whatsapp/postgres-whatsapp-conversation-control-repository.ts). |
| `COALESCE`, `NULLIF` | `COALESCE(a, b, c)` toma el primer valor no nulo; `NULLIF(x, '')` devuelve `NULL` si `x` es vacío. En clientes, el nombre visible se elige entre nombre personalizado, nombre del remitente sin espacios sobrantes, teléfono y `'Sin nombre'`. [Clientes](src/services/customers/postgres-customer-admin-repository.ts). |
| `CASE WHEN … THEN … ELSE … END`, `GREATEST`, `LEAST` | `CASE` calcula un valor condicional: en el panel muestra `expired` para una orden `awaiting_payment` cuyo plazo ya pasó, sin escribir en la tabla. Sin `ELSE` devuelve `NULL` si no hay coincidencia. `GREATEST` elige la fecha más reciente para `lastActivityAt`; `LEAST` limita la fecha del mensaje del comprobante a la hora de registro cuando se conoce. En PostgreSQL las dos funciones ignoran argumentos `NULL` salvo si todos son `NULL`. [Panel de reservas](src/services/reservations/postgres-reservation-admin-repository.ts), [conversaciones](src/services/whatsapp/postgres-whatsapp-conversation-control-repository.ts), [reservas](src/services/reservations/postgres-whatsapp-reservation-repository.ts). |
| `EXISTS (SELECT 1 …)` / `NOT EXISTS` | Pregunta si la subconsulta devuelve al menos una fila. `SELECT 1` indica que importa la existencia, no el contenido. El panel usa `EXISTS` para indicar si el folio tiene un pago por conciliar; el catálogo usa `NOT EXISTS` para excluir artículos ya comprometidos en reservas. [Panel de reservas](src/services/reservations/postgres-reservation-admin-repository.ts), [artículos](src/services/articles/postgres-article-repository.ts). |
| `JOIN … USING (columna)` | Une por una columna con el mismo nombre a ambos lados y la presenta una sola vez en el resultado del join. El catálogo une la página y la numeración por `(whatsapp_sender_id, catalog_date)`. `JOIN … ON …` se usa cuando conviene expresar la condición completa, por ejemplo para unir solo avisos `payment_authorized` a los folios del panel. [Catálogo](src/services/whatsapp/postgres-whatsapp-catalog-selection-repository.ts), [panel de reservas](src/services/reservations/postgres-reservation-admin-repository.ts). |
| `SELECT DISTINCT`, `UNION`, `UNION ALL` | `DISTINCT` quita filas repetidas de una consulta (IDs de conversaciones en recuperación). `UNION` combina resultados y quita duplicados (remitentes de varias tablas). `UNION ALL` apila resultados y conserva todas las filas (operaciones de pago y transiciones en un solo historial). Las ramas del `UNION` deben producir el mismo número de columnas con tipos compatibles. [Trabajos](src/services/whatsapp/whatsapp-agent-jobs.ts), [conversaciones](src/services/whatsapp/postgres-whatsapp-conversation-control-repository.ts), [panel de reservas](src/services/reservations/postgres-reservation-admin-repository.ts). |
| `COUNT`, `SUM`, `MAX`, `MIN`, `GROUP BY`, `HAVING` | Los agregados condensan filas. `GROUP BY` forma grupos (una puntuación por FAQ con `MAX`); `HAVING` filtra después de agregar (se calcula el importe para confirmar una venta solo si `count(*)` de ítems aptos coincide con `cardinality()` de los IDs esperados). `MIN(position)` recupera la primera aparición de un ID de catálogo. `WHERE` filtra las filas antes de agrupar. [FAQs](src/services/faq/postgres-faq-repository.ts), [reservas](src/services/reservations/postgres-whatsapp-reservation-repository.ts), [catálogo](src/services/whatsapp/postgres-whatsapp-catalog-selection-repository.ts). |
| `ARRAY_AGG(… ORDER BY …) FILTER (WHERE …)` | Junta filas en un array, respetando el orden indicado. En las FAQs, la posición `0` es la pregunta principal; el `LEFT JOIN` conserva FAQs sin alternativas, y `FILTER` evita que la fila nula del join se convierta en `[NULL]`. Si no hay alternativas, el agregado devuelve `NULL` y TypeScript lo convierte en `[]`. [FAQs](src/services/faq/postgres-faq-repository.ts). |
| `ORDER BY … DESC`, `LIMIT`, `OFFSET` | El panel de reservas ordena por fecha y desempata por folio para obtener un orden estable; `LIMIT` fija el tamaño de página y `OFFSET` salta `(page - 1) * pageSize` filas. El panel de conversaciones usa un cursor: `c.id < $3` con `ORDER BY c.id DESC LIMIT $4` continúa antes del último ID visto. [Panel de reservas](src/services/reservations/postgres-reservation-admin-repository.ts), [conversaciones](src/services/whatsapp/postgres-whatsapp-conversation-control-repository.ts). |

### `WITH`, `AS MATERIALIZED` y CTEs de escritura

Una **CTE** da nombre a un resultado dentro de **una sola sentencia**. En el catálogo, `WITH all_articles AS (…)` apila las tres tablas hijas con `UNION ALL`; cada rama usa valores como `NULL::storage_type` para mantener la misma forma cuando una columna no aplica. Después `filtered_articles` aplica los filtros. La herencia sirve para leer lo común; la unión explícita sirve cuando se necesitan también los campos específicos.

`AS MATERIALIZED` fuerza a calcular la CTE por separado. En `resolve`, `WITH transition_time AS MATERIALIZED (SELECT clock_timestamp() AS now)` da un único instante que la consulta reutiliza para decidir el vencimiento, actualizar la orden y fechar la transición. `CROSS JOIN` con esa fila de tiempo, usado en la lectura de la orden, añade el instante a cada fila seleccionada.

Una CTE también puede ejecutar `UPDATE` o `INSERT`. En `cancelConflictingRequest`, `cancelled` actualiza la orden y usa `RETURNING folio, cancelled_at`; a partir de ese resultado, otra CTE inserta la transición y el `INSERT` final encola el aviso para WhatsApp. La sentencia es atómica: si falla una de esas escrituras, fallan todas. Guardar el aviso para procesarlo después es el patrón **outbox**.

Fuentes: [`filteredArticlesCte`](src/services/articles/postgres-article-repository.ts), [`resolve` y `cancelConflictingRequest`](src/services/reservations/postgres-whatsapp-reservation-repository.ts).

## 4. Arrays y upserts

`TEXT[]` es un array de cadenas SQL. El catálogo lo usa para guardar la lista **ordenada** de IDs mostrados como opciones; la posición en la lista determina el número que el cliente puede citar. Las órdenes guardan `article_ids` y `article_names` en paralelo; `CHECK (cardinality(article_names) = cardinality(article_ids))` exige la misma longitud. A la vez existen `whatsapp_reservation_items` para cada artículo, con su precio capturado, sus vínculos y sus consultas por fila. Es un ejemplo concreto de combinar datos relacionales con una lista ordenada para el flujo de WhatsApp.

Extracto de `allocateNumbers`, con el `VALUES` recortado y explicado debajo:

```sql
ON CONFLICT (whatsapp_sender_id, catalog_date) DO UPDATE
SET numbered_article_ids = whatsapp_catalog_numbering.numbered_article_ids || ARRAY(
  SELECT id FROM unnest(EXCLUDED.numbered_article_ids) WITH ORDINALITY AS candidate(id, position)
  WHERE id <> ALL(whatsapp_catalog_numbering.numbered_article_ids)
  ORDER BY position
)
RETURNING numbered_article_ids
```

1. **`unnest()` / `WITH ORDINALITY` / `AS candidate(id, position)`**: `unnest` convierte el array en filas y `WITH ORDINALITY` añade su posición desde 1. En el `VALUES` original, `GROUP BY id ORDER BY min(position)` deja un ejemplar de cada ID y mantiene el orden de primera aparición. También se usa `unnest` con dos arrays en la resolución de alias de WhatsApp para obtener parejas de tipo y valor.
2. **`ON CONFLICT (…) DO UPDATE` / `EXCLUDED`**: si la clave `(remitente, día)` ya existe, se actualiza esa fila. `EXCLUDED.numbered_article_ids` es el array que se intentó insertar. `ARRAY(SELECT …)` arma otro array; `<> ALL(array)` comprueba que el ID sea distinto de todos los que ya estaban y `||` concatena solo los nuevos.
3. **`RETURNING`** devuelve filas afectadas por la escritura. El catálogo recibe el array definitivo; las reservas reciben el folio generado. **`ON CONFLICT … DO NOTHING`** aparece al registrar pagos con `message_id` único y al almacenar mensajes entrantes con un identificador único por conversación: un duplicado se ignora. Con `DO NOTHING RETURNING id` el duplicado no devuelve fila.
4. **`= ANY(array)` / `&&`**: `WHERE id = ANY($1::bigint[])` busca todos los artículos cuyos IDs están en la entrada. `article_ids && $4::text[]` pregunta si dos arrays tienen algún valor en común. `cardinality(array)` cuenta los elementos.

Ejemplo: si hoy ya mostraste `['41', '52']` y el siguiente lote trae `['52', '78', '78']`, queda `['41', '52', '78']`. El cliente puede seguir diciendo «el número 2» para referirse al artículo `52`.

Fuentes: [migración 005](migrations/005_whatsapp_catalog_numbering.sql), [`allocateNumbers`](src/services/whatsapp/postgres-whatsapp-catalog-selection-repository.ts), [reservas](src/services/reservations/postgres-whatsapp-reservation-repository.ts), [conversaciones](src/services/whatsapp/postgres-whatsapp-conversation-control-repository.ts).

## 5. JSONB y consultas laterales

### `JSONB` y sus operadores

`JSONB` almacena un documento JSON que se puede consultar dentro de SQL. `articles.images` usa `DEFAULT '[]'::jsonb` y comprueba `jsonb_typeof(images) = 'array'` y `jsonb_array_length(images) <= 10`. El historial de conversaciones usa `JSONB` para `content` y para el `data` de los eventos, cuyos campos varían según el tipo de mensaje o evento.

| Sintaxis | Caso real |
| --- | --- |
| `->`, `->>`, `#>>` | `a.result->'delivery_statuses'` conserva el objeto como JSON para seguir navegando; `m.content->>'caption'` extrae texto; `data #>> '{contact,profile,name}'` extrae texto a través de una ruta anidada. Con `NULLIF(btrim(…), '')`, el panel ignora nombres vacíos o compuestos solo por espacios. |
| `jsonb_build_object`, `json_build_object`, `||` | Construyen objetos a partir de pares clave/valor; la primera devuelve `jsonb` y la segunda `json`. La aplicación devuelve el cliente de una reserva con `json_build_object`; los estados de entrega se combinan con `jsonb_build_object(…)` y `||`, que combina objetos JSONB al nivel superior y usa el valor de la derecha si se repite una clave. |
| `jsonb_to_recordset(…) AS item(id bigint, …)` | Convierte un array JSON de objetos en filas tipadas. Al crear los ítems de una reserva, el repositorio pasa un único JSON con ID, nombre, precio y tipo; `INSERT INTO … SELECT … FROM jsonb_to_recordset(…)` inserta las filas y `CASE` elige qué FK de dispositivo llenar. |

Fuentes: [artículos](migrations/003_article_inheritance.sql), [panel de reservas](src/services/reservations/postgres-reservation-admin-repository.ts), [creación de ítems](src/services/reservations/postgres-whatsapp-reservation-repository.ts), [conversaciones](src/services/whatsapp/postgres-whatsapp-conversation-control-repository.ts).

### `LATERAL`, `LEFT JOIN LATERAL … ON TRUE` y `CROSS JOIN LATERAL`

`LATERAL` deja que una subconsulta del `FROM` use columnas de la fila que tiene a su izquierda. Este fragmento de `summaryJoins` busca el perfil válido más reciente **para cada conversación**:

```sql
LEFT JOIN LATERAL (
  SELECT NULLIF(btrim(e.data #>> '{contact,profile,name}'), '') AS name
  FROM whatsapp_conversation_events e
  WHERE e.conversation_id = c.id AND e.type = 'MESSAGE_CREATED'
    AND NULLIF(btrim(e.data #>> '{contact,profile,name}'), '') IS NOT NULL
  ORDER BY e.id DESC LIMIT 1
) profile ON TRUE
```

- `e.conversation_id = c.id` correlaciona la búsqueda con la conversación `c`. `ON TRUE` permite cualquier fila que produzca la subconsulta; el filtro está dentro. `LEFT JOIN` conserva la conversación aunque no haya perfil. `COALESCE(customer.custom_name, profile.name, sender.display_name)` define la prioridad de la etiqueta final.
- La [migración 015](migrations/015_whatsapp_conversation_admin.sql) añade un índice parcial en `(conversation_id, id DESC)` solo para eventos de creación con nombre no vacío. Su condición y orden están alineados con la búsqueda.
- En el mismo panel, `CROSS JOIN LATERAL` obtiene `max(received_at)` y los contadores de intentos `STARTED` y `UNCERTAIN`. `count(*) FILTER (WHERE …)` permite dos conteos distintos sobre la misma entrada. Esos agregados sin `GROUP BY` devuelven una fila incluso si no hay coincidencias. En cambio, el `CROSS JOIN LATERAL` del worker busca el primer trabajo por conversación con `LIMIT 1`: cuando no encuentra ninguno, la conversación queda fuera del resultado.

Fuentes: [`summaryJoins`](src/services/whatsapp/postgres-whatsapp-conversation-control-repository.ts), [`processWhatsAppAgentJob`](src/services/whatsapp/whatsapp-agent-jobs.ts).

## 6. Transacciones, bloqueos y versiones

Una **transacción** agrupa escrituras; un **bloqueo** coordina operaciones simultáneas. Por ejemplo, actualizar una FAQ requiere editar la respuesta, eliminar las preguntas anteriores e insertar las nuevas. Si falla la última inserción, la FAQ anterior debe quedar completa.

| Sintaxis o patrón | Qué protege en Seller Agent |
| --- | --- |
| `BEGIN` / `COMMIT` / `ROLLBACK` | Iniciar, confirmar o deshacer un grupo de operaciones. `withTransaction` obtiene una conexión del pool y ejecuta todo en esa misma conexión. `retryTransaction` reintenta la transacción completa hasta tres intentos ante `40001` (fallo de serialización) o `40P01` (interbloqueo). [Helper](src/services/database/postgres-database.ts), [actualización de FAQs](src/services/faq/postgres-faq-repository.ts). |
| `SELECT … FOR UPDATE` | Bloquea las filas seleccionadas hasta que termina la transacción. El flujo de reservas puede leer artículos con `ORDER BY articles.id FOR UPDATE` antes de decidir disponibilidad; otro flujo que quiera modificar una de esas filas debe esperar. También se bloquea la orden antes de tomar decisiones sobre su estado. [Reservas](src/services/reservations/postgres-whatsapp-reservation-repository.ts). |
| `FOR UPDATE OF jobs SKIP LOCKED` | `OF jobs` limita el bloqueo a las filas de esa tabla en el join. `SKIP LOCKED` omite trabajos ocupados en vez de esperar: un worker puede tomar otro trabajo al procesar lotes de solicitudes de reserva incompatibles. [Reservas](src/services/reservations/postgres-whatsapp-reservation-repository.ts). |
| `FOR SHARE OF n` / `FOR NO KEY UPDATE OF c` | `FOR SHARE` deja que otros lean con bloqueo compartido pero impide que se actualice o borre la fila mientras tanto: el worker lo usa al verificar el estado del número `n`. `FOR NO KEY UPDATE` bloquea escrituras rivales sobre `c` con un modo menos restrictivo que `FOR UPDATE`, compatible con `FOR KEY SHARE`; se usa al verificar la conversación antes de una acción del agente. [Trabajos](src/services/whatsapp/whatsapp-agent-jobs.ts). |
| `pg_advisory_xact_lock`, `pg_try_advisory_xact_lock`, `pg_try_advisory_lock`, `pg_advisory_unlock` | Bloqueos sobre una **clave elegida por la aplicación**, no sobre una fila. `pg_advisory_xact_lock(hashtext($1), hashtext($2))` serializa operaciones que usan la misma clave de negocio y número; espera si está ocupada y se libera al terminar la transacción. `pg_try_advisory_xact_lock` intenta sin esperar y también dura la transacción. `pg_try_advisory_lock` intenta sin esperar y dura la sesión: el worker coordina por ID de conversación incluso después del `COMMIT` del reclamo, y libera la clave explícitamente con `pg_advisory_unlock`. [Conversaciones](src/services/whatsapp/postgres-whatsapp-conversation-control-repository.ts), [trabajos](src/services/whatsapp/whatsapp-agent-jobs.ts). |
| `UPDATE … FROM … WHERE … RETURNING …` | Actualiza la tabla de destino usando datos de otras tablas y devuelve el resultado. Al cambiar el nombre de un cliente se une `customers` con `whatsapp_senders` para construir la respuesta. La función de automatización usa `UPDATE … FROM whatsapp_conversations` para cancelar solo trabajos del número correspondiente. [Clientes](src/services/customers/postgres-customer-admin-repository.ts), [automatización](migrations/014_whatsapp_number_automation.sql). |
| `WHERE version = expected_version` / `SET version = version + 1` | Control optimista: si dos operadores parten de la versión 7, el primero la cambia a 8 y el segundo ya no encuentra la versión que esperaba. La función lanza una excepción si no se actualiza una fila. Los trabajos llevan `expected_revision` de la conversación y `expected_number_version` del número; el worker descarta trabajos que quedaron obsoletos. [Automatización](migrations/014_whatsapp_number_automation.sql), [trabajos](src/services/whatsapp/whatsapp-agent-jobs.ts). |

**Cómo encajan:** para un webhook repetido, la unicidad y `ON CONFLICT DO NOTHING` evitan volver a insertar el evento o mensaje. Si dos workers quieren actuar sobre la misma conversación, se coordinan con bloqueos. Si el humano tomó el control después de encolar una tarea, la revisión permite detectar que esa tarea ya no corresponde, aunque su fila todavía exista.

## 7. Búsqueda vectorial en FAQs

`CREATE EXTENSION IF NOT EXISTS vector` habilita pgvector en la base. Cada pregunta, principal o alternativa, tiene `embedding vector NOT NULL`: un array numérico de características del texto. El tipo en la migración no fija una dimensión con `vector(n)`; el repositorio consulta `vector_dims(embedding)` y compara las dimensiones de las preguntas que va a guardar con las ya almacenadas, si existen.

Consulta real de `searchActive`:

```sql
WITH best_by_faq AS (
  SELECT f.id, f.answer, f.record_version,
    MAX(1 - (q.embedding <=> $1::vector)) AS score
  FROM faqs f
  JOIN faq_questions q ON q.faq_id = f.id
  WHERE f.enabled = TRUE
  GROUP BY f.id, f.answer, f.record_version
)
SELECT id, answer, record_version, score
FROM best_by_faq
ORDER BY score DESC
LIMIT 2
```

- **`<=>`** es la distancia coseno de pgvector; menor distancia significa mayor parecido. `1 - distancia` produce la similitud coseno: se ordena de mayor a menor y no se interpreta como probabilidad.
- **`MAX` por FAQ** da a cada respuesta la puntuación de su mejor formulación. Si «¿Hay envíos?» y «¿Hacen entregas a domicilio?» pertenecen a la misma FAQ y obtienen `0.74` y `0.91`, esa FAQ compite con `0.91`. `LIMIT 2` devuelve hasta dos **FAQs activas distintas**, no dos variantes de una sola FAQ.
- **Índice actual:** `faq_questions_question_idx` indexa el **texto** de `question`. Las migraciones no crean un índice vectorial HNSW ni IVFFlat; la consulta calcula la similitud sobre las preguntas asociadas a FAQs activas y agrupa el resultado.

Fuentes: [migración 001](migrations/001_postgresql_faq.sql), [`searchActive` y `assertDimensions`](src/services/faq/postgres-faq-repository.ts), [pgvector 0.8.1](https://github.com/pgvector/pgvector/blob/v0.8.1/README.md#querying).

## 8. Migraciones y operaciones de esquema

- **`CREATE TABLE IF NOT EXISTS`** crea una tabla si falta. El ejecutor la usa para `schema_migrations`, que guarda el nombre y la fecha de aplicación. Ordena los archivos `.sql` por nombre, omite los ya registrados y ejecuta el SQL de cada archivo y el registro correspondiente en la misma transacción. Por eso, editar un archivo ya registrado no hace que se ejecute otra vez. [Ejecutor](src/services/database/postgres-database.ts).
- **`ADD COLUMN`, `ALTER COLUMN … SET DEFAULT`**: añaden una columna o cambian el valor por defecto de una existente. La migración 007 agrega datos de perfil al remitente. La 008 cambia el valor por defecto de `created_at` en órdenes a `clock_timestamp()` para escrituras futuras; no reescribe las fechas existentes. [Migración 007](migrations/007_whatsapp_sender_profiles.sql), [migración 008](migrations/008_whatsapp_reservation_admin_statuses.sql).
- **`DROP CONSTRAINT …, ADD CONSTRAINT … CHECK`** reemplaza una regla de la base sin borrar la tabla. La migración 012 permite que un pago `verified` sin `verified_at` corresponda a una confirmación administrativa bajo las condiciones expresas del nuevo `CHECK`. [Migración 012](migrations/012_customers.sql).
- **`to_regclass('checkpoints')`** busca el objeto por nombre y devuelve `NULL` si no lo encuentra en la ruta de búsqueda. El resolvedor de remitentes comprueba si existe esa tabla antes de incluirla en una consulta de hilos antiguos. Las tablas de checkpoints son administradas desde el [servicio de conversación](src/services/conversation/conversation.service.ts), aparte de las migraciones de dominio. [Resolvedor de WhatsApp](src/services/whatsapp/postgres-whatsapp-conversation-control-repository.ts).
- **`TRUNCATE TABLE … RESTRICT`** vacía tablas completas y conserva su estructura. `RESTRICT` rechaza el vaciado si existen referencias desde tablas no incluidas. Es la operación manual que aparece en [«Borrar conversaciones» del README](README.md#borrar-conversaciones) para las tablas enumeradas allí; no vacía las tablas nuevas de control como `whatsapp_conversation_messages`.

## Ejercicios para comprobar que lo entendiste

1. En `whatsapp_reservation_items`, ¿por qué el precio guardado puede seguir disponible si borras el artículo del catálogo? Busca `ON DELETE SET NULL` y `unit_price_mxn`.
2. En `allocateNumbers`, si el catálogo tiene `['7', '9']` y recibe `['9', '5', '7', '5']`, ¿qué posición tiene `5` al final y por qué? Sigue `WITH ORDINALITY`, `ALL` y `||`.
3. En el panel, ¿se muestra una conversación que nunca ha tenido un evento con nombre de contacto? Lee qué conserva `LEFT JOIN LATERAL` y de dónde puede venir entonces la etiqueta.
4. Si dos workers encuentran el mismo trabajo de cancelación, ¿qué evita que ambos lo bloqueen a la vez? ¿Qué cambia para el segundo al usar `SKIP LOCKED`?
5. Si la segunda mejor pregunta del buscador pertenece a la misma FAQ que la primera, ¿puede ocupar el segundo puesto de la respuesta SQL? Fíjate en qué se agrupa **antes** de `LIMIT 2`.

Para profundizar: [herencia](https://www.postgresql.org/docs/18/ddl-inherit.html), [consultas `WITH`](https://www.postgresql.org/docs/18/queries-with.html), [`INSERT` y `ON CONFLICT`](https://www.postgresql.org/docs/18/sql-insert.html), [bloqueos](https://www.postgresql.org/docs/18/explicit-locking.html) y [funciones y operadores JSON](https://www.postgresql.org/docs/18/functions-json.html).
