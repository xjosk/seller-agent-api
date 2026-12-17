# Inferencia de datos de artículos

Estatus: Aprobado

## Objetivo

Permitir que un administrador obtenga un borrador estructurado de un artículo a partir de una descripción libre y del tipo de artículo. El endpoint reutiliza el proveedor y el modelo LLM configurados para el asistente actual. La operación no crea ni modifica artículos.

## Contrato HTTP

**`POST /api/admin/articles/infer`**

La ruta requiere la misma autenticación y el mismo rol `admin` que las demás rutas de administración de artículos.

### Solicitud

El cuerpo se envía como `application/json` y contiene exactamente dos campos:

| Campo | Tipo | Reglas |
| --- | --- | --- |
| `type` | string | `cell_phone`, `computer` o `smart_glasses`. |
| `description` | string | Texto libre. Debe contener al menos un carácter distinto de un espacio en blanco. |

```json
{
  "type": "cell_phone",
  "description": "iPhone 15 de 128 GB, liberado, con batería al 92 %. $11,500 MXN."
}
```

### Respuesta exitosa

`200 OK` devuelve un objeto JSON con los campos comunes y los específicos del tipo solicitado. Los nombres, formatos y valores permitidos se basan en [`src/models/article.model.ts`](../src/models/article.model.ts).

- Campos comunes: `type`, `brand`, `productLine`, `generation`, `model`, `variant`, `description`, `priceMxn`, `status`.
- `cell_phone`: `storageGb`, `ramGb`, `carrier`, `simType`, `batteryPercentage`, `screenSizeInches`.
- `computer`: `ramGb`, `storageGb`, `storageType`, `processor`, `gpu`, `screenSizeInches`, `operatingSystem`, `modelYear`, `batteryCycles`, `batteryPercentage`.
- `smart_glasses`: `connectivity`, `cameraResolution`, `batteryMah`, `batteryLifeHours`, `storageGb`, `hasAudio`.

`type` y `description` conservan los valores de la solicitud. Todos los demás campos del tipo aparecen siempre: si el valor no se puede inferir con claridad o la descripción es ambigua, se devuelve `null`. Esta regla también se aplica a campos obligatorios del alta, como `brand`, `model` y `priceMxn`, y a campos con valores predeterminados, como `status` y `hasAudio`. La respuesta omite `id`, `images`, `createdAt`, `updatedAt` y los campos exclusivos de otros tipos.

Se permiten inferencias claras, como asociar «iPhone» con Apple. No se deben asumir especificaciones técnicas, precios ni disponibilidad sin respaldo en la descripción.

```json
{
  "type": "cell_phone",
  "brand": "Apple",
  "productLine": "iPhone",
  "generation": "15",
  "model": "iPhone 15",
  "variant": null,
  "description": "iPhone 15 de 128 GB, liberado, con batería al 92 %. $11,500 MXN.",
  "priceMxn": "11500.00",
  "status": null,
  "storageGb": 128,
  "ramGb": null,
  "carrier": "unlocked",
  "simType": null,
  "batteryPercentage": 92,
  "screenSizeInches": null
}
```

### Errores

| Estado | Condición |
| --- | --- |
| `400` | Cuerpo inválido, campos faltantes o adicionales, tipo no admitido o descripción vacía. No se llama al LLM. |
| `401` | Solicitud sin una sesión válida. |
| `403` | La sesión no tiene rol `admin`. |
| `502` | El proveedor falla o su salida no cumple el esquema seleccionado. |

Una descripción válida con poca información devuelve `200`, con `null` en los campos desconocidos.

## Implementación y verificación

1. Derivar los esquemas de inferencia del modelo actual de cada tipo, sin cambiar las reglas de creación ni actualización.
2. Seleccionar el esquema a partir de `type`, solicitar una salida estructurada al LLM y validarla antes de responder.
3. Integrar la ruta en el router administrativo y documentar el contrato en OpenAPI.
4. Verificar con un modelo simulado los tres tipos, la presencia de campos desconocidos como `null`, la conservación de `type` y `description`, el rechazo de solicitudes inválidas o no autorizadas y los errores del proveedor.
