# SPEC 06 — Migración de SQLite a PostgreSQL y búsqueda semántica con pgvector

> **Estado:** Implementado  
> **Fecha:** 2026-12-12  
> **Objetivo:** Sustituir SQLite por PostgreSQL tanto para los checkpoints conversacionales de LangGraph como para la administración y búsqueda semántica de FAQs, persistiendo los embeddings con pgvector y actualizando la infraestructura Docker a Node.js LTS, pnpm y PostgreSQL sobre Alpine.

## 1. Decisiones adoptadas

- Se utilizará **una única base PostgreSQL** para:
  - FAQs y preguntas alternativas.
  - Embeddings y búsqueda semántica.
  - Checkpoints conversacionales de LangGraph.
- La memoria conversacional utilizará `PostgresSaver` de `@langchain/langgraph-checkpoint-postgres`.
- La búsqueda semántica utilizará la extensión **pgvector** y su operador de distancia de coseno.
- La persistencia FAQ utilizará `pg` y consultas SQL parametrizadas para poder agrupar resultados por FAQ y mantener transacciones atómicas entre datos y vectores.
- No se mantendrá un índice vectorial secundario en memoria: PostgreSQL será la fuente de verdad para las búsquedas.
- Los embeddings quedarán persistidos y **no se recalcularán todas las FAQs durante cada arranque**.
- La búsqueda inicial será exacta para conservar la detección de empates. No se añadirá inicialmente un índice aproximado HNSW o IVFFlat.
- PostgreSQL comenzará **completamente vacío**:
  - No se importarán FAQs desde `knowledge.sqlite`.
  - No se importarán checkpoints desde `langgraph.sqlite`.
- Los archivos SQLite existentes no se eliminarán, pero quedarán fuera de uso.
- La imagen de aplicación utilizará Node.js `26.15.0` LTS sobre Alpine y pnpm `12.18.0`.
- PostgreSQL utilizará la rama soportada `18.x` sobre Alpine. PostgreSQL no denomina sus versiones como LTS; la rama 18 tiene soporte hasta noviembre de 2030.
- MongoDB se retirará del Compose de desarrollo porque la aplicación no lo utiliza.

## 2. Alcance

### Incluye

- Sustituir `SqliteSaver` por `PostgresSaver`.
- Sustituir el repositorio SQLite de FAQs por un repositorio PostgreSQL.
- Crear el esquema relacional de FAQs y preguntas vectorizadas.
- Habilitar pgvector y almacenar los embeddings junto al conocimiento administrado.
- Ejecutar la similitud de coseno dentro de PostgreSQL.
- Mantener las preguntas principales y alternativas como candidatas de búsqueda.
- Conservar el CRUD administrativo y sus contratos HTTP.
- Conservar el umbral, la agrupación por FAQ y la resolución de empates actuales.
- Conservar la metadata `managed_knowledge`, la revalidación por ID y el aislamiento por `thread_id`.
- Generar embeddings únicamente para preguntas nuevas o modificadas.
- Actualizar dependencias, variables de entorno, documentación y pruebas.
- Actualizar Dockerfile, entrypoint y Docker Compose.
- Añadir pruebas de integración contra PostgreSQL con pgvector.

### Fuera del alcance

- Migrar datos o historiales desde las bases SQLite existentes.
- Mantener compatibilidad con `FAQ_SQLITE_PATH` o `LANGGRAPH_SQLITE_PATH`.
- Añadir memoria semántica general entre conversaciones mediante `PostgresStore`.
- Implementar RAG sobre documentos distintos de las FAQs.
- Añadir índices vectoriales aproximados, cachés distribuidas o replicación PostgreSQL.
- Cambiar los endpoints, payloads o respuestas del CRUD administrativo.
- Ejecutar pruebas reales contra OpenAI o WhatsApp.
- Eliminar los archivos SQLite locales existentes.

## 3. Arquitectura de persistencia

### 3.1 Base compartida, responsabilidades separadas

La misma `DATABASE_URL` configurará ambos subsistemas, pero sus responsabilidades permanecerán separadas:

| Subsistema | Responsabilidad | Implementación |
|---|---|---|
| Conversaciones | Checkpoints, historial y metadata por hilo | `PostgresSaver` |
| FAQs | CRUD, preguntas alternativas y versiones | Repositorio PostgreSQL con `pg` |
| Búsqueda FAQ | Persistencia de vectores y similitud de coseno | pgvector |
| Embeddings | Vectores de preguntas y consultas | Adaptador actual de OpenAI |

