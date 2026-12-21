import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import type { S3ArticleImageStorageConfig } from '../articles/images/s3-article-image-storage.js';
import type { EvidenceMediaType, PrivatePaymentEvidence } from '../whatsapp/whatsapp-payment-report.service.js';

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
    await this.client.send(new PutObjectCommand({
      Bucket: this.config.bucket, Key: key, Body: body, ContentType: mediaType, CacheControl: 'private, no-store',
    }));
  }

  async delete(key: string) {
    await this.client.send(new DeleteObjectCommand({ Bucket: this.config.bucket, Key: key }));
  }

  async download(key: string) {
    const { Body } = await this.client.send(new GetObjectCommand({ Bucket: this.config.bucket, Key: key }));
    if (!Body) throw new Error('Missing payment evidence');
    return Buffer.from(await Body.transformToByteArray());
  }
}
