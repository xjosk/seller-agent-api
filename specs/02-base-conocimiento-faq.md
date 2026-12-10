# SPEC 02 — Base de conocimiento FAQ con búsqueda semántica

> **Estado:** Implementado
> **Depende de:** Ninguna, ignora @01-conversacion-whatsapp-langgraph.md
> **Fecha:** 2026-12-09  
> **Objetivo:** Detectar semánticamente cuándo la consulta de un usuario corresponde a una FAQ administrada y devolver únicamente la respuesta almacenada, sin exponer identificadores, puntuaciones ni metadatos.

## 1. Alcance

### Incluye

- Una abstracción de base de conocimiento independiente del mecanismo de persistencia.
- Una primera implementación basada en un JSON local incluido en el código.
- Validación del JSON durante el arranque mediante Zod.
- Búsqueda semántica mediante embeddings y similitud de coseno.
- Soporte para preguntas alternativas o reformulaciones de una misma FAQ.
- Respuesta directa con el contenido exacto de `answer` cuando exista una coincidencia fiable.
- Conservación del comportamiento conversacional actual cuando no exista coincidencia.
- Integración con LangChain sin añadir una base vectorial.
- Persistencia de las respuestas FAQ en el historial de LangGraph.
- Pruebas sin llamadas reales a OpenAI.

### Fuera del alcance

- Panel de administración o endpoints para crear, editar y eliminar FAQs.
- Persistencia en PostgreSQL u otra base de datos.
- Recarga del JSON en caliente.
- Base de datos vectorial.
- Composición de varias FAQs en una sola respuesta.
- Parafrasear o completar respuestas mediante el LLM.
- Devolver la FAQ, su ID, categoría, fecha o puntuación al cliente.
- Búsqueda utilizando todo el historial: la coincidencia se calculará sobre el mensaje actual.

Esta especificación introduce embeddings exclusivamente para las FAQs. No implementa RAG generalizado ni modifica la memoria SQLite existente. Por tanto, sustituye de forma acotada la exclusión de embeddings recogida en la SPEC 01, sin incorporar bases vectoriales ni otras formas de RAG.

## 2. Modelo de datos

Archivo propuesto:

```text
src/data/faqs.json
```

Estructura:

```json
{
  "faqs": [
    {
      "id": "shipping-delivery-time",
      "question": "¿Cuánto tarda en llegar mi pedido?",
      "answer": "Los pedidos llegan entre 3 y 5 días hábiles después de su confirmación.",
      "alternativeQuestions": [
        "¿En cuántos días recibo mi compra?",
        "¿Cuál es el tiempo de entrega?"
      ],
      "uploadedAt": "2026-12-09T10:00:00.000Z",
      "enabled": true
    },
    {
      "id": "return-policy",
      "question": "¿Cómo puedo devolver un producto?",
      "answer": "Puedes solicitar una devolución dentro de los 30 días posteriores a la entrega.",
      "alternativeQuestions": [
        "Quiero devolver mi compra",
        "¿Cuál es el plazo para devoluciones?"
      ],
      "uploadedAt": "2026-12-09T10:05:00.000Z",
      "enabled": true
    }
  ]
}
```

### Campos

| Campo | Tipo | Uso |
|---|---|---|
| `id` | `string` | Identificador interno, único y estable. Nunca se envía al cliente. |
| `question` | `string` | Pregunta principal utilizada para la búsqueda semántica. |
| `answer` | `string` | Único campo devuelto al cliente cuando hay coincidencia. |
| `alternativeQuestions` | `string[]` | Reformulaciones que mejoran el reconocimiento semántico. Puede estar vacío. |
| `uploadedAt` | `string` | Fecha ISO 8601 de alta de la FAQ. Informativa; no interviene en el ranking. |
| `enabled` | `boolean` | Permite desactivar una FAQ sin eliminarla. |

### Validaciones