Las tablas internas de `PostgresSaver` serán administradas exclusivamente por LangGraph. El repositorio FAQ no las consultará ni modificará.

### 3.2 Esquema FAQ

Se crearán dos tablas principales:

#### `faqs`

| Columna | Tipo conceptual | Reglas |
|---|---|---|
| `id` | `TEXT` | Clave primaria |
| `answer` | `TEXT` | Obligatoria; se conserva literalmente |
| `uploaded_at` | `TIMESTAMPTZ` | Obligatoria |
| `updated_at` | `TIMESTAMPTZ` | Obligatoria |
| `enabled` | `BOOLEAN` | Obligatoria |
| `record_version` | `INTEGER` | Obligatoria; comienza en `1` |

#### `faq_questions`

Contendrá tanto la pregunta principal como las alternativas para que todas compartan el mismo modelo vectorial.

| Columna | Tipo conceptual | Reglas |
|---|---|---|
| `faq_id` | `TEXT` | FK a `faqs.id`, borrado en cascada |
| `position` | `INTEGER` | `0` para la principal; `1..n` para alternativas |
| `question` | `TEXT` | Obligatoria |
| `embedding` | `vector` | Obligatoria; dimensión compatible con el modelo configurado |

La clave primaria será `(faq_id, position)`.

Reglas adicionales:

- Las posiciones alternativas conservarán el orden recibido por el CRUD.
- Los registros desactivados podrán conservar sus vectores, pero serán excluidos de toda búsqueda.
- Eliminar una FAQ eliminará en cascada todas sus preguntas y embeddings.
- Las fechas se convertirán a ISO 8601 UTC en el contrato de aplicación.
- Un cambio del modelo de embeddings no mezclará silenciosamente dimensiones incompatibles; la escritura deberá fallar de forma explícita.

### 3.3 Inicialización y migraciones

- El esquema se definirá mediante migraciones SQL versionadas.
- La primera migración habilitará `vector` y creará las tablas FAQ.
- Las migraciones se ejecutarán antes de iniciar la aplicación.
- `PostgresSaver.setup()` inicializará las tablas propias del checkpointer.
- El arranque fallará si PostgreSQL o pgvector no están disponibles; no se recurrirá silenciosamente a SQLite o memoria volátil.

## 4. Búsqueda semántica

### 4.1 Consulta

`KnowledgeBase.findAnswer(question)` seguirá devolviendo:

```ts
interface KnowledgeRecord {
  readonly recordId: string;
  readonly value: string;
  readonly version: number;
}
```

Flujo:

1. Recortar el texto de consulta como en la implementación actual.
2. Si no existen FAQs activas, devolver `null` sin solicitar un embedding.
3. Generar el embedding de la consulta con OpenAI.
4. Calcular en PostgreSQL la similitud de coseno mediante pgvector.
5. Filtrar por `faqs.enabled = true`.
6. Obtener la mejor puntuación entre la pregunta principal y las alternativas de cada FAQ.
7. Ordenar las FAQs por su mejor puntuación.
8. Aplicar el umbral configurado.
9. Devolver la respuesta literal, ID y versión de la FAQ ganadora.

La similitud se calculará a partir de la distancia de coseno de pgvector, equivalente a:

```text
similarity = 1 - cosine_distance(query_embedding, stored_embedding)
```

No se utilizará `cosineSimilarity` de `@langchain/core` para el recorrido completo en Node.

### 4.2 Umbral y empates

Se conservarán estas reglas:

- `FAQ_SIMILARITY_THRESHOLD` seguirá usando `0.80` por defecto.
- Una puntuación igual al umbral será aceptada.
- Una puntuación inferior producirá fallback al agente general.
- Varias preguntas de una misma FAQ con la mejor puntuación **no** constituirán un empate ambiguo.
- Un empate exacto entre las mejores puntuaciones de dos FAQs distintas devolverá `null`.
- No se elegirá arbitrariamente una ganadora mediante su ID.

La consulta deberá obtener suficientes resultados para comparar las dos mejores FAQs, no solamente las dos primeras preguntas individuales.

### 4.3 Revalidación por ID

`findActiveById(recordId)`:

