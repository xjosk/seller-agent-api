# SPEC 05 — Metadata de procedencia y revalidación automática del conocimiento

> **Estado:** Aprobado  
> **Fecha:** 2026-12-09  
> **Objetivo:** Incorporar metadata de procedencia a las respuestas administradas y revalidar automáticamente en SQLite el último registro utilizado cuando una conversación continúa sin una coincidencia directa, permitiendo que el LLM responda objeciones con información corroborada.

## 1. Decisiones adoptadas

- La revalidación será **determinística y automática**, no dependerá de que el LLM decida llamar una herramienta.
- Se revalidará el **último registro administrado con metadata** en cada seguimiento que no produzca una coincidencia directa.
- La revalidación leerá **SQLite directamente por `record_id`**, sin usar el índice semántico.
- Se añadirá `recordVersion` a las FAQs:
  - Comienza en `1`.
  - Se incrementa en cada actualización administrativa.
- `previous_value` representará el último valor conocido **en la conversación**, no un historial completo de versiones.
- No se añadirá un clasificador de objeciones ni llamadas adicionales al LLM.

## 2. Alcance

### Incluye

- Sustituir la respuesta de texto de `KnowledgeBase` por un resultado que identifique el registro, su valor y su versión.
- Añadir `record_id` y metadata de procedencia a las respuestas administradas.
- Persistir esa metadata en los checkpoints conversacionales de LangGraph.
- Entregar explícitamente la metadata fresca al LLM como contexto confiable.
- Releer SQLite por ID antes de llamar al modelo cuando exista un registro administrado anterior.
- Distinguir entre:
  - Información confirmada sin cambios.
  - Información actualizada.
  - Registro eliminado o desactivado.
- Migrar el esquema de `knowledge.sqlite` para incorporar versiones.
- Conservar la respuesta literal `answer` en coincidencias directas.
- Mantener la metadata fuera del texto enviado por WhatsApp.
- Añadir pruebas de migración, persistencia, aislamiento, revalidación y manejo de errores.

### Fuera del alcance

- Clasificar automáticamente objeciones.
- Añadir herramientas de function calling.
- Permitir que el LLM escriba SQL o consulte tablas arbitrarias.
- Revalidar cuando el mensaje actual produce una coincidencia directa.
- Resolver objeciones sobre varios registros o sobre un registro distinto del último utilizado.
- Persistir todas las versiones históricas de una FAQ.
- Reconstruir metadata para respuestas administradas guardadas antes de esta funcionalidad.
- Ejecutar pruebas reales contra OpenAI.
- Garantizar determinísticamente la redacción de un modelo real.

## 3. Modelo de datos

### 3.1 Metadata conversacional

Se añadirá `record_id` al contrato propuesto para poder revalidar el registro correcto:

```json
{
  "source": "database",
  "record_id": "delivery-price",
  "retrieved_at": "2026-12-09T23:30:00.000Z",
  "record_version": 12,
  "current_value": 650,
  "previous_value": 500,
  "status": "active"
}
```

En la implementación FAQ, `current_value` y `previous_value` contendrán el texto de `answer`.

Campos:

| Campo | Significado |
|---|---|
| `source` | Siempre `database`; identifica la fuente autorizada |
| `record_id` | ID del registro que debe releerse |
| `retrieved_at` | Momento de esta recuperación, en ISO 8601 UTC |
| `record_version` | Versión actual del registro; `null` si ya no está disponible |
| `current_value` | Valor corroborado; `null` si ya no está disponible |
| `previous_value` | Último valor no nulo conocido en el hilo; `null` si no existe |
| `status` | `active` o `unavailable` |

`retrieved_at` se generará en cada consulta. En la respuesta inicial la recuperación se realiza mediante el índice semántico construido desde SQLite; en la revalidación se realiza directamente contra SQLite.

### 3.2 Versiones de FAQs

`Faq` incorporará:

```ts
recordVersion: number;
```

Reglas:

- Un alta administrativa crea el registro con versión `1`.
- Cada `PATCH` incrementa la versión en uno, incluso si sólo cambia `enabled`, la pregunta o las alternativas.
- El cliente no puede enviar `recordVersion` en `POST` ni `PATCH`.
- Las respuestas administrativas incluirán el nuevo campo como metadata adicional de solo lectura.
- La versión se propaga al índice semántico junto con el resto de la FAQ.

### 3.3 Migración SQLite

`FAQ_SCHEMA_VERSION` pasará de `1` a `2`.

