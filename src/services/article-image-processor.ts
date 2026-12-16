import sharp from 'sharp';

export const MAX_IMAGE_FILE_BYTES = 5 * 1024 * 1024;
export const MAX_IMAGE_DIMENSION = 1600;
export const MAX_INPUT_PIXELS = 40_000_000;

export interface ProcessedArticleImage {
  readonly body: Buffer;
  readonly width: number;
  readonly height: number;
}

export class InvalidArticleImageError extends Error {
  constructor(options?: { readonly cause?: unknown }) {
    super('The uploaded file is not a supported, valid image', options);
    this.name = 'InvalidArticleImageError';
  }
}

export interface ArticleImageProcessor {
  process(input: Buffer): Promise<ProcessedArticleImage>;
}

export class SharpArticleImageProcessor implements ArticleImageProcessor {
  async process(input: Buffer): Promise<ProcessedArticleImage> {
    try {
      const source = sharp(input, {
        failOn: 'error',
        limitInputPixels: MAX_INPUT_PIXELS,
        pages: 1,
      });
      const metadata = await source.metadata();
      if (!['jpeg', 'png', 'webp'].includes(metadata.format)) {
        throw new InvalidArticleImageError();
      }
      const { data, info } = await source
        .rotate()
        .resize(MAX_IMAGE_DIMENSION, MAX_IMAGE_DIMENSION, {
          fit: 'inside',
          withoutEnlargement: true,
        })
        .webp({ quality: 85 })
        .toBuffer({ resolveWithObject: true });
      return { body: data, width: info.width, height: info.height };
    } catch (error) {
      if (error instanceof InvalidArticleImageError) throw error;
      throw new InvalidArticleImageError({ cause: error });
    }
  }
}
