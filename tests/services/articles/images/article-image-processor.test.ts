import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import {
  InvalidArticleImageError,
  SharpArticleImageProcessor,
} from '../../../../src/services/articles/images/article-image-processor.js';

const processor = new SharpArticleImageProcessor();

describe('SharpArticleImageProcessor', () => {
  it.each(['jpeg', 'png', 'webp'] as const)('accepts real %s content and produces WebP', async (format) => {
    const input = await sharp({
      create: { width: 40, height: 20, channels: 3, background: { r: 20, g: 100, b: 200 } },
    })[format]().toBuffer();
    const result = await processor.process(input);
    const metadata = await sharp(result.body).metadata();
    expect(metadata.format).toBe('webp');
    expect(result).toMatchObject({ width: 40, height: 20 });
    expect(metadata.exif).toBeUndefined();
  });

  it('resizes large images without exceeding 1600 pixels', async () => {
    const input = await sharp({
      create: { width: 1700, height: 850, channels: 3, background: { r: 1, g: 2, b: 3 } },
    }).png().toBuffer();
    const result = await processor.process(input);
    expect(result).toMatchObject({ width: 1600, height: 800 });
  });

  it('applies EXIF orientation and strips metadata', async () => {
    const input = await sharp({
      create: { width: 20, height: 40, channels: 3, background: { r: 1, g: 2, b: 3 } },
    }).jpeg().withMetadata({ orientation: 6 }).toBuffer();
    const result = await processor.process(input);
    const metadata = await sharp(result.body).metadata();
    expect(result).toMatchObject({ width: 40, height: 20 });
    expect(metadata.exif).toBeUndefined();
    expect(metadata.orientation).toBeUndefined();
  });

  it('rejects unsupported, disguised and truncated content', async () => {
    await expect(processor.process(Buffer.from('not an image'))).rejects.toBeInstanceOf(InvalidArticleImageError);
    const gif = await sharp({
      create: { width: 10, height: 10, channels: 3, background: { r: 1, g: 2, b: 3 } },
    }).gif().toBuffer();
    await expect(processor.process(gif)).rejects.toBeInstanceOf(InvalidArticleImageError);
    const jpeg = await sharp({
      create: { width: 100, height: 100, channels: 3, background: { r: 1, g: 2, b: 3 } },
    }).jpeg().toBuffer();
    await expect(processor.process(jpeg.subarray(0, Math.floor(jpeg.length / 3))))
      .rejects.toBeInstanceOf(InvalidArticleImageError);
  });
});
