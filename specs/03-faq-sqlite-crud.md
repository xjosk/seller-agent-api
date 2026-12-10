# SPEC 03 — FAQs en SQLite y CRUD administrado por actores

> **Estado:** Implementado  
> **Depende de:** SPEC 02 — Base de conocimiento FAQ con búsqueda semántica  
> **Fecha:** 2026-12-09  
> **Objetivo:** Sustituir el almacenamiento JSON por una base SQLite independiente, incorporar un CRUD HTTP y restringirlo a actores autorizados sin introducir cuentas, sesiones, JWT ni OAuth.

## 1. Alcance

### Incluye

- Una base SQLite propia para las FAQs, separada de los checkpoints de LangGraph.
- Creación automática del esquema durante el arranque.
- Una base inicial vacía, sin datos semilla ni carga desde archivos existentes.
- Un repositorio SQLite que implemente los puertos de persistencia de FAQs.
- Un CRUD HTTP JSON para crear, listar, consultar, modificar y eliminar FAQs.
- Autorización de todos los endpoints administrativos mediante API keys independientes por actor.
- Validación de entradas administrativas mediante Zod.
- Actualización coordinada de SQLite y del índice semántico en memoria después de cada mutación.
- Conservación de la búsqueda semántica, el umbral y la similitud de coseno existentes.
- Respuestas públicas de WhatsApp limitadas exactamente a `answer`.
- Registro estructurado del actor responsable de cada mutación.
- Pruebas unitarias y de integración con SQLite temporal y embeddings deterministas.

### Fuera del alcance

- Datos iniciales o importación de contenido.
- Panel visual de administración.
- Cuentas de usuario, contraseñas, sesiones, cookies, JWT, OAuth o gestión de actores mediante API.
- Roles o permisos diferentes entre actores autorizados.
- Historial de versiones, papelera o restauración de FAQs eliminadas.
- Base vectorial, `sqlite-vec` o persistencia de embeddings.
- Paginación, búsqueda textual administrativa o filtros avanzados.
- Recarga de cambios realizados directamente en SQLite fuera del CRUD.
- Coordinación del índice entre varias réplicas de la aplicación.

La eliminación definitiva se realiza mediante `DELETE`. La desactivación mediante `enabled: false` será la forma de retirar temporalmente una FAQ sin perder su contenido.

## 2. Decisiones principales

- **Base separada:** `./data/knowledge.sqlite`.
- **Conversaciones intactas:** `LANGGRAPH_SQLITE_PATH` y las tablas internas de LangGraph no se modifican.
- **Conexión independiente:** el repositorio de FAQs abre y administra su propia conexión.
- **Driver reutilizado:** `better-sqlite3`, ya presente transitivamente en el proyecto, se declarará como dependencia directa. También se añadirán sus tipos como dependencia de desarrollo.
- **Fuente única:** SQLite será la única fuente de verdad de las FAQs.
- **Administración HTTP:** los endpoints se publicarán bajo `/api/admin/faqs`.
- **Actores autorizados:** cada actor dispondrá de una API key secreta e independiente configurada por entorno.
- **Índice en memoria:** se conservarán los embeddings precalculados y la función `cosineSimilarity` ya utilizada de LangChain.
- **Sin reinicio:** una mutación satisfactoria del CRUD quedará reflejada inmediatamente en la búsqueda.
- **Fallo seguro:** si no puede prepararse o persistirse una mutación completa, se conservarán los datos y el índice anteriores.

Los remitentes de WhatsApp no se consideran actores administradores por su número de teléfono. La administración se realiza exclusivamente mediante las credenciales del CRUD.

## 3. Persistencia SQLite

Nueva configuración:

```dotenv
FAQ_SQLITE_PATH=./data/knowledge.sqlite
ADMIN_API_KEYS=brandon=<token-aleatorio>,operaciones=<otro-token-aleatorio>
```

| Variable | Obligatoria | Valor predeterminado | Uso |
|---|---:|---|---|
| `FAQ_SQLITE_PATH` | No | `./data/knowledge.sqlite` | Ubicación de la base propia de conocimiento. |
| `ADMIN_API_KEYS` | Sí | Ninguno | Actores administradores y sus API keys. |

`LANGGRAPH_SQLITE_PATH` mantendrá su comportamiento actual. El directorio padre de cada base se creará durante el arranque cuando no exista.

### Esquema inicial

