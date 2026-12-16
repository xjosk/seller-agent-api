# SPEC 02 — CRUD administrativo de artículos

> **Estado:** Implementado
> **Depende de:** SPEC 01
> **Fecha:** 2026-12-15
> **Objetivo:** Exponer un CRUD HTTP administrativo y polimórfico para consultar y modificar los artículos persistidos mediante la jerarquía definida en SPEC 01.

## Alcance

**Incluye:**

- Servicio `ArticleAdministrationService`.
- Esquemas Zod para actualizaciones, IDs y parámetros de listado.
- Router `createArticleAdminRouter`.
- Recurso polimórfico `/api/admin/articles`.
- Autenticación de sesión y autorización con rol `admin` mediante `AdminAuthService`.
- Creación, consulta individual, listado, actualización parcial y eliminación.
- Filtros y paginación ya soportados por `ArticleRepository`.
- Auditoría estructurada de mutaciones exitosas.
- Composición en `src/app.ts` e inicialización en `src/main.ts`.
- Pruebas unitarias, de rutas e integración.
- Ejemplos HTTP y documentación en `README.md`.

**Fuera de alcance:**

- Cambios al esquema SQL o al repositorio definidos en SPEC 01.
- Cambio del tipo de un artículo.
- Rutas independientes por subtipo.
- Operaciones masivas.
- Importación o exportación de catálogos.
- Imágenes, archivos adjuntos o inventario por sucursal.
- Historial de cambios o borrado lógico.
- Reglas de transición entre `available`, `reserved` y `sold`.
- Frontend o integración con WhatsApp.
- Nuevos roles o permisos administrativos.

## Contratos de aplicación

### Actualizaciones

Se ampliará `src/models/article.model.ts` con:

- `articleIdSchema`.
- `baseUpdateArticleSchema`.
- `updateCellPhoneArticleSchema`.
- `updateComputerArticleSchema`.
- `updateSmartGlassesArticleSchema`.
- `updateArticleSchema`.
- `articleListQuerySchema`.

Los esquemas de actualización reutilizarán los esquemas base y específicos de SPEC 01.

Reglas:

- `type` será obligatorio en `PATCH` como discriminador.
- `type` deberá coincidir con el tipo persistido.
- Los demás campos mutables serán opcionales.
- Se exigirá al menos un campo mutable además de `type`.
- `id`, `createdAt` y `updatedAt` no serán aceptados.
- Los campos nullable podrán recibir `null`.
- Las propiedades desconocidas serán rechazadas.
- Un campo específico de otro subtipo será rechazado.
- No se permitirá cambiar el tipo mediante el valor del discriminador.

### IDs

`articleIdSchema` aceptará strings formados por enteros positivos dentro del rango de `BIGINT`.

No aceptará números JSON, valores negativos, cero, decimales, espacios ni notación exponencial.

### Parámetros de listado

`articleListQuerySchema` validará un objeto estricto con:

| Parámetro | Regla |
|---|---|
| `page` | Entero mayor o igual que `1`; default `1` |
| `pageSize` | Entero entre `1` y `100`; default `20` |
| `type` | `cell_phone`, `computer` o `smart_glasses` |
| `status` | `available`, `reserved` o `sold` |
| `brand` | Texto no vacío después de recortar espacios |
| `model` | Texto no vacío después de recortar espacios |

Los parámetros repetidos, desconocidos o con formatos inválidos serán rechazados.

## Servicio administrativo

Se creará `src/services/article-administration.service.ts`.

Contrato:

```ts
class ArticleAdministrationService {
  list(query: ArticleListQuery): Promise<ArticlePage>;
  findById(id: string): Promise<Article>;
  create(actor: string, input: CreateArticleInput): Promise<Article>;
  update(actor: string, id: string, input: UpdateArticleInput): Promise<Article>;
  delete(actor: string, id: string): Promise<void>;
}
```

Errores de dominio:

- `ArticleNotFoundError` cuando el ID no exista.
- `ArticleTypeChangeError` cuando el discriminador no coincida con el tipo persistido.
- `ArticleIdConflictError` se propagará desde el repositorio cuando un ID sea ambiguo.

Reglas:

