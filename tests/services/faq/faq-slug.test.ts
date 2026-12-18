import { describe, expect, it } from 'vitest';
import {
  addFaqSlugSuffix,
  createFaqSlug,
  FAQ_SLUG_MAX_LENGTH,
  InvalidFaqSlugError,
} from '../../../src/services/faq/faq-slug.js';

describe('createFaqSlug', () => {
  it('normalizes uppercase letters, whitespace and punctuation', () => {
    expect(createFaqSlug('  ¿CUÁNTO   tarda, en llegar MI pedido?  '))
      .toBe('cuanto-tarda-en-llegar-mi-pedido');
  });

  it('transliterates accents and eñes', () => {
    expect(createFaqSlug('¿Cómo puedo cambiar mi contraseña?'))
      .toBe('como-puedo-cambiar-mi-contrasena');
  });

  it('normalizes repeated whitespace and dashes', () => {
    expect(createFaqSlug('  Pedidos ---   envíos   especiales!!! '))
      .toBe('pedidos-envios-especiales');
  });

  it('limits long questions to 100 characters at a word boundary', () => {
    const slug = createFaqSlug(Array.from({ length: 30 }, () => 'pregunta').join(' '));
    expect(slug.length).toBeLessThanOrEqual(FAQ_SLUG_MAX_LENGTH);
    expect(slug).toBe(Array.from({ length: 11 }, () => 'pregunta').join('-'));
    expect(slug.endsWith('-')).toBe(false);
  });

  it('keeps a single long word within the 100 character limit', () => {
    expect(createFaqSlug('a'.repeat(120))).toBe('a'.repeat(100));
  });

  it('rejects questions without usable characters', () => {
    expect(() => createFaqSlug('¿??? --- !!! 😀😀')).toThrow(InvalidFaqSlugError);
  });

  it('is deterministic', () => {
    const question = '¿Cuánto tarda en llegar mi pedido?';
    expect(createFaqSlug(question)).toBe(createFaqSlug(question));
  });
});

describe('addFaqSlugSuffix', () => {
  it('keeps suffixed IDs within the 100 character limit', () => {
    const suffixed = addFaqSlugSuffix('a'.repeat(100), 2);
    expect(suffixed).toBe(`${'a'.repeat(98)}-2`);
    expect(suffixed).toHaveLength(100);
  });
});
