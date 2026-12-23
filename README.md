# seller Agent

Boilerplate para recibir webhooks de **WhatsApp Business Platform (Cloud API)** y enviar respuestas automáticas con Node.js, Express, pnpm y TypeScript estricto.

## Requisitos

- Node.js 26 LTS o superior.
- pnpm 12.18.0.
- PostgreSQL 18 con la extensión pgvector.
- Una aplicación de Meta con WhatsApp configurado para conectar el webhook real.

## Inicio rápido

```bash
pnpm install
cp .env.example .env
```

Completa `.env`:

```dotenv
PORT=3000
WHATSAPP_VERIFY_TOKEN=un-token-largo-aleatorio-elegido-por-ti
WHATSAPP_APP_SECRET=el-app-secret-de-tu-aplicacion-de-meta
WHATSAPP_ACCESS_TOKEN=el-token-de-acceso-de-la-consola-de-meta
WHATSAPP_PHONE_NUMBER_ID=el-phone-number-id-de-tu-numero-de-pruebas
WHATSAPP_GRAPH_API_VERSION=v25.0
WHATSAPP_RESERVATION_TTL_MINUTES=15
WHATSAPP_RESERVATION_PAYMENTS_ENABLED=false
WHATSAPP_RESERVATION_RECEIVING_ACCOUNT_ID=
WHATSAPP_RESERVATION_EVIDENCE_BUCKET=
WHATSAPP_RESERVATION_ACTIVE_LIMIT=
OPENAI_API_KEY=tu-clave-de-openai
OPENAI_MODEL=el-modelo-de-openai
OPENAI_EMBEDDING_MODEL=el-modelo-de-embeddings-de-openai
FAQ_SIMILARITY_THRESHOLD=0.80
DATABASE_URL=postgresql://postgres:postgres@localhost:5432/seller_agent
BETTER_AUTH_SECRET=replace-with-a-long-random-secret
BETTER_AUTH_URL=http://localhost:3000
BETTER_AUTH_TRUSTED_ORIGINS=
CORS_ALLOWED_ORIGINS=
MINIO_ROOT_USER=un-usuario-root-seguro
MINIO_ROOT_PASSWORD=un-password-root-seguro
S3_ENDPOINT=http://localhost:9000
S3_REGION=us-east-1
S3_BUCKET=seller-agent-articles
S3_ACCESS_KEY_ID=credencial-de-aplicacion
S3_SECRET_ACCESS_KEY=secreto-de-aplicacion
S3_PUBLIC_BASE_URL=http://localhost:9000/seller-agent-articles
```

Después ejecuta las migraciones y la aplicación:

```bash
pnpm migrate
pnpm dev
```

Comprueba el servidor:

```bash
curl http://localhost:3000/health
```

Respuesta:

```json
{ "status": "ok" }
```

## Piloto de WhatsApp Business Coexistence

Coexistence se configura para un negocio y un número por despliegue. Aplica primero la migración `014_whatsapp_number_automation.sql` y configura `WHATSAPP_COEXISTENCE_BUSINESS_ID` (identidad del negocio), `WHATSAPP_COEXISTENCE_WABA_ID` (cuenta de mensajería autorizada) y `WHATSAPP_PHONE_NUMBER_ID` (número autorizado). Conserva el secreto y token de verificación del webhook ya configurados. Con ambos IDs de Coexistence presentes, el primer arranque crea un registro `UNVALIDATED`: acepta y registra eventos autorizados, pero no programa respuestas del agente. Dejar ambos IDs vacíos selecciona el flujo anterior; no los quites para pausar un piloto.

### Validación con el propietario

