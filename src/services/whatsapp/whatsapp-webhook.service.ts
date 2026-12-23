import {
  whatsAppContactSchema,
  whatsAppDeliveryStatusSchema,
  whatsAppMessageSchema,
  whatsAppWebhookChangeSchema,
  whatsAppWebhookEntrySchema,
  type WhatsAppWebhookEnvelope,
  type WhatsAppAuxiliaryWebhookEvent,
  type WhatsAppMessageHandler,
} from '../../models/whatsapp-webhook.model.js';
import type { WhatsAppPaymentReportService } from './whatsapp-payment-report.service.js';
import type { PostgresWhatsAppConversationControlRepository } from './postgres-whatsapp-conversation-control-repository.js';

const MESSAGE_TIMESTAMP_WINDOW_SECONDS = 120;

export interface ProcessWebhookResult {
  readonly messagesProcessed: number;
}

export interface DurableWhatsAppWebhook {
  readonly repository: Pick<PostgresWhatsAppConversationControlRepository,
    'scope' | 'receiveMessage' | 'receiveDeliveryStatus' | 'receiveAuxiliaryEvent'>;
  readonly hasActiveThread: (threadId: string) => Promise<boolean>;
  readonly wabaId: string;
}

function diagnostic(reason: string): void {
  console.warn(JSON.stringify({ event: 'whatsapp.webhook.ignored', reason }));
}

function items(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  if (value !== undefined) diagnostic('invalid_collection');
  return [];
}

const newMessageTypes = new Set([
  'audio', 'button', 'contacts', 'document', 'image', 'interactive', 'location', 'order',
  'sticker', 'text', 'video',
]);

export class WhatsAppWebhookService {
  constructor(
    private readonly messageHandler: WhatsAppMessageHandler,
    private readonly paymentReports?: Pick<WhatsAppPaymentReportService, 'handle'>,
    private readonly durable?: DurableWhatsAppWebhook,
  ) {}

  async process(payload: WhatsAppWebhookEnvelope): Promise<ProcessWebhookResult> {
    const receivedAtSeconds = Math.floor(Date.now() / 1000);
    let messagesProcessed = 0;

    for (const rawEntry of payload.entry) {
      const entry = whatsAppWebhookEntrySchema.safeParse(rawEntry);
      if (!entry.success) {
        diagnostic('invalid_entry');
        continue;
      }
      for (const rawChange of entry.data.changes) {
        const parsed = whatsAppWebhookChangeSchema.safeParse(rawChange);
        if (!parsed.success) {
          diagnostic('invalid_change');
          continue;
        }
        const change = parsed.data;
        if (this.durable) {
          const { scope } = this.durable.repository;
          if (entry.data.id !== this.durable.wabaId ||
            change.value.metadata.phone_number_id !== scope.phoneNumberId) {
            diagnostic('unauthorized_scope');
            continue;
          }
        }
        if (change.field === 'history') {
          if (items(change.value.history).length || items(change.value.message_echoes).length) {
            await this.receiveAuxiliaryEvent({ kind: 'HISTORY' });
          }
          continue;
        }
        const isEcho = change.field === 'smb_message_echoes';
        if (!isEcho && change.field !== 'messages') {
          diagnostic('unknown_field');
          continue;
        }
        if (!isEcho && this.durable) {
          for (const value of items(change.value.statuses)) {
            const status = whatsAppDeliveryStatusSchema.safeParse(value);
            if (!status.success) {
              diagnostic('invalid_status');
              continue;
            }
            const { id, status: state, timestamp } = status.data;
            await this.durable.repository.receiveDeliveryStatus(id, state, timestamp, status.data);
          }
        }
        const contacts = items(change.value.contacts).flatMap((value) => {
          const parsedContact = whatsAppContactSchema.safeParse(value);
          if (parsedContact.success) return [parsedContact.data];
          diagnostic('invalid_contact');
          return [];
        });
        for (const rawMessage of items(isEcho ? change.value.message_echoes : change.value.messages)) {
          const parsedMessage = whatsAppMessageSchema.safeParse(rawMessage);
          if (!parsedMessage.success) {
            diagnostic('invalid_message');
            continue;
          }
          const message = parsedMessage.data;
          if (message.type === 'edit' || message.type === 'revoke') {
            const edit = message.type === 'edit';
            if (edit ? message.edit : message.revoke) {
              await this.receiveAuxiliaryEvent({ kind: edit ? 'EDIT' : 'REVOKE', message });
            } else diagnostic('missing_original_message');
            continue;
          }
          if (message.type === 'system') {
            await this.receiveAuxiliaryEvent({ kind: 'SYSTEM', message });
            continue;
          }
          if (!newMessageTypes.has(message.type)) {
            diagnostic('unknown_message_type');
            continue;
          }
          if (isEcho) {
            if (message.to || message.to_user_id) await this.receiveAuxiliaryEvent({ kind: 'BUSINESS_APP', message });
            else diagnostic('missing_recipient');
            continue;
          }
          if (!message.from && !message.from_user_id) {
            diagnostic('missing_sender');
            continue;
          }
          if (message.from && message.from === change.value.metadata.display_phone_number) {
            await this.receiveAuxiliaryEvent({ kind: 'OWN_MESSAGE', message });
            continue;
          }
          const timestampOffsetSeconds = Number(message.timestamp) - receivedAtSeconds;
          const contactByUserId = message.from_user_id
            ? contacts.find(({ user_id }) => user_id === message.from_user_id)
            : undefined;
          const contact = contactByUserId ?? contacts.find(({ wa_id, user_id }) =>
            message.from && wa_id === message.from && (!message.from_user_id || !user_id || user_id === message.from_user_id),
          );
          if (this.durable) {
            const paymentAttachment = !!this.paymentReports && (message.type === 'image' || message.type === 'document');
            const eligible = timestampOffsetSeconds <= MESSAGE_TIMESTAMP_WINDOW_SECONDS &&
              (paymentAttachment || timestampOffsetSeconds >= -MESSAGE_TIMESTAMP_WINDOW_SECONDS);
            if (await this.durable.repository.receiveMessage({ message, contact, eligible }, this.durable.hasActiveThread)) {
              messagesProcessed += 1;
            }
            continue;
          }
          if (timestampOffsetSeconds > MESSAGE_TIMESTAMP_WINDOW_SECONDS) continue;
          if (await this.paymentReports?.handle(message)) {
            messagesProcessed += 1;
            continue;
          }
          if (timestampOffsetSeconds < -MESSAGE_TIMESTAMP_WINDOW_SECONDS) continue;
          if (contact) await this.messageHandler(message, contact);
          else await this.messageHandler(message);
          messagesProcessed += 1;
        }
      }
    }

    return { messagesProcessed };
  }

  private async receiveAuxiliaryEvent(event: WhatsAppAuxiliaryWebhookEvent): Promise<void> {
    if (!this.durable) return;
    await this.durable.repository.receiveAuxiliaryEvent(event, this.durable.hasActiveThread);
  }
}
