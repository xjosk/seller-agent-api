import { z } from 'zod';

const whatsAppAttachmentSchema = z.object({
  id: z.string().regex(/^\d+$/),
  caption: z.string().optional(),
});

export const whatsAppMessageSchema = z.object({
  from: z.string().min(1).optional(),
  from_user_id: z.string().min(1).optional(),
  to: z.string().min(1).optional(),
  to_user_id: z.string().min(1).optional(),
  id: z.string().min(1),
  timestamp: z.string().regex(/^\d+$/),
  type: z.string().min(1),
  text: z.object({ body: z.string() }).optional(),
  image: whatsAppAttachmentSchema.optional(),
  document: whatsAppAttachmentSchema.optional(),
  edit: z.object({ original_message_id: z.string().min(1), message: z.unknown() }).optional(),
  revoke: z.object({ original_message_id: z.string().min(1) }).optional(),
  system: z.object({
    type: z.string(),
    user_id: z.string().optional(),
    previous_user_id: z.string().optional(),
    wa_id: z.string().optional(),
  }).optional(),
});

export const whatsAppContactSchema = z.object({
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

export const whatsAppWebhookEnvelopeSchema = z.object({
  object: z.literal('whatsapp_business_account'),
  entry: z.array(z.unknown()),
});

export const whatsAppWebhookEntrySchema = z.object({
  id: z.string().min(1),
  changes: z.array(z.unknown()),
});

export const whatsAppWebhookChangeSchema = z.object({
  field: z.string().min(1),
  value: z.object({
    messaging_product: z.literal('whatsapp'),
    metadata: z.object({ phone_number_id: z.string().min(1), display_phone_number: z.string().optional() }),
    contacts: z.unknown().optional(),
    messages: z.unknown().optional(),
    statuses: z.unknown().optional(),
    message_echoes: z.unknown().optional(),
    history: z.unknown().optional(),
  }),
});

export const whatsAppDeliveryStatusSchema = z.object({
  id: z.string().min(1),
  status: z.string().min(1),
  timestamp: z.string().regex(/^\d+$/),
});

export type WhatsAppAuxiliaryWebhookEvent =
  | { kind: 'BUSINESS_APP' | 'EDIT' | 'REVOKE' | 'SYSTEM' | 'OWN_MESSAGE'; message: WhatsAppMessage }
  | { kind: 'HISTORY' };

export type WhatsAppMessage = z.infer<typeof whatsAppMessageSchema>;
export type WhatsAppContact = z.infer<typeof whatsAppContactSchema>;
export type WhatsAppWebhookPayload = z.infer<typeof whatsAppWebhookSchema>;
export type WhatsAppWebhookEnvelope = z.infer<typeof whatsAppWebhookEnvelopeSchema>;

export type WhatsAppMessageHandler = (message: WhatsAppMessage, contact?: WhatsAppContact) => void | Promise<void>;
