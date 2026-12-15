import slugify from '@sindresorhus/slugify';

export const FAQ_SLUG_MAX_LENGTH = 100;

export class InvalidFaqSlugError extends Error {
  constructor() {
    super('FAQ question does not contain characters that can be used in an ID');
    this.name = 'InvalidFaqSlugError';
  }
}

export function createFaqSlug(question: string): string {
  const slug = truncateFaqSlug(slugify(question, {
    lowercase: true,
    separator: '-',
  }));

  if (!slug) {
    throw new InvalidFaqSlugError();
  }
  return slug;
}

export function addFaqSlugSuffix(base: string, counter: number): string {
  const suffix = `-${counter.toString()}`;
  return `${truncateFaqSlug(base, FAQ_SLUG_MAX_LENGTH - suffix.length)}${suffix}`;
}

function truncateFaqSlug(slug: string, maxLength = FAQ_SLUG_MAX_LENGTH): string {
  if (slug.length <= maxLength) {
    return slug;
  }

  const truncated = slug.slice(0, maxLength);
  const wordBoundary = truncated.lastIndexOf('-');
  return (wordBoundary === -1 ? truncated : truncated.slice(0, wordBoundary))
    .replace(/-+$/, '');
}
