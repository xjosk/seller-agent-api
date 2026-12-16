import assert from 'node:assert/strict';
import { describe, expect, it } from 'vitest';
import {
  articleSchema,
  articleStatusSchema,
  articleTypeSchema,
  baseArticleSchema,
  baseCreateArticleSchema,
  cellPhoneArticleSchema,
  computerArticleSchema,
  createArticleSchema,
  createCellPhoneArticleSchema,
  createComputerArticleSchema,
  createSmartGlassesArticleSchema,
  smartGlassesArticleSchema,
} from '../../src/models/article.model.js';

const persistedArticle = {
  id: '9007199254740993',
  type: 'cell_phone',
  brand: 'Apple',
  productLine: 'iPhone',
  generation: '17',
  model: 'iPhone 17 Pro',
  variant: 'PRO',
  description: 'Equipo liberado',
  priceMxn: '25999.00',
  status: 'available',
  createdAt: '2026-12-15T10:00:00.000Z',
  updatedAt: '2026-12-15T10:00:00.000Z',
};

const createArticle = {
  type: 'cell_phone',
  brand: 'Apple',
  productLine: 'iPhone',
  generation: '17',
  model: 'iPhone 17 Pro',
  variant: 'PRO',
  description: 'Equipo liberado',
  priceMxn: '25999.00',
};

describe('article base contracts', () => {
  it('defines the supported article types and statuses', () => {
    expect(articleTypeSchema.options).toEqual(['cell_phone', 'computer', 'smart_glasses']);
    expect(articleStatusSchema.options).toEqual(['available', 'reserved', 'sold']);
    expect(articleTypeSchema.safeParse('tablet').success).toBe(false);
    expect(articleStatusSchema.safeParse('archived').success).toBe(false);
  });

  it('accepts common persisted fields with nullable optional values and precise strings', () => {
    const result = baseArticleSchema.parse({
      ...persistedArticle,
      productLine: null,
      generation: null,
      variant: null,
      description: null,
    });

    expect(result.id).toBe('9007199254740993');
    expect(result.priceMxn).toBe('25999.00');
    expect(result.productLine).toBeNull();
    expect(result.generation).toBeNull();
    expect(result.variant).toBeNull();
    expect(result.description).toBeNull();
  });

  it.each([
    ['zero', '0.00'],
    ['negative', '-1.00'],
    ['too many integer digits', '100000000.00'],
    ['too many decimal digits', '10.999'],
    ['numeric value', 10],
    ['exponential notation', '1e3'],
  ])('rejects a price with %s', (_case, priceMxn) => {
    expect(baseCreateArticleSchema.safeParse({ ...createArticle, priceMxn }).success).toBe(false);
  });

  it('accepts the maximum supported price and up to two decimal places', () => {
    expect(baseCreateArticleSchema.parse({ ...createArticle, priceMxn: '99999999.99' }).priceMxn)
      .toBe('99999999.99');
    expect(baseCreateArticleSchema.parse({ ...createArticle, priceMxn: '10.5' }).priceMxn).toBe('10.5');
  });

  it('defaults status to available and accepts omitted or null optional creation fields', () => {
    const result = baseCreateArticleSchema.parse({
      type: 'cell_phone',
      brand: 'Apple',
      model: 'iPhone 17 Pro',
      priceMxn: '25999.00',
      description: null,
    });

    expect(result.status).toBe('available');
    expect(result.description).toBeNull();
    expect(result.productLine).toBeUndefined();
  });

  it('rejects persisted-only and unknown fields when creating an article', () => {
    expect(baseCreateArticleSchema.safeParse({ ...createArticle, id: '1' }).success).toBe(false);
    expect(baseCreateArticleSchema.safeParse({ ...createArticle, createdAt: persistedArticle.createdAt }).success)
      .toBe(false);
    expect(baseCreateArticleSchema.safeParse({ ...createArticle, updatedAt: persistedArticle.updatedAt }).success)
      .toBe(false);
    expect(baseCreateArticleSchema.safeParse({ ...createArticle, unexpected: true }).success).toBe(false);
  });

  it('validates common lengths, required text and ISO timestamps', () => {
    expect(baseArticleSchema.safeParse({ ...persistedArticle, brand: '' }).success).toBe(false);
    expect(baseArticleSchema.safeParse({ ...persistedArticle, brand: 'a'.repeat(51) }).success).toBe(false);
    expect(baseArticleSchema.safeParse({ ...persistedArticle, model: 'a'.repeat(101) }).success).toBe(false);
    expect(baseArticleSchema.safeParse({ ...persistedArticle, createdAt: 'not-a-date' }).success).toBe(false);
    expect(baseArticleSchema.safeParse({ ...persistedArticle, updatedAt: 'not-a-date' }).success).toBe(false);
  });
});

