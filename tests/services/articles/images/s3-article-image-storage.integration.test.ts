import { randomUUID } from 'node:crypto';
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  S3Client,
  S3ServiceException,
} from '@aws-sdk/client-s3';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { S3ArticleImageStorage } from '../../../../src/services/articles/images/s3-article-image-storage.js';
import {
  readS3IntegrationConfig,
  type IntegrationS3Config,
} from '../../../helpers/s3-integration.helper.js';

const integrationConfig = readS3IntegrationConfig();
const describeS3 = integrationConfig ? describe : describe.skip;
const fixture = randomUUID();
const createdKeys: string[] = [];
let config: IntegrationS3Config;
let storage: S3ArticleImageStorage;
let client: S3Client;

async function makeWebp(): Promise<Buffer> {
  return sharp({
    create: { width: 12, height: 8, channels: 3, background: { r: 20, g: 100, b: 200 } },
  }).webp().toBuffer();
}

async function objectExists(key: string): Promise<boolean> {
  try {
    await client.send(new HeadObjectCommand({ Bucket: config.bucket, Key: key }));
    return true;
  } catch (error) {
    if (error instanceof S3ServiceException && error.$metadata.httpStatusCode === 404) {
      return false;
    }
    throw error;
  }
}

beforeAll(() => {
  if (!integrationConfig) return;
  config = integrationConfig;
  storage = new S3ArticleImageStorage(config);
  client = new S3Client({
    endpoint: config.endpoint,
    region: config.region,
    forcePathStyle: true,
    credentials: {
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey,
    },
  });
});

afterAll(async () => {
  if (!integrationConfig) return;
  for (const key of createdKeys) {
    await client.send(new DeleteObjectCommand({ Bucket: config.bucket, Key: key }));
  }
  client.destroy();
});

describeS3('S3ArticleImageStorage with real MinIO (requires TEST_S3_*)', () => {
  it('stores physical WebP objects accessible through the public URL without anonymous writes', async () => {
    const body = await makeWebp();
    const key = `articles/integration-${fixture}/public.webp`;
    createdKeys.push(key);
    const url = storage.publicUrl(key);
    expect(url).toBe(`${config.publicBaseUrl}/${key}`);

    await storage.upload({ key, body, contentType: 'image/webp' });

    const head = await client.send(new HeadObjectCommand({ Bucket: config.bucket, Key: key }));
    expect(head).toMatchObject({
      ContentType: 'image/webp',
      CacheControl: 'public, max-age=31536000, immutable',
      ContentLength: body.length,
    });
    const object = await client.send(new GetObjectCommand({ Bucket: config.bucket, Key: key }));
    const bytes = object.Body ? await object.Body.transformToByteArray() : new Uint8Array();
    expect(Buffer.from(bytes)).toEqual(body);

    const publicResponse = await fetch(url);
    expect(publicResponse.status).toBe(200);
    expect(publicResponse.headers.get('content-type')).toBe('image/webp');
    expect(Buffer.from(await publicResponse.arrayBuffer())).toEqual(body);

    const anonymousWrite = await fetch(url, { method: 'PUT', body: 'forbidden' });
    expect(anonymousWrite.status).toBe(403);
  });

  it('deletes physical objects and treats missing keys as already deleted', async () => {
    const body = await makeWebp();
    const key = `articles/integration-${fixture}/deleted.webp`;
    createdKeys.push(key);
    await storage.upload({ key, body, contentType: 'image/webp' });
    await expect(objectExists(key)).resolves.toBe(true);

    await storage.delete(key);
    await expect(objectExists(key)).resolves.toBe(false);
    await expect(storage.delete(key)).resolves.toBeUndefined();
  });

  it('rejects an object upload when the bucket does not exist', async () => {
    const missingBucketStorage = new S3ArticleImageStorage({
      ...config,
      bucket: `missing-${fixture}`,
    });
    await expect(missingBucketStorage.upload({
      key: 'articles/integration/missing.webp',
      body: Buffer.from('webp'),
      contentType: 'image/webp',
    })).rejects.toMatchObject({
      name: 'ArticleImageStorageUnavailableError',
      message: 'Article image storage is unavailable',
    });
  });
});
