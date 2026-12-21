import { z } from 'zod';

const whatsAppAttachmentSchema = z.object({
  id: z.string().regex(/^\d+$/),
  caption: z.string().optional(),
});

const whatsAppMessageSchema = z.object({
  from: z.string().min(1).optional(),
  from_user_id: z.string().min(1).optional(),
  id: z.string().min(1),
  timestamp: z.string().regex(/^\d+$/),
  type: z.string().min(1),
  text: z.object({ body: z.string() }).optional(),
  image: whatsAppAttachmentSchema.optional(),
  document: whatsAppAttachmentSchema.optional(),
});

const whatsAppContactSchema = z.object({
  profile: z.object({ name: z.string().optional() }).optional(),
  wa_id: z.string().min(1).optional(),
  user_id: z.string().min(1).optional(),
});

const whatsAppChangeValueSchema = z.object({
  messaging_product: z.literal('whatsapp'),
  metadata: z.object({
    display_phone_number: z.string().min(1),
    phone_number_id: z.string().min(1),
  }),
  contacts: z.array(whatsAppContactSchema).optional(),
  messages: z.array(whatsAppMessageSchema).optional(),
  statuses: z.array(z.unknown()).optional(),
});

export const whatsAppWebhookSchema = z.object({
  object: z.literal('whatsapp_business_account'),
  entry: z.array(
    z.object({
      id: z.string().min(1),
      changes: z.array(
        z.object({
          field: z.string().min(1),
          value: whatsAppChangeValueSchema,
        }),
      ),
    }),
  ),
});

export type WhatsAppMessage = z.infer<typeof whatsAppMessageSchema>;
export type WhatsAppContact = z.infer<typeof whatsAppContactSchema>;
export type WhatsAppWebhookPayload = z.infer<typeof whatsAppWebhookSchema>;

export type WhatsAppMessageHandler = (message: WhatsAppMessage, contact?: WhatsAppContact) => void | Promise<void>;
