export interface ArticleImageUpload {
  readonly key: string;
  readonly body: Buffer;
  readonly contentType: 'image/webp';
}

export interface ArticleImageStorage {
  upload(upload: ArticleImageUpload): Promise<void>;
  delete(key: string): Promise<void>;
  publicUrl(key: string): string;
}

export class ArticleImageStorageUnavailableError extends Error {
  constructor(options?: { readonly cause?: unknown }) {
    super('Article image storage is unavailable', options);
    this.name = 'ArticleImageStorageUnavailableError';
  }
}
