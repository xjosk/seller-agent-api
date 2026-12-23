import { randomUUID } from 'node:crypto';
import { fileTypeFromBuffer } from 'file-type';
import sharp from 'sharp';
import { reservationFolioSchema } from '../../models/reservation-admin.model.js';
import type { WhatsAppMessage } from '../../models/whatsapp-webhook.model.js';
import { MAX_IMAGE_FILE_BYTES, MAX_INPUT_PIXELS } from '../articles/images/article-image-processor.js';
import { InvalidWhatsAppMediaError, type WhatsAppMessageService } from './whatsapp-message.service.js';
import { queryRows, withTransaction, type PostgresPool } from '../database/postgres-database.js';
import { currentWhatsAppAgentTurn, WhatsAppAgentTurnCancelled, whatsappBusinessAction } from './whatsapp-agent-jobs.js';

export type EvidenceMediaType = 'image/jpeg' | 'image/png' | 'application/pdf';
export type ReportOutcome = 'payment_review' | 'reconciliation_required';

export interface PaymentReportIdentity {
  readonly senderId: string;
  readonly folio: string;
  readonly messageId: string;
}

export interface WhatsAppPaymentReports {
  lookup(identity: PaymentReportIdentity): Promise<{ outcome?: ReportOutcome } | undefined>;
  record(identity: PaymentReportIdentity, evidenceKey: string, mediaType: EvidenceMediaType, receivedAt?: Date):
    Promise<{ outcome: ReportOutcome; evidenceKey: string } | undefined>;
  referencesEvidence(evidenceKey: string): Promise<boolean>;
}

export interface PrivatePaymentEvidence {
  upload(key: string, body: Buffer, mediaType: EvidenceMediaType): Promise<void>;
  delete(key: string): Promise<void>;
}

const reportReplies: Record<ReportOutcome, string> = {
  payment_review: 'Recibimos tu comprobante. El pago está pendiente de revisión.',
  reconciliation_required: 'Registramos tu comprobante para conciliación.',
};
const unknownFolio = 'No encontramos ese folio para tu cuenta.';

async function detectEvidence(body: Buffer, type: string): Promise<EvidenceMediaType> {
  try {
    const mediaType = (await fileTypeFromBuffer(body))?.mime;
    if (type === 'document' && mediaType === 'application/pdf') return mediaType;
    if (type === 'image' && (mediaType === 'image/jpeg' || mediaType === 'image/png')) {
      await sharp(body, { failOn: 'error', limitInputPixels: MAX_INPUT_PIXELS }).raw().toBuffer();
      return mediaType;
    }
  } catch {
    throw new InvalidWhatsAppMediaError('Invalid payment evidence');
  }
  throw new InvalidWhatsAppMediaError('Unsupported payment evidence');
}

export class WhatsAppPaymentReportService {
  constructor(
    private readonly messages: Pick<WhatsAppMessageService, 'downloadMedia' | 'sendTextReply'>,
    private readonly reports: WhatsAppPaymentReports,
    private readonly evidence: PrivatePaymentEvidence,
  ) {}

  async reconcileAgentEvidence(pool: PostgresPool): Promise<void> {
    await withTransaction(pool, async (client) => {
      const [attempt] = await queryRows<{ jobId: string; conversationId: string; key: string }>(client, `
        SELECT a.job_id AS "jobId", j.conversation_id AS "conversationId", a.result->>'value' AS key
        FROM whatsapp_agent_attempts a JOIN whatsapp_agent_jobs j ON j.id = a.job_id
        WHERE a.action_key = 'payment:evidence-key' AND a.state = 'CONFIRMED'
          AND j.state IN ('CANCELLED', 'FAILED', 'DONE')
          AND a.updated_at < now() - interval '5 minutes'
        ORDER BY a.updated_at LIMIT 1 FOR UPDATE OF a SKIP LOCKED
      `);
      if (!attempt) return;
      const [lock] = await queryRows<{ acquired: boolean }>(client,
        'SELECT pg_try_advisory_xact_lock($1::bigint) AS acquired', [attempt.conversationId]);
      if (!lock?.acquired) return;
      if (!await this.reports.referencesEvidence(attempt.key)) await this.evidence.delete(attempt.key);
      await client.query(`
        UPDATE whatsapp_agent_attempts SET action_key = 'payment:evidence-reconciled'
        WHERE job_id = $1 AND action_key = 'payment:evidence-key'
      `, [attempt.jobId]);
    });
  }

  async handle(message: WhatsAppMessage): Promise<boolean> {
    if (message.type !== 'image' && message.type !== 'document') return false;
    const media = message.type === 'image' ? message.image : message.document;
    const turn = currentWhatsAppAgentTurn();
    const senderId = turn
      ? turn.legacySenderId ?? `conversation:${turn.conversationId}`
      : message.from_user_id ?? message.from;
    const folio = reservationFolioSchema.safeParse(media?.caption?.trim().match(/^folio\s+(\d+)$/i)?.[1]);
    if (!senderId) return true;
    if (!media || !folio.success) {
      await this.messages.sendTextReply(message, 'Adjunta la imagen o el PDF con el texto «Folio 123», usando tu folio.');
      return true;
    }

    const identity = { senderId, folio: folio.data, messageId: message.id };
    const lookup = await this.reports.lookup(identity).catch(() => {
      throw new Error('Payment evidence processing failed (lookup)');
    });
    if (!lookup || lookup.outcome) {
      await this.messages.sendTextReply(message, lookup?.outcome ? reportReplies[lookup.outcome] : unknownFolio);
      return true;
    }

    let reply: string;
    let stage = 'download';
    try {
      await turn?.check();
      const body = await this.messages.downloadMedia(media.id, MAX_IMAGE_FILE_BYTES);
      const mediaType = await detectEvidence(body, message.type);
      const allocateKey = () => Promise.resolve(`payments/${randomUUID()}`);
      const key = turn ? await withTransaction(turn.pool, (client) =>
        whatsappBusinessAction(client, 'payment:evidence-key', allocateKey)) : await allocateKey();
      let attached = false;
      try {
        stage = 'storage';
        await turn?.check();
        await this.evidence.upload(key, body, mediaType);
        stage = 'persistence';
        const sentAt = new Date(Number(message.timestamp) * 1000);
        const receivedAt = Number.isFinite(sentAt.getTime()) ? sentAt : undefined;
        const result = await this.reports.record(identity, key, mediaType, receivedAt);
        attached = result?.evidenceKey === key;
        reply = result ? reportReplies[result.outcome] : unknownFolio;
      } finally {
        // Check the committed reference before deleting after an uncertain database result.
        if (!attached) {
          try {
            if (!await this.reports.referencesEvidence(key)) await this.evidence.delete(key);
          } catch {
            console.error('Payment evidence processing failed (cleanup)');
          }
        }
      }
    } catch (error) {
      if (error instanceof WhatsAppAgentTurnCancelled) throw error;
      // Transport and storage exceptions may contain private URLs and object keys.
      // eslint-disable-next-line preserve-caught-error
      if (!(error instanceof InvalidWhatsAppMediaError)) throw new Error(`Payment evidence processing failed (${stage})`);
      reply = 'Envía una imagen JPEG o PNG, o un PDF de hasta 5 MB.';
    }
    await this.messages.sendTextReply(message, reply);
    return true;
  }
}