- `list` delegará la consulta validada al repositorio.
- `findById` lanzará `ArticleNotFoundError` si no encuentra la entidad.
- `create` delegará la generación de ID y timestamps a PostgreSQL.
- `update` cargará primero la entidad actual.
- `update` combinará el patch con la entidad completa antes de llamar al repositorio.
- `update` conservará `id`, `type` y `createdAt`.
- `updatedAt` será renovado por el trigger de PostgreSQL.
- Si el artículo desaparece durante una actualización, el servicio responderá como no encontrado.
- `delete` comprobará la existencia antes de eliminar.
- Una eliminación concurrente que ya no encuentre la fila se tratará como no encontrada.
- No se añadirá una cola de mutaciones por proceso.
- Las actualizaciones concurrentes seguirán una política de última escritura ganadora.

### Auditoría

Cada mutación exitosa emitirá un evento con:

```ts
interface ArticleAuditEvent {
  actor: string;
  action: 'create' | 'update' | 'delete';
  articleId: string;
  articleType: ArticleType;
  timestamp: string;
  result: 'success';
}
```

El evento se registrará como JSON con `event: 'article.administration.mutation'`.

Las lecturas y mutaciones fallidas no generarán eventos de éxito.

## API HTTP

Todas las rutas utilizarán el mismo esquema de autenticación y rol `admin` que las FAQs.

El router aplicará `express.json({ limit: '64kb', strict: true })` después de la autorización.

| Método | Ruta | Resultado |
|---|---|---|
| `GET` | `/api/admin/articles` | Lista paginada y filtrada |
| `POST` | `/api/admin/articles` | Crea un artículo del tipo indicado |
| `GET` | `/api/admin/articles/:id` | Consulta una entidad completa |
| `PATCH` | `/api/admin/articles/:id` | Actualiza parcialmente sin cambiar el tipo |
| `DELETE` | `/api/admin/articles/:id` | Elimina definitivamente |

### Respuestas exitosas

`GET /api/admin/articles` devolverá `200`:

```json
{
  "articles": [],
  "total": 0,
  "page": 1,
  "pageSize": 20
}
```

`GET /api/admin/articles/:id` devolverá `200` con el artículo completo.

`POST /api/admin/articles` validará `createArticleSchema` y devolverá `201` con el artículo persistido.

`PATCH /api/admin/articles/:id` validará `updateArticleSchema` y devolverá `200` con el artículo actualizado.

`DELETE /api/admin/articles/:id` devolverá `204` sin cuerpo.

Todas las respuestas de artículos usarán `id` y `priceMxn` como strings.

### Ejemplos de creación

Celular:

```json
{
  "type": "cell_phone",
  "brand": "Apple",
  "productLine": "iPhone",
  "generation": "17",
  "model": "iPhone 17 Pro",
  "variant": "PRO",
  "description": "Equipo liberado",
  "priceMxn": "25999.00",
  "status": "available",
  "storageGb": 256,
  "ramGb": 12,
  "carrier": "unlocked",
  "isFactoryUnlocked": true,
  "simType": "both",
  "batteryPercentage": 98,
  "screenSizeInches": 6.3
}
```

Computadora:

```json
{
  "type": "computer",
  "brand": "Apple",
  "productLine": "MacBook",
  "generation": "M4",
  "model": "MacBook Air 13 M4",
  "variant": "Air",
  "priceMxn": "28999.00",
  "ramGb": 16,
  "storageGb": 512,
  "storageType": "ssd",
  "processor": "Apple M4",
  "gpu": "Apple 10-core GPU",
  "screenSizeInches": 13.6,
  "operatingSystem": "macOS",
  "modelYear": 2025,
  "batteryCycles": 24,
  "batteryPercentage": 100
}
```

Lentes inteligentes:

```json
{
  "type": "smart_glasses",
  "brand": "Ray-Ban",
  "productLine": "Ray-Ban Meta",
  "generation": "2nd gen",
  "model": "Ray-Ban Meta Wayfarer",
  "priceMxn": "8999.00",
  "connectivity": "both",
  "hasIntegratedCamera": true,
  "cameraResolution": "12MP",
  "batteryMah": 300,
  "batteryLifeHours": 4,
  "storageGb": 32,
  "hasAudio": true
}
```

### Ejemplo de actualización

```json
{
  "type": "cell_phone",
  "status": "reserved",
  "priceMxn": "24999.00",
  "description": null
}
```

### Errores

Las respuestas de error usarán `{ "error": "..." }` y no expondrán detalles SQL.

