# Guía paso a paso: webhook de WhatsApp Cloud API

Esta guía explica todo el recorrido, **desde el registro en Meta hasta recibir el primer mensaje** en el ejemplo implementado en `src/routes/whatsapp-webhook.routes.ts`.

Fuentes oficiales consultadas:

- [Primeros pasos con WhatsApp Cloud API](https://developers.facebook.com/documentation/business-messaging/whatsapp/get-started).
- [Creación de una aplicación de Meta](https://developers.facebook.com/docs/development/create-an-app).
- [Configuración básica y App Secret](https://developers.facebook.com/docs/development/create-an-app/app-dashboard/basic-settings).
- [Visión general de webhooks de WhatsApp](https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/overview).
- [Creación de un endpoint de webhook](https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/create-webhook-endpoint).
- [Referencia del campo `messages`](https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/reference/messages).

## Qué conseguirás

Al terminar la **Parte I** tendrás:

1. Una cuenta de desarrollador de Meta.
2. Una aplicación con el caso de uso de WhatsApp.
3. Una cuenta de WhatsApp Business conectada y un número de prueba.
4. El proyecto ejecutándose en tu equipo.
5. Una URL HTTPS pública para desarrollo.
6. El callback verificado en Meta y la suscripción `messages` activa.
7. Un mensaje entrante recibido y registrado por esta aplicación.

La **Parte II** explica el funcionamiento técnico, las firmas y las pruebas automatizadas.

---

# Parte I — Alta y puesta en funcionamiento desde cero

## Paso 1. Regístrate como desarrollador de Meta

Necesitas una cuenta de Facebook o una cuenta administrada de Meta.

1. Abre la [página de registro de desarrolladores de Meta](https://developers.facebook.com/async/registration/).
2. Inicia sesión.
3. Acepta los términos y completa el registro.
4. Comprueba que puedes acceder al [App Dashboard](https://developers.facebook.com/apps).

Este registro es diferente de crear una cuenta de WhatsApp Business: primero necesitas poder crear y administrar aplicaciones de Meta.

## Paso 2. Crea una aplicación con WhatsApp

En el [App Dashboard](https://developers.facebook.com/apps):

1. Pulsa **Create App / Crear aplicación**.
2. Introduce el nombre de la aplicación y tu correo de contacto.
3. En los casos de uso selecciona **Connect with customers through WhatsApp**.
4. Pulsa **Next**.
5. Selecciona un **Business Portfolio / portafolio empresarial** existente o crea uno.
6. Revisa los requisitos de publicación mostrados por Meta. Es posible que inicialmente no haya ninguno pendiente.
7. Confirma los datos y pulsa **Create app**.

Meta te llevará a una pantalla parecida a:

```text
Use cases
└── Connect with customers through WhatsApp
    └── Quickstart
```

No elijas una aplicación genérica sin caso de uso: la aplicación debe incluir WhatsApp para disponer de sus permisos y herramientas.

## Paso 3. Conecta una cuenta de WhatsApp Business

Dentro del caso de uso de WhatsApp:

1. Abre **Quickstart**.
2. Pulsa **Start using the API**.
3. En **API Setup**, conecta la aplicación a una **Messaging Account**.
4. Selecciona una cuenta existente o pulsa **Create a WhatsApp Business account**.
5. Completa la información del perfil empresarial que solicite Meta.
6. Comprueba que aparezca el identificador de la cuenta conectada.

Si creaste un portafolio empresarial durante el alta, Meta puede haber creado automáticamente una cuenta de mensajería. Verifica la conexión antes de crear otra.

Para estas primeras pruebas se recomienda utilizar el **número de prueba proporcionado por Meta**. Así no necesitas migrar ni modificar tu número actual antes de comprobar que el webhook funciona.

## Paso 4. Envía el mensaje de prueba inicial

En **API Setup**:

1. Pulsa **Generate access token**.
2. En **From**, selecciona el número de prueba de Meta o agrega un número elegible.
3. En **To**, introduce el número desde el que harás las pruebas.
4. Pulsa **Send message**.
5. Comprueba que llegue la plantilla `hello_world` a WhatsApp.
6. **Responde ese mensaje desde WhatsApp.**

La respuesta es importante porque genera un mensaje entrante que posteriormente deberá llegar al webhook.

El token temporal y el `phone_number_id` se utilizan para **enviar** mensajes. Para recibir y validar este webhook solamente necesitas el **App Secret** y tu propio **Verify Token**.

## Paso 5. Configura las credenciales del proyecto

### 5.1 Obtén el App Secret

En el panel de tu aplicación:

1. Abre **Settings → Basic**.
2. Localiza **App Secret**.
3. Muéstralo y cópialo.

No lo publiques, no lo incluyas en el código y no lo confirmes en Git. Si se expone, restáuralo desde la configuración básica de la aplicación.

### 5.2 Crea tu Verify Token

El **Verify Token no lo proporciona Meta**: lo eliges tú. Puedes generar uno seguro con:

```bash
openssl rand -hex 32
```

Utilizarás exactamente el mismo valor en dos lugares:

- `WHATSAPP_VERIFY_TOKEN` dentro de `.env`.
- El campo **Verify token** del panel de Meta.

### 5.3 Completa el archivo `.env`

Desde la raíz del proyecto:

```bash
cp .env.example .env
```

Edita `.env`:

```dotenv
PORT=3000
WHATSAPP_VERIFY_TOKEN=el-token-que-acabas-de-generar
WHATSAPP_APP_SECRET=el-app-secret-de-tu-aplicacion
WHATSAPP_ACCESS_TOKEN=el-token-de-acceso-de-la-consola-de-meta
WHATSAPP_PHONE_NUMBER_ID=el-phone-number-id-de-tu-numero-de-pruebas
WHATSAPP_GRAPH_API_VERSION=v25.0
OPENAI_API_KEY=tu-clave-de-openai
OPENAI_MODEL=el-modelo-de-openai
LANGGRAPH_SQLITE_PATH=./data/langgraph.sqlite
```

El servidor valida todas las credenciales necesarias durante el arranque, incluidos el token de acceso de WhatsApp y las variables de OpenAI.

## Paso 6. Arranca la aplicación y obtén una URL HTTPS

### 6.1 Arranca el servidor local

```bash
pnpm install
pnpm dev
```

En otra terminal comprueba que responde:

```bash
curl http://localhost:3000/health
```

Resultado esperado:

```json
{ "status": "ok" }
```

### 6.2 Expón el servidor mediante ngrok

Meta no puede acceder a `localhost`. Necesitas una URL pública HTTPS con un certificado válido; no admite certificados autofirmados.

Para desarrollo puedes utilizar [ngrok](https://ngrok.com/download):

1. Crea una cuenta en ngrok y obtén tu [authtoken](https://dashboard.ngrok.com/get-started/your-authtoken).
2. Instala y conecta el agente:

   ```bash
   brew install ngrok
   ngrok config add-authtoken TU_AUTHTOKEN_DE_NGROK
   ```

3. Expón el puerto de la aplicación:

   ```bash
   ngrok http 3000
   ```

ngrok mostrará una dirección parecida a:

```text
Forwarding: https://abc123.ngrok-free.app -> http://localhost:3000
```

Tu callback será la URL pública más la ruta del webhook:

```text
https://abc123.ngrok-free.app/webhooks/whatsapp
```

Mantén abiertas simultáneamente las terminales de `pnpm dev` y `ngrok http 3000`. En producción deberás sustituir el túnel por un despliegue HTTPS administrado.

## Paso 7. Configura y verifica el callback en Meta

Vuelve al [App Dashboard](https://developers.facebook.com/apps), selecciona tu aplicación y navega a:

```text
Use cases
→ Connect with customers through WhatsApp
→ Customize
→ Configuration
```

Según la interfaz de tu aplicación, también puede aparecer directamente como **WhatsApp → Configuration**.

1. Localiza la sección **Webhook**.
2. En **Callback URL**, introduce la URL pública completa:

   ```text
   https://abc123.ngrok-free.app/webhooks/whatsapp
   ```

3. En **Verify token**, escribe exactamente el valor de `WHATSAPP_VERIFY_TOKEN`.
4. Pulsa **Verify and save / Verificar y guardar**.

Al guardar, Meta enviará una petición parecida a:

```http
GET /webhooks/whatsapp
  ?hub.mode=subscribe
  &hub.challenge=1158201444
  &hub.verify_token=TU_TOKEN
```

La aplicación comprobará el modo y el token, y responderá con HTTP 200 y el challenge sin modificaciones:

```text
1158201444
```

Si Meta acepta esa respuesta, el callback quedará verificado.

## Paso 8. Suscríbete a `messages`

Después de guardar el callback:

1. Localiza **Webhook fields**.
2. Busca **`messages`**.
3. Activa la suscripción.

El campo `messages` incluye tanto los mensajes entrantes como los estados de mensajes salientes. Sin esta suscripción, el endpoint puede estar correctamente verificado pero no recibirás esos eventos.

## Paso 9. Recibe el primer mensaje

1. Comprueba que `pnpm dev` y ngrok siguen ejecutándose.
2. Desde WhatsApp, escribe un mensaje al número de prueba conectado a la aplicación.
3. Observa la terminal donde arrancaste el proyecto.

Para un mensaje entrante verás un evento parecido a:

```json
{
  "event": "whatsapp.message.received",
  "messageId": "wamid...",
  "messageType": "text",
  "senderId": "US..."
}
```

También puedes enviar una notificación de prueba desde el panel de configuración de Meta.

El ejemplo actual:

- Verifica la firma del evento.
- Valida su estructura.
- Registra identificadores y tipo de mensaje, no su contenido.
- Reconoce los estados de entrega con HTTP 200.
- **Contesta automáticamente mediante OpenAI y LangChain cuando recibe texto.**
- Responde con un mensaje fijo a contenido no textual, sin llamar a OpenAI.
- Conserva el historial por remitente en SQLite y limita el contexto del modelo a los últimos 20 mensajes.

Para probar la respuesta, escribe desde WhatsApp al número de prueba. El envío requiere configurar un token de acceso y el `phone_number_id`; una notificación genérica del panel puede no representar un mensaje entrante real al que se pueda contestar.

---

# Parte II — Funcionamiento técnico y ejemplos

## 1. Entender el flujo

Meta utiliza el mismo callback de dos maneras:

1. **`GET /webhooks/whatsapp`**: al guardar o editar el callback, Meta envía `hub.mode`, `hub.verify_token` y `hub.challenge`. El servidor comprueba el token y devuelve el challenge con HTTP 200.
2. **`POST /webhooks/whatsapp`**: cuando ocurre un evento suscrito, Meta envía JSON y el encabezado `X-Hub-Signature-256`. El servidor valida la firma HMAC-SHA256 con el **App Secret**, procesa el evento y contesta HTTP 200.

Para mensajes entrantes se debe suscribir el campo **`messages`**. La aplicación necesita el permiso `whatsapp_business_messaging` para webhooks de mensajes.

> Recibir webhooks y enviar mensajes son operaciones distintas. Después de validar el evento, este ejemplo realiza una petición aparte a la API de mensajes usando un token de acceso y el `phone_number_id`.

## 2. Instalar y configurar el proyecto

Requisitos: Node.js 22 o superior y pnpm 12.

```bash
pnpm install
cp .env.example .env
```

Configura `.env`:

```dotenv
PORT=3000
WHATSAPP_VERIFY_TOKEN=un-token-largo-aleatorio-elegido-por-ti
WHATSAPP_APP_SECRET=el-app-secret-real-de-meta
WHATSAPP_ACCESS_TOKEN=el-token-de-acceso-de-la-consola-de-meta
WHATSAPP_PHONE_NUMBER_ID=el-phone-number-id-de-tu-numero-de-pruebas
WHATSAPP_GRAPH_API_VERSION=v25.0
OPENAI_API_KEY=tu-clave-de-openai
OPENAI_MODEL=el-modelo-de-openai
LANGGRAPH_SQLITE_PATH=./data/langgraph.sqlite
```

- `WHATSAPP_VERIFY_TOKEN`: lo inventas tú. Debe ser aleatorio y se copiará después en el panel de Meta.
- `WHATSAPP_APP_SECRET`: se obtiene de la configuración básica de tu aplicación en Meta. No es el token de acceso de WhatsApp.
- `WHATSAPP_ACCESS_TOKEN`: token mostrado en la consola de API de WhatsApp. El token temporal de pruebas caduca y deberás reemplazarlo cuando ocurra.
- `WHATSAPP_PHONE_NUMBER_ID`: identificador del número remitente, no su número telefónico visible.
- `WHATSAPP_GRAPH_API_VERSION`: versión de Graph API utilizada para el envío; el valor predeterminado es `v25.0`.
- `OPENAI_API_KEY`: clave obligatoria para autenticar las solicitudes a OpenAI.
- `OPENAI_MODEL`: identificador obligatorio del modelo utilizado por `ChatOpenAI`.
- `LANGGRAPH_SQLITE_PATH`: archivo de checkpoints; el valor predeterminado es `./data/langgraph.sqlite`, relativo al directorio de trabajo del proceso.

No confirmes `.env` en Git. El repositorio ya lo excluye mediante `.gitignore`.

Arranca el entorno de desarrollo:

```bash
pnpm dev
```

## 3. Exponer un endpoint HTTPS

Meta necesita una URL pública con un certificado TLS/SSL válido; no admite certificados autofirmados.

En desarrollo puedes publicar el puerto local `3000` mediante un túnel HTTPS. En producción debes desplegar el servicio detrás de un dominio HTTPS administrado.

Supongamos que la URL pública resultante es:

```text
https://agente.midominio.com
```

El callback será:

```text
https://agente.midominio.com/webhooks/whatsapp
```

## 4. Probar la verificación GET localmente

Con el servidor activo:

```bash
curl --get 'http://localhost:3000/webhooks/whatsapp' \
  --data-urlencode 'hub.mode=subscribe' \
  --data-urlencode 'hub.verify_token=un-token-largo-aleatorio-elegido-por-ti' \
  --data-urlencode 'hub.challenge=1158201444'
```

Respuesta esperada, con HTTP 200 y contenido de texto:

```text
1158201444
```

Si el token o `hub.mode` no coinciden, la respuesta es HTTP 403:

```json
{ "error": "Webhook verification failed" }
```

El código correspondiente hace tres comprobaciones:

```ts
if (mode !== 'subscribe' || verifyToken !== config.verifyToken || !challenge) {
  response.status(403).json({ error: 'Webhook verification failed' });
  return;
}

response.status(200).type('text/plain').send(challenge);
```

## 5. Configurar el callback en Meta

1. Abre [App Dashboard](https://developers.facebook.com/apps) y selecciona tu aplicación.
2. Entra en **WhatsApp → Configuration**. Si tu aplicación usa el caso de uso **Connect with customers through WhatsApp**, entra en **Use cases → Customize → Configuration**.
3. En **Callback URL**, escribe tu URL pública, por ejemplo:

   ```text
   https://agente.midominio.com/webhooks/whatsapp
   ```

4. En **Verify token**, escribe exactamente el mismo valor de `WHATSAPP_VERIFY_TOKEN`.
5. Guarda. Meta hará el `GET` de verificación; debe recibir HTTP 200 y el challenge sin modificaciones.
6. Suscríbete al campo **`messages`**.
7. Envía una notificación de prueba desde el panel o escribe un mensaje al número de WhatsApp registrado en Cloud API.

Si no llegan eventos, revisa que el endpoint sea accesible, que la suscripción `messages` esté activa y que la aplicación esté en modo **Live** cuando el evento lo requiera.

## 6. Validar la firma del POST

Meta calcula la firma usando el cuerpo JSON **original, byte por byte**, y el App Secret:

```text
X-Hub-Signature-256: sha256=<HMAC-SHA256_DEL_CUERPO>
```

Por eso esta ruta utiliza `express.raw()` y no convierte el cuerpo a JSON antes de validar:

```ts
router.post(
  '/',
  express.raw({ type: 'application/json', limit: '3mb' }),
  receiveWebhook,
);
```

Después, `src/services/whatsapp-signature.service.ts`:

1. Exige el prefijo `sha256=` y un hash hexadecimal de 64 caracteres.
2. Calcula otro HMAC-SHA256 sobre el `Buffer` recibido.
3. Compara ambos valores con `timingSafeEqual`.
4. Rechaza una firma ausente o incorrecta con HTTP 401.

Parsear y volver a serializar el JSON antes de calcular el HMAC puede cambiar espacios o el orden de las propiedades y producir una firma distinta.

## 7. Ejemplo completo de recepción

### Identificación del remitente y del número empresarial

- El teléfono del remitente, cuando está disponible, aparece en `messages[].from`.
- Meta recomienda usar `messages[].from_user_id` —el identificador de usuario con alcance comercial o BSUID— para identificar al usuario, porque `from` puede omitirse cuando utiliza un nombre de usuario.
- `metadata.phone_number_id` identifica el número empresarial que recibe el evento.

### Payload y firma de prueba

El siguiente ejemplo usa Bash y OpenSSL para firmar exactamente el mismo cuerpo que se enviará. Sustituye el secreto y el token por los de tu `.env`:

```bash
WHATSAPP_APP_SECRET='el-app-secret-real-de-meta'

BODY='{"object":"whatsapp_business_account","entry":[{"id":"102290129340398","changes":[{"value":{"messaging_product":"whatsapp","metadata":{"display_phone_number":"15550783881","phone_number_id":"106540352242922"},"messages":[{"from":"16505551234","from_user_id":"US.13491208655302741918","id":"wamid.example","timestamp":"1749416383","type":"text","text":{"body":"Hola, busco un celular"}}]},"field":"messages"}]}]}'

SIGNATURE="sha256=$(printf '%s' "$BODY" | openssl dgst -sha256 -hmac "$WHATSAPP_APP_SECRET" -r | awk '{print $1}')"

curl --request POST 'http://localhost:3000/webhooks/whatsapp' \
  --header 'Content-Type: application/json' \
  --header "X-Hub-Signature-256: $SIGNATURE" \
  --data-binary "$BODY"
```

Respuesta esperada:

```json
{
  "status": "received",
  "messagesProcessed": 1
}
```

El manejador inicial imprime un evento estructurado sin registrar el contenido del mensaje:

```json
{
  "event": "whatsapp.message.received",
  "messageId": "wamid.example",
  "messageType": "text",
  "senderId": "US.13491208655302741918"
}
```

## 8. Procesar mensajes y estados

El esquema de `src/models/whatsapp-webhook.model.ts` valida la estructura desconocida recibida y genera tipos TypeScript mediante `z.infer`.

`WhatsAppWebhookService` recorre todas las entradas, cambios y mensajes. Cada mensaje se entrega a `onWhatsAppMessage`.

Un evento con `statuses`, por ejemplo un mensaje saliente entregado, se acepta con HTTP 200 y devuelve:

```json
{
  "status": "received",
  "messagesProcessed": 0
}
```

Así se evita confundir una actualización de estado con un nuevo mensaje de cliente.

### Flujo conversacional

Para cada mensaje de texto, `WhatsAppConversationService` deriva un hilo `whatsapp:${from_user_id ?? from}` y solicita una respuesta a un agente de LangChain construido con `ChatOpenAI`, sin herramientas externas. La respuesta se envía mediante WhatsApp Cloud API. Los mensajes sin texto procesable reciben exactamente `Por ahora solo puedo responder mensajes de texto.` y no modifican el historial.

LangGraph guarda los checkpoints en el archivo configurado por `LANGGRAPH_SQLITE_PATH`. El directorio y las tablas se inicializan antes de aceptar tráfico, y una nueva instancia puede recuperar las conversaciones usando el mismo archivo. Cada llamada al modelo incluye como máximo los últimos 20 mensajes del hilo; la instrucción del sistema no cuenta dentro del límite.

Los turnos del mismo remitente se serializan en memoria, mientras que remitentes diferentes pueden procesarse en paralelo. Esta coordinación y el archivo SQLite limitan la solución a **una sola instancia** de la aplicación. El directorio `data/` está excluido de Git y debe almacenarse de forma persistente y segura.

Los errores de generación o envío se registran sin contenido del mensaje ni detalles técnicos para el usuario, y el webhook se reconoce. **Los webhooks duplicados todavía pueden producir respuestas duplicadas y añadir turnos repetidos al historial**, ya que no se deduplica por `messages[].id`.

## 9. Ejecutar las pruebas TDD

```bash
pnpm test
pnpm typecheck
pnpm lint
pnpm build
```

O ejecuta todo:

```bash
pnpm check
```

Las pruebas cubren:

- Verificación correcta e incorrecta del callback.
- Firma válida, ausente, mal formada y cuerpo alterado.
- JSON inválido y payload que no cumple el contrato.
- Mensajes entrantes y estados de entrega.
- Reenvío del mensaje al servicio.

El orden TDD utilizado fue:

1. **Red:** pruebas creadas antes que `src`; fallaron porque los módulos no existían.
2. **Green:** implementación mínima hasta pasar todas las pruebas.
3. **Refactor:** tipado estricto, lint sin `any`, separación por responsabilidades y documentación.

## 10. Diagnóstico rápido

| Problema | Qué revisar |
|---|---|
| Meta no puede guardar el callback | ngrok está activo, la URL es HTTPS, termina en `/webhooks/whatsapp` y `pnpm dev` está ejecutándose |
| La verificación devuelve HTTP 403 | El valor de **Verify token** en Meta coincide exactamente con `WHATSAPP_VERIFY_TOKEN`; no debe tener espacios adicionales |
| Un POST devuelve HTTP 401 | `WHATSAPP_APP_SECRET` corresponde al App Secret de la misma aplicación que envía el evento |
| El callback se guarda, pero no llegan mensajes | La suscripción al campo `messages` está activa y escribes al número conectado a esa aplicación |
| No ves ningún evento en la terminal | Estás generando un mensaje entrante desde WhatsApp; una llamada a `/health` no crea un evento de WhatsApp |
| ngrok cambió de dominio | Actualiza la **Callback URL** en Meta y vuelve a verificarla |
| Todo funcionaba y dejó de llegar | `pnpm dev` y ngrok siguen abiertos, el túnel apunta al puerto `3000` y el modo de la aplicación permite el evento |
| No recibes una respuesta automática en WhatsApp | Revisa el evento `whatsapp.message.reply.failed` en la terminal, el token de acceso, el `phone_number_id` y que el destinatario esté autorizado en el modo de pruebas |

## 11. Consideraciones antes de producción

- **Respuesta rápida:** el ejemplo procesa en la misma petición. Para trabajo pesado, valida y guarda el evento, encólanlo y responde 200 sin esperar a la lógica comercial.
- **Idempotencia:** Meta reintenta entregas que no reciben HTTP 200, con frecuencia decreciente durante un máximo de 7 días. Persiste `messages[].id` o el identificador aplicable y descarta duplicados.
- **Persistencia:** no existe una API para recuperar el histórico de webhooks. Guarda los eventos necesarios de forma segura.
- **Lotes:** Meta puede agrupar hasta 1000 actualizaciones en un POST; el servicio ya recorre todos los `entry`, `changes` y `messages`.
- **Tamaño:** el límite configurado es 3 MB, el máximo indicado por la documentación.
- **Secretos:** nunca registres App Secret, tokens ni credenciales. Rota cualquier secreto que se haya expuesto.
- **Privacidad:** evita registrar contenido completo y datos personales salvo necesidad justificada; define retención y acceso.
- **Errores:** una respuesta distinta de 200 provoca reintentos. Distingue errores definitivos de fallos temporales para no crear bucles de procesamiento.
- **Identidad:** utiliza BSUID (`from_user_id`) como identificador principal; no dependas únicamente del teléfono.
