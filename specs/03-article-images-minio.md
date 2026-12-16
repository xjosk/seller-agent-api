# SPEC 03 — Imágenes de artículos con MinIO S3 local

> **Estado:** Borrador
> **Depende de:** Persistencia polimórfica y CRUD administrativo de artículos
> **Fecha:** 2026-12-16
> **Objetivo:** Permitir que cada artículo tenga imágenes administradas mediante la API, almacenadas como objetos en un servicio MinIO local con Docker y representadas en PostgreSQL mediante URLs públicas y claves S3.

## Decisión principal

Se utilizará **MinIO autoalojado en Docker como almacenamiento compatible con S3**.

La API no escribirá ni eliminará imágenes directamente en el filesystem. Todas las operaciones de objetos se realizarán mediante la API S3 de MinIO.

No se necesita una cuenta de AWS, un bucket de Amazon S3, credenciales de Amazon ni ningún servicio de AWS en la nube. El paquete `@aws-sdk/client-s3` se utilizará únicamente como biblioteca cliente del protocolo S3, configurada con el endpoint local de MinIO.

El entorno de ejecución previsto es un único VPS con almacenamiento persistente. Los objetos permanecerán en ese VPS y no tendrán costos de almacenamiento en la nube.

## Alcance

**Incluye:**

- Sobrescribir `migrations/003_article_inheritance.sql`, porque todavía no se ha ejecutado.
- Añadir imágenes a los tres subtipos mediante una columna heredada de `articles`.
- Guardar metadatos JSONB con ID, clave S3, URL pública y dimensiones.
- Crear una cola persistente para reintentar borrados de objetos.
- Añadir MinIO y su volumen persistente a Docker Compose.
- Crear y configurar automáticamente un bucket de artículos.
- Recibir archivos multipart con Multer.
- Validar, orientar, redimensionar y convertir imágenes a WebP con Sharp.
- Subir y eliminar objetos con `@aws-sdk/client-s3`.
- Añadir endpoints administrativos para subir, reemplazar y eliminar imágenes.
- Eliminar los objetos anteriores al reemplazar imágenes o borrar artículos.
- Exponer URL públicas de solo lectura mediante MinIO y un reverse proxy.
- Incorporar las imágenes públicas en las respuestas de artículos y en el catálogo del agente.
- Añadir pruebas unitarias y de integración y actualizar la documentación.

**Fuera de alcance:**

- Amazon S3, AWS IAM o cualquier otro servicio de AWS.
- Cloudflare R2, Backblaze B2 u otros proveedores en esta implementación.
- MinIO distribuido, múltiples réplicas de la API o almacenamiento compartido entre varios servidores.
- Imágenes alojadas en URLs externas arbitrarias.
- Reordenar imágenes o seleccionar manualmente una portada distinta de la primera.
- Generar thumbnails, AVIF, tamaños responsivos o variantes por dispositivo.
- Un frontend administrativo.
- Servir los objetos mediante `express.static`.
- Cambiar el sistema de autenticación existente.

## Arquitectura

```text
Cliente administrativo
        │ multipart/form-data
        ▼
Express + Multer + Sharp
        │ @aws-sdk/client-s3
        │ endpoint interno http://minio:9000
        ▼
MinIO en Docker ─────────► Volumen persistente minio_data
        │
        │ lectura pública mediante HTTPS
        ▼
Reverse proxy / dominio público de archivos
```

La API utilizará dos URLs con propósitos diferentes:

- `S3_ENDPOINT`: endpoint interno para operaciones `PutObject` y `DeleteObject`.
- `S3_PUBLIC_BASE_URL`: origen público utilizado para construir las URLs almacenadas y entregadas a los clientes.

El bucket inicial será `seller-agent-articles` y las claves seguirán este formato:

```text
articles/{articleId}/{imageUuid}.webp
```

Los nombres serán generados por el servidor. Nunca se utilizará el nombre original proporcionado por el cliente como clave de persistencia.

## Investigación y alternativas

| Alternativa | Evaluación | Decisión |
|---|---|---|
| Filesystem local directo | Simple y sin costo, pero acopla la API al disco y no ofrece una interfaz S3 portable | Descartada por la decisión explícita de usar S3 local |
| **MinIO local con Docker** | Mantiene los datos en el VPS, ofrece API S3 y permite reutilizar el SDK con otros proveedores | **Seleccionada** |
| Cloudflare R2 | Incluye capa gratuita y salida a Internet sin costo; adecuada para réplicas o infraestructura efímera | Alternativa futura, no necesaria actualmente |
| Backblaze B2 | Capa gratuita y almacenamiento económico; más orientado a respaldo y menor frecuencia de descarga | No seleccionada |

