import type {
  PaymentNotice, ReservationNoticeEvent, PostgresWhatsAppReservationRepository,
} from './postgres-whatsapp-reservation-repository.js';
import { paymentNoticeParameters } from './whatsapp-reservation.service.js';
import {
  isWhatsAppDestination, WhatsAppRequestRejected, type WhatsAppMessageService,
} from '../whatsapp/whatsapp-message.service.js';

interface NoticeSender {
  readonly sendReservationNotice: (
    ...args: Parameters<WhatsAppMessageService['sendReservationNotice']>
  ) => ReturnType<WhatsAppMessageService['sendReservationNotice']> | Promise<void>;
}

export async function sendReservationNotice(
  repository: PostgresWhatsAppReservationRepository, messages: NoticeSender, folio: string,
  event: ReservationNoticeEvent,
): Promise<void> {
  await repository.dispatchPaymentNotice(folio, async (notice) => {
    if (!notice.chat_open || !isWhatsAppDestination(notice.destination)) return 'skipped';
    try {
      let body: string;
      if (notice.event_type === 'request_rejected') {
        body = `Tu solicitud de apartado #${folio} fue rechazada. Motivo: ${notice.custom_text}`;
      } else if (notice.event_type === 'article_unavailable') {
        body = `No pudimos completar tu solicitud de apartado #${folio}. Ya no están disponibles: ${notice.custom_text}. `
          + 'Vuelve a consultar el catálogo para hacer una nueva solicitud';
      } else {
        const text = notice.event_type === 'payment_authorized'
          ? approvalNotice(notice)
          : `¡Confirmamos tu pago! Tu compra con folio ${folio} quedó confirmada. Gracias por tu compra.`;
        body = [text, notice.custom_text].filter(Boolean).join('\n');
      }
      const externalId = await messages.sendReservationNotice(notice.destination, body);
      return { body, externalId: externalId ?? null };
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
    `Envía el comprobante como foto JPEG o PNG de hasta 5 MB antes del vencimiento y escribe «Folio ${reference}» en el pie de foto.`,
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
