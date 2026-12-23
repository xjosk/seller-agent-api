import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { z } from 'zod';
import type { S3ArticleImageStorageConfig } from '../articles/images/s3-article-image-storage.js';
import type { EvidenceMediaType, PrivatePaymentEvidence } from '../whatsapp/whatsapp-payment-report.service.js';

const paymentEvidenceKey = z.templateLiteral(['payments/', z.uuid()]);

export class S3PaymentEvidence implements PrivatePaymentEvidence {
  private readonly client: S3Client;

  constructor(private readonly config: Omit<S3ArticleImageStorageConfig, 'publicBaseUrl'>) {
    this.client = new S3Client({
      endpoint: config.endpoint,
      region: config.region,
      forcePathStyle: true,
      credentials: { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey },
    });
  }

  async upload(key: string, body: Buffer, mediaType: EvidenceMediaType) {
    paymentEvidenceKey.parse(key);
    await this.client.send(new PutObjectCommand({
      Bucket: this.config.bucket, Key: key, Body: body, ContentType: mediaType, CacheControl: 'private, no-store',
    }));
  }

  async delete(key: string) {
    paymentEvidenceKey.parse(key);
    await this.client.send(new DeleteObjectCommand({ Bucket: this.config.bucket, Key: key }));
  }

  async download(key: string) {
    paymentEvidenceKey.parse(key);
    const { Body } = await this.client.send(new GetObjectCommand({ Bucket: this.config.bucket, Key: key }));
    if (!Body) throw new Error('Missing payment evidence');
    return Buffer.from(await Body.transformToByteArray());
  }
}
