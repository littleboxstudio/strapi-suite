import { describe, it, expect } from 'vitest';
import {
  COPY_SUFFIX,
  copySku,
  duplicateProductInput,
} from '../../../../server/src/services/modules/ecommerce/domain/productDuplicate';

const detail: any = {
  id: 7,
  active: true,
  translations: {
    en: { name: 'T-Shirt', slug: 't-shirt', shortDescription: 'Soft', description: '<p>x</p>' },
    pt: { name: 'Camisola', slug: 'camisola', shortDescription: '', description: '<p>y</p>' },
  },
  categoryId: 3,
  categoryPath: [],
  tags: [{ id: 4, name: 'Summer' }],
  collections: [
    { id: 8, title: 'Manual', type: 'MANUAL' },
    { id: 9, title: 'Auto', type: 'AUTOMATED' },
  ],
  images: [],
  deletable: false,
  options: [
    {
      id: 1,
      key: 'id-1',
      translations: { en: { name: 'Size' } },
      values: [
        { id: 10, key: 'id-10', translations: { en: { label: 'M' } }, deletable: false },
        { id: 11, key: 'id-11', translations: { en: { label: 'L' } }, deletable: true },
      ],
    },
  ],
  variants: [
    {
      id: 20, sku: 'TEE-M', price: 2490, compareAtPrice: 2990, tax: 23, stock: 12,
      weight: 1, width: 2, height: 3, depth: 4, active: true, deletable: false,
      translations: { en: { option: 'M' } }, optionValueKeys: ['id-10'], images: [],
    },
    {
      id: 21, sku: 'TEE-L', price: 2490, compareAtPrice: null, tax: 23, stock: 0,
      weight: 1, width: 2, height: 3, depth: 4, active: false, deletable: true,
      translations: { en: { option: 'L' } }, optionValueKeys: ['id-11'], images: [],
    },
  ],
};

describe('duplicateProductInput', () => {
  it('names the copy "(copy)" in every locale, without slugs, inactive', () => {
    const input = duplicateProductInput(detail, new Set());
    expect(COPY_SUFFIX).toBe(' (copy)');
    expect(input.active).toBe(false);
    expect(input.translations).toEqual({
      en: { name: 'T-Shirt (copy)', shortDescription: 'Soft', description: '<p>x</p>' },
      pt: { name: 'Camisola (copy)', shortDescription: '', description: '<p>y</p>' },
    });
  });

  it('keeps the name within 255 characters', () => {
    const long = { ...detail, translations: { en: { ...detail.translations.en, name: 'a'.repeat(255) } } };
    const name = duplicateProductInput(long, new Set()).translations.en.name;
    expect(name.length).toBe(255);
    expect(name.endsWith(' (copy)')).toBe(true);
  });

  it('copies the options with new keys and maps the variants to them', () => {
    const input = duplicateProductInput(detail, new Set());
    expect(input.options).toHaveLength(1);
    const [option] = input.options!;
    expect(option.id).toBeUndefined();
    expect(option.key).not.toBe('id-1');
    expect(option.translations).toEqual({ en: { name: 'Size' } });
    expect(option.values.map((v) => v.translations.en.label)).toEqual(['M', 'L']);
    expect(option.values.every((v) => v.id === undefined && !v.key.startsWith('id-'))).toBe(true);
    expect(input.variants.map((v) => v.optionValueKeys)).toEqual([[option.values[0].key], [option.values[1].key]]);
  });

  it('copies the variants as new ones: new SKUs, no stock, same prices and state', () => {
    const input = duplicateProductInput(detail, new Set(['TEE-M-COPY']));
    expect(input.variants).toEqual([
      expect.objectContaining({ sku: 'TEE-M-COPY-2', stock: 0, price: 2490, compareAtPrice: 2990, active: true }),
      expect.objectContaining({ sku: 'TEE-L-COPY', stock: 0, compareAtPrice: null, active: false }),
    ]);
    expect(input.variants.every((v) => v.id === undefined)).toBe(true);
    expect(input.variants[0]).toMatchObject({ tax: 23, weight: 1, width: 2, height: 3, depth: 4 });
  });

  it('keeps the category, the tags and only the manual collections', () => {
    const input = duplicateProductInput(detail, new Set());
    expect(input.categoryId).toBe(3);
    expect(input.tagIds).toEqual([4]);
    expect(input.collectionIds).toEqual([8]);
  });

  it('copies a product without options with its variant texts', () => {
    const plain = { ...detail, options: [], variants: [detail.variants[0]] };
    const input = duplicateProductInput(plain, new Set());
    expect(input.options).toEqual([]);
    expect(input.variants[0].optionValueKeys).toEqual([]);
  });
});

describe('copySku', () => {
  it('adds -COPY, then -COPY-2, -COPY-3… while taken, within 255 characters', () => {
    expect(copySku('A', new Set())).toBe('A-COPY');
    expect(copySku('A', new Set(['A-COPY', 'A-COPY-2']))).toBe('A-COPY-3');
    expect(copySku('x'.repeat(255), new Set()).length).toBe(255);
  });
});
