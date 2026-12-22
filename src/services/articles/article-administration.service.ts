import { randomUUID } from 'node:crypto';
import type { StoredArticleImage } from '../../models/article-image.model.js';
import type { ArticleImageProcessor } from './images/article-image-processor.js';
import type { ArticleImageStorage } from './images/article-image-storage.js';
import type {
  Article,
  ArticleType,
  CreateArticleInput,
  UpdateArticleInput,
} from '../../models/article.model.js';
import { ArticleImageLimitError, ArticleImageNotFoundError } from './article-repository.js';
import type {
  ArticleListQuery,
  ArticlePage,
  ArticleRepository,
} from './article-repository.js';

export interface ArticleAuditEvent {
  readonly actor: string;
  readonly action: 'create' | 'update' | 'delete';
  readonly articleId: string;
  readonly articleType: ArticleType;
  readonly timestamp: string;
  readonly result: 'success';
}

export class ArticleNotFoundError extends Error {
  constructor(readonly articleId: string) {
    super(`Article not found: ${articleId}`);
    this.name = 'ArticleNotFoundError';
  }
}

export class ArticleTypeChangeError extends Error {
  constructor(readonly articleId: string) {
    super(`Article type cannot be changed: ${articleId}`);
    this.name = 'ArticleTypeChangeError';
  }
}

export interface ArticleImageDeletionHandler {
  delete(keys: readonly string[]): Promise<void>;
  enqueue(key: string, cause?: unknown): Promise<void>;
}

export interface ArticleImageAdministrationDependencies {
  readonly storage: ArticleImageStorage;
  readonly processor: ArticleImageProcessor;
  readonly deletions: ArticleImageDeletionHandler;
  readonly createId?: () => string;
}

export class ArticleAdministrationService {
  constructor(
    private readonly repository: ArticleRepository,
    private readonly now: () => Date = () => new Date(),
    private readonly audit: (event: ArticleAuditEvent) => void = () => undefined,
    private readonly images?: ArticleImageAdministrationDependencies,
  ) {}

  list(query: ArticleListQuery): Promise<ArticlePage> {
    return this.repository.list(query);
  }

  async findById(id: string): Promise<Article> {
    const article = await this.repository.findById(id);
    if (!article) {
      throw new ArticleNotFoundError(id);
    }
    return article;
  }

  async create(actor: string, input: CreateArticleInput): Promise<Article> {
    const article = await this.repository.create(input);
    this.record(actor, 'create', article);
    return article;
  }

  async update(actor: string, id: string, input: UpdateArticleInput): Promise<Article> {
    const current = await this.repository.findById(id);
    if (!current) {
      throw new ArticleNotFoundError(id);
    }
    if (current.type !== input.type) {
      throw new ArticleTypeChangeError(id);
    }

    const updated = await this.repository.update({
      ...current,
      ...input,
      id: current.id,
      type: current.type,
      createdAt: current.createdAt,
      updatedAt: current.updatedAt,
    } as Article, { preserveStatus: input.status === undefined });
    if (!updated) {
      throw new ArticleNotFoundError(id);
    }
    this.record(actor, 'update', updated);
    return updated;
  }

  async addImage(actor: string, id: string, input: Buffer): Promise<Article> {
    const dependencies = this.imageDependencies();
    const current = await this.findById(id);
    if (current.images.length >= 10) throw new ArticleImageLimitError(id);
    const processed = await dependencies.processor.process(input);
    const imageId = (dependencies.createId ?? randomUUID)();
    const key = `articles/${id}/${imageId}.webp`;
    const image: StoredArticleImage = {
      id: imageId,
      key,
      url: dependencies.storage.publicUrl(key),
      width: processed.width,
      height: processed.height,
    };
    await dependencies.storage.upload({ key, body: processed.body, contentType: 'image/webp' });
    try {
      const updated = await this.repository.addImage(id, image);
      if (!updated) throw new ArticleNotFoundError(id);
      this.record(actor, 'update', updated);
      return updated;
    } catch (error) {
      try {
        await dependencies.storage.delete(key);
      } catch (deletionError) {
        await dependencies.deletions.enqueue(key, deletionError);
      }
      throw error;
    }
  }

  async replaceImage(actor: string, id: string, imageId: string, input: Buffer): Promise<Article> {
    const dependencies = this.imageDependencies();
    const current = await this.findById(id);
    if (!current.images.some(({ id: currentId }) => currentId === imageId)) {
      throw new ArticleImageNotFoundError(id, imageId);
    }
    const processed = await dependencies.processor.process(input);
    const newImageId = (dependencies.createId ?? randomUUID)();
    const key = `articles/${id}/${newImageId}.webp`;
    const image: StoredArticleImage = {
      id: newImageId,
      key,
      url: dependencies.storage.publicUrl(key),
      width: processed.width,
      height: processed.height,
    };
    await dependencies.storage.upload({ key, body: processed.body, contentType: 'image/webp' });
    let mutation;
    try {
      mutation = await this.repository.replaceImage(id, imageId, image);
      if (!mutation) throw new ArticleNotFoundError(id);
    } catch (error) {
      await this.compensateUpload(dependencies, key);
      throw error;
    }
    await dependencies.deletions.delete(mutation.deletedKeys);
    this.record(actor, 'update', mutation.article);
    return mutation.article;
  }

  async removeImage(actor: string, id: string, imageId: string): Promise<Article> {
    const dependencies = this.imageDependencies();
    await this.findById(id);
    const mutation = await this.repository.removeImage(id, imageId);
    if (!mutation) throw new ArticleNotFoundError(id);
    await dependencies.deletions.delete(mutation.deletedKeys);
    this.record(actor, 'update', mutation.article);
    return mutation.article;
  }

  async delete(actor: string, id: string): Promise<void> {
    const current = await this.repository.findById(id);
    if (!current) {
      throw new ArticleNotFoundError(id);
    }
    if (this.images) {
      const keys = await this.repository.deleteWithImages(id);
      if (!keys) throw new ArticleNotFoundError(id);
      await this.images.deletions.delete(keys);
    } else if (!(await this.repository.delete(id))) {
      throw new ArticleNotFoundError(id);
    }
    this.record(actor, 'delete', current);
  }

  private async compensateUpload(dependencies: ArticleImageAdministrationDependencies, key: string): Promise<void> {
    try {
      await dependencies.storage.delete(key);
    } catch (deletionError) {
      await dependencies.deletions.enqueue(key, deletionError);
    }
  }

  private imageDependencies(): ArticleImageAdministrationDependencies {
    if (!this.images) throw new Error('Article image administration is not configured');
    return this.images;
  }

  private record(actor: string, action: ArticleAuditEvent['action'], article: Article): void {
    this.audit({
      actor,
      action,
      articleId: article.id,
      articleType: article.type,
      timestamp: this.now().toISOString(),
      result: 'success',
    });
  }
}
