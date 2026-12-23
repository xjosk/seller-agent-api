import { randomUUID } from 'node:crypto';
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  S3Client,
  S3ServiceException,
} from '@aws-sdk/client-s3';
import sharp from 'sharp';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../src/app.js';
import type { PublicArticle } from '../../src/models/article-public.model.js';
import type { StoredArticleImage } from '../../src/models/article-image.model.js';
import type {
  AdminAuthenticationResult,
  AdminAuthService,
} from '../../src/services/auth/admin-auth.service.js';
import {
  ArticleAdministrationService,
  type ArticleAuditEvent,
} from '../../src/services/articles/article-administration.service.js';
import { ArticleImageDeletionService } from '../../src/services/articles/images/article-image-deletion.service.js';
import { SharpArticleImageProcessor } from '../../src/services/articles/images/article-image-processor.js';
import type { ArticleImageStorage } from '../../src/services/articles/images/article-image-storage.js';
import { PostgresArticleRepository } from '../../src/services/articles/postgres-article-repository.js';
import {
  createPostgresPool,
  migratePostgres,
  type PostgresPool,
} from '../../src/services/database/postgres-database.js';
import { S3ArticleImageStorage } from '../../src/services/articles/images/s3-article-image-storage.js';
import {
  readS3IntegrationConfig,
  type IntegrationS3Config,
} from '../helpers/s3-integration.helper.js';

const databaseUrl = process.env['TEST_DATABASE_URL'];
const integrationConfig = readS3IntegrationConfig();
const describeIntegration = databaseUrl && integrationConfig ? describe : describe.skip;
const fixture = randomUUID();
const brand = `Images IT ${fixture}`;
const createdIds = new Set<string>();
const createdKeys = new Set<string>();
let pool: PostgresPool;
let repository: PostgresArticleRepository;
let storage: S3ArticleImageStorage;
let client: S3Client;
let config: IntegrationS3Config;
let app: ReturnType<typeof createApp>;
let audit: ReturnType<typeof vi.fn<(event: ArticleAuditEvent) => void>>;
let authenticationResult: AdminAuthenticationResult;

beforeAll(async () => {
  if (!databaseUrl || !integrationConfig) return;
  config = integrationConfig;
  pool = createPostgresPool(databaseUrl);
  await migratePostgres(pool);
  repository = new PostgresArticleRepository(pool);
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
  audit = vi.fn<(event: ArticleAuditEvent) => void>();
  const deletions = new ArticleImageDeletionService(pool, storage);
  const administration = new ArticleAdministrationService(
    repository,
    () => new Date('2026-12-16T12:00:00.000Z'),
    audit,
    {
      storage,
      processor: new SharpArticleImageProcessor(),
      deletions,
    },
  );
  const authentication = {
    authenticate: () => Promise.resolve(authenticationResult),
  } as unknown as AdminAuthService;
  app = createApp({
    whatsApp: { verifyToken: 'test', appSecret: 'test' },
    articleAdmin: { administration, authentication, images: storage },
  });
});

beforeEach(() => {
  authenticationResult = { status: 'authenticated', actor: 'images-admin@example.com' };
  audit.mockClear();
});

afterEach(async () => {
  if (!databaseUrl || !integrationConfig) return;
  const ids = [...createdIds];
  if (ids.length > 0) {
    await pool.query('DELETE FROM cell_phone_articles WHERE id = ANY($1::BIGINT[])', [ids]);
    await pool.query('DELETE FROM computer_articles WHERE id = ANY($1::BIGINT[])', [ids]);
    await pool.query('DELETE FROM smart_glasses_articles WHERE id = ANY($1::BIGINT[])', [ids]);
  }
  createdIds.clear();
  const keys = [...createdKeys];
  if (keys.length > 0) {
    await pool.query('DELETE FROM article_image_deletions WHERE storage_key = ANY($1::TEXT[])', [keys]);
    for (const key of keys) {
      await client.send(new DeleteObjectCommand({ Bucket: config.bucket, Key: key }));
    }
  }
  createdKeys.clear();
});

afterAll(async () => {
  if (!databaseUrl || !integrationConfig) return;
  await pool.end();
  client.destroy();
});