```sql
CREATE TABLE faqs (
  id TEXT PRIMARY KEY,
  question TEXT NOT NULL,
  answer TEXT NOT NULL,
  uploaded_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  enabled INTEGER NOT NULL CHECK (enabled IN (0, 1))
);

CREATE TABLE faq_alternative_questions (
  faq_id TEXT NOT NULL,
  position INTEGER NOT NULL,
  question TEXT NOT NULL,
  PRIMARY KEY (faq_id, position),
  FOREIGN KEY (faq_id) REFERENCES faqs(id) ON DELETE CASCADE
);
```

### Reglas de persistencia

- `id` es la clave primaria y permanece inmutable.
- `uploadedAt` se genera en el servidor durante la creación.
- `updatedAt` se genera en el servidor durante la creación y se renueva en cada modificación.
- Las fechas se almacenan como cadenas ISO 8601 en UTC.
- Las preguntas alternativas se almacenan en filas separadas y conservan su orden mediante `position`.
- SQLite representa `enabled` como `0` o `1`; el repositorio lo convierte a booleano.
- La eliminación de una FAQ elimina sus alternativas mediante `ON DELETE CASCADE`.
- Las escrituras que afecten a ambas tablas se ejecutan en una única transacción de `better-sqlite3`.
- Se habilitan `foreign_keys`, WAL y un `busy_timeout` razonable durante la inicialización.
- `PRAGMA user_version` identifica la versión del esquema.
- Una base con una versión de esquema posterior a la soportada impide el arranque.
- La base comienza sin FAQs; el único mecanismo de incorporación es el CRUD.

No se accederá a la conexión ni a las tablas internas de `SqliteSaver`.

## 4. Modelo administrativo

La entidad administrada será:

```json
{
  "id": "shipping-delivery-time",
  "question": "¿Cuánto tarda en llegar mi pedido?",
  "answer": "Los pedidos llegan entre 3 y 5 días hábiles después de su confirmación.",
  "alternativeQuestions": [
    "¿En cuántos días recibo mi compra?"
  ],
  "uploadedAt": "2026-12-09T10:00:00.000Z",
  "updatedAt": "2026-12-09T10:00:00.000Z",
  "enabled": true
}
```

Los IDs y metadatos solo pueden devolverse mediante esta API protegida. El contrato público de WhatsApp no cambia: el usuario recibe únicamente `answer`.

### Esquemas de entrada

**Crear:**

```ts
{
  id: string;
  question: string;
  answer: string;
  alternativeQuestions?: string[];
  enabled?: boolean;
}
```

**Modificar:**

```ts
{
  question?: string;
  answer?: string;
  alternativeQuestions?: string[];
  enabled?: boolean;
}
```

### Validaciones

- `id` debe ser un slug único formado por letras minúsculas, números y guiones, con longitud limitada.
- `question` y `answer` son obligatorios al crear y no pueden estar vacíos.
- Una cadena compuesta únicamente por espacios se considera vacía.
- `alternativeQuestions` es opcional al crear y tiene como valor predeterminado `[]`.
- `enabled` es opcional al crear y tiene como valor predeterminado `true`.
- Las preguntas alternativas no pueden estar vacías ni duplicarse dentro de la misma FAQ.
- Los clientes no pueden establecer `uploadedAt` ni `updatedAt`.
- `id` no puede modificarse.
- Los cuerpos con propiedades desconocidas se rechazan para detectar errores de escritura.
- Una petición `PATCH` debe contener al menos una propiedad modificable.
- Los arrays de preguntas alternativas se reemplazan completamente cuando se incluyen en un `PATCH`.
- El contenido almacenado de `answer` se conserva literalmente; no se parafrasea ni se completa mediante un LLM.
- El tamaño de los cuerpos JSON estará limitado por el router administrativo.

## 5. CRUD HTTP

Todos los endpoints, incluidos los de lectura, requieren autorización.

| Método | Ruta | Resultado |
|---|---|---|
| `GET` | `/api/admin/faqs` | Lista todas las FAQs, activas y desactivadas. |
| `POST` | `/api/admin/faqs` | Crea una FAQ. |
| `GET` | `/api/admin/faqs/:id` | Obtiene una FAQ. |
| `PATCH` | `/api/admin/faqs/:id` | Modifica parcialmente una FAQ. |
| `DELETE` | `/api/admin/faqs/:id` | Elimina definitivamente una FAQ. |

