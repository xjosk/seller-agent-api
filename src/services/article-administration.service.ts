import type {
  Article,
  ArticleType,
  CreateArticleInput,
  UpdateArticleInput,
} from '../models/article.model.js';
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

export class ArticleAdministrationService {
  constructor(
    private readonly repository: ArticleRepository,
    private readonly now: () => Date = () => new Date(),
    private readonly audit: (event: ArticleAuditEvent) => void = () => undefined,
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
    } as Article);
    if (!updated) {
      throw new ArticleNotFoundError(id);
    }
    this.record(actor, 'update', updated);
    return updated;
  }

  async delete(actor: string, id: string): Promise<void> {
    const current = await this.repository.findById(id);
    if (!current) {
      throw new ArticleNotFoundError(id);
    }
    if (!(await this.repository.delete(id))) {
      throw new ArticleNotFoundError(id);
    }
    this.record(actor, 'delete', current);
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
