import { toPublicArticleImages, type PublicArticleImage } from './article-image.model.js';
import type { Article } from './article.model.js';
import type { ArticlePage } from '../services/articles/article-repository.js';

export type PublicArticle = Omit<Article, 'images'> & { readonly images: readonly PublicArticleImage[] };
export type PublicArticlePage = Omit<ArticlePage, 'articles'> & { readonly articles: readonly PublicArticle[] };

export function toPublicArticle(article: Article): PublicArticle {
  return { ...article, images: toPublicArticleImages(article.images) };
}

export function toPublicArticlePage(page: ArticlePage): PublicArticlePage {
  return { ...page, articles: page.articles.map(toPublicArticle) };
}
