const numberWords = [
  'cero', 'uno', 'dos', 'tres', 'cuatro', 'cinco', 'seis', 'siete', 'ocho', 'nueve',
  'diez', 'once', 'doce', 'trece', 'catorce', 'quince', 'dieciseis', 'diecisiete',
  'dieciocho', 'diecinueve', 'veinte',
];
const ordinals = [
  '', 'primer', 'segund', 'tercer', 'cuart', 'quint', 'sext', 'septim', 'octav', 'noven', 'decim',
];
const numberToken = `(?:\\d+|${numberWords.join('|')}|${ordinals.slice(1).map((word) => `${word}[oa]?`).join('|')})`;
const multipleChoices = new RegExp(
  `^${numberToken}\\b.*(?:\\by\\b|\\bo\\b|[.,/;+-]|\\s)\\s*(?:(?:el|la|numero|opcion)\\s+)*${numberToken}\\b`,
);

export const reopenCatalogReply = 'Para asegurarme de elegir el artículo correcto, vuelve a abrir el catálogo y dime el número.';

export function normalizeText(text: string): string {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim()
    .replace(/\s+/g, ' ');
}

export function normalizeCatalogChoice(text: string): string {
  return normalizeText(text)
    .replace(/^[¡¿]+|[.!?]+$/g, '').trim()
    .replace(/^(?:(?:si|va|ok)[,\s]+|no,\s*)/, '')
    .replace(/(?:,\s*|\s+)por favor$/, '');
}

export function catalogChoice(input: string) {
  const choice = input.trim().replace(/^(?:de|del)(?:\s+|$)/, '');
  return { choice, number: selectionNumber(choice) };
}

export function reservationNumbers(text: string): readonly number[] | null {
  const request = /^(?:quiero )?(?:reservar|apartar)(?:\s+(.*))?$/.exec(normalizeCatalogChoice(text));
  if (!request) return null;

  const numbers = (request[1] ?? '').split(/\s*(?:[,;/]\s*(?:y\s+)?|\s+y\s+)\s*/)
    .map((choice) => catalogChoice(choice).number);
  if (numbers.some((number) => number === null || !Number.isSafeInteger(number) || number < 1)) return [];
  return [...new Set(numbers.filter((number) => number !== null))];
}

export function selectionNumber(text: string): number | null {
  const choice = text
    .replace(/^(?:quiero|dame|me das|elijo|selecciona|selecciono)\s+/, '')
    .replace(/^(?:el|la)\s+/, '').replace(/^(?:opcion|numero|n[.°º])\s+/, '')
    .replace(/^#\s*/, '').replace(/\s+(?:opcion|articulo)$/, '');
  const digits = /^(\d+)(?:[.°ºª]|(?:er|ro|ra|do|da|to|ta|mo|ma|vo|va))?$/.exec(choice);
  if (digits) return Number(digits[1]);
  const cardinal = choice === 'un' || choice === 'una' ? 1 : numberWords.indexOf(choice);
  if (cardinal >= 0) return cardinal;
  const ordinal = ordinals.indexOf(choice.replace(/[oa]$/, ''));
  if (ordinal > 0) return ordinal;

  const explicitSelection = /^(?:(?:el|la|los)\s+)?(?:opcion|numeros?)\b|^#/.test(text);
  return explicitSelection || multipleChoices.test(choice) ? NaN : null;
}
