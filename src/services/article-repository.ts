import type {
  Article,
  ArticleStatus,
  ArticleType,
  CreateArticleInput,
} from '../models/article.model.js';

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

export interface ArticleRepository {
  create(input: CreateArticleInput): Promise<Article>;
  findById(id: string): Promise<Article | null>;
  list(query: ArticleListQuery): Promise<ArticlePage>;
  update(article: Article): Promise<Article | null>;
  delete(id: string): Promise<boolean>;
}

export class ArticleIdConflictError extends Error {
  constructor(readonly articleId: string) {
    super(`Article ID conflict: ${articleId}`);
    this.name = 'ArticleIdConflictError';
  }
}