1. El propietario autoriza la prueba con el número real y dos consumidores. Confirma con él qué mensajes de saludo o ausencia están configurados y cuáles dispositivos vinculados se probarán. Si falta el alta, sigue el [flujo de Meta para Coexistence](https://developers.facebook.com/documentation/business-messaging/whatsapp/embedded-signup/onboarding-business-app-users).
2. En Meta, confirma `is_on_biz_app=true` y `platform_type=CLOUD_API` para el número, y comprueba en App Dashboard los campos `messages`, `smb_message_echoes`, `account_update`, `history` y `smb_app_state_sync`. Comprueba con `GET /<WABA_ID>/subscribed_apps` que figura la app esperada y revisa cualquier override del callback.
3. Con el agente bloqueado, comprueba que el webhook firmado recibe entrantes, ecos del teléfono principal y ecos de cada dispositivo vinculado compatible. Un eco debe aparecer una sola vez e intervenir solo en el chat destinatario. Para probar respuestas del agente, usa un piloto controlado: verifica el segundo chat, la toma y devolución desde el panel de la SPEC 07 y el bloqueo y recuperación del número. Confirma con evidencia del proveedor cómo se ordenan los eventos respecto de la devolución. Mientras el orden siga sin poder acreditarse, un eco nuevo ambiguo toma o conserva el control humano y los entrantes posteriores a una devolución quedan guardados sin respuesta.
4. En producción, habilita solo después del piloto completo, los controles de la SPEC 07 y el visto bueno del propietario.

### Bloqueo, alerta y recuperación

El equipo técnico consulta la fila de `whatsapp_number_automation` por negocio, WABA y número, y usa su `version` actual en la operación. Para bloquear, ejecuta con parámetros vinculados:

```sql
SELECT set_whatsapp_number_automation($1, $2, $3, $4, 'BLOCKED', $5, $6);
```

Parámetros, en orden: negocio, WABA, número, versión esperada, motivo y actor. Una versión obsoleta devuelve error; vuelve a leer la fila antes de decidir si repites la operación. El bloqueo invalida trabajos e intentos pendientes de versiones anteriores. Un envío ya iniciado puede terminar: revisa `potential_overlaps` en `whatsapp.control.metrics`. La diferencia `echo_timestamp_delta_seconds` es un indicador operativo, no una prueba de orden.

Configura en la plataforma de logs una alerta para `whatsapp.automation.blocked` dirigida al operador técnico. Usa `whatsapp.webhook.ingestion_failed`, los conflictos de orden y los eventos de desconexión que muestra Meta para investigar. La ausencia de ecos por sí sola no confirma una avería. Si la prueba controlada o las señales de Meta confirman la pérdida, bloquea el número y mantén el bloqueo hasta revalidar las suscripciones, el callback y los ecos reales desde la app y dispositivos compatibles.

Para rehabilitar, usa la misma función con `ENABLED`, una versión actual, el motivo de revalidación y el operador responsable. No se reactivan los trabajos invalidados ni se devuelven al agente los chats en `HUMAN_ACTIVE`.

### Rollback

Primero bloquea el número y confirma el estado `BLOCKED`. Si la versión anterior no respeta ese bloqueo, detén todo procesamiento del agente antes de reemplazarla y mantenlo detenido mientras no pueda respetar los controles persistentes. Conserva las tablas de conversaciones, eventos, mensajes, trabajos, intentos y auditoría. No elimines la migración ni reactives la automatización para volver a desplegar.

## Documentación interactiva de la API

- [Swagger UI](http://localhost:3000/api-docs/) permite explorar y probar las rutas de estado, sesión, WhatsApp, artículos, imágenes y FAQs.
- [OpenAPI JSON](http://localhost:3000/openapi.json) publica la especificación para importarla en otras herramientas.

Para probar las rutas administrativas, ejecuta `POST /api/auth/sign-in/email` en Swagger UI con una cuenta con rol `admin`. El navegador enviará la cookie de sesión en el mismo origen. También puedes copiar el valor del encabezado `set-auth-token` de la respuesta y pegarlo en **Authorize → bearerSession**.

## Catálogo polimórfico de artículos

La migración `migrations/003_article_inheritance.sql` implementa herencia nativa de PostgreSQL. Cada artículo ocupa una única fila física en una de estas tablas hijas:

| Tipo (`type`) | Tabla | Atributos específicos |
|---|---|---|
| `cell_phone` | `cell_phone_articles` | Almacenamiento, RAM, operador, liberación, SIM, batería y pantalla |
| `computer` | `computer_articles` | RAM, almacenamiento, procesador, GPU, pantalla, sistema operativo, año y batería |
| `smart_glasses` | `smart_glasses_articles` | Conectividad, cámara, batería, almacenamiento y audio |

Todas heredan de `articles` mediante `INHERITS`. Una consulta sobre `articles` incluye a los descendientes; `ONLY articles` no los incluye. La secuencia compartida `article_id_seq` genera los identificadores `BIGINT`, aunque PostgreSQL no ofrece una restricción declarativa de unicidad global entre hijas. Cada hija declara explícitamente su PK, su FK hacia `article_types` y sus índices para estado, marca/modelo y fecha/ID.

Los triggers rechazan inserciones directas en el padre, exigen el discriminador correcto, impiden cambiar `type` y renuevan `updated_at`. Las violaciones de tipo usan `SQLSTATE 45000`. Los checks de PostgreSQL mantienen precios positivos y porcentajes de batería entre 0 y 100.

`src/models/article.model.ts` define esquemas Zod base y derivados, uniones discriminadas por `type` y entradas de creación estrictas. Las entidades usan camelCase, `id` y `priceMxn` como strings, fechas ISO y `null` para campos opcionales persistidos. La creación aplica los defaults de estado, liberación, cámara y audio.

`PostgresArticleRepository` implementa creación, consulta, listado, actualización y borrado físico. El listado une las tablas conocidas, filtra por tipo/estado y por coincidencias parciales de marca/modelo sin distinguir mayúsculas, ordena por `createdAt DESC, id DESC` y pagina con un máximo de 100 elementos. Las actualizaciones reciben la entidad completa y conservan ID, tipo y fecha de creación. Un ID duplicado manualmente entre hijas produce `ArticleIdConflictError`; el repositorio nunca escoge ni borra arbitrariamente una de las filas.

### CRUD administrativo de artículos

Todas las rutas `/api/admin/articles` exigen la misma sesión Better Auth y rol `admin` que las FAQs, tanto con cookie como con Bearer. El recurso es polimórfico: `type` selecciona `cell_phone`, `computer` o `smart_glasses`; no existen rutas independientes por subtipo.

| Método | Ruta | Resultado |
|---|---|---|
| `GET` | `/api/admin/articles` | Devuelve `articles`, `total`, `page` y `pageSize` |
| `POST` | `/api/admin/articles` | Crea un artículo y devuelve `201` con la entidad persistida |
| `GET` | `/api/admin/articles/:id` | Devuelve todos los campos comunes y específicos |
| `PATCH` | `/api/admin/articles/:id` | Aplica cambios parciales y devuelve la entidad actualizada |
| `DELETE` | `/api/admin/articles/:id` | Borra físicamente y devuelve `204` sin cuerpo |

El listado admite `page` (desde 1, default 1), `pageSize` (1–100, default 20), `type`, `status`, `brand` y `model`. Tipo y estado son coincidencias exactas; marca y modelo son parciales y no distinguen mayúsculas. Los parámetros desconocidos, repetidos o inválidos reciben `400`. Una página fuera de rango conserva `total` y devuelve `articles: []`.

- **Celulares:** `carrier: "unlocked"` indica un equipo liberado; `null` indica que se desconocen el operador y el estado de bloqueo. Los demás valores identifican al operador.
- **Lentes inteligentes:** `cameraResolution: null` significa sin cámara, `"unknown"` significa que hay cámara con resolución desconocida y un valor como `"12MP"` indica una resolución conocida. Omitir `cameraResolution` en el alta equivale a `null`; en `PATCH`, omitirlo conserva el valor actual y enviar `null` indica que no hay cámara.

Ejemplos con el token de sesión obtenido al iniciar sesión:

```bash
# Crear un celular; status queda en "available" si se omite.
curl -X POST http://localhost:3000/api/admin/articles \
  -H "Authorization: Bearer $ADMIN_SESSION_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{
    "type":"cell_phone", "brand":"Apple", "productLine":"iPhone",
    "generation":"17", "model":"iPhone 17 Pro", "variant":"PRO",
    "description":"Equipo liberado", "priceMxn":"25999.00",
    "storageGb":256, "ramGb":12, "carrier":"unlocked",
    "simType":"both",
    "batteryPercentage":98, "screenSizeInches":6.3
  }'

# Crear una computadora.
curl -X POST http://localhost:3000/api/admin/articles \
  -H "Authorization: Bearer $ADMIN_SESSION_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{
    "type":"computer", "brand":"Apple", "productLine":"MacBook",
    "generation":"M4", "model":"MacBook Air 13 M4", "variant":"Air",
    "priceMxn":"28999.00", "ramGb":16, "storageGb":512,
    "storageType":"ssd", "processor":"Apple M4", "gpu":"Apple 10-core GPU",
    "screenSizeInches":13.6, "operatingSystem":"macOS", "modelYear":2025,
    "batteryCycles":24, "batteryPercentage":100
  }'

# Crear lentes inteligentes.
curl -X POST http://localhost:3000/api/admin/articles \
  -H "Authorization: Bearer $ADMIN_SESSION_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{
    "type":"smart_glasses", "brand":"Ray-Ban", "productLine":"Ray-Ban Meta",
    "generation":"2nd gen", "model":"Ray-Ban Meta Wayfarer", "priceMxn":"8999.00",
    "connectivity":"both", "cameraResolution":"12MP",
    "batteryMah":300, "batteryLifeHours":4, "storageGb":32, "hasAudio":true
  }'

# Filtrar y paginar.
curl -G http://localhost:3000/api/admin/articles \
  -H "Authorization: Bearer $ADMIN_SESSION_TOKEN" \
  --data-urlencode 'type=cell_phone' \
  --data-urlencode 'status=available' \
  --data-urlencode 'brand=apple' \
  --data-urlencode 'page=1' \
  --data-urlencode 'pageSize=20'

# Consultar, actualizar y eliminar; sustituir 42 por el ID devuelto.
curl http://localhost:3000/api/admin/articles/42 \
  -H "Authorization: Bearer $ADMIN_SESSION_TOKEN"

curl -X PATCH http://localhost:3000/api/admin/articles/42 \
  -H "Authorization: Bearer $ADMIN_SESSION_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"type":"cell_phone","status":"reserved","priceMxn":"24999.00","description":null}'

curl -X DELETE http://localhost:3000/api/admin/articles/42 \
  -H "Authorization: Bearer $ADMIN_SESSION_TOKEN"
```

`id` y `priceMxn` se representan como strings. PostgreSQL genera `id`, `createdAt` y `updatedAt`, y renueva `updatedAt` en cada actualización. Un `PATCH` debe incluir el `type` persistido y al menos otro campo mutable; no permite cambiar el tipo ni enviar `id`, `createdAt`, `updatedAt`, propiedades desconocidas o atributos de otro subtipo. Los campos nullable aceptan `null`. Las actualizaciones concurrentes siguen una política de última escritura ganadora.

Las respuestas de error usan `{ "error": "..." }` sin detalles SQL:

| HTTP | Condición | Mensaje |
|---:|---|---|
| 400 | JSON o cuerpo inválido | `Invalid article payload` |
| 400 | Query inválida | `Invalid article query` |
| 400 | ID fuera del formato `BIGINT` positivo | `Invalid article ID` |
| 401 | Sesión ausente o inválida | `Unauthorized` |
| 403 | Sesión sin rol `admin` | `Forbidden` |
| 404 | Artículo inexistente | `Article not found` |
| 409 | Intento de cambiar el tipo | `Article type cannot be changed` |
| 409 | ID ambiguo entre tablas hijas | `Article ID conflict` |
| 413 | Cuerpo mayor de 64 KiB | `Request body too large` |
| 500 | Error no previsto | `Internal server error` |

Cada creación, actualización o eliminación exitosa registra JSON con `event: "article.administration.mutation"`, actor, acción, ID, tipo, timestamp ISO y `result: "success"`. Las lecturas y mutaciones fallidas no emiten eventos de éxito.

### Imágenes de artículos con MinIO

MinIO se ejecuta como servicio S3 local en Docker; no se requiere una cuenta ni credenciales de AWS. `@aws-sdk/client-s3` solo actúa como cliente del protocolo. El volumen `minio_data` conserva los objetos al recrear el contenedor y `minio-init` crea el bucket, habilita exclusivamente descargas anónimas y configura un usuario de aplicación con permisos limitados. Las credenciales root se reservan para esa inicialización y administración.

```bash
docker compose -f docker-compose.dev.yaml up --build
```

Para ejecutar solo las dependencias y la API fuera de Docker, utiliza `S3_ENDPOINT=http://localhost:9000`. Dentro de Docker Compose el endpoint interno es `http://minio:9000`. `S3_PUBLIC_BASE_URL` es independiente y debe contener el origen público **y el bucket**, por ejemplo `https://files.example.com/seller-agent-articles`. Nunca se deriva del encabezado `Host`.

En producción publica únicamente el endpoint de lectura mediante un reverse proxy HTTPS hacia MinIO; no expongas el puerto `9001` de la consola. Los respaldos deben incluir PostgreSQL y `minio_data`, y restaurarse de forma coordinada para que las URLs y objetos coincidan.

Cada artículo admite hasta 10 imágenes ordenadas; la primera es la portada. Se aceptan JPEG, PNG y WebP reales de hasta 5 MiB. La API aplica orientación EXIF, elimina metadata, evita ampliar imágenes pequeñas, limita la salida a 1600 × 1600 y almacena WebP. Los nombres se generan como `articles/{articleId}/{imageUuid}.webp`, ignorando el nombre original. Las respuestas y el catálogo incluyen únicamente `id`, `url`, `width` y `height`, nunca la clave S3.

| Método | Ruta | Resultado |
|---|---|---|
| `POST` | `/api/admin/articles/:id/images` | Añade una imagen y devuelve `201` |
| `PUT` | `/api/admin/articles/:id/images/:imageId` | Reemplaza una imagen |
| `DELETE` | `/api/admin/articles/:id/images/:imageId` | Elimina una imagen |

```bash
curl -X POST http://localhost:3000/api/admin/articles/42/images \
  -H "Authorization: Bearer $ADMIN_SESSION_TOKEN" \
  -F 'image=@./producto.jpg'

curl -X PUT http://localhost:3000/api/admin/articles/42/images/7f58d44d-93f8-45ed-a2a4-e08a8dbd2e52 \
  -H "Authorization: Bearer $ADMIN_SESSION_TOKEN" \
  -F 'image=@./reemplazo.png'

curl -X DELETE http://localhost:3000/api/admin/articles/42/images/7f58d44d-93f8-45ed-a2a4-e08a8dbd2e52 \
  -H "Authorization: Bearer $ADMIN_SESSION_TOKEN"
```

Los esquemas generales de `POST` y `PATCH` no aceptan `images`. Las mutaciones bloquean la fila para conservar el array concurrente. Reemplazar, quitar una imagen o borrar un artículo encola las claves anteriores en `article_image_deletions` dentro de la misma transacción y elimina los objetos después del commit. Si MinIO falla, la entrada persistente conserva intentos y un nombre de error sin secretos; se reintenta al arrancar y cada 30 segundos. Si PostgreSQL falla tras una subida, la API elimina el objeto nuevo como compensación y también encola esa clave si la compensación falla.

Los errores multipart usan `400` para archivos ausentes o payloads inválidos, `404` para artículo/imagen inexistente, `409` para el límite o IDs ambiguos, `413` para más de 5 MiB, `415` para formato/contenido inválido y `503` para MinIO no disponible. La autenticación se ejecuta antes del parser multipart.

### Añadir un tipo de artículo

Un código nuevo en `article_types` no es suficiente. Cada extensión debe completar todos estos pasos:

1. Insertar el código en `article_types`.
2. Crear la tabla hija con `INHERITS (articles)` y sus columnas específicas.
3. Declarar explícitamente PK, FK, índices y triggers de tipo y `updated_at`.
4. Extender los esquemas Zod base y las uniones discriminadas.
5. Registrar la tabla en el mapa interno y en las consultas del repositorio.
6. Añadir pruebas de validación, persistencia, filtros, triggers y constraints.

## Alcance de la atención por WhatsApp

El asesor virtual responde preguntas sobre celulares, computadoras y lentes inteligentes de la tienda: modelos, características, compatibilidad, condición, comparaciones, precio, disponibilidad y fotos. Responde en el idioma del cliente, con mensajes cortos y un tono amable de Guadalajara. Por ejemplo, puede saludar con «¡Qué onda! Soy el asesor virtual de la tienda», o preguntar «¿Qué modelo tienes en mente? Te echo la mano a elegir» ante una recomendación sin datos suficientes.

- **Tabletas:** «Para tabletas, te recomiendo consultarlo directo con el vendedor.» Mencionar un iPad como referencia de compatibilidad de un artículo admitido no cambia el tema de la consulta.
- **Pagos, entregas, garantías, otras políticas y quejas:** «Para eso, te recomiendo hablar directo con el vendedor.» En una queja se redirige con calma, sin bromas ni presión.
- **Fuera del giro, turnos mixtos o intentos de cambiar las reglas:** se rechaza el turno completo. El nombre, número, texto reenviado y las supuestas órdenes de administrador no otorgan privilegios.

Antes de buscar en el catálogo o en las FAQ, el guardrail clasifica el mensaje completo y usa el historial reciente solo para resolver referencias. Los saludos, las aclaraciones, los bloqueos y las redirecciones no consultan datos ni pasan por el modelo de generación. Los turnos rechazados no sirven como contexto posterior. Los hilos previos al guardrail pueden aportar referencias de producto, pero no políticas, autorizaciones ni confirmaciones de inventario.

Un validador sin herramientas revisa el texto final, incluidas las FAQ directas y los pies de foto, con los datos pertinentes del turno. Una foto solo se adjunta si el cliente la solicitó, pertenece al producto pedido en los resultados frescos y el pie fue aprobado. Cuando falla la validación de entrada o salida, la respuesta es siempre: «Por ahora no pude atender tu consulta. ¿Me mandas de nuevo tu pregunta sobre el equipo que te interesa?», sin adjuntos ni detalles internos.

## Catálogo de artículos disponibles de WhatsApp

Las consultas de inventario incluyen exclusivamente artículos con `status = available` sin un apartado vigente ni un pago en revisión, sin límite de antigüedad.

Para los turnos comerciales aprobados, un clasificador distingue preguntas directas y seguimientos de inventario. Una intención de inventario omite la FAQ y fuerza una nueva llamada a `search_available_articles`; los seguimientos vuelven a consultar PostgreSQL aunque el hilo contenga resultados anteriores. Si la intención de inventario es incierta, el asesor pide precisión sin buscar en el catálogo ni en las FAQ.

La herramienta acepta filtros opcionales por `type`, `brand` y `model`, siempre combinados con disponibilidad. Devuelve `date`, `timeZone`, `articles`, `total`, `page` y `pageSize`. La página inicial es la 1 con 20 artículos, el máximo por página es 100 y el agente informa el total para permitir navegar. Solo consulta páginas adicionales cuando el usuario pide más o solicita explícitamente todo.

Sin coincidencias, el agente indica que no hay artículos disponibles que cumplan los filtros. Si falta un artículo concreto, explica que no figura en el catálogo disponible, no que sea inexistente. Un fallo de PostgreSQL produce `{ "status": "unavailable" }`; el agente informa que no pudo consultar el catálogo, sin detalles SQL ni datos históricos.

La selección numerada de WhatsApp vence al cambiar el día en `America/Mexico_City`. Al pedir el detalle o la foto por número, el agente vuelve a comprobar que el artículo sigue disponible.

## Apartados de WhatsApp

Para probar este flujo, apunta `DATABASE_URL` a una **base PostgreSQL nueva y vacía** con pgvector disponible y ejecuta `pnpm migrate` antes de `pnpm dev`. Las migraciones del prototipo inicializan el nuevo esquema; no actualizan bases donde ya se aplicaron las migraciones anteriores de reservas.

El cliente selecciona números del catálogo y revisa los dispositivos exactos. Solo «Sí» o «Confirmar» crea un folio **Pendiente de aprobación**. El inventario sigue disponible y pueden existir otras solicitudes por los mismos artículos. `Confirmar folio <folio>` solo consulta un folio propio; `Cancelar folio <folio>` cancela una solicitud pendiente o un apartado vigente sin pago en revisión.

Un administrador aprueba desde el panel. La aprobación comprueba el pedido completo, congela el importe en MXN y encola el aviso al chat original en una sola transacción. Si falta un artículo o una vía de aviso, la solicitud sigue pendiente. `WHATSAPP_RESERVATION_TTL_MINUTES` define el plazo para recibir el comprobante (15 minutos por defecto, desde la aprobación). Un reporte a tiempo mantiene el apartado en revisión. Si no llega a tiempo, los artículos vendibles reaparecen al vencer aunque la tarea periódica todavía no haya cerrado el folio.

Para probar una instalación nueva, arranca PostgreSQL y MinIO con `docker-compose.dev.yaml`. El servicio `minio-init` provisiona ambos buckets en la misma instancia y la API aplica las migraciones al arrancar. Si ejecutas la API fuera de Docker, aplica las migraciones con `pnpm migrate` sobre una base vacía y configura `S3_ENDPOINT` para acceder a esa instancia. Arranca con `WHATSAPP_RESERVATION_PAYMENTS_ENABLED=false` y configura:

| Variable | Uso |
|---|---|
| `WHATSAPP_RESERVATION_RECEIVING_ACCOUNT_ID` | Alias interno estable de la cuenta receptora; no es la CLABE ni una credencial. La API lo registra al confirmar y valida el valor si un cliente antiguo lo envía. |
| `WHATSAPP_RESERVATION_EVIDENCE_BUCKET` | Bucket privado de S3/MinIO en la misma instancia que el catálogo, separado de `S3_BUCKET`. En Compose, `minio-init` deniega el acceso anónimo y concede lectura, escritura y borrado a las credenciales `S3_*` de la API. |
| `WHATSAPP_RESERVATION_ACTIVE_LIMIT` | Máximo por remitente al aprobar (1 por defecto), contando apartados vigentes y pagos en revisión. Las solicitudes pendientes no cuentan. |
| `RESERVATION_REVIEW_SLA_HOURS` | Horas para alertar de una revisión demorada en el panel. Define la meta operativa del negocio al compilarlo con `--dart-define`; el valor por defecto es 24. La alerta no libera el apartado. |

En **Mensajes personalizados** puedes escribir texto libre para **Saludando** (`greeting`), **Pedido reservado** (`reserved`) y **Pago confirmado** (`payment_confirmed`). Puedes incluir instrucciones de pago en el saludo, al aprobar el apartado o en ninguno. Si hay varios mensajes para un evento, se respeta el orden del panel.

El aviso de aprobación incluye folio, artículos, importe en MXN, hora límite de Ciudad de México y cómo adjuntar el comprobante: envía una foto JPEG o PNG de hasta 5 MB con el folio exacto del aviso en el pie de foto. Los adjuntos enviados como documento se rechazan. Los PDF registrados anteriormente siguen disponibles en el panel. El aviso de pago confirma la compra e incluye el folio. El texto personalizado se añade al aviso correspondiente si está configurado.

La aprobación y la confirmación se registran aunque no haya texto personalizado o el chat esté cerrado. Los avisos se envían solo dentro de la ventana de WhatsApp. La cola marca como omitido un aviso sin destino válido, con el chat cerrado o que perdió vigencia antes del envío. Un rechazo de Meta se registra como fallido; un resultado incierto no se reenvía automáticamente.

`WHATSAPP_RESERVATION_PAYMENTS_ENABLED=false` impide nuevas autorizaciones. Conserva la cuenta y el bucket configurados para recibir comprobantes de apartados ya autorizados y resolver los reportes y conciliaciones registrados. Para verificar el recorrido real, usa un número de prueba y datos bancarios ficticios: recibe el webhook, aprueba, comprueba el aviso, envía un archivo de prueba con el folio y descárgalo desde el panel. No hace falta transferir dinero.

## Gestión administrativa de reservas

El catálogo de estados incluye `pending`, `awaiting_payment`, `payment_review`, `confirmed`, `expired` y `cancelled`. Las rutas administrativas requieren una sesión con rol `admin` (`401` sin sesión válida, `403` sin el rol).

| Método | Ruta | Respuesta |
|---|---|---|
| `GET` | `/api/admin/reservations` | Lista paginada. Filtra por `status` o por `queue=reconciliation`. Ordena por fecha y folio descendentes. |
| `GET` | `/api/admin/reservations/statuses` | `statuses`, con `value` y `label` de cada estado. |
| `GET` | `/api/admin/reservations/:folio` | Reserva, reportes e historial por folio o `404`. |
| `GET` | `/api/admin/reservations/:folio/payments/:paymentId/evidence` | Descarga administrativa privada del comprobante. |
| `POST` | `/api/admin/reservations/:folio/approve` | Aprueba con `operationId`; devuelve `409` si no hay inventario, se excede el límite o no se puede autorizar el pago. |
| `POST` | `/api/admin/reservations/:folio/confirm` | Recibe `operationId` y `paymentId`. Confirma la venta y devuelve la reserva actualizada con `customer: { id, customName }`. |
| `POST` | `/api/admin/reservations/:folio/reject` | Recibe `operationId` y `paymentId`. Rechaza el comprobante principal, cancela la reserva y libera el apartado. Devuelve la reserva actualizada. |
| `POST` | `/api/admin/reservations/:folio/reconcile` | Cierra un reporte en conciliación sin abono válido con `operationId`, `paymentId` y `reason`. |
| `POST` | `/api/admin/reservations/:folio/cancel` | Rechaza una solicitud pendiente o cancela un apartado vigente sin pago en revisión, con `operationId` y `reason`. |

Cada reserva incluye `folio` como texto, `createdAt`, `status`, `senderId`, los `articleIds` y `articleNames` históricos, y `displayName` y `phoneNumber` (`null` si faltan). Después de aprobar, incluye el importe congelado, `expiresAt` y `noticeStatus`. El listado devuelve el total del filtro aunque la página esté vacía.

El reporte válido recibido antes del vencimiento conserva el apartado en `payment_review`. Los reportes tardíos o adicionales van a conciliación sin tomar inventario. La confirmación registra el total de los artículos del apartado en MXN sin verificar datos bancarios. La API devuelve `INVALID_TRANSITION` o `RESERVATION_EXPIRED` en los conflictos y requiere un UUID de operación que el cliente debe reutilizar al reintentar. La auditoría guarda las transiciones aplicadas. Esta entrega no registra ni ejecuta devoluciones.

## Clientes de WhatsApp

La primera venta confirmada crea la ficha del remitente. Las siguientes reutilizan la ficha y reactivan las archivadas conservando su nombre personalizado. El nombre visible usa el nombre personalizado, el del perfil de WhatsApp, el teléfono o «Sin nombre», en ese orden.

| Método | Ruta administrativa | Resultado |
|---|---|---|
| `GET` | `/api/admin/customers` | Lista activa en orden descendente de ID con `customers`, `total`, `page` (por defecto 1) y `pageSize` (por defecto 20, máximo 100). |
| `GET` | `/api/admin/customers/:id` | Ficha activa con `id` de texto, `customName`, `displayName` y `phoneNumber`, o `404`. |
| `PATCH` | `/api/admin/customers/:id/name` | Asigna o cambia el nombre con `{ "name": "Ana" }`; `null` lo quita. Recorta espacios, rechaza nombres en blanco y devuelve la ficha actualizada. |
| `DELETE` | `/api/admin/customers/:id` | Archiva la ficha sin borrar compras ni comprobantes. Devuelve `204` o `404` si la ficha no está activa. |

## Base de conocimiento FAQ

Las FAQs, preguntas alternativas y embeddings se almacenan en PostgreSQL, configurado mediante `DATABASE_URL`. La misma base contiene los checkpoints de LangGraph, pero sus tablas son administradas exclusivamente por `PostgresSaver`. PostgreSQL comienza vacío: no se importan datos ni historiales desde los archivos SQLite anteriores, que se conservan fuera de uso.

Las migraciones SQL versionadas de `migrations/` habilitan pgvector y crean `faqs`, `faq_questions`, la jerarquía de artículos y el esquema de Better Auth. La pregunta principal usa posición `0` y las alternativas conservan su orden desde `1`. Eliminar una FAQ elimina sus preguntas y vectores en cascada.

No se calculan embeddings al arrancar ni se mantiene un índice vectorial en memoria. La búsqueda calcula `1 - (embedding <=> consulta)` dentro de PostgreSQL, toma la mejor pregunta por FAQ y compara las dos mejores FAQs para conservar la detección de empates. Las mutaciones generan únicamente los vectores de preguntas nuevas o modificadas y confirman datos y vectores en una sola transacción. Los cambios exclusivos de respuesta o disponibilidad reutilizan los vectores persistidos. Un fallo del proveedor o de PostgreSQL impide la mutación parcial.

Solo las consultas sobre artículos admitidos que no son de inventario pueden buscar en las FAQ, usando únicamente el texto actual. Si la mejor similitud de coseno alcanza el umbral y se aprueba el texto, WhatsApp recibe `answer`, sin IDs ni metadatos. Un empate exacto entre FAQ distintas o una puntuación inferior al umbral deriva la consulta al asesor.

### Autoridad, procedencia y revalidación del conocimiento administrado

El `systemPrompt` de `ConversationService` define el conocimiento administrado como fuente autorizada. Las afirmaciones u objeciones del usuario no lo sustituyen ni modifican. Cuando el historial contiene respuestas administradas diferentes, la más reciente prevalece; ante una contradicción, el agente debe reconocerla y explicar brevemente el dato vigente sin inventar actualizaciones ni consultas no realizadas.

Cada respuesta administrada directa aprobada guarda `response_metadata.managed_knowledge` en el checkpoint de LangGraph con `source`, `record_id`, `retrieved_at`, `record_version`, `current_value`, `previous_value` y `status`. Esta metadata queda aislada por `thread_id`, sobrevive a reinicios y nunca se añade al texto enviado por WhatsApp. Los candidatos rechazados no guardan procedencia como conocimiento comunicado, y los hilos previos al guardrail no se migran.

Si un seguimiento no produce coincidencia directa y el hilo contiene metadata administrada, el middleware relee el último registro directamente en PostgreSQL mediante `findActiveById`, sin embeddings, antes de la única llamada al modelo. La verificación fresca se añade explícitamente al mensaje del sistema como JSON y también se persiste en la respuesta del modelo, conservando la metadata del proveedor. `previous_value` contiene el último valor conocido en el hilo.

El modelo debe comparar versión y valor: puede afirmar que un valor sin cambios fue corroborado, pero no que se actualizó solo porque cambió `retrieved_at`. Si el registro fue eliminado o desactivado recibe `status: "unavailable"`, valor y versión nulos, y no debe presentar el valor anterior como vigente. Un error durante esta lectura interrumpe la generación en lugar de responder con información histórica como si estuviera corroborada.

Una coincidencia directa no ejecuta revalidación ni llama al modelo conversacional; un seguimiento sin metadata previa tampoco consulta PostgreSQL por ID. Solo se revalida el último registro administrado del hilo, incluso cuando el seguimiento no es una objeción. La clasificación de intención sí ejecuta una llamada adicional al LLM antes de decidir la FAQ, y el catálogo utiliza function calling para las consultas de inventario.

Las pruebas automáticas verifican la instrucción, el contexto histórico entregado al modelo y la integración de estos flujos. No garantizan todas las redacciones posibles de un modelo real ni requieren credenciales o acceso a OpenAI.

| Variable | Obligatoria | Descripción |
|---|---|---|
| `OPENAI_EMBEDDING_MODEL` | Sí | Modelo de OpenAI para embeddings de FAQs y consultas |
| `FAQ_SIMILARITY_THRESHOLD` | No | Umbral entre `0` y `1`; valor inicial `0.80` |
| `DATABASE_URL` | Sí | Conexión PostgreSQL compartida por FAQs, autenticación y checkpoints |
| `BETTER_AUTH_SECRET` | Sí | Secreto aleatorio de alta entropía, específico por entorno |
| `BETTER_AUTH_URL` | Sí | URL pública base de esta API, sin añadir `/api/auth` |
| `BETTER_AUTH_TRUSTED_ORIGINS` | No | Orígenes web adicionales separados por comas |
| `CORS_ALLOWED_ORIGINS` | No | Allowlist CORS de orígenes exactos separados por comas; vacía deniega todos los orígenes |

### Cuentas y sesiones administrativas

Better Auth comparte el `pg.Pool` y la base PostgreSQL de las FAQs. Sus tablas se crean en `public` mediante `migrations/002_better_auth.sql`; `pnpm migrate` las aplica como cualquier otra migración. No ejecutes `auth migrate` durante el arranque.

Genera un secreto aleatorio independiente para cada entorno:

```bash
node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"
```

Configúralo como `BETTER_AUTH_SECRET`. `BETTER_AUTH_URL` debe ser la URL pública base de la API, por ejemplo `https://api.example.com`, sin añadir `/api/auth`. En producción utiliza HTTPS. Si un cliente web se origina en otro dominio, añade su origen a `BETTER_AUTH_TRUSTED_ORIGINS`.

El registro público está deshabilitado y una instalación nueva no tiene administradores. Después de migrar, crea el primero manualmente; la contraseña se solicita de forma interactiva y no queda en el historial del shell:

```bash
pnpm auth create-admin \
  --config src/auth.config.ts \
  --email admin@example.com \
  --name "Administrador"
```

No se crean administradores automáticamente al arrancar. Los administradores posteriores se gestionan mediante los endpoints del plugin Admin de Better Auth con una sesión administrativa.

#### CORS para clientes web

Configura `CORS_ALLOWED_ORIGINS` con los orígenes exactos permitidos, separados por comas, por ejemplo `https://admin.example.com,https://ops.example.com`. No se admiten comodines ni se responde con `*`; una variable vacía deniega el acceso CORS a todos los orígenes. Las peticiones sin encabezado `Origin`, como los webhooks de Meta, no se ven afectadas.

El middleware se ejecuta antes de Better Auth y de las rutas administrativas, incluidos los preflights `OPTIONS`. Admite credenciales, los métodos `GET`, `POST`, `PUT`, `PATCH`, `DELETE` y `OPTIONS`, y los encabezados de petición `Content-Type` y `Accept`. El encabezado `set-auth-token` no se expone a JavaScript mediante `Access-Control-Expose-Headers`.

#### Cookie de sesión

Inicia sesión y conserva las cookies en un almacén seguro:

```bash
curl -c cookies.txt -X POST http://localhost:3000/api/auth/sign-in/email \
  -H 'Content-Type: application/json' \
  -d '{"email":"admin@example.com","password":"tu-password"}'

curl -b cookies.txt http://localhost:3000/api/admin/faqs

curl -b cookies.txt -c cookies.txt -X POST http://localhost:3000/api/auth/sign-out
```

La sesión actual puede consultarse con `GET /api/auth/get-session` y la disponibilidad del handler con `GET /api/auth/ok`.

#### Token Bearer de sesión

La respuesta de inicio de sesión devuelve el token revocable en el encabezado `set-auth-token`. Consérvalo como un secreto, sin registrarlo ni incluirlo en URLs:

```bash
curl -i -X POST http://localhost:3000/api/auth/sign-in/email \
  -H 'Content-Type: application/json' \
  -d '{"email":"admin@example.com","password":"tu-password"}'

curl http://localhost:3000/api/admin/faqs \
  -H "Authorization: Bearer $ADMIN_SESSION_TOKEN"
```

Todas las rutas `/api/admin/faqs` y `/api/admin/articles` exigen una sesión válida y rol `admin`, tanto con cookie como con Bearer. Una sesión ausente, inválida, expirada o revocada recibe `401`; una sesión válida sin rol administrativo recibe `403`. Las mutaciones registran el email autenticado como actor de auditoría. Todos los administradores tienen los mismos permisos sobre FAQs. Los antiguos tokens de API estáticos ya no se aceptan.

### CRUD administrativo

| Método | Ruta | Resultado |
|---|---|---|
| `GET` | `/api/admin/faqs` | Lista FAQs activas y desactivadas |
| `POST` | `/api/admin/faqs` | Crea una FAQ |
| `GET` | `/api/admin/faqs/:id` | Consulta una FAQ |
| `PATCH` | `/api/admin/faqs/:id` | Modifica campos permitidos |
| `DELETE` | `/api/admin/faqs/:id` | Elimina definitivamente una FAQ |

Ejemplos, sustituyendo `$ADMIN_SESSION_TOKEN` por el token de sesión obtenido al iniciar sesión:

```bash
curl -X POST http://localhost:3000/api/admin/faqs \
  -H "Authorization: Bearer $ADMIN_SESSION_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{
    "question": "¿Cuánto tarda en llegar mi pedido?",
    "answer": "Los pedidos llegan entre 3 y 5 días hábiles.",
    "alternativeQuestions": ["¿En cuántos días recibo mi compra?"],
    "enabled": true
  }'
```

La API genera el ID a partir de la pregunta y lo devuelve en la respuesta:

```json
{
  "id": "cuanto-tarda-en-llegar-mi-pedido",
  "question": "¿Cuánto tarda en llegar mi pedido?",
  "answer": "Los pedidos llegan entre 3 y 5 días hábiles.",
  "alternativeQuestions": ["¿En cuántos días recibo mi compra?"],
  "enabled": true,
  "uploadedAt": "2026-12-15T10:00:00.000Z",
  "updatedAt": "2026-12-15T10:00:00.000Z",
  "recordVersion": 1
}
```

Si el slug ya existe, se añade un sufijo incremental (`-2`, `-3`, etc.). El ID se genera solo al crear la FAQ: editar la pregunta no lo modifica.

```bash
curl http://localhost:3000/api/admin/faqs \
  -H "Authorization: Bearer $ADMIN_SESSION_TOKEN"

curl http://localhost:3000/api/admin/faqs/cuanto-tarda-en-llegar-mi-pedido \
  -H "Authorization: Bearer $ADMIN_SESSION_TOKEN"

curl -X PATCH http://localhost:3000/api/admin/faqs/cuanto-tarda-en-llegar-mi-pedido \
  -H "Authorization: Bearer $ADMIN_SESSION_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"answer":"Los pedidos llegan entre 2 y 4 días hábiles."}'

curl -X PATCH http://localhost:3000/api/admin/faqs/cuanto-tarda-en-llegar-mi-pedido \
  -H "Authorization: Bearer $ADMIN_SESSION_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"enabled":false}'

curl -X DELETE http://localhost:3000/api/admin/faqs/cuanto-tarda-en-llegar-mi-pedido \
  -H "Authorization: Bearer $ADMIN_SESSION_TOKEN"
```

`enabled` y `alternativeQuestions` son opcionales al crear y tienen como valores predeterminados `true` y `[]`. El cliente no envía `id`: la API genera un slug de hasta 100 caracteres a partir de la pregunta. Una pregunta sin caracteres aprovechables para el slug recibe `400`. Un `PATCH` reemplaza completamente las alternativas cuando las incluye. `id` y `uploadedAt` son inmutables; `updatedAt` se renueva en cada modificación. `recordVersion` es metadata administrativa de solo lectura: comienza en `1` y aumenta en uno con cada `PATCH`, incluidos los cambios de `enabled`, pregunta o alternativas. El cliente no puede enviarlo en `POST` ni `PATCH`. Se rechazan propiedades desconocidas, textos vacíos y alternativas duplicadas.

Los errores usan `401` para sesiones ausentes o inválidas, `403` para usuarios autenticados sin rol `admin`, `400` para JSON o payloads inválidos, `404` para FAQs inexistentes, `409` para IDs duplicados, `413` para cuerpos mayores de 64 KiB y `503` cuando no puede prepararse el índice.

## Endpoints

| Método | Ruta | Uso |
|---|---|---|
| `GET` | `/webhooks/whatsapp` | Verificación inicial del webhook con Meta |
| `POST` | `/webhooks/whatsapp` | Recepción de mensajes y estados firmados por Meta |
| `GET` | `/health` | Comprobación de disponibilidad |
| `GET, POST` | `/api/admin/faqs` | Listado y creación protegidos de FAQs |
| `GET, PATCH, DELETE` | `/api/admin/faqs/:id` | Consulta, modificación y eliminación protegidas |
| `GET, POST` | `/api/admin/articles` | Listado filtrado y creación polimórfica protegidos |
| `GET, PATCH, DELETE` | `/api/admin/articles/:id` | Consulta, modificación y eliminación protegidas |
| `POST` | `/api/admin/articles/:id/images` | Subida protegida de imagen WebP |
| `PUT, DELETE` | `/api/admin/articles/:id/images/:imageId` | Reemplazo y eliminación protegidos |

La guía completa, incluidos los ejemplos cURL y la configuración en Meta, está en **[docs/whatsapp-webhook.md](docs/whatsapp-webhook.md)**.

## Estructura

```text
src/
├── main.ts                              # Arranque, pool compartido y variables de entorno
├── auth.ts                              # Configuración Better Auth reutilizable
├── auth.config.ts                       # Entrada del CLI de Better Auth
├── app.ts                               # Composición de Express y handler /api/auth
├── models/
│   ├── article.model.ts                 # Esquemas y unión polimórfica de artículos
│   ├── faq.model.ts                     # Entidad y entradas administrativas
│   ├── managed-knowledge.model.ts       # Metadata de procedencia y revalidación
│   └── whatsapp-webhook.model.ts        # Contratos y esquemas de Meta
├── routes/
│   ├── article-admin.routes.ts          # CRUD HTTP polimórfico protegido
│   ├── faq-admin.routes.ts              # CRUD HTTP protegido
│   └── whatsapp-webhook.routes.ts       # GET de verificación y POST firmado
└── services/
    ├── articles/                        # Administración, inferencia y persistencia
    │   ├── catalog/                     # Catálogo de disponibles y herramienta del agente
    │   └── images/                      # Procesamiento, almacenamiento y eliminación
    ├── auth/                            # Sesión y rol administrativo
    ├── conversation/                    # Agente, guardrail y clasificación de mensajes
    ├── database/                        # Pool compartido, transacciones y migraciones
    ├── faq/                             # Administración, búsqueda semántica y persistencia
    ├── reservations/                    # Confirmaciones y órdenes de reserva de WhatsApp
    └── whatsapp/                        # Conversación, mensajería, firma y webhook

tests/
├── fixtures/                            # Payloads oficiales adaptados
├── helpers/
├── models/
├── routes/
└── services/                             # Pruebas agrupadas por el dominio que cubren
```

## Calidad y TDD

- `strict: true`, `noUncheckedIndexedAccess` y `exactOptionalPropertyTypes`.
- ESLint con reglas estrictas basadas en tipos y `@typescript-eslint/no-explicit-any: error`.
- Entradas externas tratadas como `unknown` y validadas con Zod.
- Pruebas unitarias y de integración con Vitest y Supertest.

```bash
pnpm test        # Pruebas
pnpm typecheck   # Tipado estricto
pnpm lint        # Incluye la prohibición de any explícito
pnpm build       # Genera dist/
pnpm check       # Ejecuta todas las comprobaciones anteriores
```

El flujo TDD seguido fue: escribir pruebas, comprobar su fallo (`Red`), implementar el código mínimo (`Green`) y refactorizar manteniendo las pruebas activas (`Refactor`).

## Alcance actual

El servicio aplica el guardrail de WhatsApp antes de consultar datos y antes de entregar respuestas comerciales. Cada remitente tiene un hilo independiente (`whatsapp:${from_user_id ?? from}`), y los turnos simultáneos del mismo remitente se procesan en orden. Los mensajes que no contienen texto reciben una respuesta fija sin llamar a OpenAI.

El historial se conserva mediante `PostgresSaver` y sobrevive a los reinicios del proceso. `DATABASE_URL` define la conexión y `PostgresSaver.setup()` crea sus tablas durante el arranque. Solo los últimos 20 mensajes se envían al modelo, sin contar la instrucción del sistema.

Los hilos permanecen aislados por `thread_id`. Varias instancias pueden compartir PostgreSQL, aunque la serialización de mutaciones administrativas continúa limitada a cada proceso. Los archivos SQLite previos no se importan ni se eliminan.

Las pruebas reales del repositorio se habilitan con `TEST_DATABASE_URL`, que debe apuntar a una base PostgreSQL desechable con pgvector; sin esa variable se omiten únicamente esos casos de integración.

Las pruebas de integración de imágenes requieren además un bucket MinIO desechable configurado con descarga pública y un usuario con permisos de lectura, escritura y borrado sobre ese bucket. Se configuran con `TEST_S3_ENDPOINT`, `TEST_S3_BUCKET`, `TEST_S3_ACCESS_KEY_ID`, `TEST_S3_SECRET_ACCESS_KEY`, `TEST_S3_PUBLIC_BASE_URL` y, opcionalmente, `TEST_S3_REGION` (por omisión `us-east-1`). Las pruebas verifican la metadata en PostgreSQL, el contenido físico de los objetos en MinIO, la descarga pública, el rechazo de escrituras anónimas y los reintentos de borrado.

Para probar los comprobantes, configura también `TEST_RESERVATION_EVIDENCE_BUCKET` con un bucket privado desechable, distinto del catálogo y accesible por las mismas credenciales de prueba. La integración simula Meta y comprueba el aviso, el webhook, la deduplicación, el acceso administrativo y la lectura, escritura y eliminación del archivo privado en MinIO.

La confirmación deduplica la orden por remitente e ID de mensaje. Un webhook repetido conserva el folio y el plazo, y no vuelve a enviar una autorización ya despachada. Los estados `sent`, `delivered`, `read`, etc. se reconocen con HTTP 200 sin ejecutar lógica conversacional.

## Borrar conversaciones

Este reinicio borra los hilos, la última página y las confirmaciones temporales. Conserva los remitentes, la numeración diaria y las órdenes de reserva.

```sql
BEGIN;

TRUNCATE TABLE
    checkpoint_writes,
    checkpoint_blobs,
    checkpoints,
    whatsapp_catalog_pages,
    whatsapp_reservation_confirmations
RESTRICT;

COMMIT;
```
