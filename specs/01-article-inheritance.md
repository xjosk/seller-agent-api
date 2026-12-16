# SPEC 01 — Persistencia polimórfica de artículos

> **Estado:** Implementado
> **Depende de:** Ninguna
> **Fecha:** 2026-12-15
> **Objetivo:** Implementar un catálogo de artículos con herencia nativa de PostgreSQL, esquemas Zod heredados y persistencia CRUD polimórfica para celulares, computadoras y lentes inteligentes.

## Por qué existe esta especificación

El ejemplo inicial utiliza herencia de tablas mediante una fila padre y una fila hija relacionada uno a uno.

Esta especificación utiliza herencia nativa de PostgreSQL. Cada artículo tendrá una única fila física en su tabla hija.

Las consultas sobre `articles` incluirán las filas de sus descendientes. Las consultas con `ONLY articles` no las incluirán.

PostgreSQL no hereda claves primarias, restricciones `UNIQUE`, índices ni llaves foráneas. Estas restricciones se declararán explícitamente en cada tabla hija cuando corresponda.

## Alcance

**Incluye:**

- Migración `migrations/003_article_inheritance.sql`.
- Catálogo `article_types`.
- Tabla padre `articles`.
- Tablas hijas `cell_phone_articles`, `computer_articles` y `smart_glasses_articles`.
- Secuencia compartida para identificadores `BIGINT`.
- Triggers para bloquear inserciones directas en el padre.
- Triggers para validar el tipo al insertar y actualizar.
- Triggers para mantener `updated_at`.
- Esquemas base y derivados con Zod.
- Unión discriminada mediante `type`.
- Repositorio PostgreSQL con creación, consulta, listado, actualización y eliminación.
- Filtros y paginación en el listado.
- Pruebas unitarias e integración real con PostgreSQL.
- Documentación de la estructura en `README.md`.

**Fuera de alcance:**

- Endpoints HTTP.
- Rutas administrativas y autenticación.
- Servicio de aplicación para coordinar el CRUD HTTP.
- Auditoría de operaciones administrativas.
- Cambio de tipo de un artículo existente.
- Nuevos tipos distintos de los tres iniciales.
- Frontend o integración con WhatsApp.
- Llaves foráneas desde otros agregados hacia la jerarquía de artículos.
- Garantía declarativa de unicidad del ID entre todas las tablas hijas.

Estas decisiones quedan reservadas para `SPEC 02`:

- Recurso polimórfico `/api/admin/articles`.
- Campo `type` inmutable mediante la API.
- Borrado definitivo con respuesta `204`.
- Paginación mediante `page` y `pageSize`.
- Filtros por `type`, `status`, `brand` y `model`.

## Modelo de datos

### Catálogo y tabla padre

La secuencia `article_id_seq` será compartida por toda la jerarquía.

```sql
article_types (
  code TEXT PRIMARY KEY
)
```

Valores iniciales:

```text
cell_phone
computer
smart_glasses
```

```sql
articles (
  id BIGINT NOT NULL DEFAULT nextval('article_id_seq') PRIMARY KEY,
  type TEXT NOT NULL REFERENCES article_types(code),
  brand VARCHAR(50) NOT NULL,
  product_line VARCHAR(50),
  generation VARCHAR(20),
  model VARCHAR(100) NOT NULL,
  variant VARCHAR(50),
  description TEXT,
  price_mxn NUMERIC(10,2) NOT NULL CHECK (price_mxn > 0),
  status article_status NOT NULL DEFAULT 'available',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
)
```

Se utilizarán estos tipos enumerados de PostgreSQL:

| Tipo | Valores |
|---|---|
| `article_status` | `available`, `reserved`, `sold` |
| `mobile_carrier` | `unlocked`, `at&t`, `telcel`, `movistar`, `other` |
| `sim_type` | `esim`, `sim_tray`, `both` |
| `storage_type` | `ssd`, `hdd`, `emmc` |
| `connectivity_type` | `bluetooth`, `wifi`, `both` |

### Tablas hijas

Todas las tablas hijas usarán `INHERITS (articles)`.

Cada hija declarará explícitamente:

- `PRIMARY KEY (id)`.
- `FOREIGN KEY (type) REFERENCES article_types(code)`.
- Índices para `status`, `(brand, model)` y `(created_at, id)`.
- Trigger de validación de tipo.
- Trigger de actualización de `updated_at`.