- `faqs` debe ser un array; puede estar vacío.
- Los IDs no pueden repetirse.
- `question` y `answer` no pueden estar vacíos.
- Las preguntas alternativas no pueden contener textos vacíos.
- `uploadedAt` debe ser una fecha ISO válida.
- Las FAQs desactivadas no se indexan ni participan en las búsquedas.
- Un JSON inválido impedirá el arranque con un error de configuración, sin aceptar tráfico con datos parcialmente válidos.

## 3. Abstracciones

Se separarán el almacenamiento, la búsqueda semántica y el proveedor de embeddings.

```ts
interface FaqRepository {
  listActive(): Promise<readonly Faq[]>;
}

interface KnowledgeBase {
  findAnswer(question: string): Promise<string | null>;
}

interface FaqEmbeddingModel {
  embedDocuments(texts: readonly string[]): Promise<readonly number[][]>;
  embedQuery(text: string): Promise<readonly number[]>;
}
```

### Responsabilidades

- **`JsonFaqRepository`**: lee y valida el JSON local. Implementa `FaqRepository`.
- **`SemanticFaqKnowledgeBase`**: indexa las preguntas, calcula similitudes y devuelve solamente una respuesta o `null`.
- **Adaptador de embeddings**: implementa `FaqEmbeddingModel` utilizando `OpenAIEmbeddings` de `@langchain/openai`.
- **`ConversationService`**: recibe `KnowledgeBase` como dependencia y la integra en el agente.

Para sustituir posteriormente el JSON por una base de datos solo será necesario crear otro `FaqRepository`. El algoritmo semántico y la integración conversacional permanecerán intactos.

## 4. Indexación y búsqueda semántica

### Inicialización

Antes de aceptar mensajes:

1. Cargar las FAQs activas.
2. Crear un documento de búsqueda por cada pregunta principal y pregunta alternativa.
3. Mantener la relación interna entre cada documento y su FAQ.
4. Calcular todos los embeddings mediante `embedDocuments()`.
5. Conservar los vectores en memoria durante el ciclo de vida del proceso.

Las respuestas y las fechas no se incluirán en los textos indexados, ya que no describen la intención de la pregunta.

### Consulta

Para cada mensaje:

1. Normalizar espacios alrededor del texto, sin alterar la respuesta almacenada.
2. Generar el embedding de la consulta mediante `embedQuery()`.
3. Calcular la similitud de coseno contra todos los vectores indexados.
4. Seleccionar la FAQ con mayor puntuación entre todas sus variantes.
5. Si la puntuación es mayor o igual al umbral configurado, devolver exactamente su `answer`.
6. En caso contrario, devolver `null`.

No se volverán a calcular los embeddings de las FAQs en cada consulta.

### Empates

Si varias FAQs distintas comparten exactamente la mejor puntuación, el resultado se considerará ambiguo y se devolverá `null`, evitando seleccionar una respuesta por su posición en el JSON.

### Umbral

| Variable | Obligatoria | Valor inicial | Uso |
|---|---:|---|---|
| `OPENAI_EMBEDDING_MODEL` | Sí | Ninguno | Modelo utilizado para generar los embeddings de FAQs y consultas. |
| `FAQ_SIMILARITY_THRESHOLD` | No | `0.80` | Puntuación mínima de similitud para aceptar una coincidencia. |

El umbral debe ser un número entre `0` y `1`. El valor `0.80` es únicamente un punto de partida configurable: deberá calibrarse con preguntas reales y contraejemplos, porque no existe un umbral universal válido para todos los modelos y catálogos.

## 5. Integración con el agente

La búsqueda se ejecutará como un **middleware de LangChain**, no como una herramienta opcional del LLM.

Esto permite que:

- Todas las consultas pasen por la base de conocimiento.
- La búsqueda no dependa de que el modelo decida llamar a una herramienta.
- Una coincidencia evite la llamada al modelo conversacional.
- El `AIMessage` generado por el middleware continúe por el flujo del agente y quede registrado por el checkpointer.

