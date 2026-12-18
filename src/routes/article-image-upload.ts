import type { RequestHandler } from 'express';
import multer from 'multer';
import { MAX_IMAGE_FILE_BYTES } from '../services/articles/images/article-image-processor.js';

export const articleImageUpload: RequestHandler = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_IMAGE_FILE_BYTES,
    files: 1,
    fields: 0,
    parts: 1,
  },
}).single('image');