El adaptador S3 mantendrá la configuración necesaria para cambiar de proveedor posteriormente sin reescribir los casos de uso.

## Modelo de datos

### Columna heredada `articles.images`

Se añadirá a `articles` una columna equivalente a:

```sql
images JSONB NOT NULL DEFAULT '[]'::jsonb
```

La migración incluirá restricciones para:

- Exigir que el valor sea un array JSON.
- Admitir como máximo 10 elementos.
- Heredar el default y los checks en `cell_phone_articles`, `computer_articles` y `smart_glasses_articles`.

Cada objeto persistido tendrá esta estructura:

```json
{
  "id": "7f58d44d-93f8-45ed-a2a4-e08a8dbd2e52",
  "key": "articles/42/7f58d44d-93f8-45ed-a2a4-e08a8dbd2e52.webp",
  "url": "https://files.ejemplo.com/seller-agent-articles/articles/42/7f58d44d-93f8-45ed-a2a4-e08a8dbd2e52.webp",
  "width": 1600,
  "height": 1200
}
```

Reglas:

- `id` será un UUID generado por la API.
- `key` será una clave relativa S3, nunca una ruta absoluta del servidor.
- `url` será una URL HTTP o HTTPS generada por el adaptador de almacenamiento.
- `width` y `height` serán enteros positivos obtenidos de la imagen procesada.
- El orden del array será el orden de presentación.
- La primera imagen será la portada.
- Los IDs y las claves serán únicos dentro del artículo.
- Un artículo nuevo tendrá `images: []`.

Zod validará estrictamente la estructura interna al leer y escribir. PostgreSQL validará la estructura general del array; no se implementará validación de URLs mediante expresiones regulares SQL.

### Por qué no una tabla `article_images`

Una llave foránea como la siguiente no proporcionaría la integridad esperada:

```sql
article_images.article_id REFERENCES articles(id)
```

PostgreSQL limita las llaves foráneas a una tabla concreta y no a toda su jerarquía de herencia. Las filas físicas almacenadas en las tablas hijas no quedarían cubiertas correctamente por esa referencia ni por un `ON DELETE CASCADE`.

La columna JSONB heredada evita ese problema, conserva los metadatos junto con el artículo y desaparece automáticamente al borrar su fila.

### Cola de borrado de objetos

La migración también creará una tabla equivalente a:

```text
article_image_deletions
────────────────────────
storage_key      TEXT PRIMARY KEY
attempts         INTEGER NOT NULL DEFAULT 0
last_error       TEXT
created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
```

Su propósito es conservar las claves que deben eliminarse de MinIO cuando el borrado no pueda completarse inmediatamente.

No contendrá URLs públicas ni rutas de filesystem. Los reintentos serán idempotentes: una clave inexistente se considerará eliminada.

### Condición para sobrescribir la migración

Esta especificación permite modificar `003_article_inheritance.sql` únicamente porque aún no existe en `schema_migrations` ni se ha ejecutado en ningún entorno.

Si la migración ya hubiera sido aplicada, estos cambios deberían trasladarse a una nueva migración `004_...sql` y el archivo `003` no debería modificarse.

## Contratos TypeScript y Zod

Se crearán contratos separados para el objeto persistido y la representación pública:

```ts
interface StoredArticleImage {
  readonly id: string;
  readonly key: string;
  readonly url: string;
  readonly width: number;
  readonly height: number;
}

interface PublicArticleImage {
  readonly id: string;
  readonly url: string;
  readonly width: number;
  readonly height: number;
}
```

La entidad interna utilizará `StoredArticleImage` para poder eliminar objetos sin reconstruir claves desde las URLs.

Las respuestas HTTP y el catálogo del agente expondrán `PublicArticleImage`, omitiendo `key` y cualquier metadata operativa de la cola.

Los esquemas de creación y actualización general de artículos omitirán `images`. Un cliente no podrá asignar claves o URLs arbitrarias mediante `POST /api/admin/articles` o `PATCH /api/admin/articles/:id`.

Las imágenes solo cambiarán mediante sus endpoints específicos.

## MinIO y Docker Compose

Se añadirán los siguientes componentes:

1. Servicio `minio` basado en la imagen oficial de MinIO.
2. Volumen persistente `minio_data` montado en `/data`.
3. Healthcheck del endpoint S3.
4. Dependencia de la API respecto a la disponibilidad de MinIO.
5. Servicio de inicialización de ejecución única que cree el bucket si no existe y configure su política de acceso.
6. Credenciales dedicadas para la API, limitadas al bucket necesario.

