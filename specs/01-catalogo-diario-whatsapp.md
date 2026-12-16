# SPEC 01 — Catálogo diario para el agente de WhatsApp

> **Estado:** Borrador
> **Depende de:** Ninguna
> **Fecha:** 2026-12-16
> **Objetivo:** Hacer que todas las consultas de inventario del agente de WhatsApp usen exclusivamente artículos disponibles creados o actualizados durante el día en curso en `America/Mexico_City`.

## Alcance

**Incluye:**

- Filtrar el catálogo por `status = available` y por coincidencia de `created_at` o `updated_at` con el día local en curso.
- Añadir al agente una herramienta de consulta bajo demanda con filtros opcionales por tipo, marca y modelo.
- Conservar la paginación existente, con 20 resultados iniciales, máximo 100 por página y total disponible.
- Clasificar cada mensaje con el LLM antes de buscar una respuesta FAQ, usando el contexto reciente para reconocer seguimientos de inventario.
- Omitir las FAQs en consultas de inventario y exigir una nueva llamada a la herramienta en cada turno de inventario.
- Informar ausencia de resultados o indisponibilidad de PostgreSQL sin recurrir a datos históricos.
- Añadir pruebas unitarias y de integración y actualizar la documentación funcional.

**Fuera de alcance:**

- Cambiar los endpoints administrativos, los esquemas públicos de artículos o las tablas existentes.
- Añadir migraciones, variables de entorno o configuración de zonas horarias por despliegue.
- Mostrar artículos reservados o vendidos como disponibles.
- Incorporar búsqueda semántica de artículos, reservas, ventas o modificaciones desde WhatsApp.
- Consultar catálogos de días anteriores como fallback.

## Modelo de datos

No se introducen estructuras persistidas ni campos nuevos en PostgreSQL.

`src/services/article-repository.ts` incorpora un filtro interno opcional reutilizado por `ArticleListQuery`:

```ts
interface ArticleActivityDay {
  readonly date: string; // YYYY-MM-DD en la zona indicada
  readonly timeZone: string;
}

interface ArticleListQuery {
  readonly page: number;
  readonly pageSize: number;
  readonly type?: ArticleType;
  readonly status?: ArticleStatus;
  readonly brand?: string;
  readonly model?: string;
  readonly activityDay?: ArticleActivityDay;
}
```

`DailyArticleCatalogService` fija `status: 'available'`, calcula `date` a partir de su reloj inyectado y usa siempre `timeZone: 'America/Mexico_City'`.

La herramienta `search_daily_articles` acepta `type`, `brand`, `model`, `page` y `pageSize`. Su salida JSON exitosa contiene `status: 'ok'`, `date`, `timeZone`, `articles`, `total`, `page` y `pageSize`. Los artículos conservan la entidad `Article` existente.

Un fallo de lectura devuelve `{ "status": "unavailable" }`, sin detalles SQL ni resultados anteriores.

## Plan de implementación

1. **Extender el filtro del repositorio.** Modificar `src/services/article-repository.ts` y `src/services/postgres-article-repository.ts` para que `activityDay` compare `(created_at AT TIME ZONE timeZone)::date` o `(updated_at AT TIME ZONE timeZone)::date` con `date`. Mantener los filtros actuales y ajustar la numeración de parámetros de paginación. Ampliar `tests/services/postgres-article-repository.test.ts` con altas del día, actualizaciones del día de artículos antiguos, exclusiones de otros días y límites locales a las 00:00.

2. **Crear el caso de uso del catálogo diario.** Añadir `src/services/daily-article-catalog.service.ts` con `DailyArticleCatalogService`, su reloj inyectable y la constante `ARTICLE_CATALOG_TIME_ZONE`. El servicio delega en `ArticleRepository.list`, fuerza disponibilidad y conserva filtros y paginación. Añadir `tests/services/daily-article-catalog.service.test.ts` para verificar la fecha local, la consulta exacta y los cambios de día.

