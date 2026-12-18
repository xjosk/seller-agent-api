import type { Article } from '../../../models/article.model.js';
import type {
  ArticleListQuery,
  ArticlePage,
  ArticleRepository,
} from '../article-repository.js';

export const ARTICLE_CATALOG_TIME_ZONE = 'America/Mexico_City';

export type DailyArticleCatalogQuery = Omit<ArticleListQuery, 'status' | 'activityDay'>;

export interface DailyArticleCatalogPage extends ArticlePage {
  readonly date: string;
  readonly timeZone: typeof ARTICLE_CATALOG_TIME_ZONE;
}

export function articleCatalogDate(date: Date): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: ARTICLE_CATALOG_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${values['year'] ?? ''}-${values['month'] ?? ''}-${values['day'] ?? ''}`;
}

export class DailyArticleCatalogService {
  constructor(
    private readonly repository: Pick<ArticleRepository, 'findById' | 'list'>,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async findCurrentById(id: string, catalogDate: string): Promise<Article | null> {
    const article = await this.repository.findById(id);
    if (article?.status !== 'available' || articleCatalogDate(this.now()) !== catalogDate) return null;
    const activeToday = articleCatalogDate(new Date(article.createdAt)) === catalogDate ||
      articleCatalogDate(new Date(article.updatedAt)) === catalogDate;
    return activeToday ? article : null;
  }

  async list(query: DailyArticleCatalogQuery): Promise<DailyArticleCatalogPage> {
    const date = articleCatalogDate(this.now());
    const result = await this.repository.list({
      ...query,
      status: 'available',
      activityDay: { date, timeZone: ARTICLE_CATALOG_TIME_ZONE },
    });
    return { ...result, date, timeZone: ARTICLE_CATALOG_TIME_ZONE };
  }
}
