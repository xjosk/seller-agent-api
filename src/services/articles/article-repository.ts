import type { StoredArticleImage } from '../../models/article-image.model.js';
import type {
  Article,
  ArticleStatus,
  ArticleType,
  CreateArticleInput,
} from '../../models/article.model.js';

export interface ArticleActivityDay {
  readonly date: string;
  readonly timeZone: string;
}

export interface ArticleListQuery {
  readonly page: number;
  readonly pageSize: number;
  readonly type?: ArticleType;
  readonly status?: ArticleStatus;
  readonly brand?: string;
  readonly model?: string;
  readonly activityDay?: ArticleActivityDay;
}

export interface ArticlePage {
  readonly articles: readonly Article[];
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
}

export interface ArticleImageMutation {
  readonly article: Article;
  readonly deletedKeys: readonly string[];
}

export interface ArticleRepository {
  create(input: CreateArticleInput): Promise<Article>;
  findById(id: string): Promise<Article | null>;
  list(query: ArticleListQuery): Promise<ArticlePage>;
  update(article: Article): Promise<Article | null>;
  delete(id: string): Promise<boolean>;
  deleteWithImages(id: string): Promise<readonly string[] | null>;
  addImage(id: string, image: StoredArticleImage): Promise<Article | null>;
  replaceImage(id: string, imageId: string, image: StoredArticleImage): Promise<ArticleImageMutation | null>;
  removeImage(id: string, imageId: string): Promise<ArticleImageMutation | null>;
}

export class ArticleImageLimitError extends Error {
  constructor(readonly articleId: string) {
    super(`Article image limit reached: ${articleId}`);
    this.name = 'ArticleImageLimitError';
  }
}

export class ArticleImageNotFoundError extends Error {
  constructor(readonly articleId: string, readonly imageId: string) {
    super(`Article image not found: ${articleId}/${imageId}`);
    this.name = 'ArticleImageNotFoundError';
  }
}

export class ArticleIdConflictError extends Error {
  constructor(readonly articleId: string) {
    super(`Article ID conflict: ${articleId}`);
    this.name = 'ArticleIdConflictError';
  }
}

export class ArticleReferencedByOrderError extends Error {
  constructor(readonly articleId: string) {
    super(`Article is referenced by an order: ${articleId}`);
    this.name = 'ArticleReferencedByOrderError';
  }
}