### Listar

```http
GET /api/admin/faqs
Authorization: Bearer <token>
```

Respuesta `200 OK`:

```json
{
  "faqs": [
    {
      "id": "shipping-delivery-time",
      "question": "¿Cuánto tarda en llegar mi pedido?",
      "answer": "Los pedidos llegan entre 3 y 5 días hábiles después de su confirmación.",
      "alternativeQuestions": [],
      "uploadedAt": "2026-12-09T10:00:00.000Z",
      "updatedAt": "2026-12-09T10:00:00.000Z",
      "enabled": true
    }
  ]
}
```

La colección tendrá un orden determinista definido por el repositorio. En esta versión se devuelve la colección completa, sin paginación.

### Crear

```http
POST /api/admin/faqs
Authorization: Bearer <token>
Content-Type: application/json
```

```json
{
  "id": "return-policy",
  "question": "¿Cómo puedo devolver un producto?",
  "answer": "Puedes solicitar una devolución dentro de los 30 días posteriores a la entrega.",
  "alternativeQuestions": [
    "Quiero devolver mi compra"
  ],
  "enabled": true
}
```

Respuesta: `201 Created` con la FAQ completa, incluidas las fechas generadas por el servidor.

### Consultar

```http
GET /api/admin/faqs/return-policy
Authorization: Bearer <token>
```

Respuesta: `200 OK` con la FAQ completa o `404` si no existe.

### Modificar

```http
PATCH /api/admin/faqs/return-policy
Authorization: Bearer <token>
Content-Type: application/json
```

```json
{
  "answer": "Puedes solicitar una devolución dentro de los 15 días posteriores a la entrega.",
  "enabled": true
}
```

Respuesta: `200 OK` con la entidad actualizada. `id` y `uploadedAt` permanecen intactos; `updatedAt` se renueva.

### Eliminar

```http
DELETE /api/admin/faqs/return-policy
Authorization: Bearer <token>
```

Respuesta satisfactoria: `204 No Content`, sin cuerpo.

Para retirar temporalmente una FAQ sin perder sus datos se utilizará `PATCH` con:

```json
{
  "enabled": false
}
```

### Errores

| Situación | HTTP |
|---|---:|
| Token ausente, mal formado o inválido | `401` |
| JSON mal formado o payload inválido | `400` |
| FAQ inexistente | `404` |
| ID duplicado | `409` |
| Cuerpo demasiado grande | `413` |
| No se puede preparar el índice por indisponibilidad de embeddings | `503` |
| Error inesperado | `500` |

Las respuestas de error no incluirán consultas SQL, trazas, tokens, contenido completo de las peticiones ni detalles internos.

## 6. Actores autorizados sin autenticación convencional

Cada actor tendrá un identificador y una API key secreta:

```dotenv
ADMIN_API_KEYS=brandon=<secreto-de-alta-entropia>,operaciones=<otro-secreto>
```

El cliente enviará:

```http
Authorization: Bearer <secreto-de-alta-entropia>
```

### Configuración y validación

- Los tokens se generarán con al menos 32 bytes aleatorios y se representarán en Base64URL.
- Los identificadores de actor admitirán letras minúsculas, números, puntos, guiones y guiones bajos, con longitud limitada.
- Los tokens no contendrán comas ni el delimitador utilizado entre actor y secreto.
- Cada actor debe tener un token diferente.
- No se permiten actores duplicados, tokens duplicados, identificadores vacíos ni secretos débiles.
- Una configuración ausente, vacía o inválida impide el arranque.
- El CRUD nunca queda abierto por omisión.

### Autorización

- El middleware se aplica a todo el router `/api/admin/faqs`, antes de procesar cuerpos JSON o ejecutar operaciones.
- Se exige el esquema `Authorization: Bearer` y un único token válido.
- La comparación utiliza las primitivas criptográficas de Node.js y comparación de tiempo constante.
- Las respuestas `401` son idénticas para token ausente, desconocido, mal formado o inválido.
- Todos los actores configurados tienen permiso completo sobre el CRUD; no se introducen roles en esta versión.
- Para revocar un actor se elimina o sustituye su entrada y se reinicia el proceso.
- Los tokens nunca se transportan en query strings.
- Los tokens no se incluyen en logs, errores ni respuestas.
- La API debe desplegarse detrás de HTTPS.

### Auditoría operativa

