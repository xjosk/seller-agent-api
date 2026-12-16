import { z } from 'zod';

export const MAX_ARTICLE_IMAGES = 10;

export const storedArticleImageSchema = z.object({
  id: z.uuid(),
  key: z.string().min(1).refine((key) => !key.startsWith('/'), 'Image key must be relative'),
  url: z.url().refine((url) => ['http:', 'https:'].includes(new URL(url).protocol), 'Image URL must be HTTP or HTTPS'),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
}).strict();

export const storedArticleImagesSchema = z.array(storedArticleImageSchema)
  .max(MAX_ARTICLE_IMAGES)
  .refine(
    (images) => new Set(images.map(({ id }) => id)).size === images.length,
    'Image IDs must be unique within an article',
  )
  .refine(
    (images) => new Set(images.map(({ key }) => key)).size === images.length,
    'Image keys must be unique within an article',
  );

export const publicArticleImageSchema = storedArticleImageSchema.omit({ key: true }).strict();
export const publicArticleImagesSchema = z.array(publicArticleImageSchema).max(MAX_ARTICLE_IMAGES);

export function toPublicArticleImage(image: StoredArticleImage): PublicArticleImage {
  return publicArticleImageSchema.parse({
    id: image.id,
    url: image.url,
    width: image.width,
    height: image.height,
  });
}

export function toPublicArticleImages(images: readonly StoredArticleImage[]): PublicArticleImage[] {
  return images.map(toPublicArticleImage);
}

export type StoredArticleImage = z.infer<typeof storedArticleImageSchema>;
export type PublicArticleImage = z.infer<typeof publicArticleImageSchema>;