3. **Crear la herramienta del agente.** Añadir `src/services/daily-article-catalog-tool.ts` con `createDailyArticleCatalogTool` y la herramienta `search_daily_articles`, definida mediante `tool` y un esquema Zod. Usar página 1 y tamaño 20 por defecto, limitar `pageSize` a 100 y serializar el resultado sin exponer errores internos. Añadir `tests/services/daily-article-catalog-tool.test.ts` para filtros, defaults, límites, resultado vacío y fallo del repositorio.

4. **Añadir el clasificador contextual.** Crear `src/services/inventory-intent-classifier.ts` con `InventoryIntentClassifier` y `LlmInventoryIntentClassifier`. Usar `withStructuredOutput` con `{ inventory: boolean }`, enviar como máximo los 20 mensajes recientes y devolver `inventory`, `other` o `unknown`. Convertir errores del clasificador en `unknown`. Añadir `tests/services/inventory-intent-classifier.test.ts` para preguntas directas, seguimientos, mensajes ajenos y errores.

5. **Integrar clasificación, FAQs y herramienta.** Modificar `src/services/conversation.service.ts` para registrar `search_daily_articles` cuando exista el catálogo. Ampliar el middleware previo al modelo para clasificar únicamente cuando el último mensaje sea humano. Si la intención es `inventory`, omitir FAQ y fijar `toolChoice` a `search_daily_articles` en esa llamada. Si es `unknown`, omitir FAQ sin forzar la herramienta. Si es `other`, conservar el flujo FAQ actual. Las llamadas posteriores a un `ToolMessage` continúan sin forzar otra herramienta, lo que permite paginar o redactar la respuesta. Actualizar el prompt para prohibir respuestas de inventario desde el historial, exigir datos frescos y definir los mensajes de vacío, error y resumen navegable. Ampliar `tests/services/conversation.service.test.ts` con herramientas y clasificadores falsos.

6. **Conectar el catálogo productivo.** Modificar `src/main.ts` para construir `DailyArticleCatalogService` con el `PostgresArticleRepository` existente y pasarlo a `ConversationService.create`. Cuando el catálogo esté presente y no se inyecte otro clasificador, `ConversationService` crea el clasificador con el mismo modelo configurado. Mantener las dependencias por defecto de las pruebas existentes para no alterar los flujos ajenos al catálogo.

7. **Documentar el comportamiento.** Actualizar `README.md` con el criterio diario, la zona horaria, la prioridad sobre FAQs, la llamada fresca por turno, la paginación y los estados de vacío o error. Sustituir la afirmación actual de que no se usan clasificadores ni herramientas y explicar que las FAQ directas ya no implican ausencia total de llamadas al modelo, porque la clasificación se ejecuta antes.

## Criterios de aceptación

- [ ] Una consulta clasificada como inventario no puede ser respondida directamente por una FAQ.
- [ ] El primer paso del agente en cada turno clasificado como inventario exige una llamada nueva a `search_daily_articles`.
- [ ] Un seguimiento de inventario vuelve a consultar PostgreSQL aunque el hilo contenga resultados anteriores.
- [ ] La herramienta siempre aplica `status = available`, aunque los demás filtros estén ausentes.
- [ ] Se incluye un artículo disponible creado hoy aunque no tenga actualizaciones posteriores.
- [ ] Se incluye un artículo disponible creado antes de hoy si `updated_at` corresponde a hoy.
- [ ] Se excluye un artículo cuyas fechas de creación y actualización pertenezcan ambas a otro día local.
- [ ] El día se calcula en `America/Mexico_City`, sin depender de la zona horaria del proceso o de PostgreSQL.
- [ ] Los filtros `type`, `brand` y `model` se combinan con disponibilidad y día, sin ampliar el conjunto diario.
- [ ] La primera respuesta de un catálogo extenso informa el total y presenta como máximo 20 artículos; las páginas adicionales se consultan cuando el usuario pide más o solicita explícitamente todo.
- [ ] `pageSize` no admite valores superiores a 100 y la salida conserva `total`, `page` y `pageSize`.
- [ ] Si no hay coincidencias, el agente indica que no hay artículos disponibles creados o actualizados hoy y no muestra artículos anteriores.
- [ ] Si un artículo concreto no cumple el filtro, el agente dice que no figura en el catálogo disponible de hoy y no afirma que el artículo no exista.
- [ ] Si PostgreSQL falla, la herramienta devuelve `unavailable` y el agente informa que no pudo consultar el catálogo, sin datos históricos ni detalles SQL.
- [ ] Si el clasificador falla, se omite la respuesta directa de FAQ y el agente general intenta continuar.
- [ ] Una consulta no relacionada con inventario conserva la respuesta FAQ exacta cuando existe una coincidencia fiable.
- [ ] El CRUD `/api/admin/articles` conserva su contrato y no expone `activityDay` como parámetro HTTP.
- [ ] `pnpm check` finaliza correctamente y las pruebas de PostgreSQL validan los límites del día cuando `TEST_DATABASE_URL` está configurada.

