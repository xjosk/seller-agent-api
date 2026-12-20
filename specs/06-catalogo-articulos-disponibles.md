# SPEC 06 — Catálogo de artículos disponibles

> **Estado:** Aprobado  
> **Depende de:** SPEC 02  
> **Fecha:** 2026-12-20  
> **Objetivo:** Mostrar en el catálogo los artículos disponibles sin límite de antigüedad y exponer los estados admitidos, incluido `unavailable`, para el selector administrativo.

## Alcance

**Incluido:**

- Mostrar únicamente artículos con `status = 'available'` en la apertura automática del catálogo de WhatsApp, las búsquedas del agente y la paginación. Conservar los filtros por tipo, marca y modelo, así como el orden y los formatos actuales.
- Renombrar `search_daily_articles` a `search_available_articles`. Mantener una consulta nueva en cada turno de inventario y eliminar las referencias a la antigüedad de los artículos en las instrucciones y los mensajes del catálogo.
- Mantener el vencimiento de la selección numerada al cambiar el día en `America/Mexico_City`. Volver a comprobar el estado del artículo al resolver un detalle o una foto desde esa selección.
- Agregar `unavailable` al estado de los artículos. Publicar todas las opciones del selector en `GET /api/admin/articles/statuses`.

**Fuera de alcance:**

- Agregar la columna `active`, reescribir la migración `003` o cambiar los estados de los artículos existentes.
- Crear un endpoint para editar exclusivamente el estado, implementar el dropdown en el frontend o cambiar el flujo de pedidos.

## Modelo de datos y contratos

- El enum `article_status` y `articleStatusSchema` admiten `available`, `reserved`, `sold` y `unavailable`. El valor predeterminado sigue siendo `available`. Los tres estados restantes se excluyen del catálogo comercial.
- La API administrativa acepta `unavailable` al crear, editar y filtrar artículos. Para cambiar el estado, el frontend reutiliza `PATCH /api/admin/articles/:id` con el `type` actual y el nuevo `status`.
- `GET /api/admin/articles/statuses` requiere la misma autenticación y autorización que las demás rutas administrativas de artículos. Devuelve HTTP `200` con esta respuesta, incluso cuando no hay artículos:

  ```json
  {
    "statuses": [
      { "value": "available", "label": "Disponible" },
      { "value": "reserved", "label": "Reservado" },
      { "value": "sold", "label": "Vendido" },
      { "value": "unavailable", "label": "No disponible" }
    ]
  }
  ```

- Los valores del endpoint salen de `articleStatusSchema`. El frontend muestra `label` y envía `value` como `status`.
- La fecha del catálogo se conserva para identificar y vencer la selección numerada de WhatsApp.

## Plan de implementación

1. **Ampliar el estado de los artículos.** Agregar `migrations/012_article_status_unavailable.sql` para ampliar el enum en bases nuevas y existentes sin reescribir datos. Actualizar `articleStatusSchema` en `src/models/article.model.ts` y cubrir el nuevo valor en las pruebas administrativas existentes.
2. **Filtrar el catálogo por estado.** Quitar `activityDay` de `src/services/articles/catalog/daily-article-catalog.service.ts`, `src/services/articles/article-repository.ts` y `src/services/articles/postgres-article-repository.ts`. Aplicar `available` tanto al listado como al total paginado. En `findCurrentById`, conservar la comprobación del día de la selección y del estado actual. Actualizar las pruebas del servicio, el repositorio y el seguimiento por WhatsApp.
3. **Renombrar la herramienta.** Cambiar el identificador en `src/services/articles/catalog/daily-article-catalog-tool.ts` y actualizar las referencias, la elección de herramienta y los mensajes en `src/services/conversation/conversation.service.ts`. Actualizar las pruebas de herramienta, conversación y WhatsApp, y la descripción del catálogo en `README.md`.
4. **Exponer las opciones del selector.** Registrar `/statuses` antes de `/:id` en `src/routes/article-admin.routes.ts`. Documentar el contrato en `src/openapi.ts` y cubrir la respuesta y el control de acceso en las pruebas administrativas existentes.

## Criterios de aceptación

- [ ] La migración funciona sobre una base ya migrada y en una instalación nueva. Conserva los estados existentes y deja `available` como valor predeterminado.
- [ ] Un artículo `available` aparece aunque se haya creado y actualizado antes de hoy. `reserved`, `sold` y `unavailable` quedan fuera del listado y del total paginado.
- [ ] El agente usa `search_available_articles` y consulta el inventario de nuevo en cada turno que lo requiere. Los mensajes sin resultados no atribuyen la ausencia de artículos a su fecha.
- [ ] Al cambiar un artículo a `unavailable` mediante el `PATCH` existente, desaparece de la siguiente búsqueda y deja de ofrecerse en seguimientos de detalle o foto por número. Al volver a `available`, reaparece en una nueva búsqueda sin importar su antigüedad.
- [ ] Un artículo antiguo que sigue disponible puede abrirse por número y mostrar su foto durante el día en que se listó. Al cambiar el día en `America/Mexico_City`, vence la selección anterior y una búsqueda nueva puede volver a mostrar el artículo.
- [ ] `GET /api/admin/articles/statuses` devuelve las cuatro parejas de valor y etiqueta en el orden indicado, incluso con el inventario vacío. Cada `value` es válido para el `PATCH`.
- [ ] El endpoint devuelve `401` sin autenticación y `403` sin autorización. `pnpm check` pasa.

## Decisiones

- **Un solo estado de artículo.** `status` determina la visibilidad comercial. `unavailable` permite ocultar un artículo sin marcarlo como reservado o vendido.
- **Migración incremental.** Una migración nueva actualiza también las bases que ya ejecutaron la `003`, sin obligar a recrearlas.
- **Fecha para la selección numerada.** Se conserva el vencimiento diario confirmado para WhatsApp. La antigüedad del artículo no determina su visibilidad.
- **Lectura y edición administrativas.** El endpoint nuevo lista las opciones del selector. El `PATCH` existente sigue guardando el estado.

## Qué queda fuera

La columna `active`, la reescritura de `migrations/003_article_inheritance.sql`, la actualización masiva de estados, un endpoint dedicado a editar el estado, el dropdown del frontend y los cambios al flujo de pedidos.