| Tabla hija | Columnas adicionales |
|---|---|
| `cell_phone_articles` | `storage_gb SMALLINT`, `ram_gb SMALLINT`, `carrier mobile_carrier`, `is_factory_unlocked BOOLEAN NOT NULL DEFAULT FALSE`, `sim_type sim_type`, `battery_percentage SMALLINT`, `screen_size_inches NUMERIC(3,1)` |
| `computer_articles` | `ram_gb SMALLINT`, `storage_gb INTEGER`, `storage_type storage_type`, `processor VARCHAR(100)`, `gpu VARCHAR(100)`, `screen_size_inches NUMERIC(3,1)`, `operating_system VARCHAR(50)`, `model_year SMALLINT`, `battery_cycles SMALLINT`, `battery_percentage SMALLINT` |
| `smart_glasses_articles` | `connectivity connectivity_type`, `has_integrated_camera BOOLEAN NOT NULL DEFAULT FALSE`, `camera_resolution VARCHAR(20)`, `battery_mah SMALLINT`, `battery_life_hours NUMERIC(3,1)`, `storage_gb SMALLINT`, `has_audio BOOLEAN NOT NULL DEFAULT TRUE` |

Los campos no marcados como `NOT NULL` serán nullable.

`battery_percentage` tendrá en ambas tablas correspondientes esta restricción:

```sql
CHECK (battery_percentage BETWEEN 0 AND 100)
```

PostgreSQL utilizará `SMALLINT` donde el ejemplo MySQL utiliza `TINYINT`.

### Reglas mediante triggers

La migración incluirá funciones PL/pgSQL reutilizables:

- `reject_direct_article_insert()` rechazará cualquier `INSERT` directo en `articles`.
- `validate_article_type()` recibirá el tipo esperado mediante `TG_ARGV[0]`.
- `set_updated_at()` asignará `NOW()` a `NEW.updated_at`.

Cada tabla hija tendrá:

- Un trigger `BEFORE INSERT` que exige su tipo exacto.
- Un trigger `BEFORE UPDATE OF type` que impide cambiarlo por otro tipo.
- Un trigger `BEFORE UPDATE` que actualiza `updated_at`.

Las violaciones de tipo utilizarán `SQLSTATE '45000'` y mensajes en inglés.

No existirá `ON DELETE CASCADE` entre padre e hijos porque no habrá dos filas relacionadas. La eliminación se ejecutará directamente sobre la tabla hija correspondiente.

### Extensión con nuevos tipos

Agregar un tipo requerirá todas estas acciones:

1. Insertar su código en `article_types`.
2. Crear su tabla con `INHERITS (articles)`.
3. Declarar su PK, FK, índices y triggers.
4. Extender los esquemas Zod y la unión discriminada.
5. Registrar la tabla en el mapa interno del repositorio.
6. Añadir pruebas de validación y persistencia.

Un `INSERT` aislado en `article_types` no será suficiente.

## Contratos Zod y TypeScript

Se creará `src/models/article.model.ts` con estos esquemas:

- `articleTypeSchema`.
- `articleStatusSchema`.
- `baseArticleSchema`.
- `cellPhoneArticleSchema`.
- `computerArticleSchema`.
- `smartGlassesArticleSchema`.
- `articleSchema`.
- `baseCreateArticleSchema`.
- `createCellPhoneArticleSchema`.
- `createComputerArticleSchema`.
- `createSmartGlassesArticleSchema`.
- `createArticleSchema`.

Los esquemas hijos utilizarán `.extend()` sobre el esquema base correspondiente.

La composición polimórfica seguirá esta estructura:

```ts
const cellPhoneArticleSchema = baseArticleSchema.extend({
  type: z.literal('cell_phone'),
  // Specific fields.
});

const articleSchema = z.discriminatedUnion('type', [
  cellPhoneArticleSchema,
  computerArticleSchema,
  smartGlassesArticleSchema,
]);
```

`baseCreateArticleSchema` se derivará del padre omitiendo `id`, `createdAt` y `updatedAt`.

Los esquemas de creación serán estrictos y rechazarán propiedades desconocidas.

Convenciones:

- Las propiedades TypeScript usarán `camelCase`.
- Las columnas SQL usarán `snake_case`.
- `id` será `string` para no perder precisión con `BIGINT`.
- `priceMxn` será `string` decimal.
- El precio admitirá hasta ocho dígitos enteros y dos decimales.
- El precio deberá ser mayor que cero.
- `screenSizeInches` y `batteryLifeHours` se convertirán a `number`.
- Los enteros PostgreSQL se expondrán como `number`.
- Los campos opcionales persistidos aparecerán con valor `null` en las entidades.
- Los campos opcionales de creación podrán omitirse o recibir `null`.
- `status` será opcional al crear y tendrá default `available`.
- `createdAt` y `updatedAt` usarán fechas ISO.
- Los tipos exportados se obtendrán mediante `z.infer` o `z.input`, según corresponda.

## Repositorio

Se crearán:

- `src/services/article-repository.ts`.
- `src/services/postgres-article-repository.ts`.

Contrato previsto:

```ts
interface ArticleListQuery {
  page: number;
  pageSize: number;
  type?: ArticleType;
  status?: ArticleStatus;
  brand?: string;
  model?: string;
}

interface ArticlePage {
  articles: readonly Article[];
  total: number;
  page: number;
  pageSize: number;
}

interface ArticleRepository {
  create(input: CreateArticleInput): Promise<Article>;
  findById(id: string): Promise<Article | null>;
  list(query: ArticleListQuery): Promise<ArticlePage>;
  update(article: Article): Promise<Article | null>;
  delete(id: string): Promise<boolean>;
}
```

Reglas del repositorio:

- `create` validará la entrada y aplicará sus defaults antes de insertar.
- Cada `INSERT` omitirá `id` para usar la secuencia compartida.
- La relación entre tipo y tabla se mantendrá en un mapa interno cerrado.
- Ningún identificador de tabla o columna se construirá desde texto proporcionado por clientes.
- Los valores de filtro se enviarán como parámetros SQL.
- `findById` devolverá la entidad completa, incluidos los atributos específicos.
- `list` consultará las tablas hijas conocidas y devolverá la unión polimórfica.
- `type` y `status` usarán igualdad exacta.
- `brand` y `model` usarán búsqueda parcial sin distinguir mayúsculas.
- El orden será `createdAt DESC, id DESC`.
- `page` comenzará en `1`.
- `pageSize` tendrá default `20` y máximo `100`.
- `total` representará el total filtrado antes de paginar.
- `update` recibirá una entidad completa previamente combinada.
- `update` mantendrá inmutables `id`, `type` y `createdAt`.
- `update` devolverá `null` cuando el artículo no exista.
- `delete` resolverá primero la tabla hija y no ejecutará un borrado masivo sobre `articles`.
- `delete` devolverá `true` solo cuando elimine una fila.

Si un mismo ID aparece en más de una tabla hija, el repositorio lanzará `ArticleIdConflictError`. No elegirá arbitrariamente una de las filas.

## Archivos previstos

- Crear `migrations/003_article_inheritance.sql`.
- Crear `src/models/article.model.ts`.
- Crear `src/services/article-repository.ts`.
- Crear `src/services/postgres-article-repository.ts`.
- Crear `tests/models/article.model.test.ts`.
- Crear `tests/services/postgres-article-repository.test.ts`.
- Actualizar `README.md`.

No se modificarán `src/app.ts` ni `src/main.ts` en esta especificación.

## Plan de implementación

1. Añadir pruebas para tipos, estado, precio y campos comunes; implementar `baseArticleSchema` y `baseCreateArticleSchema`.
2. Añadir pruebas e implementar los esquemas de celular y sus defaults.
3. Añadir pruebas e implementar los esquemas de computadora y lentes inteligentes.
4. Componer `articleSchema` y `createArticleSchema`; verificar discriminación y rechazo de propiedades desconocidas.
5. Crear en la migración los enums, `article_types`, `article_id_seq` y `articles`.
6. Añadir las funciones de triggers y la tabla `cell_phone_articles` con sus restricciones e índices.
7. Añadir `computer_articles` con sus restricciones, índices y triggers.
8. Añadir `smart_glasses_articles` con sus restricciones, índices y triggers.
9. Definir los contratos del repositorio, filtros, paginación, errores y mappers de filas.
10. Implementar `create` y `findById` para celulares con pruebas reales.
11. Extender `create` y `findById` a computadoras y lentes inteligentes.
12. Implementar `list`, incluidos filtros, conteo total y orden determinista.
13. Implementar `update` y `delete`, conservando tipo, ID y fecha de creación.
14. Añadir integración para triggers, IDs ambiguos, timestamps y restricciones de base de datos.
15. Documentar la jerarquía, el procedimiento para añadir tipos y los nuevos archivos en `README.md`.

Cada paso seguirá TDD y dejará el proyecto compilable.

## Criterios de aceptación

