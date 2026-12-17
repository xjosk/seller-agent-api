# SPEC 05 — Eliminar campos redundantes de artículos

> **Estado:** Propuesta  
> **Fecha:** 2026-12-17  
> **Objetivo:** Evitar que dos campos del mismo artículo almacenen estados que puedan contradecirse.

## Alcance

| Tipo de artículo | Campo a eliminar | Campo que se conserva |
|---|---|---|
| Celular | `is_factory_unlocked` en SQL, `isFactoryUnlocked` en la API | `carrier`: `unlocked` significa liberado, `null` significa que no se conoce el operador ni el estado de bloqueo y los demás valores identifican al operador. Ya no se registra si la liberación fue de fábrica. |
| Lentes inteligentes | `has_integrated_camera` en SQL, `hasIntegratedCamera` en la API | `camera_resolution` en SQL, `cameraResolution` en la API: `null` significa sin cámara, `unknown` significa que hay cámara pero no se conoce la resolución, y un valor como `12MP` indica una resolución conocida. |

En el alta de lentes, omitir `cameraResolution` equivale a `null`. En una edición parcial, omitirlo conserva el valor actual; enviar `null` indica explícitamente que el artículo no tiene cámara.

Se conservan `productLine`, `generation`, `model`, `variant` y `modelYear` porque describen atributos que el esquema no permite deducir entre sí. La capacidad, la autonomía, el porcentaje y los ciclos de batería también se conservan porque miden cosas distintas. `hasAudio` sigue siendo un atributo independiente.

## Plan de implementación

1. Eliminar ambas columnas de `migrations/003_article_inheritance.sql`. La migración se aplicará desde cero al recrear los volúmenes; no hace falta una migración adicional ni transformar registros existentes.
2. Eliminar los booleanos de los modelos y esquemas de alta, edición y respuesta en `src/models/article.model.ts`. Mantener la validación estricta: los campos retirados se rechazan en las solicitudes.
3. Actualizar `src/services/postgres-article-repository.ts`: tipos de fila, mapeo de respuestas, proyecciones del listado y consultas de alta y edición. Ajustar los parámetros SQL al retirar las columnas.
4. Actualizar el contrato y los ejemplos de `src/openapi.ts` y `README.md`, además de las pruebas y datos de prueba que usen los campos retirados.

## Criterios de aceptación

- [ ] Una base vacía aplica las migraciones y las dos columnas retiradas no existen.
- [ ] Un celular puede guardarse y leerse con `carrier: "unlocked"` o `carrier: null`. Las respuestas no incluyen `isFactoryUnlocked`.
- [ ] El alta, la lectura y la edición de lentes representan los tres estados de cámara con `null`, `"unknown"` o una resolución conocida. Una edición que omite `cameraResolution` conserva el valor anterior. Las respuestas no incluyen `hasIntegratedCamera`.
- [ ] La API rechaza altas y ediciones que envían los campos retirados. OpenAPI y los ejemplos documentan únicamente el contrato nuevo.
- [ ] `pnpm check` y las pruebas de integración del repositorio y de la API de artículos pasan con el esquema actualizado.