El bucket permitirá descargas anónimas porque las imágenes del catálogo son públicas. No se permitirá escritura anónima.

Las credenciales root de MinIO solo se utilizarán para administración e inicialización. La aplicación utilizará credenciales separadas.

En desarrollo se podrán publicar:

- Puerto `9000`: API S3.
- Puerto `9001`: consola MinIO.

En producción:

- La API se comunicará con MinIO mediante la red interna de Docker.
- El acceso público a imágenes utilizará HTTPS mediante reverse proxy.
- La consola MinIO no quedará expuesta públicamente.
- El volumen deberá incluirse en los respaldos junto con PostgreSQL.

## Configuración

Se añadirán variables equivalentes a:

```dotenv
MINIO_ROOT_USER=replace-with-a-secure-root-user
MINIO_ROOT_PASSWORD=replace-with-a-secure-root-password

S3_ENDPOINT=http://minio:9000
S3_REGION=us-east-1
S3_BUCKET=seller-agent-articles
S3_ACCESS_KEY_ID=replace-with-application-access-key
S3_SECRET_ACCESS_KEY=replace-with-application-secret-key
S3_PUBLIC_BASE_URL=http://localhost:9000/seller-agent-articles
```

Para ejecución fuera de Docker, `S3_ENDPOINT` podrá ser `http://localhost:9000`.

En producción, la URL pública incluirá el dominio HTTPS y el bucket:

```dotenv
S3_PUBLIC_BASE_URL=https://files.ejemplo.com/seller-agent-articles
```

El cliente S3 se configurará con `forcePathStyle: true` para utilizar correctamente el endpoint compatible de MinIO.

No se utilizará el encabezado `Host` de cada petición para construir URLs públicas.

## Endpoints administrativos

Todas las mutaciones conservarán la autenticación Better Auth y el rol `admin` existentes.

| Método | Ruta | Resultado |
|---|---|---|
| `POST` | `/api/admin/articles/:id/images` | Procesa y sube una imagen; devuelve `201` |
| `PUT` | `/api/admin/articles/:id/images/:imageId` | Reemplaza una imagen existente |
| `DELETE` | `/api/admin/articles/:id/images/:imageId` | Elimina una imagen existente |

El archivo multipart se enviará en el campo `image`.

Las respuestas exitosas devolverán el artículo actualizado con su colección pública de imágenes. El borrado del artículo conservará su respuesta `204` actual.

Se añadirá `PUT` a los métodos CORS permitidos.

Las operaciones registrarán auditoría administrativa. Añadir, reemplazar o quitar una imagen se registrará como actualización del artículo; eliminar el artículo conservará la acción `delete`.

### Errores

| HTTP | Condición |
|---:|---|
| `400` | Archivo ausente, ID inválido o multipart inválido |
| `401` | Sesión ausente o inválida |
| `403` | Usuario sin rol administrativo |
| `404` | Artículo o imagen inexistente |
| `409` | ID ambiguo entre tablas hijas o límite de imágenes alcanzado |
| `413` | Archivo mayor que el límite permitido |
| `415` | Formato no admitido o contenido que no es una imagen válida |
| `503` | MinIO temporalmente no disponible |

Los errores conservarán el formato `{ "error": "..." }` y no expondrán credenciales, endpoints internos, claves secretas ni detalles del SDK.

## Procesamiento de imágenes

Se utilizarán Multer y Sharp porque el proyecto no tiene actualmente un parser multipart ni un procesador de imágenes.

Configuración inicial:

- Un archivo por petición.
- Máximo 5 MiB por archivo.
- Máximo 10 imágenes por artículo.
- Entradas permitidas: JPEG, PNG y WebP.
- Salida única: WebP.
- Dimensión máxima: 1600 × 1600 píxeles.
- No ampliar imágenes cuyas dimensiones sean menores.
- Aplicar orientación EXIF antes de generar la salida.
- Eliminar EXIF y demás metadata en la salida.
- Rechazar imágenes truncadas, inválidas o excesivas en número de píxeles.

Multer utilizará memoria con límites estrictos de tamaño y cantidad. Sharp decodificará el contenido real; no se confiará solamente en la extensión ni en el `Content-Type` declarado.

El middleware de autenticación se ejecutará antes del parser multipart.

## Ciclo de vida y consistencia

PostgreSQL y MinIO no comparten una transacción. Las operaciones seguirán un orden que evite URLs públicas rotas ante un fallo de base de datos.

### Subida

