import type { PostgresWhatsAppReservationRepository } from './postgres-whatsapp-reservation-repository.js';
import { paymentNoticeParameters } from './whatsapp-reservation.service.js';
import type { WhatsAppMessageService } from '../whatsapp/whatsapp-message.service.js';

export interface ReservationPaymentConfiguration {
  readonly bankInstructions: string;
  readonly template?: { readonly name: string; readonly language: string };
}

export async function processReservationJobs(
  repository: PostgresWhatsAppReservationRepository,
  messages: Pick<WhatsAppMessageService, 'sendTemplate'>,
  onSendFailure: (folio: string, error: unknown) => void,
  payments?: ReservationPaymentConfiguration,
): Promise<void> {
  await repository.expireBatch();
  if (!payments?.template) return;
  const { name, language } = payments.template;
  const dispatch = async (folio: string) => {
    try {
      await repository.dispatchPaymentNotice(folio, 'template', (notice) => {
        if (!notice.phone_number) throw new Error('Missing recipient for payment template');
        return messages.sendTemplate(notice.phone_number, name, language, [
          ...paymentNoticeParameters(notice), payments.bankInstructions,
        ]);
      });
    } catch (error) {
      onSendFailure(folio, error);
    }
  };

  for (const { folio } of await repository.pendingTemplateNotices()) await dispatch(folio);
  for await (const folio of repository.promoteWaitlist()) await dispatch(folio);
}