## Decisiones tomadas y descartadas

- **Sí:** `created_at` o `updated_at` del día. La condición OR representa directamente “subidos y/o actualizados”.
- **Sí:** Solo `available`. Reservados y vendidos no se presentan como disponibles aunque hayan cambiado hoy.
- **Sí:** `America/Mexico_City` fija. El criterio no cambia con la configuración del servidor.
- **Sí:** PostgreSQL convierte los `TIMESTAMPTZ` a la zona elegida. No se implementa manualmente el cálculo de offsets.
- **Sí:** Herramienta bajo demanda. Los mensajes ajenos a inventario no consultan el catálogo.
- **Sí:** Clasificación con LLM y contexto reciente. Los seguimientos ambiguos pueden reconocerse sin depender solo de palabras clave.
- **Sí:** `toolChoice` fuerza la consulta fresca cuando la intención es inventario. El requisito no depende únicamente de la obediencia del prompt.
- **Sí:** Ante error del clasificador se omite FAQ. Se evita entregar una respuesta estática potencialmente relacionada con inventario.
- **Sí:** Paginación y resumen inicial. Se limita el tamaño de los mensajes y del contexto del modelo.
- **No:** Precargar el catálogo en cada mensaje. Añadiría lecturas y tokens innecesarios.
- **No:** Reglas de palabras clave, UTC, caché por hilo, listados ilimitados ni fallback histórico.
- **No:** Nuevas migraciones o variables de entorno. La funcionalidad reutiliza el modelo y la conexión actuales.

## Riesgos identificados

| Riesgo | Mitigación |
|---|---|
| Una clasificación incorrecta puede omitir la herramienta o una FAQ válida | Usar contexto reciente, una instrucción conservadora y pruebas de preguntas directas y seguimientos; los errores de ejecución se degradan omitiendo FAQ |
| Cada mensaje añade una llamada de clasificación y las consultas de inventario añaden el ciclo de herramienta | Limitar el contexto del clasificador a 20 mensajes y ejecutar la herramienta solo para inventario |
| Las comparaciones con `AT TIME ZONE` no aprovechan los índices actuales de fechas | Mantener paginación y medir el volumen real antes de proponer índices funcionales en una especificación separada |
| Un catálogo grande puede producir respuestas extensas o muchas llamadas de paginación | Mostrar inicialmente 20, informar el total y recuperar todas las páginas solo ante una petición explícita |

## Lo que **no** incluye esta especificación

- Cambios en el CRUD administrativo o en la persistencia de artículos.
- Catálogos históricos, fallback con datos anteriores o artículos no disponibles.
- Búsqueda semántica, reservas, ventas o actualizaciones desde WhatsApp.
- Configuración de otras zonas horarias o índices nuevos.

Cada extensión anterior requerirá su propia especificación.