- Consultará PostgreSQL directamente por ID.
- Filtrará registros inactivos.
- No solicitará embeddings.
- Devolverá la respuesta y versión actualmente persistidas.
- Mantendrá el comportamiento requerido por SPEC 05.

## 5. Mutaciones administrativas y consistencia

### 5.1 Creación

1. Validar que el ID no exista.
2. Construir la FAQ con timestamps y `recordVersion = 1`.
3. Generar embeddings para la pregunta principal y todas las alternativas.
4. Insertar FAQ, preguntas y vectores en una única transacción.
5. Confirmar la transacción antes de responder al cliente.
6. Registrar el evento de auditoría existente.

Si OpenAI falla, no se iniciará una mutación parcial. Si PostgreSQL falla, se revertirá la transacción completa.

### 5.2 Actualización

- Se conservarán `uploadedAt` y el ID.
- Se incrementará `recordVersion` en cada actualización.
- Se reutilizarán los vectores de preguntas cuyo texto no haya cambiado.
- Un cambio exclusivo de `answer` no llamará al proveedor de embeddings.
- Un cambio exclusivo de `enabled` no llamará al proveedor.
- Las preguntas añadidas o modificadas generarán nuevos vectores antes de confirmar la actualización.
- Preguntas, alternativas eliminadas y vectores quedarán sincronizados en la misma transacción.
- La nueva versión estará disponible para búsquedas inmediatamente después del commit.

Ya no existirá una operación `publish()` para publicar un snapshot en memoria. La publicación efectiva será el commit de PostgreSQL.

### 5.3 Desactivación y eliminación

- Desactivar excluirá la FAQ de las búsquedas sin necesidad de borrar sus embeddings.
- Reactivar no requerirá embeddings si las preguntas permanecen iguales.
- Eliminar borrará la FAQ y todas sus preguntas en cascada.
- Ninguna de estas operaciones llamará a OpenAI únicamente por cambiar disponibilidad.

### 5.4 Concurrencia y errores

- Se conservará la serialización de mutaciones administrativas actual dentro del proceso.
- Las escrituras SQL usarán transacciones y parámetros, nunca concatenación de valores.
- Un error de embeddings impedirá la mutación.
- Un error de base de datos no publicará una versión parcial.
- Un error durante una consulta semántica o revalidación interrumpirá la generación; no se sustituirá por una respuesta general inventada.

## 6. Memoria conversacional

En `ConversationService`:

- `sqlitePath` será sustituido por la configuración PostgreSQL correspondiente.
- `SqliteSaver.fromConnString(...)` será sustituido por `PostgresSaver.fromConnString(DATABASE_URL)`.
- Se ejecutará `setup()` durante la creación del servicio.
- El agente seguirá compilándose con el checkpointer y los middlewares actuales.

Se conservarán:

- `thread_id` como identificador del hilo.
- El formato `whatsapp:${from_user_id ?? from}` utilizado por la capa de WhatsApp.
- El aislamiento entre remitentes.
- La persistencia de `response_metadata.managed_knowledge`.
- La revalidación automática definida en SPEC 05.
- El envío de solamente los últimos 20 mensajes al modelo.
- La respuesta directa de FAQs sin invocar al LLM.

Los historiales anteriores en `langgraph.sqlite` no se migrarán. Después del despliegue, cada hilo comenzará sin historial en PostgreSQL hasta recibir nuevos mensajes.

## 7. Dependencias y configuración

### 7.1 Dependencias eliminadas

```text
@langchain/langgraph-checkpoint-sqlite
better-sqlite3
@types/better-sqlite3
```

También se retirará la autorización de build de `better-sqlite3` en `pnpm-workspace.yaml` y la importación de `cosineSimilarity` cuando deje de ser necesaria.

### 7.2 Dependencias añadidas

```text
@langchain/langgraph-checkpoint-postgres
pg
@types/pg
```

`@types/pg` será una dependencia de desarrollo. El lockfile se actualizará exclusivamente mediante pnpm.

### 7.3 Variables de entorno

Se añadirá:

```dotenv
DATABASE_URL=postgresql://postgres:postgres@localhost:5432/seller_agent
```

Se eliminarán:

```dotenv
FAQ_SQLITE_PATH=./data/knowledge.sqlite
LANGGRAPH_SQLITE_PATH=./data/langgraph.sqlite
```

Compose podrá construir la URL interna con el hostname del servicio PostgreSQL. Las credenciales reales no se incluirán en el repositorio.

