import { DeleteObjectCommand, GetObjectCommand, NoSuchKey, PutObjectCommand } from '@aws-sdk/client-s3';
import { describe, expect, it, vi } from 'vitest';
import {
  ArticleImageObjectNotFoundError,
  ArticleImageStorageUnavailableError,
} from '../../../../src/services/articles/images/article-image-storage.js';
import { S3ArticleImageStorage } from '../../../../src/services/articles/images/s3-article-image-storage.js';

const config = {
  endpoint: 'http://minio:9000',
  region: 'us-east-1',
  bucket: 'seller-agent-bucket',
  accessKeyId: 'application-key',
  secretAccessKey: 'application-secret',
  publicBaseUrl: 'https://files.example.com/media/files/',
};

describe('S3ArticleImageStorage', () => {
  it('uploads WebP objects to the configured MinIO bucket without public caching', async () => {
    const send = vi.fn().mockResolvedValue({});
    const storage = new S3ArticleImageStorage(config, { send });
    const body = Buffer.from('webp');
    await storage.upload({ key: 'articles/42/image.webp', body, contentType: 'image/webp' });

    expect(send).toHaveBeenCalledOnce();
    const command = send.mock.calls[0]?.[0] as PutObjectCommand;
    expect(command).toBeInstanceOf(PutObjectCommand);
    expect(command.input).toEqual({
      Bucket: 'seller-agent-bucket',
      Key: 'articles/42/image.webp',
      Body: body,
      ContentType: 'image/webp',
      CacheControl: 'private, no-store',
    });
  });

  it('distinguishes a missing image from an unavailable bucket', async () => {
    const send = vi.fn().mockRejectedValueOnce(new NoSuchKey({ $metadata: {}, message: 'Missing key' }))
      .mockRejectedValueOnce(new Error('Connection refused'));
    const storage = new S3ArticleImageStorage(config, { send });

    await expect(storage.download('articles/42/missing.webp')).rejects.toBeInstanceOf(ArticleImageObjectNotFoundError);
    await expect(storage.download('articles/42/image.webp')).rejects.toBeInstanceOf(ArticleImageStorageUnavailableError);
  });

  it('builds public URLs independently from the internal endpoint', () => {
    const storage = new S3ArticleImageStorage(config, { send: vi.fn() });
    expect(storage.publicUrl('articles/42/a b.webp')).toBe(
      'https://files.example.com/media/files/articles/42/a%20b.webp',
    );
  });

  it('downloads image bytes from the configured bucket using the stored key', async () => {
    const key = 'articles/42/photo.webp';
    const image = Buffer.from('webp');
    const send = vi.fn().mockResolvedValue({
      Body: { transformToByteArray: () => Promise.resolve(Uint8Array.from(image)) },
    });
    const storage = new S3ArticleImageStorage(config, { send });

    await expect(storage.download(key)).resolves.toEqual(image);
    expect(send).toHaveBeenCalledExactlyOnceWith(expect.any(GetObjectCommand));
    const command = send.mock.calls[0]?.[0] as GetObjectCommand;
    expect(command.input).toEqual({ Bucket: config.bucket, Key: key });
  });

  it('uses idempotent DeleteObject and does not expose SDK errors', async () => {
    const send = vi.fn().mockResolvedValue({});
    const storage = new S3ArticleImageStorage(config, { send });
    await storage.delete('articles/42/missing.webp');
    const command = send.mock.calls[0]?.[0] as DeleteObjectCommand;
    expect(command).toBeInstanceOf(DeleteObjectCommand);
    expect(command.input).toEqual({ Bucket: config.bucket, Key: 'articles/42/missing.webp' });

    send.mockRejectedValue(new Error('secret=application-secret endpoint=http://minio:9000'));
    await expect(storage.delete('articles/42/failure.webp')).rejects.toEqual(expect.objectContaining({
      name: 'ArticleImageStorageUnavailableError',
      message: 'Article image storage is unavailable',
    }));
    await expect(storage.upload({ key: 'articles/42/failure.webp', body: Buffer.alloc(1), contentType: 'image/webp' }))
      .rejects.toBeInstanceOf(ArticleImageStorageUnavailableError);
  });

  it('does not send keys outside the article prefix to S3', async () => {
    const send = vi.fn();
    const storage = new S3ArticleImageStorage(config, { send });
    await expect(storage.download('payments/file.webp')).rejects.toThrow(TypeError);
    await expect(storage.delete('articles/../file.webp')).rejects.toThrow(TypeError);
    expect(send).not.toHaveBeenCalled();
  });
});