| Condición | HTTP | Mensaje |
|---|---:|---|
| Sesión ausente o inválida | 401 | `Unauthorized` |
| Sesión válida sin rol `admin` | 403 | `Forbidden` |
| JSON o cuerpo inválido | 400 | `Invalid article payload` |
| Parámetros de listado inválidos | 400 | `Invalid article query` |
| ID con formato inválido | 400 | `Invalid article ID` |
| Artículo inexistente | 404 | `Article not found` |
| Intento de cambiar el tipo | 409 | `Article type cannot be changed` |
| ID ambiguo entre tablas hijas | 409 | `Article ID conflict` |
| Cuerpo mayor de 64 KiB | 413 | `Request body too large` |
| Error no previsto | 500 | `Internal server error` |

## Integración con la aplicación

`CreateAppOptions` incluirá una configuración opcional:

```ts
articleAdmin?: {
  administration: ArticleAdministrationService;
  authentication: AdminAuthService;
};
```

Cuando exista, `createApp` montará el router en `/api/admin/articles`.

`src/main.ts` reutilizará el `pg.Pool` y `AdminAuthService` actuales para construir:

- `PostgresArticleRepository`.
- `ArticleAdministrationService`.
- La configuración `articleAdmin` de la aplicación.

No se creará otro pool ni otra configuración de autenticación.

## Archivos previstos

- Modificar `src/models/article.model.ts`.
- Crear `src/services/article-administration.service.ts`.
- Crear `src/routes/article-admin.routes.ts`.
- Modificar `src/app.ts`.
- Modificar `src/main.ts`.
- Ampliar `tests/models/article.model.test.ts`.
- Crear `tests/services/article-administration.service.test.ts`.
- Crear `tests/routes/article-admin.routes.test.ts`.
- Crear `tests/routes/article-admin.integration.test.ts`.
- Ampliar `tests/app.test.ts` cuando sea necesario para la composición.
- Actualizar `README.md`.

## Plan de implementación

1. Añadir pruebas e implementar `articleIdSchema` y los esquemas de actualización por subtipo.
2. Añadir pruebas e implementar `updateArticleSchema`, incluida la exigencia de un campo mutable.
3. Añadir pruebas e implementar `articleListQuerySchema` y sus defaults.
4. Implementar consultas individuales y listado en `ArticleAdministrationService` con repositorio doble.
5. Implementar creación y auditoría con pruebas del servicio.
6. Implementar actualización parcial, inmutabilidad del tipo y auditoría con pruebas.
7. Implementar eliminación y auditoría con pruebas del servicio.
8. Crear el router con autorización, parsing JSON, listado y consulta individual.
9. Añadir creación polimórfica y respuesta `201`.
10. Añadir actualización y eliminación con sus respuestas y errores de dominio.
11. Completar validación de IDs, queries, límites de cuerpo y mapeo uniforme de errores.
12. Montar el módulo opcional en `createApp` y verificar que la aplicación actual siga funcionando sin él.
13. Conectar repositorio, servicio y router en `src/main.ts` reutilizando pool y autenticación.
14. Añadir integración HTTP para los tres tipos, autenticación, filtros, paginación, actualización y borrado.
15. Documentar endpoints, payloads, ejemplos cURL y errores en `README.md`.

Cada paso seguirá TDD y dejará el proyecto compilable.

## Criterios de aceptación

