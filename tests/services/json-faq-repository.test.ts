import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { JsonFaqRepository } from '../../src/services/json-faq-repository.js';

const temporaryDirectories: string[] = [];

async function repositoryWith(contents: string): Promise<JsonFaqRepository> {
  const directory = await mkdtemp(join(tmpdir(), 'json-faq-repository-'));
  temporaryDirectories.push(directory);
  const path = join(directory, 'faqs.json');
  await writeFile(path, contents, 'utf8');
  return new JsonFaqRepository(path);
}

function faq(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'shipping',
    question: '¿Cuándo llega mi pedido?',
    answer: 'Entre 3 y 5 días hábiles.',
    alternativeQuestions: ['¿Cuál es el tiempo de entrega?'],
    uploadedAt: '2026-12-09T10:00:00.000Z',
    enabled: true,
    ...overrides,
  };
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) =>
      rm(directory, { recursive: true, force: true }),
    ),
  );
});

describe('JsonFaqRepository', () => {
  it('loads valid FAQs and returns only enabled entries', async () => {
    const repository = await repositoryWith(
      JSON.stringify({ faqs: [faq(), faq({ id: 'returns', enabled: false })] }),
    );

    await expect(repository.listActive()).resolves.toEqual([faq()]);
  });

  it('accepts an empty FAQ collection', async () => {
    const repository = await repositoryWith(JSON.stringify({ faqs: [] }));

    await expect(repository.listActive()).resolves.toEqual([]);
  });

  it('rejects malformed JSON', async () => {
    const repository = await repositoryWith('{ invalid');

    await expect(repository.listActive()).rejects.toThrow('Invalid FAQ configuration');
  });

  it('rejects duplicate IDs', async () => {
    const repository = await repositoryWith(JSON.stringify({ faqs: [faq(), faq()] }));

    await expect(repository.listActive()).rejects.toThrow('Invalid FAQ configuration');
  });

  it.each([
    ['an empty question', faq({ question: '' })],
    ['an empty answer', faq({ answer: '' })],
    ['an empty alternative question', faq({ alternativeQuestions: [''] })],
    ['an invalid date', faq({ uploadedAt: 'yesterday' })],
  ])('rejects %s', async (_description, invalidFaq) => {
    const repository = await repositoryWith(JSON.stringify({ faqs: [invalidFaq] }));

    await expect(repository.listActive()).rejects.toThrow('Invalid FAQ configuration');
  });
});
