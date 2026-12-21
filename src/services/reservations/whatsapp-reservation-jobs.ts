import type { PostgresWhatsAppReservationRepository } from './postgres-whatsapp-reservation-repository.js';
import { paymentNoticeParameters } from './whatsapp-reservation.service.js';
import { WhatsAppRequestRejected, type WhatsAppMessageService } from '../whatsapp/whatsapp-message.service.js';

type NoticeSender = Pick<WhatsAppMessageService, 'sendTemplate' | 'sendReservationNotice'>;

export async function sendReservationApproval(
  repository: PostgresWhatsAppReservationRepository, messages: NoticeSender, folio: string,
): Promise<void> {
  await repository.dispatchPaymentNotice(folio, async (notice) => {
    const [reference, articles, amount, deadline] = paymentNoticeParameters(notice);
    try {
      if (notice.channel === 'chat' && notice.chat_open) {
        await messages.sendReservationNotice(notice.destination, [
          notice.introduction,
          `Apartado ${reference}: ${articles}.`,
          `Total: $${amount} MXN.`,
          `Paga antes de ${deadline} (hora de Ciudad de México).`,
          notice.bank_instructions,
          `Envía una imagen o PDF antes del vencimiento con «Folio ${reference}» en el pie.`,
        ].filter(Boolean).join('\n'));
      } else if (notice.template_destination && notice.template_name && notice.template_language) {
        await messages.sendTemplate(notice.template_destination, notice.template_name, notice.template_language, [
          reference, articles.replace(/\s+/g, ' '), amount, deadline, notice.bank_instructions.replace(/\s+/g, ' '),
        ]);
      } else {
        return 'failed';
      }
      return 'sent';
    } catch (error) {
      if (error instanceof WhatsAppRequestRejected) return 'failed';
      throw error;
    }
  });
}

export async function processReservationJobs(
  repository: PostgresWhatsAppReservationRepository,
  messages: NoticeSender,
  onSendFailure: (folio: string) => void,
): Promise<void> {
  await repository.expireBatch();
  for (const { folio } of await repository.pendingNotices()) {
    await sendReservationApproval(repository, messages, folio).catch(() => { onSendFailure(folio); });
  }
}