Cada mutación satisfactoria registrará un evento estructurado con:

- Actor autenticado.
- Acción: crear, modificar o eliminar.
- `faqId` afectado.
- Fecha del evento.
- Resultado de la operación.

No se registrarán API keys ni cuerpos completos. Los intentos de acceso rechazados pueden registrarse sin identificar el token recibido.

Este mecanismo proporciona identificación, autorización y revocación básica sin cuentas de usuario, contraseñas, cookies, sesiones ni JWT. Como defensa adicional, el despliegue puede limitar estas rutas mediante VPN o allowlist de IPs, pero no será un requisito de la implementación.

## 7. Abstracciones y repositorio

El puerto actual de lectura se mantendrá separado de las operaciones administrativas para que la búsqueda no dependa de métodos de escritura.

```ts
interface FaqRepository {
  listActive(): Promise<readonly Faq[]>;
}

interface FaqAdministrationRepository extends FaqRepository {
  list(): Promise<readonly Faq[]>;
  findById(id: string): Promise<Faq | null>;
  create(faq: Faq): Promise<void>;
  update(faq: Faq): Promise<void>;
  delete(id: string): Promise<void>;
}
```

La forma definitiva de los tipos podrá utilizar comandos específicos de creación y actualización, pero conservará estas responsabilidades.

### Componentes

- **`SqliteFaqRepository`**: implementa consultas y escrituras SQL, transacciones, mapeo de filas y carga ordenada de alternativas.
- **`FaqAdministrationService`**: valida reglas de negocio, genera fechas, serializa mutaciones y coordina persistencia e índice.
- **`FaqAdminAuthService`**: valida la configuración de actores y autoriza los tokens recibidos.
- **`SemanticFaqKnowledgeBase`**: mantiene snapshots inmutables reemplazables y continúa respondiendo `answer` o `null`.
- **`FaqAdminRouter`**: adapta HTTP a los servicios y no contiene SQL ni lógica de embeddings.

`better-sqlite3` se declarará directamente en lugar de depender de que LangGraph lo instale transitivamente. No se reutilizarán internals del checkpointer.

## 8. Sincronización del índice semántico

`SemanticFaqKnowledgeBase` dejará de tratar su índice como inmutable durante todo el proceso. Cada índice publicado seguirá siendo un snapshot inmutable, pero el servicio podrá sustituirlo atómicamente por uno nuevo.

Las mutaciones administrativas se serializarán dentro de la instancia para evitar actualizaciones perdidas y publicaciones fuera de orden.

### Crear o cambiar preguntas

1. Validar payload, duplicados y existencia de la FAQ.
2. Construir el estado candidato.
3. Calcular los embeddings necesarios antes de escribir en SQLite.
4. Preparar un nuevo snapshot completo sin publicarlo.
5. Confirmar la mutación SQLite dentro de una transacción.
6. Publicar el snapshot preparado de forma atómica.
7. Responder al cliente solamente después de completar los pasos anteriores.

### Otros cambios

- **Solo cambia `answer`:** se reutilizan los vectores y se actualizan las entradas con la nueva respuesta.
- **Desactivar o eliminar:** se retiran sus entradas del snapshot sin llamar a OpenAI.
- **Activar:** se generan primero los embeddings necesarios.
- **Modificar una FAQ desactivada:** no se generan embeddings hasta que se active.
- **Crear una FAQ desactivada:** se persiste sin incorporarla al índice.

### Garantías

- Si falla OpenAI, no se modifica SQLite ni el índice.
- Si falla SQLite, no se publica el nuevo índice.
- Mientras se prepara una mutación, WhatsApp sigue utilizando el snapshot anterior completo.
- Después de publicarse, las nuevas búsquedas utilizan el nuevo snapshot.
- No existen estados parcialmente indexados.
- Una mutación no devuelve éxito si la búsqueda todavía utiliza el estado anterior.
- Un reinicio reconstruye el índice desde SQLite, lo que también resuelve una terminación del proceso entre commit y publicación.
- Las escrituras directas en SQLite fuera del CRUD no tienen recarga automática y no están soportadas.

Durante el arranque se cargarán todas las FAQs activas desde SQLite y se calcularán sus embeddings antes de aceptar tráfico, manteniendo el comportamiento de inicialización existente.

## 9. Archivos previstos

