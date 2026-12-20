import { normalizeText } from './catalog-choice.js';
import type { OrdersFeature } from '../../orders/orders-feature.js';

export type CatalogFormat = 'photo' | 'text';

export interface CatalogFeatureOptions {
  readonly showOnFirstGreet?: boolean;
  readonly catalogFormat?: CatalogFormat;
  readonly orders?: OrdersFeature;
}

const openCommands = [
  'Ver catálogo',
  'Muestra el catálogo',
  'Quiero ver el catálogo',
  'Deseo ver los productos',
  '¿Qué dispositivo tienen disponibles?',
  'catálogo',
  'disponibles hoy',
  'en stock',
];

function normalizeCommand(text: string): string {
  return normalizeText(text.replace(/\p{P}/gu, ' '));
}

const normalizedCommands = new Set(openCommands.map(normalizeCommand));

export class CatalogFeature {
  readonly showOnFirstGreet: boolean;
  readonly catalogFormat: CatalogFormat;
  readonly orders: OrdersFeature | undefined;

  constructor(options: CatalogFeatureOptions = {}) {
    this.showOnFirstGreet = options.showOnFirstGreet ?? false;
    this.catalogFormat = options.catalogFormat ?? 'text';
    this.orders = options.orders;
  }

  matchesOpenCommand(text: string): boolean {
    return normalizedCommands.has(normalizeCommand(text));
  }
}
