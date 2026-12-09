import { createApp } from './app.js';

function requiredEnvironmentVariable(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }

  return value;
}

function serverPort(): number {
  const port = Number(process.env['PORT'] ?? '3000');
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('PORT must be an integer between 1 and 65535');
  }

  return port;
}

const port = serverPort();
const app = createApp({
  whatsApp: {
    verifyToken: requiredEnvironmentVariable('WHATSAPP_VERIFY_TOKEN'),
    appSecret: requiredEnvironmentVariable('WHATSAPP_APP_SECRET'),
  },
  onWhatsAppMessage: (message) => {
    console.info(
      JSON.stringify({
        event: 'whatsapp.message.received',
        messageId: message.id,
        messageType: message.type,
        senderId: message.from_user_id ?? message.from ?? null,
      }),
    );
  },
});

app.listen(port, () => {
  console.info(`Server listening on http://localhost:${String(port)}`);
});