- [x] Todas las rutas rechazan sesiones ausentes o inválidas con `401`.
- [x] Todas las rutas rechazan usuarios autenticados sin rol `admin` con `403`.
- [x] Un administrador puede crear cada uno de los tres tipos mediante el mismo endpoint.
- [x] La respuesta de creación contiene el ID y timestamps generados por PostgreSQL.
- [x] La creación sin `status` devuelve `available`.
- [x] La creación con un campo específico de otro tipo devuelve `400`.
- [x] Las propiedades desconocidas en creación o actualización devuelven `400`.
- [x] La consulta individual devuelve todos los campos comunes y específicos.
- [x] Una consulta con ID inexistente devuelve `404`.
- [x] Un ID fuera del formato `BIGINT` positivo devuelve `400`.
- [x] El listado devuelve `articles`, `total`, `page` y `pageSize`.
- [x] Los defaults del listado son `page=1` y `pageSize=20`.
- [x] Un `pageSize` mayor que `100` devuelve `400`.
- [x] Los filtros `type` y `status` producen coincidencias exactas.
- [x] Los filtros `brand` y `model` producen coincidencias parciales sin distinguir mayúsculas.
- [x] Una página fuera de rango devuelve `articles: []` y conserva `total`.
- [x] Un `PATCH` puede modificar campos comunes y específicos del tipo actual.
- [x] Un `PATCH` sin campos mutables además de `type` devuelve `400`.
- [x] Un `PATCH` con un `type` diferente devuelve `409` y no modifica la fila.
- [x] Un `PATCH` conserva `id`, `type` y `createdAt`.
- [x] Un `PATCH` actualiza `updatedAt`.
- [x] Un campo nullable puede establecerse en `null`.
- [x] Un `DELETE` existente devuelve `204` sin cuerpo.
- [x] Un segundo `DELETE` sobre el mismo ID devuelve `404`.
- [x] Un `ArticleIdConflictError` devuelve `409` sin borrar filas.
- [x] Un cuerpo mayor de 64 KiB devuelve `413`.
- [x] Las mutaciones exitosas emiten actor, acción, ID, tipo, timestamp y resultado.
- [x] Las lecturas y mutaciones fallidas no emiten eventos de éxito.
- [x] La aplicación puede construirse sin `articleAdmin` para conservar los usos actuales de pruebas.
- [x] La aplicación principal utiliza el mismo pool y servicio de autenticación que FAQs.
- [x] `pnpm check` termina correctamente.
- [x] Las pruebas de integración con PostgreSQL se ejecutan usando `TEST_DATABASE_URL` sin quedar omitidas durante la validación final.

## Decisiones tomadas y descartadas

- **Sí:** un único recurso polimórfico. Evita duplicar el CRUD por subtipo.
- **No:** rutas independientes para celulares, computadoras y lentes.
- **Sí:** `type` obligatorio como discriminador del patch. Permite validar los campos específicos antes de cargar la entidad.
- **Sí:** tipo inmutable. Cambiarlo requiere eliminar y crear otro artículo.
- **No:** mover filas entre tablas durante un `PATCH`.
- **Sí:** actualización parcial en HTTP y entidad completa hacia el repositorio. Mantiene la persistencia de SPEC 01 sin cambios.
- **No:** actualizaciones SQL dinámicas en el router o servicio.
- **Sí:** autenticación y rol `admin` existentes. Evita introducir otro mecanismo de seguridad.
- **No:** permisos nuevos por tipo de artículo.
- **Sí:** borrado físico con `204`.
- **No:** borrado lógico o papelera.
- **Sí:** paginación `page` y `pageSize`.
- **No:** cursor en esta versión.
- **Sí:** última escritura ganadora. El modelo actual no contiene versión de registro.
- **No:** control optimista de concurrencia en esta especificación.
- **Sí:** auditoría de éxito con el patrón actual de FAQs.
- **No:** historial completo de valores anteriores y posteriores.
- **No:** máquina de estados para `status`. El CRUD acepta cualquier valor válido sin transiciones adicionales.

## Riesgos identificados

| Riesgo | Mitigación |
|---|---|
| Dos administradores pueden sobrescribir cambios concurrentes | Se documenta última escritura ganadora; el versionado optimista queda fuera de alcance |
| Exigir `type` en el patch obliga al cliente a conocer el tipo | El tipo está disponible en crear, consultar y listar; una discrepancia devuelve `409` |
| IDs ambiguos creados por inserciones SQL manuales | Se devuelve `409` y nunca se selecciona o elimina una fila arbitraria |
| Paginación por offset puede variar con escrituras concurrentes | Orden determinista por `createdAt DESC, id DESC`; cursor diferido |
| Filtros parciales pueden ser costosos | Tamaño máximo de página de 100 y optimización futura basada en métricas |
| Duplicación del middleware administrativo de FAQs | Se sigue el patrón existente sin refactorizar FAQs en esta especificación |

## Lo que **no** incluye esta especificación

- Cambios de base de datos o repositorio.
- Cambio de tipo.
- Operaciones masivas.
- Estado con transiciones condicionadas.
- Control de concurrencia por versión.
- Historial de cambios.
- Borrado lógico.
- Nuevos roles.
- Frontend o integración con WhatsApp.

Cada una de esas extensiones requerirá su propia especificación.
