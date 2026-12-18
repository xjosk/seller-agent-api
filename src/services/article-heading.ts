export const articleCurrency = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' });

export interface ArticleHeadingFields {
  readonly brand?: string | undefined;
  readonly productLine?: string | null | undefined;
  readonly model: string;
  readonly variant?: string | null | undefined;
  readonly generation?: string | null | undefined;
  readonly batteryPercentage?: number | null | undefined;
  readonly batteryMah?: number | null | undefined;
  readonly batteryLifeHours?: number | null | undefined;
  readonly priceMxn?: string | undefined;
}

export function formatArticleHeading(article: ArticleHeadingFields): string {
  const productLine = article.productLine?.trim();
  const model = article.model.trim();
  const normalizedModel = model.toLowerCase();
  const normalizedLine = productLine?.toLowerCase();
  const lineInModel = normalizedLine &&
    (normalizedModel === normalizedLine || normalizedModel.startsWith(`${normalizedLine} `));
  const name = [article.brand, lineInModel ? undefined : productLine, model, article.variant]
    .filter(Boolean).join(' ');
  const generation = article.generation?.trim();
  const battery = [
    [article.batteryPercentage, '%'],
    [article.batteryMah, 'mAh'],
    [article.batteryLifeHours, 'h'],
  ].find(([value]) => value != null);
  const price = article.priceMxn === undefined ? '' : `${articleCurrency.format(Number(article.priceMxn))} MXN`;

  return [
    name,
    generation && `Generación: ${generation}`,
    battery && `Batería: ${battery.join(' ')}`,
    price,
  ].filter(Boolean).join(' — ').replace(/\s+/g, ' ').trim();
}