```text
src/
├── models/
│   └── faq.model.ts
├── routes/
│   └── faq-admin.routes.ts
├── services/
│   ├── faq-admin-auth.service.ts
│   ├── faq-administration.service.ts
│   ├── faq-knowledge-base.service.ts
│   ├── faq-repository.ts
│   ├── sqlite-database.ts
│   └── sqlite-faq-repository.ts
├── app.ts
└── main.ts

tests/
├── routes/
│   └── faq-admin.routes.test.ts
└── services/
    ├── faq-admin-auth.service.test.ts
    ├── faq-administration.service.test.ts
    ├── faq-knowledge-base.service.test.ts
    └── sqlite-faq-repository.test.ts
```

Archivos que se eliminarán:

```text
src/data/faqs.json
src/services/json-faq-repository.ts
tests/services/json-faq-repository.test.ts
```

También se actualizarán:

- `package.json` y `pnpm-lock.yaml` para declarar el driver y ajustar el build.
- `.env.example` con la nueva configuración.
- `README.md` con el CRUD, ejemplos cURL, seguridad y operación de SQLite.
- La estructura documentada del proyecto.
- Las pruebas existentes que dependan del repositorio JSON.

El build dejará de copiar `src/data` cuando ya no contenga recursos necesarios.

## 10. Plan de implementación

Todos los pasos seguirán el flujo TDD del proyecto: prueba fallida, implementación mínima y refactorización con las pruebas activas.

1. **Preparar persistencia SQLite.**
   - Declarar `better-sqlite3` y sus tipos.
   - Añadir apertura, configuración y versionado del esquema.
   - Implementar el repositorio y las transacciones.
   - Probar persistencia, alternativas, activos, eliminación en cascada y reapertura de la base.

2. **Incorporar actores autorizados.**
   - Implementar el parser estricto de `ADMIN_API_KEYS`.
   - Añadir autorización Bearer con comparación segura.
   - Probar configuración inválida, acceso permitido, acceso rechazado y revocación por configuración.

3. **Implementar el CRUD.**
   - Añadir esquemas Zod para creación y modificación.
   - Implementar el servicio administrativo y el router.
   - Añadir respuestas, códigos HTTP y tratamiento de errores.
   - Proteger todos los endpoints con el mismo middleware.

4. **Coordinar el índice semántico.**
   - Convertir el índice en snapshots reemplazables.
   - Serializar mutaciones y preparar nuevos índices antes del commit.
   - Incorporar reutilización de vectores para cambios que no modifican preguntas.
   - Probar fallos de embeddings, fallos SQLite y operaciones concurrentes.

5. **Componer y limpiar la aplicación.**
   - Inicializar SQLite y los servicios en `src/main.ts`.
   - Registrar el router en `src/app.ts`.
   - Eliminar el repositorio JSON, sus pruebas y `src/data/faqs.json`.
   - Retirar la copia de datos del build.

6. **Documentar y verificar.**
   - Documentar configuración, generación de tokens y ejemplos cURL.
   - Explicar la separación entre `knowledge.sqlite` y `langgraph.sqlite`.
   - Ejecutar `pnpm check` completo.

## 11. Criterios de aceptación