## 8. Infraestructura Docker

### 8.1 Aplicación

El Dockerfile:

- Partirá de `node:26.15.0-alpine`.
- Instalará pnpm `12.18.0`.
- Copiará `package.json`, `pnpm-lock.yaml` y `pnpm-workspace.yaml` antes de instalar para aprovechar la caché.
- Ejecutará `pnpm install --frozen-lockfile`.
- Copiará posteriormente el código fuente.
- Mantendrá un target apropiado para desarrollo con `tsx watch`.

`docker-entrypoint.sh` ejecutará las migraciones pendientes y después:

```sh
pnpm run dev
```

El entrypoint terminará con `exec` para que el proceso de Node reciba correctamente las señales del contenedor.

### 8.2 PostgreSQL

- Se definirá una imagen basada en `postgres:18-alpine`.
- pgvector se instalará en una versión estable y fijada, compatible con PostgreSQL 18.
- El servicio tendrá variables `POSTGRES_USER`, `POSTGRES_PASSWORD` y `POSTGRES_DB`.
- Se configurará un volumen persistente en la ruta de datos esperada por la imagen PostgreSQL 18.
- El healthcheck utilizará `pg_isready` con la base y el usuario configurados.
- El puerto `5432` podrá exponerse para desarrollo sin ser un requisito para la comunicación interna.

### 8.3 Compose

- `api` dependerá de `postgres` con `condition: service_healthy`.
- La API recibirá una `DATABASE_URL` que apunte al hostname `postgres`.
- Se conservarán el bind mount del código y el volumen aislado para `node_modules`.
- Se eliminarán el servicio MongoDB y sus volúmenes.
- Se añadirá `.dockerignore` para excluir al menos:
  - `.env` y variantes locales.
  - `data/`.
  - `node_modules/`.
  - `dist/`.
  - `coverage/`.
  - `.git/`.

## 9. Archivos previstos

```text
src/
├── main.ts
└── services/
    ├── conversation.service.ts
    ├── faq-administration.service.ts
    ├── faq-knowledge-base.service.ts
    ├── faq-repository.ts
    ├── postgres-database.ts                 # Nuevo
    ├── postgres-faq-repository.ts           # Nuevo
    ├── sqlite-database.ts                   # Eliminado
    └── sqlite-faq-repository.ts             # Eliminado

migrations/
└── 001_postgresql_faq.sql                   # Nuevo

tests/
├── routes/
│   └── faq-admin.integration.test.ts
└── services/
    ├── conversation.service.test.ts
    ├── faq-administration.service.test.ts
    ├── faq-knowledge-base.service.test.ts
    └── postgres-faq-repository.test.ts       # Sustituye pruebas SQLite

Dockerfile
Dockerfile.postgres                          # Nuevo
docker-compose.dev.yaml
docker-entrypoint.sh
.dockerignore                                # Nuevo
.env.example
package.json
pnpm-lock.yaml
pnpm-workspace.yaml
README.md
```

Los nombres concretos de los adaptadores podrán ajustarse ligeramente durante la implementación sin alterar los contratos ni decisiones de esta especificación.

## 10. Plan de implementación TDD

1. **Introducir PostgreSQL y el esquema FAQ.**
   - Añadir la imagen PostgreSQL con pgvector y el healthcheck.
   - Crear la migración inicial.
   - Añadir pruebas de esquema, claves, cascada y orden de alternativas.

2. **Sustituir el repositorio FAQ.**
   - Adaptar las pruebas CRUD a PostgreSQL.
   - Verificar listados deterministas, filtros de activos y persistencia tras reconexión.
   - Comprobar que todas las escrituras sean transaccionales.

3. **Persistir y reutilizar embeddings.**
   - Probar alta con pregunta principal y alternativas.
   - Probar actualización de respuesta sin nuevas llamadas a OpenAI.
   - Probar cambios parciales de preguntas generando solamente vectores faltantes.
   - Verificar que un reinicio no vuelva a vectorizar todas las FAQs.

4. **Trasladar la búsqueda a pgvector.**
   - Probar similitud, umbral inclusivo y fallback por puntuación insuficiente.
   - Probar preguntas alternativas ganadoras.
   - Probar empates entre FAQs distintas y ausencia de falso empate dentro de una misma FAQ.
   - Probar exclusión inmediata de registros inactivos o eliminados.

