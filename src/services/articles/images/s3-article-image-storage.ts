import {
  DeleteObjectCommand,
  GetObjectCommand,
  NoSuchKey,
  PutObjectCommand,
  S3Client,
  type GetObjectCommandOutput,
} from '@aws-sdk/client-s3';
import {
  ArticleImageObjectNotFoundError,
  ArticleImageStorageUnavailableError,
  type ArticleImageStorage,
  type ArticleImageUpload,
} from './article-image-storage.js';

export interface S3ArticleImageStorageConfig {
  readonly endpoint: string;
  readonly region: string;
  readonly bucket: string;
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly publicBaseUrl: string;
}

interface S3ClientLike {
  send(command: GetObjectCommand): Promise<GetObjectCommandOutput>;
  send(command: PutObjectCommand | DeleteObjectCommand): Promise<unknown>;
}

function requireArticleImageKey(key: string): void {
  if (!/^articles\/[a-z0-9-]+\/[^/\\]+\.webp$/.test(key)) {
    throw new TypeError('Invalid article image storage key');
  }
}

export class S3ArticleImageStorage implements ArticleImageStorage {
  private readonly client: S3ClientLike;
  private readonly bucket: string;
  private readonly publicBaseUrl: string;

  constructor(config: S3ArticleImageStorageConfig, client?: S3ClientLike) {
    this.bucket = config.bucket;
    this.publicBaseUrl = config.publicBaseUrl.replace(/\/+$/, '');
    this.client = client ?? new S3Client({
      endpoint: config.endpoint,
      region: config.region,
      forcePathStyle: true,
      credentials: {
        accessKeyId: config.accessKeyId,
        secretAccessKey: config.secretAccessKey,
      },
    });
  }

  async upload({ key, body, contentType }: ArticleImageUpload): Promise<void> {
    requireArticleImageKey(key);
    try {
      await this.client.send(new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: body,
        ContentType: contentType,
        CacheControl: 'private, no-store',
      }));
    } catch (error) {
      throw new ArticleImageStorageUnavailableError({ cause: error });
    }
  }

  async delete(key: string): Promise<void> {
    requireArticleImageKey(key);
    try {
      await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
    } catch (error) {
      throw new ArticleImageStorageUnavailableError({ cause: error });
    }
  }

  async download(key: string): Promise<Buffer> {
    requireArticleImageKey(key);
    try {
      const { Body } = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
      if (!Body) {
        throw new Error('Image object has no body');
      }
      return Buffer.from(await Body.transformToByteArray());
    } catch (error) {
      if (error instanceof NoSuchKey) {
        throw new ArticleImageObjectNotFoundError({ cause: error });
      }
      throw new ArticleImageStorageUnavailableError({ cause: error });
    }
  }

  publicUrl(key: string): string {
    const encodedKey = key.split('/').map(encodeURIComponent).join('/');
    return `${this.publicBaseUrl}/${encodedKey}`;
  }
}