Flujo:

```text
Mensaje del usuario
        │
        ▼
Middleware FAQ
        │
        ├── Coincidencia fiable
        │       ├── Crear AIMessage con answer
        │       ├── No llamar a ChatOpenAI
        │       └── Devolver únicamente answer
        │
        └── Sin coincidencia
                └── Continuar con el agente general actual
```

El middleware leerá el último mensaje humano de la petición. Ante una coincidencia devolverá un `AIMessage(answer)`; ante `null`, ejecutará `handler(request)` y mantendrá el comportamiento actual.

La instrucción general del sistema no necesita conocer el contenido de las FAQs.

## 6. Contrato visible para el cliente

Para una FAQ con:

```json
{
  "question": "¿Cuánto tarda en llegar mi pedido?",
  "answer": "Los pedidos llegan entre 3 y 5 días hábiles después de su confirmación."
}
```

Una consulta semánticamente equivalente como:

```text
¿En cuántos días recibo mi compra?
```

Producirá exactamente:

```text
Los pedidos llegan entre 3 y 5 días hábiles después de su confirmación.
```

No se añadirán prefijos como «Según nuestra base de conocimiento», explicaciones de similitud, IDs, fechas ni preguntas relacionadas.

Cuando no haya coincidencia, se mantendrá como decisión inicial el fallback al agente general existente. Una versión estricta que responda únicamente desde la base de conocimiento podría sustituir ese fallback por un mensaje fijo en una especificación posterior.

## 7. Archivos previstos

```text
src/
├── data/
│   └── faqs.json
├── models/
│   └── faq.model.ts
├── services/
│   ├── faq-repository.ts
│   ├── json-faq-repository.ts
│   ├── faq-knowledge-base.service.ts
│   └── conversation.service.ts
└── main.ts

tests/
└── services/
    ├── json-faq-repository.test.ts
    ├── faq-knowledge-base.service.test.ts
    └── conversation.service.test.ts
```

También se actualizarán:

- `.env.example`.
- `README.md`.
- La configuración de build necesaria para que el JSON esté disponible en `dist/`.

No se prevén nuevas dependencias: ya están disponibles LangChain, la integración de OpenAI y Zod.

## 8. Plan de implementación

Todos los pasos seguirán el flujo TDD del proyecto: prueba fallida, implementación mínima y refactorización con las pruebas activas.

1. **Definir el modelo y el repositorio.**
   - Crear esquemas Zod y tipos TypeScript.
   - Añadir el JSON inicial.
   - Implementar carga, validación, IDs únicos y filtrado de FAQs activas.
   - Garantizar que el JSON se incluya en el build.

2. **Implementar la búsqueda semántica.**
   - Añadir el puerto de embeddings y su adaptador OpenAI.
   - Indexar pregunta principal y alternativas durante la inicialización.
   - Implementar similitud de coseno, selección del mejor resultado, umbral y empates.
   - Devolver solamente `answer` o `null`.

3. **Integrar el middleware.**
   - Inyectar `KnowledgeBase` en `ConversationService`.
   - Añadir el middleware que cortocircuita la llamada al modelo cuando encuentra respuesta.
   - Mantener el middleware de los últimos 20 mensajes y el checkpointer SQLite.

4. **Componer la aplicación.**
   - Inicializar el repositorio y los embeddings en `src/main.ts`.
   - Validar las nuevas variables antes de abrir el servidor.
   - Completar la inicialización del índice antes de aceptar tráfico.

5. **Documentar y calibrar.**
   - Explicar el formato JSON y las variables de configuración.
   - Incorporar ejemplos de preguntas equivalentes y consultas que no deben producir coincidencias.
   - Ajustar el umbral con datos representativos sin codificar umbrales específicos por FAQ.