- [ ] La aplicación arranca con una base de conocimiento vacía y sin leer archivos JSON.
- [ ] Las FAQs sobreviven a un reinicio utilizando únicamente `knowledge.sqlite`.
- [ ] La base de LangGraph permanece separada y sin cambios de esquema.
- [ ] Un actor válido puede crear, listar, consultar, modificar y eliminar FAQs.
- [ ] Ningún endpoint administrativo responde sin una API key válida.
- [ ] Todos los endpoints administrativos, incluidos los GET, aplican la misma autorización.
- [ ] Distintos actores tienen tokens independientes y las mutaciones registran el actor correspondiente.
- [ ] Un actor eliminado de la configuración deja de tener acceso después del reinicio.
- [ ] Una configuración de actores ausente o inválida impide el arranque.
- [ ] Una FAQ activa creada mediante el CRUD puede responder consultas semánticas sin reiniciar.
- [ ] Una FAQ desactivada se persiste, pero no participa en la búsqueda.
- [ ] Una modificación de `answer` se refleja literalmente en WhatsApp.
- [ ] Al modificar preguntas, las variantes antiguas dejan de utilizarse y las nuevas participan en la búsqueda.
- [ ] Una FAQ desactivada o eliminada deja de producir coincidencias.
- [ ] Las preguntas alternativas conservan su orden y se eliminan en cascada con su FAQ.
- [ ] `uploadedAt` no cambia durante una modificación y `updatedAt` sí se actualiza.
- [ ] Un ID duplicado devuelve `409` y no modifica el contenido existente.
- [ ] Un payload inválido devuelve `400` y no ejecuta escrituras ni embeddings.
- [ ] Los usuarios de WhatsApp siguen recibiendo únicamente `answer`, sin IDs ni metadatos.
- [ ] Un fallo de embeddings no persiste una mutación ni altera el índice vigente.
- [ ] Un fallo de SQLite no publica cambios en memoria.
- [ ] Desactivar o eliminar una FAQ no requiere llamar al proveedor de embeddings.
- [ ] Las escrituras simultáneas no pierden actualizaciones ni publican índices parciales.
- [ ] Las lecturas concurrentes observan un snapshot anterior o nuevo completo, nunca uno parcial.
- [ ] Los tokens y cuerpos administrativos no aparecen en logs ni respuestas de error.
- [ ] Las pruebas usan SQLite temporal y embeddings deterministas, sin llamadas reales a OpenAI.
- [ ] El webhook, la memoria conversacional y la serialización por remitente permanecen intactos.
- [ ] `pnpm lint`, `pnpm typecheck`, `pnpm test` y `pnpm build` terminan correctamente mediante `pnpm check`.

## 12. Riesgos y mitigaciones

| Riesgo | Mitigación |
|---|---|
| Filtración de una API key | HTTPS, tokens independientes, alta entropía, ausencia en logs y revocación por configuración. |
| Configuración administrativa ausente | Fallo de arranque; nunca habilitar acceso anónimo. |
| SQLite actualizado pero índice antiguo | Preparar el snapshot antes del commit y publicarlo antes de responder. |
| Fallo del proveedor durante una mutación | No persistir el cambio y conservar el índice anterior. |
| Mutaciones concurrentes fuera de orden | Serializar las escrituras administrativas dentro de la instancia. |
| Bloqueos ocasionales de SQLite | WAL, `busy_timeout`, transacciones acotadas y baja frecuencia esperada de escrituras. |
| Eliminación accidental | Respaldos del archivo y uso de `enabled: false` cuando la baja sea reversible. |
| Cambios manuales en SQLite no reflejados | Declarar el CRUD como único mecanismo soportado de escritura. |
| Varias réplicas con índices divergentes | Mantener el despliegue de una sola instancia, igual que con la memoria SQLite actual. |
| Crecimiento considerable del catálogo | Incorporar posteriormente paginación administrativa y evaluar índices persistentes o una base vectorial. |

## 13. Decisiones adoptadas y descartadas

- **Sí:** `knowledge.sqlite` separado de `langgraph.sqlite`. Permite administrar conocimiento y conversaciones con ciclos de vida independientes.
- **Sí:** conexión y tablas propias. Evita acoplamiento con internals de LangGraph.
- **Sí:** `better-sqlite3`. Reutiliza un paquete mantenido ya presente en el árbol de dependencias y ofrece transacciones síncronas bien definidas.
- **Sí:** base inicial vacía y alta mediante CRUD. SQLite es la única fuente de verdad desde el primer arranque.
- **Sí:** API keys por actor. Permiten autorizar y revocar actores sin construir un sistema de cuentas.
- **Sí:** todos los endpoints protegidos. Las lecturas administrativas también exponen contenido y metadatos que no deben ser públicos.
- **Sí:** snapshots inmutables reemplazables. Evitan respuestas basadas en índices parcialmente actualizados.
- **Sí:** cálculo de embeddings antes del commit. Impide persistir contenido que no pueda incorporarse al índice.
- **Sí:** reutilizar vectores para cambios de respuesta y evitar embeddings al desactivar o eliminar. Reduce llamadas innecesarias a OpenAI.
- **No:** autenticación mediante números de WhatsApp. Un remitente no constituye una identidad administrativa para este CRUD.
- **No:** JWT, OAuth, sesiones, roles ni gestión de actores mediante base de datos. Exceden las necesidades actuales.
- **No:** extensiones vectoriales ni persistencia de embeddings. El catálogo continuará buscándose en memoria.
- **No:** escrituras externas con hot reload ni soporte para múltiples réplicas. La aplicación conserva su modelo actual de instancia única.