1. Autenticar y autorizar.
2. Resolver el artículo y rechazar IDs inexistentes o ambiguos antes de crear objetos.
3. Comprobar el límite de imágenes.
4. Procesar el archivo y generar ID, clave y URL.
5. Subir el objeto nuevo a MinIO.
6. Añadir sus metadatos al array dentro de una transacción PostgreSQL.
7. Si PostgreSQL falla, eliminar el objeto nuevo como compensación.
8. Si la compensación falla, registrar la clave para reintento.

### Reemplazo

1. Procesar y subir el objeto nuevo con una clave diferente.
2. Bloquear la fila del artículo dentro de la transacción.
3. Sustituir únicamente el elemento con el `imageId` indicado.
4. Registrar la clave anterior en `article_image_deletions` dentro de la misma transacción.
5. Confirmar PostgreSQL.
6. Ejecutar `DeleteObject` para la clave anterior.
7. Eliminar la entrada de la cola cuando el objeto haya sido borrado.
8. Si PostgreSQL falla, eliminar el objeto nuevo y conservar el anterior.

### Eliminación de una imagen

1. Bloquear la fila y localizar el `imageId`.
2. Quitar el elemento del array y encolar su clave en la misma transacción.
3. Confirmar PostgreSQL.
4. Eliminar el objeto de MinIO y cerrar la entrada pendiente.

### Eliminación del artículo

1. Resolver una única fila entre las tablas hijas.
2. Eliminar esa fila y encolar todas sus claves en una sola transacción.
3. Confirmar PostgreSQL.
4. Eliminar los objetos de MinIO.
5. No borrar ningún objeto si el ID es ambiguo o la transacción falla.

### Reintentos

Los borrados pendientes se intentarán inmediatamente después del commit y posteriormente mediante un trabajador con reintentos al arrancar y durante la ejecución.

Un reinicio del proceso no debe perder las claves pendientes. Los errores persistentes se registrarán sin secretos y conservarán su entrada en la cola.

## Archivos previstos

- Sobrescribir `migrations/003_article_inheritance.sql`.
- Actualizar `package.json` y `pnpm-lock.yaml` con Multer, Sharp, AWS SDK S3 y tipos necesarios.
- Actualizar `src/models/article.model.ts`.
- Crear un modelo específico para imágenes de artículos.
- Actualizar `src/services/article-repository.ts`.
- Actualizar `src/services/postgres-article-repository.ts`.
- Actualizar `src/services/article-administration.service.ts`.
- Crear el puerto de almacenamiento y su adaptador MinIO/S3.
- Crear el mecanismo de borrados pendientes y reintentos.
- Actualizar o dividir `src/routes/article-admin.routes.ts` para los endpoints multipart.
- Actualizar `src/app.ts` y `src/main.ts` para configuración e inyección de dependencias.
- Actualizar `docker-compose.dev.yaml`.
- Actualizar `.env.example` y `README.md`.
- Actualizar las pruebas existentes y añadir pruebas específicas de almacenamiento, rutas y ciclo de vida.

No se añadirán directorios de uploads al repositorio ni reglas para servir archivos locales desde Express.

## Plan de implementación

1. Añadir pruebas de migración para `images`, defaults, herencia, límites y cola de borrado; sobrescribir la migración `003`.
2. Crear los contratos Zod internos y públicos, con pruebas para estructura, límites, duplicados y omisión de `key` en respuestas.
3. Adaptar mappers y consultas del repositorio para conservar imágenes en creación, lectura, listado y actualización general.
4. Añadir operaciones transaccionales específicas para insertar, reemplazar y eliminar metadatos con bloqueo de fila y cola de borrado.
5. Configurar MinIO, volumen, inicialización del bucket y credenciales en Docker Compose.
6. Implementar el adaptador S3 con subida, URL pública y borrado idempotente; añadir pruebas con un cliente S3 simulado.
7. Implementar Multer y el procesador Sharp con límites, validación real y conversión a WebP.
8. Implementar la subida con compensación ante errores de PostgreSQL o MinIO.
9. Implementar reemplazo y eliminación de imágenes con borrado posterior al commit y reintentos.
10. Adaptar el borrado de artículos para encolar todas sus imágenes sin alterar la protección contra IDs ambiguos.
11. Montar los endpoints, autorización, CORS, errores, auditoría y serialización pública.
12. Incorporar únicamente imágenes públicas al catálogo serializado para el agente.
13. Documentar configuración, respaldos, reverse proxy, URLs, ejemplos cURL y operación de MinIO.
14. Ejecutar pruebas unitarias e integración real con PostgreSQL y un bucket MinIO desechable.

Cada paso seguirá TDD y mantendrá el proyecto compilable.

## Criterios de aceptación

