import { describe, expect, it } from 'vitest';
import {
  MAX_ARTICLE_IMAGES,
  publicArticleImageSchema,
  storedArticleImageSchema,
  storedArticleImagesSchema,
  toPublicArticleImages,
} from '../../src/models/article-image.model.js';
import { createArticleSchema, updateArticleSchema } from '../../src/models/article.model.js';

const image = {
  id: '7f58d44d-93f8-45ed-a2a4-e08a8dbd2e52',
  key: 'articles/42/7f58d44d-93f8-45ed-a2a4-e08a8dbd2e52.webp',
  url: 'https://files.example.com/seller-agent-articles/articles/42/image.webp',
  width: 1600,
  height: 1200,
};

describe('article image contracts', () => {
  it('strictly validates stored images and limits articles to ten images', () => {
    expect(storedArticleImageSchema.parse(image)).toEqual(image);
    expect(storedArticleImageSchema.safeParse({ ...image, extra: true }).success).toBe(false);
    expect(storedArticleImageSchema.safeParse({ ...image, url: 'file:///tmp/image.webp' }).success).toBe(false);
    expect(storedArticleImageSchema.safeParse({ ...image, key: '/etc/passwd' }).success).toBe(false);
    expect(storedArticleImagesSchema.safeParse(Array.from({ length: MAX_ARTICLE_IMAGES + 1 }, (_, index) => ({
      ...image, id: crypto.randomUUID(), key: `articles/42/${String(index)}.webp`,
    }))).success).toBe(false);
  });

  it('rejects duplicate IDs and keys within the same article', () => {
    expect(storedArticleImagesSchema.safeParse([image, image]).success).toBe(false);
    expect(storedArticleImagesSchema.safeParse([
      image,
      { ...image, id: crypto.randomUUID() },
    ]).success).toBe(false);
  });

  it('omits storage keys from public images', () => {
    expect(toPublicArticleImages([image])).toEqual([{
      id: image.id, url: image.url, width: image.width, height: image.height,
    }]);
    expect(publicArticleImageSchema.safeParse(image).success).toBe(false);
  });

  it('does not accept images through general article mutations', () => {
    const create = {
      type: 'cell_phone', brand: 'Apple', model: 'iPhone', priceMxn: '100.00', images: [],
    };
    const update = { type: 'cell_phone' as const, brand: 'Apple', images: [] };
    expect(createArticleSchema.safeParse(create).success).toBe(false);
    expect(updateArticleSchema.safeParse(update).success).toBe(false);
  });
});