describe('cell phone article contracts', () => {
  it('extends the persisted base with every specific field', () => {
    const result = cellPhoneArticleSchema.parse({
      ...persistedArticle,
      storageGb: 256,
      ramGb: 12,
      carrier: 'unlocked',
      isFactoryUnlocked: true,
      simType: 'both',
      batteryPercentage: 98,
      screenSizeInches: '6.3',
    });

    expect(result).toMatchObject({
      type: 'cell_phone',
      storageGb: 256,
      ramGb: 12,
      carrier: 'unlocked',
      isFactoryUnlocked: true,
      simType: 'both',
      batteryPercentage: 98,
      screenSizeInches: 6.3,
    });
  });

  it('retains null values for optional persisted fields', () => {
    const result = cellPhoneArticleSchema.parse({
      ...persistedArticle,
      storageGb: null,
      ramGb: null,
      carrier: null,
      isFactoryUnlocked: false,
      simType: null,
      batteryPercentage: null,
      screenSizeInches: null,
    });

    expect(result).toMatchObject({
      storageGb: null,
      ramGb: null,
      carrier: null,
      isFactoryUnlocked: false,
      simType: null,
      batteryPercentage: null,
      screenSizeInches: null,
    });
  });

  it('applies creation defaults and accepts omitted or null optional fields', () => {
    const result = createCellPhoneArticleSchema.parse({
      ...createArticle,
      carrier: null,
      batteryPercentage: null,
    });

    expect(result.status).toBe('available');
    expect(result.isFactoryUnlocked).toBe(false);
    expect(result.carrier).toBeNull();
    expect(result.batteryPercentage).toBeNull();
    expect(result.storageGb).toBeUndefined();
  });

  it('accepts supported mobile enums and coerces screen size to number', () => {
    const result = createCellPhoneArticleSchema.parse({
      ...createArticle,
      carrier: 'telcel',
      simType: 'esim',
      screenSizeInches: '6.3',
    });

    expect(result.carrier).toBe('telcel');
    expect(result.simType).toBe('esim');
    expect(result.screenSizeInches).toBe(6.3);
  });

  it.each([
    ['carrier', 'verizon'],
    ['simType', 'physical'],
    ['storageGb', 1.5],
    ['ramGb', 1.5],
    ['screenSizeInches', 'not-a-number'],
  ])('rejects an invalid %s', (field, value) => {
    expect(createCellPhoneArticleSchema.safeParse({ ...createArticle, [field]: value }).success).toBe(false);
  });

  it.each([-1, 101])('rejects battery percentage %s', (batteryPercentage) => {
    expect(createCellPhoneArticleSchema.safeParse({ ...createArticle, batteryPercentage }).success).toBe(false);
  });

  it('requires the cell phone discriminator and rejects unknown fields', () => {
    expect(createCellPhoneArticleSchema.safeParse({ ...createArticle, type: 'computer' }).success).toBe(false);
    expect(createCellPhoneArticleSchema.safeParse({ ...createArticle, processor: 'M4' }).success).toBe(false);
  });
});

describe('computer article contracts', () => {
  const computerFields = {
    ramGb: 16,
    storageGb: 512,
    storageType: 'ssd',
    processor: 'Apple M4',
    gpu: 'Apple 10-core GPU',
    screenSizeInches: 13.6,
    operatingSystem: 'macOS',
    modelYear: 2025,
    batteryCycles: 24,
    batteryPercentage: 100,
  };

  it('extends the persisted base with every computer-specific field', () => {
    const result = computerArticleSchema.parse({
      ...persistedArticle,
      ...computerFields,
      type: 'computer',
      brand: 'Apple',
      model: 'MacBook Air 13 M4',
    });

    expect(result).toMatchObject({ ...computerFields, type: 'computer' });
  });

  it('keeps nullable computer fields and defaults creation status', () => {
    const result = createComputerArticleSchema.parse({
      ...createArticle,
      type: 'computer',
      processor: null,
      batteryPercentage: null,
    });

    expect(result.status).toBe('available');
    expect(result.processor).toBeNull();
    expect(result.batteryPercentage).toBeNull();
    expect(result.storageGb).toBeUndefined();
  });

  it('coerces screen size and accepts all storage types', () => {
    for (const storageType of ['ssd', 'hdd', 'emmc']) {
      const result = createComputerArticleSchema.parse({
        ...createArticle,
        type: 'computer',
        storageType,
        screenSizeInches: '13.6',
      });
      expect(result.storageType).toBe(storageType);
      expect(result.screenSizeInches).toBe(13.6);
    }
  });

  it.each([
    ['storageType', 'nvme'],
    ['ramGb', 1.5],
    ['modelYear', 2025.5],
    ['batteryCycles', 2.5],
    ['batteryPercentage', 101],
    ['processor', 'a'.repeat(101)],
  ])('rejects an invalid computer %s', (field, value) => {
    expect(createComputerArticleSchema.safeParse({ ...createArticle, type: 'computer', [field]: value }).success)
      .toBe(false);
  });

  it('requires the computer discriminator and rejects other subtype fields', () => {
    expect(createComputerArticleSchema.safeParse(createArticle).success).toBe(false);
    expect(createComputerArticleSchema.safeParse({
      ...createArticle,
      type: 'computer',
      carrier: 'unlocked',
    }).success).toBe(false);
  });
});