5. **Sustituir el checkpointer.**
   - Adaptar `ConversationService` a `PostgresSaver`.
   - Probar recuperación tras reinicio y aislamiento entre `thread_id`.
   - Verificar persistencia de `managed_knowledge` y revalidación por ID.
   - Mantener las pruebas de límite de mensajes, respuestas directas y errores.

6. **Actualizar Docker, configuración y documentación.**
   - Migrar la instalación a pnpm y Node.js 26 LTS.
   - Configurar `DATABASE_URL` y eliminar variables SQLite.
   - Retirar MongoDB y dependencias SQLite.
   - Actualizar README con arranque, migraciones, persistencia y operación.

7. **Validación integral.**
   - Ejecutar pruebas unitarias y de integración PostgreSQL.
   - Ejecutar `pnpm check`.
   - Construir los contenedores desde cero.
   - Verificar arranque con una base vacía, creación de FAQ, consulta semántica y memoria tras reiniciar `api`.

## 11. Criterios de aceptación

- [ ] No quedan dependencias ni importaciones de `better-sqlite3` o `@langchain/langgraph-checkpoint-sqlite`.
- [ ] La aplicación utiliza una única `DATABASE_URL` para FAQs y checkpoints.
- [ ] PostgreSQL y pgvector se inician correctamente desde Docker Compose.
- [ ] La base nueva comienza sin FAQs ni conversaciones importadas.
- [ ] El CRUD conserva endpoints, payloads, respuestas, auditoría y versionado.
- [ ] Las preguntas principales y alternativas se almacenan con sus embeddings.
- [ ] La similitud de coseno se ejecuta mediante pgvector en PostgreSQL.
- [ ] La aplicación no mantiene un índice vectorial FAQ completo en memoria.
- [ ] El arranque reutiliza los embeddings persistidos y no recalcula toda la base.
- [ ] Una actualización exclusiva de respuesta o disponibilidad no solicita nuevos embeddings.
- [ ] Las mutaciones guardan datos relacionales y vectores atómicamente.
- [ ] Un fallo del proveedor o de PostgreSQL no deja una actualización parcial.
- [ ] Se conserva el umbral `0.80` y la aceptación de una puntuación igual al umbral.
- [ ] Un empate exacto entre FAQs distintas deriva al agente general.
- [ ] Variantes empatadas de una misma FAQ no producen ambigüedad.
- [ ] Desactivar o eliminar una FAQ la excluye inmediatamente de la búsqueda.
- [ ] `findActiveById` relee PostgreSQL sin solicitar embeddings.
- [ ] `PostgresSaver` conserva historial y metadata tras reiniciar la aplicación.
- [ ] Los hilos de distintos remitentes permanecen aislados.
- [ ] La respuesta directa de una FAQ continúa siendo exactamente `answer`.
- [ ] Docker utiliza Node.js 26 LTS, pnpm y PostgreSQL 18 sobre Alpine.
- [ ] MongoDB y las variables SQLite desaparecen de la configuración activa.
- [ ] Los archivos SQLite existentes no se borran ni se importan.
- [ ] Las pruebas de integración PostgreSQL y `pnpm check` finalizan correctamente.

## 12. Riesgos y límites aceptados

| Riesgo o límite | Tratamiento |
|---|---|
| Los historiales SQLite se perderán desde la perspectiva de la aplicación | Decisión aceptada; los archivos se conservan, pero no se importan |
| La búsqueda exacta puede volverse costosa con muchas preguntas | Se prioriza corrección y empates; HNSW se evaluará con métricas de volumen y latencia |
| Cambiar el modelo de embeddings puede cambiar dimensiones o distribución | Se rechazarán dimensiones incompatibles; una revectorización completa requerirá una operación posterior explícita |
| Escrituras SQL externas pueden omitir el flujo administrativo | PostgreSQL será fuente de verdad; los cambios externos deben mantener preguntas y vectores coherentes |
| La serialización de mutaciones solo cubre una instancia | Se conserva el alcance actual; coordinación multiinstancia queda fuera de esta especificación |
| PostgreSQL no disponible impide responder | Fallo explícito al arrancar o consultar; no se oculta mediante memoria volátil |
| Los resultados de OpenAI pueden variar al regenerar vectores | Solo se vectorizan preguntas nuevas o modificadas; los demás vectores permanecen estables |