## 9. Criterios de aceptación

- [ ] Una reformulación de una pregunta devuelve la respuesta correcta.
- [ ] Una pregunta alternativa puede producir la mejor coincidencia para su FAQ.
- [ ] La respuesta devuelta es exactamente `answer`, sin metadatos ni texto adicional.
- [ ] Una puntuación inferior al umbral devuelve `null`.
- [ ] Una puntuación igual al umbral se considera coincidencia.
- [ ] Las FAQs desactivadas nunca se devuelven.
- [ ] Un empate exacto entre FAQs distintas no selecciona una respuesta arbitraria.
- [ ] Una base de conocimiento vacía deriva todas las consultas al agente general.
- [ ] Una coincidencia FAQ no llama a `ChatOpenAI`.
- [ ] Una consulta sin coincidencia conserva la respuesta general actual.
- [ ] Los embeddings de las FAQs se calculan una vez durante la inicialización, no en cada mensaje.
- [ ] Las respuestas FAQ quedan disponibles en el historial y sobreviven a un reinicio mediante SQLite.
- [ ] Dos remitentes conservan historiales independientes.
- [ ] JSON inválido, IDs duplicados o fechas incorrectas impiden el arranque.
- [ ] Un error del proveedor de embeddings no se sustituye silenciosamente por una respuesta inventada del modelo general.
- [ ] Los errores técnicos y el contenido completo de las consultas no se envían al cliente.
- [ ] Las pruebas utilizan embeddings deterministas y no necesitan credenciales reales.
- [ ] Las validaciones actuales del webhook y la serialización por remitente permanecen intactas.
- [ ] `pnpm lint`, `pnpm typecheck`, `pnpm test` y `pnpm build` terminan correctamente mediante `pnpm check`.

## 10. Riesgos

| Riesgo | Mitigación |
|---|---|
| Una consulta no relacionada supera el umbral | Umbral configurable y evaluación con contraejemplos. |
| Dos FAQs tratan temas muy parecidos | Preguntas alternativas representativas, detección de empates y revisión del catálogo. |
| Cambia el contenido del JSON | Reiniciar el proceso para reconstruir el índice; no hay hot reload. |
| Una pregunta depende de contexto anterior | En esta versión se busca solamente con el mensaje actual. |
| El proveedor de embeddings no está disponible | Fallo controlado del arranque o del turno, sin fabricar una respuesta FAQ. |
| El catálogo crece considerablemente | Mantener el puerto `FaqRepository`; valorar posteriormente índice persistente o base vectorial. |

## 11. Decisiones adoptadas y descartadas

- **Sí:** una interfaz `FaqRepository`. Desacopla la búsqueda del almacenamiento y permite migrar a una base de datos sin reescribir el servicio semántico.
- **Sí:** JSON local validado durante el arranque. Cubre la primera versión sin introducir infraestructura adicional y evita operar con FAQs mal formadas.
- **Sí:** `OpenAIEmbeddings`. Reutiliza el proveedor y la dependencia ya configurados en el proyecto.
- **Sí:** embeddings precalculados en memoria. El catálogo local es pequeño y no justifica una base vectorial.
- **Sí:** preguntas alternativas. Mejoran la cobertura de reformulaciones sin generar respuestas nuevas.
- **Sí:** middleware con `wrapModelCall`. Garantiza la búsqueda en cada turno y permite responder sin invocar el modelo general.
- **Sí:** devolver `answer` literalmente. Evita paráfrasis, información adicional y alucinaciones sobre una FAQ conocida.
- **Sí:** conservar el fallback conversacional actual. Evita una regresión cuando la consulta no pertenece al catálogo.
- **No:** herramienta opcional invocada por el LLM. La detección de FAQs no debe depender de una decisión no determinista del modelo.
- **No:** base vectorial, panel administrativo, API CRUD ni recarga en caliente. Quedan fuera del alcance de esta versión.
