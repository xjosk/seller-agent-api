export const webhookReferenceTimeMs = Date.UTC(2026, 11, 20);

export const textMessageWebhook = {
  object: 'whatsapp_business_account',
  entry: [
    {
      id: '102290129340398',
      changes: [
        {
          value: {
            messaging_product: 'whatsapp',
            metadata: {
              display_phone_number: '15550783881',
              phone_number_id: '106540352242922',
            },
            contacts: [
              {
                profile: { name: 'Sheena Nelson' },
                wa_id: '16505551234',
                user_id: 'US.13491208655302741918',
              },
            ],
            messages: [
              {
                from: '16505551234',
                from_user_id: 'US.13491208655302741918',
                id: 'wamid.text-message',
                timestamp: String(webhookReferenceTimeMs / 1000),
                type: 'text',
                text: { body: 'Does it come in another color?' },
              },
            ],
          },
          field: 'messages',
        },
      ],
    },
  ],
} as const;

export const deliveredStatusWebhook = {
  object: 'whatsapp_business_account',
  entry: [
    {
      id: '102290129340398',
      changes: [
        {
          value: {
            messaging_product: 'whatsapp',
            metadata: {
              display_phone_number: '15550783881',
              phone_number_id: '106540352242922',
            },
            statuses: [
              {
                id: 'wamid.outgoing-message',
                status: 'delivered',
                timestamp: '1750263773',
                recipient_id: '16505551234',
              },
            ],
          },
          field: 'messages',
        },
      ],
    },
  ],
} as const;
