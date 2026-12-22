import type {
  PaymentNotice, ReservationNoticeEvent, PostgresWhatsAppReservationRepository,
} from './postgres-whatsapp-reservation-repository.js';
import { paymentNoticeParameters } from './whatsapp-reservation.service.js';
import {
  isWhatsAppDestination, WhatsAppRequestRejected, type WhatsAppMessageService,
} from '../whatsapp/whatsapp-message.service.js';

type NoticeSender = Pick<WhatsAppMessageService, 'sendReservationNotice'>;

export async function sendReservationNotice(
  repository: PostgresWhatsAppReservationRepository, messages: NoticeSender, folio: string,
  event: ReservationNoticeEvent,
): Promise<void> {
  await repository.dispatchPaymentNotice(folio, async (notice) => {
    if (!notice.chat_open || !isWhatsAppDestination(notice.destination)) return 'skipped';
    try {
      if (notice.event_type === 'request_rejected') {
        await messages.sendReservationNotice(
          notice.destination, `Tu solicitud de apartado #${folio} fue rechazada. Motivo: ${notice.custom_text}`,
        );
      } else if (notice.event_type === 'article_unavailable') {
        await messages.sendReservationNotice(notice.destination,
          `No pudimos completar tu solicitud de apartado #${folio}. Ya no están disponibles: ${notice.custom_text}. `
          + 'Vuelve a consultar el catálogo para hacer una nueva solicitud');
      } else {
        const body = notice.event_type === 'payment_authorized'
          ? approvalNotice(notice)
          : `¡Confirmamos tu pago! Tu compra con folio ${folio} quedó confirmada. Gracias por tu compra.`;
        await messages.sendReservationNotice(notice.destination, [body, notice.custom_text].filter(Boolean).join('\n'));
      }
      return 'sent';
    } catch (error) {
      if (error instanceof WhatsAppRequestRejected) return 'failed';
      throw error;
    }
  }, event);
}

function approvalNotice(notice: PaymentNotice): string {
  const [reference, articles, amount, deadline] = paymentNoticeParameters(notice);
  return [
    `Apartado ${reference}: ${articles}.`,
    `Total: $${amount} MXN.`,
    `Paga antes de ${deadline} (hora de Ciudad de México).`,
    `Envía una imagen o PDF antes del vencimiento con «Folio ${reference}» en el pie.`,
  ].join('\n');
}

export async function processReservationJobs(
  repository: PostgresWhatsAppReservationRepository,
  messages: NoticeSender,
  onSendFailure: (folio: string) => void,
): Promise<void> {
  await repository.expireBatch();
  for (const { folio, event_type } of await repository.pendingNotices()) {
    await sendReservationNotice(repository, messages, folio, event_type).catch(() => { onSendFailure(folio); });
  }
  await processReservationConflicts(repository, messages, onSendFailure);
}

export async function processReservationConflicts(
  repository: PostgresWhatsAppReservationRepository,
  messages: NoticeSender,
  onSendFailure: (folio: string) => void,
): Promise<void> {
  await repository.processConflictBatch();
  for (const { folio, event_type } of await repository.pendingNotices(50, true)) {
    await sendReservationNotice(repository, messages, folio, event_type).catch(() => { onSendFailure(folio); });
  }
}