- [ ] No se requiere ninguna cuenta, credencial ni servicio de AWS.
- [ ] La API se comunica con MinIO mediante `S3_ENDPOINT` y no con Amazon S3.
- [ ] MinIO conserva los objetos después de recrear su contenedor.
- [ ] El bucket se crea automáticamente y permite descarga pública, pero no escritura anónima.
- [ ] La aplicación utiliza credenciales diferentes de las credenciales root.
- [ ] La migración `003` añade `images` al padre y las tres hijas heredan la columna y sus restricciones.
- [ ] Un artículo nuevo devuelve `images: []`.
- [ ] No se pueden asignar imágenes arbitrarias mediante los endpoints generales de creación o actualización.
- [ ] Se puede subir un JPEG, PNG o WebP válido y se almacena como WebP en MinIO.
- [ ] La URL devuelta apunta a `S3_PUBLIC_BASE_URL` y permite descargar el objeto.
- [ ] La metadata EXIF se elimina y las dimensiones devueltas corresponden al archivo procesado.
- [ ] Se rechazan archivos ausentes, inválidos, no admitidos, truncados o mayores de 5 MiB.
- [ ] No se permiten más de 10 imágenes por artículo.
- [ ] Los nombres y claves son generados por el servidor y no dependen del nombre original.
- [ ] Reemplazar una imagen conserva las demás y elimina solamente el objeto anterior.
- [ ] Eliminar una imagen elimina su metadata y su objeto.
- [ ] Eliminar un artículo elimina todos sus objetos.
- [ ] Un ID ambiguo no modifica PostgreSQL ni elimina objetos.
- [ ] Un fallo de PostgreSQL después de una subida provoca la compensación del objeto nuevo.
- [ ] Un fallo de MinIO durante un borrado deja una entrada persistente para reintento.
- [ ] Un reinicio no pierde los borrados pendientes.
- [ ] Borrar una clave inexistente no produce un fallo irreversible.
- [ ] Las respuestas HTTP y el catálogo del agente no exponen `key`, rutas internas ni credenciales.
- [ ] Las rutas multipart autentican antes de procesar el archivo.
- [ ] `pnpm check` finaliza correctamente.
- [ ] Las pruebas de PostgreSQL se ejecutan con `TEST_DATABASE_URL` configurada y no quedan omitidas durante la validación final.
- [ ] Las pruebas de integración S3 utilizan un bucket MinIO desechable y verifican tanto la metadata como la existencia física de los objetos.

## Riesgos identificados

| Riesgo | Mitigación |
|---|---|
| PostgreSQL confirma un cambio y MinIO falla durante el borrado | Cola persistente, reintentos e idempotencia |
| MinIO sube un objeto y PostgreSQL falla | Compensación inmediata del objeto nuevo y registro para reintento si también falla la compensación |
| Mutaciones concurrentes sobrescriben el array JSONB | Bloqueo de la fila durante cada mutación de imágenes |
| El bucket público permite modificaciones anónimas por una política incorrecta | Política exclusiva de descarga y credenciales separadas para escritura |
| Las imágenes desaparecen al recrear el contenedor | Volumen persistente y prueba de recreación |
| Una restauración de PostgreSQL no coincide con el contenido de MinIO | Respaldos coordinados de base de datos y volumen; documentar que deben restaurarse de forma consistente |
| Un archivo malicioso o un archivo de gran tamaño agota recursos | Límites de Multer, decodificación Sharp, límite de píxeles, formatos restringidos y salida WebP |
| La URL interna de Docker aparece en los clientes | Separación estricta entre `S3_ENDPOINT` y `S3_PUBLIC_BASE_URL` |
| MinIO local deja de ser adecuado al escalar la API | Adaptador S3 portable y evaluación posterior de R2 u otro proveedor |

## Referencias

- [MinIO — ejecución con Docker y volumen persistente](https://github.com/minio/docs/blob/main/source/includes/container/quickstart.rst)
- [MinIO — política anónima de descarga](https://docs.min.io/community/minio-object-store/reference/minio-mc/mc-anonymous-set.html)
- [AWS SDK for JavaScript v3](https://github.com/aws/aws-sdk-js-v3)
- [PostgreSQL — limitaciones de la herencia](https://www.postgresql.org/docs/current/ddl-inherit.html#DDL-INHERIT-CAVEATS)
- [OWASP — File Upload Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/File_Upload_Cheat_Sheet.html)
- [Cloudflare R2 — precios y capa gratuita](https://developers.cloudflare.com/r2/pricing/)
- [Backblaze B2 — precios](https://www.backblaze.com/cloud-storage/pricing)