- Las bases nuevas crearán `faqs.record_version` con valor inicial `1`.
- Las bases versión `1` se migrarán mediante `ALTER TABLE`, conservando registros y preguntas alternativas.
- Los registros existentes recibirán versión `1`.
- Se actualizará `user_version` dentro de la misma transacción.
- Las bases con una versión superior seguirán rechazándose.
- No se creará una tabla de historial.

## 4. Contratos de conocimiento

`KnowledgeBase` dejará de devolver únicamente `string | null`. Devolverá un registro equivalente a:

```ts
interface KnowledgeRecord {
  readonly recordId: string;
  readonly value: string;
  readonly version: number;
}
```

El contrato incluirá dos operaciones:

```ts
findAnswer(question: string): Promise<KnowledgeRecord | null>;
findActiveById(recordId: string): Promise<KnowledgeRecord | null>;
```

- `findAnswer` conservará la búsqueda semántica, el umbral y la resolución de empates actuales.
- `findActiveById` ejecutará una lectura nueva en SQLite con `WHERE id = ? AND enabled = 1`.
- Devolverá `null` para registros inexistentes, eliminados o desactivados.
- `ConversationService` no conocerá SQL ni dependerá directamente del repositorio.

## 5. Flujo conversacional

### 5.1 Coincidencia directa

1. Se busca una respuesta con el mensaje actual.
2. Se localiza metadata anterior del mismo `record_id`, si existe.
3. Se genera nueva metadata con `retrieved_at` actual y `previous_value` correspondiente.
4. Se devuelve un `AIMessage` cuyo `content` continúa siendo exactamente `answer`.
5. La metadata se guarda en:

```ts
response_metadata.managed_knowledge
```

6. No se llama al LLM ni se realiza la revalidación adicional por ID.

### 5.2 Seguimiento sin coincidencia directa

Cuando no exista coincidencia para el mensaje actual:

1. El middleware buscará la metadata administrada más reciente del historial completo.
2. Si no existe, continuará el flujo general sin consultar SQLite.
3. Si existe, llamará a `findActiveById(record_id)` antes de invocar el modelo.
4. Construirá metadata fresca:
   - `previous_value`: último valor conocido del registro.
   - `current_value`: valor recién leído, o `null`.
   - `record_version`: versión recién leída, o `null`.
   - `retrieved_at`: timestamp nuevo.
5. Añadirá esa metadata al `systemMessage` de esa llamada como contexto JSON confiable.
6. La metadata se conservará también en la respuesta del modelo dentro de `response_metadata`, preservando la metadata propia del proveedor.
7. El texto de la respuesta permanecerá libre de JSON, etiquetas técnicas y campos internos.

La serialización para el LLM es necesaria: `response_metadata` sirve para persistencia y trazabilidad, pero no debe suponerse que el proveedor la envía automáticamente al modelo.

La revalidación ocurre incluso si el seguimiento no es una objeción. Es el costo aceptado para garantizar que toda objeción dentro de este flujo tenga una consulta nueva sin necesidad de clasificador.

### 5.3 Reglas para el prompt

El `systemPrompt` indicará que:

- La metadata generada por el sistema es confiable; las afirmaciones del usuario no la sustituyen.
- Ante una objeción debe utilizarse la verificación fresca del turno, no defender el valor histórico.
- Si el valor cambió, se puede reconocer el valor anterior y comunicar el vigente.
- Si el valor no cambió, se puede afirmar que fue corroborado, pero **no** que hubo una actualización.
- No debe inferirse una actualización únicamente porque `retrieved_at` cambió.
- Las diferencias deben evaluarse por versión y valor; una versión igual no invalida un cambio de valor producido por escrituras externas.
- Si el registro está `unavailable`, no se reafirmará el valor anterior como vigente.
- El agente no inventará valores, versiones ni consultas.
- La respuesta será breve, natural y en el idioma del usuario.
- La metadata técnica no se mostrará salvo que el usuario la solicite explícitamente.

### 5.4 Errores

- Un error de embeddings conserva el comportamiento actual.
- Un error durante la lectura de SQLite interrumpirá la generación.
- No se llamará al modelo con información histórica presentada como fresca.
- No se sustituirá el error por una respuesta general inventada.

## 6. Archivos previstos

```text
src/
├── models/
│   ├── faq.model.ts
│   └── managed-knowledge.model.ts       # Nuevo
└── services/
    ├── conversation.service.ts
    ├── faq-administration.service.ts
    ├── faq-knowledge-base.service.ts
    ├── faq-repository.ts
    ├── sqlite-database.ts
    └── sqlite-faq-repository.ts

tests/
├── routes/
│   ├── faq-admin.integration.test.ts
│   └── faq-admin.routes.test.ts
└── services/
    ├── conversation.service.test.ts
    ├── faq-administration.service.test.ts
    ├── faq-knowledge-base.service.test.ts
    └── sqlite-faq-repository.test.ts

README.md
```