describe('smart glasses article contracts', () => {
  const smartGlassesFields = {
    connectivity: 'both',
    hasIntegratedCamera: true,
    cameraResolution: '12MP',
    batteryMah: 300,
    batteryLifeHours: 4,
    storageGb: 32,
    hasAudio: true,
  };

  it('extends the persisted base with every smart-glasses-specific field', () => {
    const result = smartGlassesArticleSchema.parse({
      ...persistedArticle,
      ...smartGlassesFields,
      type: 'smart_glasses',
      brand: 'Ray-Ban',
      model: 'Ray-Ban Meta Wayfarer',
    });

    expect(result).toMatchObject({ ...smartGlassesFields, type: 'smart_glasses' });
  });

  it('applies camera, audio and status defaults', () => {
    const result = createSmartGlassesArticleSchema.parse({
      ...createArticle,
      type: 'smart_glasses',
    });

    expect(result.status).toBe('available');
    expect(result.hasIntegratedCamera).toBe(false);
    expect(result.hasAudio).toBe(true);
  });

  it('accepts null optional fields and coerces battery life to number', () => {
    const result = createSmartGlassesArticleSchema.parse({
      ...createArticle,
      type: 'smart_glasses',
      connectivity: null,
      batteryLifeHours: '4.5',
    });

    expect(result.connectivity).toBeNull();
    expect(result.batteryLifeHours).toBe(4.5);
  });

  it.each([
    ['connectivity', '5g'],
    ['batteryMah', 1.5],
    ['batteryLifeHours', 'not-a-number'],
    ['cameraResolution', 'a'.repeat(21)],
  ])('rejects an invalid smart glasses %s', (field, value) => {
    expect(createSmartGlassesArticleSchema.safeParse({ ...createArticle, type: 'smart_glasses', [field]: value }).success)
      .toBe(false);
  });

  it('requires the smart glasses discriminator and rejects other subtype fields', () => {
    expect(createSmartGlassesArticleSchema.safeParse(createArticle).success).toBe(false);
    expect(createSmartGlassesArticleSchema.safeParse({
      ...createArticle,
      type: 'smart_glasses',
      gpu: 'Apple GPU',
    }).success).toBe(false);
  });
});

describe('polymorphic article contracts', () => {
  it('selects the persisted schema from the type discriminator', () => {
    const cellPhone = articleSchema.parse({
      ...persistedArticle,
      storageGb: 256,
      ramGb: 12,
      carrier: 'unlocked',
      isFactoryUnlocked: false,
      simType: 'both',
      batteryPercentage: 98,
      screenSizeInches: 6.3,
    });
    const computer = articleSchema.parse({
      ...persistedArticle,
      type: 'computer',
      ramGb: 16,
      storageGb: 512,
      storageType: 'ssd',
      processor: 'Apple M4',
      gpu: null,
      screenSizeInches: 13.6,
      operatingSystem: 'macOS',
      modelYear: 2025,
      batteryCycles: 24,
      batteryPercentage: 100,
    });
    const smartGlasses = articleSchema.parse({
      ...persistedArticle,
      type: 'smart_glasses',
      connectivity: 'both',
      hasIntegratedCamera: false,
      cameraResolution: null,
      batteryMah: 300,
      batteryLifeHours: 4,
      storageGb: 32,
      hasAudio: true,
    });

    assert(cellPhone.type === 'cell_phone');
    expect(cellPhone.storageGb).toBe(256);
    assert(computer.type === 'computer');
    expect(computer.processor).toBe('Apple M4');
    assert(smartGlasses.type === 'smart_glasses');
    expect(smartGlasses.hasAudio).toBe(true);
  });

  it('selects the creation schema and applies subtype defaults', () => {
    const cellPhone = createArticleSchema.parse({ ...createArticle });
    const computer = createArticleSchema.parse({ ...createArticle, type: 'computer' });
    const smartGlasses = createArticleSchema.parse({ ...createArticle, type: 'smart_glasses' });

    assert(cellPhone.type === 'cell_phone');
    expect(cellPhone.isFactoryUnlocked).toBe(false);
    assert(computer.type === 'computer');
    expect(computer.status).toBe('available');
    assert(smartGlasses.type === 'smart_glasses');
    expect(smartGlasses.hasIntegratedCamera).toBe(false);
    expect(smartGlasses.hasAudio).toBe(true);
  });

  it('rejects unsupported discriminators', () => {
    expect(articleSchema.safeParse({ ...persistedArticle, type: 'tablet' }).success).toBe(false);
    expect(createArticleSchema.safeParse({ ...createArticle, type: 'tablet' }).success).toBe(false);
  });

  it('rejects unknown fields and fields belonging to another subtype', () => {
    expect(createArticleSchema.safeParse({ ...createArticle, unexpected: true }).success).toBe(false);
    expect(createArticleSchema.safeParse({ ...createArticle, processor: 'Apple M4' }).success).toBe(false);
    expect(createArticleSchema.safeParse({
      ...createArticle,
      type: 'computer',
      hasAudio: true,
    }).success).toBe(false);
    expect(createArticleSchema.safeParse({
      ...createArticle,
      type: 'smart_glasses',
      carrier: 'unlocked',
    }).success).toBe(false);
  });
});