- [x] La migración se aplica correctamente después de las migraciones existentes.
- [x] El catálogo contiene exactamente los códigos iniciales `cell_phone`, `computer` y `smart_glasses`.
- [x] Un `INSERT` directo en `articles` falla con `SQLSTATE 45000`.
- [x] Cada tabla hija acepta una fila con su tipo correcto.
- [x] Cada tabla hija rechaza una fila con un tipo diferente.
- [x] Un `UPDATE` que intenta cambiar `type` es rechazado.
- [x] Una consulta sobre `articles` devuelve artículos de las tres tablas hijas.
- [x] Una consulta sobre `ONLY articles` no devuelve artículos almacenados en las hijas.
- [x] Los IDs generados para tipos diferentes proceden de la misma secuencia.
- [x] Cada hija tiene su propia PK y su FK hacia `article_types`.
- [x] Los porcentajes de batería fuera del intervalo `0–100` son rechazados.
- [x] Los precios cero, negativos o con precisión excesiva son rechazados.
- [x] Los esquemas hijos reutilizan el esquema base mediante `.extend()`.
- [x] La unión discriminada selecciona el esquema correcto mediante `type`.
- [x] Los esquemas de creación rechazan campos desconocidos.
- [x] La creación aplica `available`, `isFactoryUnlocked`, `hasIntegratedCamera` y `hasAudio` según sus defaults.
- [x] Las entidades devueltas incluyen todos los campos comunes y específicos.
- [x] `id` y `priceMxn` se devuelven como strings.
- [x] El listado filtra correctamente por tipo y estado.
- [x] `brand` y `model` admiten coincidencias parciales sin distinguir mayúsculas.
- [x] El listado ordena por `createdAt DESC, id DESC` y devuelve el total antes de paginar.
- [x] Una página fuera de rango devuelve una colección vacía sin alterar `total`.
- [x] La actualización conserva `id`, `type` y `createdAt`.
- [x] La actualización modifica `updatedAt` mediante PostgreSQL.
- [x] Actualizar un artículo inexistente devuelve `null`.
- [x] Eliminar un artículo existente devuelve `true` y elimina solamente esa fila.
- [x] Eliminarlo por segunda vez devuelve `false`.
- [x] Un ID duplicado manualmente entre hijas produce `ArticleIdConflictError` y no un borrado múltiple.
- [x] `pnpm check` termina correctamente.
- [x] Las pruebas de integración se ejecutan contra `TEST_DATABASE_URL`, sin quedar omitidas durante la validación final.

## Decisiones tomadas y descartadas

- **Sí:** herencia nativa con `INHERITS`. Fue solicitada explícitamente.
- **No:** fila padre más fila hija uno a uno. No representa herencia nativa de PostgreSQL.
- **Sí:** códigos `TEXT` estables como discriminadores. Facilitan literales Zod legibles.
- **No:** `type_id INT`. Haría que los discriminadores dependieran de IDs del catálogo.
- **Sí:** bloquear inserciones directas en el padre. Todo artículo tendrá atributos específicos.
- **No:** artículos genéricos almacenados solamente en `articles`.
- **Sí:** `BIGINT` con secuencia compartida. Conserva el enfoque del ejemplo.
- **No:** UUID. No aporta una restricción declarativa global adicional dentro de esta jerarquía.
- **Sí:** PK y FK explícitas en cada hija. PostgreSQL no las hereda.
- **Sí:** `id` y `priceMxn` como strings. Evita pérdida de precisión.
- **No:** dinero representado como `number`.
- **Sí:** timestamps administrados por PostgreSQL.
- **No:** timestamps administrados por la futura capa HTTP.
- **Sí:** tipo inmutable. Evita mover filas entre tablas.
- **No:** migración de una hija a otra durante `UPDATE`.
- **Sí:** entidad completa para actualizar el repositorio. Replica el patrón actual de FAQs.
- **No:** construcción dinámica de actualizaciones parciales en esta fase.
- **Sí:** paginación por página y tamaño. Mantiene un contrato sencillo.
- **No:** paginación por cursor en esta iteración.
- **Sí:** borrado físico. `sold` representa una venta, no una eliminación.
- **No:** una tabla única con atributos `JSONB`. No cumple el diseño solicitado.

## Riesgos identificados

| Riesgo | Mitigación |
|---|---|
| PostgreSQL no garantiza unicidad global del ID entre hijas | IDs generados solamente por la secuencia compartida, PK por hija y `ArticleIdConflictError` ante ambigüedad |
| Otras tablas no podrán referenciar de forma fiable toda la jerarquía | No se añaden FK externas en esta especificación; una futura necesidad requerirá revisar el diseño |
| Añadir un tipo puede quedar incompleto | Procedimiento explícito y pruebas por cada tipo |
| Filtros parciales pueden degradarse con grandes volúmenes | Paginación limitada a 100 elementos; índices trigram diferidos hasta contar con métricas |
| Un valor puede modificarse eludiendo los esquemas Zod | Constraints y triggers duplican las reglas críticas en PostgreSQL |
| La unión de consultas crecerá con cada tipo | Mapa cerrado de tablas y obligación de actualizar consultas y pruebas al extender el catálogo |

## Lo que **no** incluye esta especificación

- CRUD HTTP.
- Rutas `/api/admin/articles`.
- Autenticación o autorización.
- Servicio administrativo y auditoría.
- Cambio de tipo.
- Borrado lógico.
- Nuevas categorías.
- Integración con el agente conversacional.

El CRUD HTTP se define en `SPEC 02`, dependiente de esta especificación.