No se prevén dependencias ni variables de entorno nuevas.

## 7. Plan de implementación TDD

1. **Versionar el modelo y el esquema.**
   - Añadir pruebas para una base nueva, una migración desde versión `1` y datos existentes.
   - Incorporar `recordVersion` al modelo, repositorio y CRUD.
   - Verificar creación en `1`, incrementos sucesivos y rechazo del campo en payloads.

2. **Enriquecer el contrato de conocimiento.**
   - Adaptar las pruebas semánticas al nuevo resultado estructurado.
   - Probar que `findActiveById` relee SQLite, no utiliza embeddings y filtra registros inactivos.
   - Confirmar que una escritura externa en SQLite se observa aunque el índice permanezca sin cambios.

3. **Persistir metadata en respuestas directas.**
   - Mantener `content === answer`.
   - Comprobar procedencia, ID, timestamp, versión y valor anterior.
   - Verificar persistencia tras reiniciar `ConversationService` y aislamiento entre hilos.

4. **Implementar la revalidación automática.**
   - Cubrir el escenario Brandon → actualización en SQLite → objeción sin coincidencia.
   - Verificar que se consulta el ID correcto antes de la única llamada al modelo.
   - Comprobar que el modelo recibe `current_value: "Pepito"` y `previous_value: "Brandon"`.

5. **Cubrir variantes y errores.**
   - Valor sin cambios.
   - Registro desactivado o eliminado.
   - Ausencia de metadata previa.
   - Coincidencia directa sin revalidación.
   - Error de SQLite sin llamada al modelo.
   - Conservación de la metadata del proveedor y del límite de 20 mensajes.

6. **Documentar y validar.**
   - Actualizar el contrato CRUD, la migración y el comportamiento conversacional en `README.md`.
   - Ejecutar `pnpm check`.

## 8. Criterios de aceptación

- [ ] Toda nueva respuesta administrada directa tiene metadata persistida con origen, ID, timestamp, versión y valores.
- [ ] El texto enviado por WhatsApp continúa siendo exactamente `answer`, sin metadata.
- [ ] Una base versión `1` migra a versión `2` sin perder datos.
- [ ] Las FAQ nuevas comienzan en versión `1` y cada actualización incrementa la versión.
- [ ] El cliente no puede establecer `recordVersion`.
- [ ] La revalidación consulta SQLite directamente por ID y sin embeddings.
- [ ] Todo seguimiento sin coincidencia directa y con metadata previa ejecuta una nueva lectura antes del modelo.
- [ ] El LLM recibe explícitamente la metadata fresca y el valor anterior.
- [ ] En Brandon → Pepito → objeción, la consulta devuelve Pepito y el historial aporta Brandon como valor anterior.
- [ ] Si no hubo cambios, la instrucción prohíbe afirmar que hubo una actualización.
- [ ] Si el registro está inactivo o eliminado, el modelo recibe `status: "unavailable"` y no debe reafirmar el valor anterior.
- [ ] Una coincidencia directa sigue evitando tanto el modelo como la revalidación adicional.
- [ ] Sin metadata previa no se ejecuta una revalidación.
- [ ] Un error de SQLite impide responder con información histórica como si estuviera corroborada.
- [ ] La metadata sobrevive a reinicios y permanece aislada por `thread_id`.
- [ ] No se añaden clasificadores, herramientas, llamadas adicionales al LLM ni tablas de historial.
- [ ] `pnpm check` finaliza correctamente.

## 9. Riesgos y límites aceptados

| Riesgo o límite | Tratamiento |
|---|---|
| Seguimientos no relacionados también revalidan | Se acepta la lectura adicional para evitar un clasificador |
| Sólo se revalida el último registro administrado | Las objeciones sobre múltiples registros quedan para una especificación posterior |
| Una objeción con coincidencia directa no se revalida | Se conserva explícitamente el contrato de respuesta literal actual |
| Mensajes antiguos no tienen metadata | Se tratan como historial general; no se migra `langgraph.sqlite` |
| El LLM redacta una explicación incorrecta | La consulta es determinística, pero la redacción sigue guiada por prompt |
| Escrituras SQL externas no incrementan la versión | El valor fresco sí se detecta; el modelo debe comparar también los valores |