async function storedImages(articleId: string): Promise<StoredArticleImage[]> {
  const result = await pool.query<{ images: StoredArticleImage[] }>(
    'SELECT images FROM articles WHERE id = $1',
    [articleId],
  );
  const images = result.rows[0]?.images ?? [];
  for (const image of images) createdKeys.add(image.key);
  return images;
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

async function physicalObject(key: string): Promise<{
  readonly bytes: Buffer;
  readonly contentType: string | undefined;
  readonly cacheControl: string | undefined;
  readonly format: string | undefined;
  readonly width: number | undefined;
  readonly height: number | undefined;
  readonly exif: Buffer | undefined;
  readonly orientation: number | undefined;
}> {
  const response = await client.send(new GetObjectCommand({ Bucket: config.bucket, Key: key }));
  const bytes = response.Body
    ? Buffer.from(await response.Body.transformToByteArray())
    : Buffer.alloc(0);
  const metadata = await sharp(bytes).metadata();
  return {
    bytes,
    contentType: response.ContentType,
    cacheControl: response.CacheControl,
    format: metadata.format,
    width: metadata.width,
    height: metadata.height,
    exif: metadata.exif,
    orientation: metadata.orientation,
  };
}

async function createArticle(): Promise<PublicArticle> {
  const response = await request(app).post('/api/admin/articles').send({
    type: 'cell_phone',
    brand,
    model: `Image phone ${fixture}`,
    priceMxn: '100.00',
  }).expect(201);
  const article = response.body as PublicArticle;
  createdIds.add(article.id);
  return article;
}

describeIntegration('article images end-to-end integration (requires TEST_DATABASE_URL and TEST_S3_*)', () => {
  it('processes, stores, serves, replaces and removes images with physical MinIO objects', async () => {
    const article = await createArticle();
    expect(article.images).toEqual([]);

    const jpeg = await sharp({
      create: { width: 60, height: 30, channels: 3, background: { r: 10, g: 20, b: 30 } },
    }).jpeg().withMetadata({ orientation: 6 }).toBuffer();
    const firstUpload = await request(app)
      .post(`/api/admin/articles/${article.id}/images`)
      .attach('image', jpeg, 'original-client-name.jpg')
      .expect(201);
    const firstArticle = firstUpload.body as PublicArticle;
    expect(firstArticle.images).toHaveLength(1);
    const firstImage = firstArticle.images[0];
    expect(firstImage).toBeDefined();
    expect(firstImage).toMatchObject({ width: 30, height: 60 });
    expect(firstImage?.url).toMatch(
      new RegExp(`^${config.publicBaseUrl.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/articles/${article.id}/`),
    );
    expect(firstImage).not.toHaveProperty('key');
    expect(firstImage?.url).not.toContain('original-client-name');

    const firstStored = await storedImages(article.id);
    expect(firstStored).toHaveLength(1);
    const firstKey = firstStored[0]?.key ?? '';
    expect(firstKey).toMatch(new RegExp(`^articles/${article.id}/[0-9a-f-]{36}\\.webp$`));
    expect(firstStored[0]).toMatchObject({
      id: firstImage?.id,
      url: firstImage?.url,
      width: 30,
      height: 60,
    });

    const firstPhysical = await physicalObject(firstKey);
    expect(firstPhysical).toMatchObject({
      contentType: 'image/webp',
      cacheControl: 'private, no-store',
      format: 'webp',
      width: 30,
      height: 60,
    });
    expect(firstPhysical.exif).toBeUndefined();
    expect(firstPhysical.orientation).toBeUndefined();

    const imagePath = `/media/files/${firstKey}`;
    await request(app).get(imagePath).expect(401);
    const download = await request(app).get(imagePath).set('Cookie', 'test-session=admin')
      .expect(200).expect('Content-Type', 'image/webp').expect('Cache-Control', 'private, no-store');
    expect(download.body).toEqual(firstPhysical.bytes);

    const readBack = await request(app).get(`/api/admin/articles/${article.id}`).expect(200);
    expect((readBack.body as PublicArticle).images).toEqual(firstArticle.images);
    expect(JSON.stringify(readBack.body)).not.toContain('"key"');
    const list = await request(app).get('/api/admin/articles').query({ brand }).expect(200);
    expect(JSON.stringify(list.body)).not.toContain('"key"');
    expect((list.body as { articles: PublicArticle[] }).articles[0]?.images).toEqual(firstArticle.images);

    const png = await sharp({
      create: { width: 20, height: 10, channels: 3, background: { r: 40, g: 50, b: 60 } },
    }).png().toBuffer();
    const secondUpload = await request(app)
      .post(`/api/admin/articles/${article.id}/images`)
      .attach('image', png, 'second.png')
      .expect(201);
    const secondImage = (secondUpload.body as PublicArticle).images[1];
    expect(secondImage).toMatchObject({ width: 20, height: 10 });

    const webp = await sharp({
      create: { width: 15, height: 15, channels: 3, background: { r: 70, g: 80, b: 90 } },
    }).webp().toBuffer();
    const thirdUpload = await request(app)
      .post(`/api/admin/articles/${article.id}/images`)
      .attach('image', webp, 'third.webp')
      .expect(201);
    const threeImages = (thirdUpload.body as PublicArticle).images;
    expect(threeImages.map(({ id }) => id)).toEqual([
      firstImage?.id, secondImage?.id, threeImages[2]?.id,
    ]);
    const storedAfterThree = await storedImages(article.id);
    expect(storedAfterThree).toHaveLength(3);
    const secondKey = storedAfterThree[1]?.key ?? '';
    await request(app).get(`/media/files/${secondKey}`).set('Cookie', 'test-session=admin').expect(200);

    const replacement = await sharp({
      create: { width: 80, height: 40, channels: 3, background: { r: 1, g: 2, b: 3 } },
    }).png().toBuffer();
    const replaceResponse = await request(app)
      .put(`/api/admin/articles/${article.id}/images/${firstImage?.id ?? ''}`)
      .attach('image', replacement, 'replacement.png')
      .expect(200);
    const replacedImages = (replaceResponse.body as PublicArticle).images;
    expect(replacedImages).toHaveLength(3);
    expect(replacedImages[0]?.id).not.toBe(firstImage?.id);
    expect(replacedImages[0]).toMatchObject({ width: 80, height: 40 });
    expect(replacedImages.slice(1).map(({ id }) => id)).toEqual(
      threeImages.slice(1).map(({ id }) => id),
    );
    await expect(objectExists(firstKey)).resolves.toBe(false);
    const storedAfterReplace = await storedImages(article.id);
    const replacementKey = storedAfterReplace[0]?.key ?? '';
    expect(replacementKey).not.toBe(firstKey);
    await expect(physicalObject(replacementKey)).resolves.toMatchObject({
      contentType: 'image/webp',
      format: 'webp',
      width: 80,
      height: 40,
    });
    const replacedQueue = await pool.query(
      'SELECT 1 FROM article_image_deletions WHERE storage_key = $1',
      [firstKey],
    );
    expect(replacedQueue.rowCount).toBe(0);

    const removeResponse = await request(app)
      .delete(`/api/admin/articles/${article.id}/images/${secondImage?.id ?? ''}`)
      .expect(200);
    const afterRemove = removeResponse.body as PublicArticle;
    expect(afterRemove.images).toHaveLength(2);
    expect(afterRemove.images.map(({ id }) => id)).toEqual([
      replacedImages[0]?.id, replacedImages[2]?.id,
    ]);
    await expect(objectExists(secondKey)).resolves.toBe(false);
    const storedBeforeArticleDelete = await storedImages(article.id);
    const remainingKeys = storedBeforeArticleDelete.map(({ key }) => key);
    expect(remainingKeys).toHaveLength(2);

    await request(app).delete(`/api/admin/articles/${article.id}`).expect(204);
    for (const key of remainingKeys) {
      await expect(objectExists(key)).resolves.toBe(false);
    }
    await expect(repository.findById(article.id)).resolves.toBeNull();
    const remainingQueue = await pool.query(
      'SELECT 1 FROM article_image_deletions WHERE storage_key = ANY($1::TEXT[])',
      [[firstKey, secondKey, ...remainingKeys]],
    );
    expect(remainingQueue.rowCount).toBe(0);

    expect(audit.mock.calls.map(([event]) => event.action)).toEqual([
      'create', 'update', 'update', 'update', 'update', 'update', 'delete',
    ]);
  });

  it('retains a failed MinIO delete in PostgreSQL and clears it after restarting the retry worker', async () => {
    const article = await createArticle();
    const firstInput = await sharp({
      create: { width: 30, height: 30, channels: 3, background: { r: 5, g: 15, b: 25 } },
    }).png().toBuffer();
    const uploaded = await request(app)
      .post(`/api/admin/articles/${article.id}/images`)
      .attach('image', firstInput, 'first.png')
      .expect(201);
    const originalImage = (uploaded.body as PublicArticle).images[0];
    const originalKey = (await storedImages(article.id))[0]?.key ?? '';
    expect(originalImage).toBeDefined();

    const unavailableStorage = new S3ArticleImageStorage({
      ...config,
      endpoint: 'http://127.0.0.1:1',
    });
    const failingExceptionLogs: Array<{ readonly storageKey: string; readonly errorName: string }> = [];
    const storageWithFailingDeletes: ArticleImageStorage = {
      upload: (input) => storage.upload(input),
      publicUrl: (key) => storage.publicUrl(key),
      delete: (key) => unavailableStorage.delete(key),
    };
    const failingDeletions = new ArticleImageDeletionService(
      pool,
      storageWithFailingDeletes,
      (event) => failingExceptionLogs.push(event),
    );
    const failingAdministration = new ArticleAdministrationService(
      repository,
      () => new Date('2026-12-16T12:00:00.000Z'),
      () => undefined,
      {
        storage: storageWithFailingDeletes,
        processor: new SharpArticleImageProcessor(),
        deletions: failingDeletions,
      },
    );
    const authentication = {
      authenticate: () => Promise.resolve(authenticationResult),
    } as unknown as AdminAuthService;
    const failingApp = createApp({
      whatsApp: { verifyToken: 'test', appSecret: 'test' },
      articleAdmin: { administration: failingAdministration, authentication },
    });

    const replacementInput = await sharp({
      create: { width: 40, height: 20, channels: 3, background: { r: 9, g: 8, b: 7 } },
    }).webp().toBuffer();
    await request(failingApp)
      .put(`/api/admin/articles/${article.id}/images/${originalImage?.id ?? ''}`)
      .attach('image', replacementInput, 'replacement.webp')
      .expect(200);

    await expect(objectExists(originalKey)).resolves.toBe(true);
    const storedAfterReplace = await storedImages(article.id);
    expect(storedAfterReplace).toHaveLength(1);
    expect(storedAfterReplace[0]?.key).not.toBe(originalKey);
    const newKey = storedAfterReplace[0]?.key ?? '';
    await expect(objectExists(newKey)).resolves.toBe(true);

    const queued = await pool.query<{
      attempts: number;
      last_error: string | null;
    }>('SELECT attempts, last_error FROM article_image_deletions WHERE storage_key = $1', [originalKey]);
    expect(queued.rows[0]).toMatchObject({
      attempts: 1,
      last_error: 'ArticleImageStorageUnavailableError',
    });
    expect(failingExceptionLogs).toEqual([{
      storageKey: originalKey,
      errorName: 'ArticleImageStorageUnavailableError',
    }]);
    expect(JSON.stringify(failingExceptionLogs)).not.toContain(config.secretAccessKey);

    const missingKey = `articles/${article.id}/missing-${fixture}.webp`;
    createdKeys.add(missingKey);
    await pool.query('INSERT INTO article_image_deletions (storage_key) VALUES ($1)', [missingKey]);
    const retryKeys = [originalKey, missingKey];
    const scopedPool = {
      query: (text: string, values: unknown[] = []) => {
        if (text.includes('SELECT storage_key FROM article_image_deletions')) {
          return pool.query(
            'SELECT storage_key FROM article_image_deletions WHERE storage_key = ANY($1::TEXT[]) ORDER BY storage_key',
            [retryKeys],
          );
        }
        return pool.query(text, [...values]);
      },
    } as unknown as PostgresPool;
    const restartedDeletions = new ArticleImageDeletionService(scopedPool, storage);
    await restartedDeletions.retryPending();

    await expect(objectExists(originalKey)).resolves.toBe(false);
    await expect(objectExists(missingKey)).resolves.toBe(false);
    await expect(objectExists(newKey)).resolves.toBe(true);
    const afterRetry = await pool.query(
      'SELECT 1 FROM article_image_deletions WHERE storage_key = ANY($1::TEXT[])',
      [retryKeys],
    );
    expect(afterRetry.rowCount).toBe(0);
  });
});
