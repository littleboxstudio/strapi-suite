import { describe, it, expect } from 'vitest';
import {
  MAX_VARIANTS,
  combinationKey,
  composeOptionText,
  textLocales,
  validateOptions,
  type OptionInput,
} from '../../../../server/src/services/modules/ecommerce/domain/productOptions';
import { validateProductInput, type ProductInput } from '../../../../server/src/services/modules/ecommerce/domain/catalog';

const opt = (key: string, name: string, values: [string, string][], pt?: string): OptionInput => ({
  key,
  translations: { en: { name }, ...(pt ? { pt: { name: pt } } : {}) },
  values: values.map(([k, label]) => ({ key: k, translations: { en: { label } } })),
});
const size = opt('o1', 'Size', [['s', 'S'], ['m', 'M']]);
const colour = opt('o2', 'Colour', [['black', 'Black'], ['green', 'Green']]);

describe('product option rules', () => {
  it('composes the text in option order, with the default-locale label when blank', () => {
    expect(composeOptionText([{ en: 'M', pt: 'M' }, { en: 'Black', pt: '' }], 'pt', 'en')).toBe('M / Black');
    expect(composeOptionText([{ en: 'M' }, { en: 'Black', pt: 'Preto' }], 'pt', 'en')).toBe('M / Preto');
    expect(composeOptionText([], 'en', 'en')).toBe('');
  });

  it('a combination key keeps the option order', () => {
    expect(combinationKey(['a', 'b'])).toBe('a|b');
    expect(MAX_VARIANTS).toBe(2000);
  });

  it('text locales: the default one plus every locale with a name or a label', () => {
    const o = opt('o1', 'Size', [['s', 'S']], 'Tamanho');
    expect(textLocales([o], 'en').sort()).toEqual(['en', 'pt']);
    expect(textLocales([], 'en')).toEqual(['en']);
  });

  it('a valid 2×2 product with 3 variants has no errors', () => {
    const variants = [{ optionValueKeys: ['s', 'black'] }, { optionValueKeys: ['m', 'black'] }, { optionValueKeys: ['m', 'green'] }];
    expect(validateOptions([size, colour], variants, 'en')).toEqual([]);
  });

  it('requires the default-locale name and label, and at least one value', () => {
    const bad: OptionInput[] = [
      { key: 'o1', translations: { en: { name: ' ' } }, values: [{ key: 'v', translations: { en: { label: '' } } }] },
      { key: 'o2', translations: { en: { name: 'Colour' } }, values: [] },
    ];
    const errors = validateOptions(bad, [], 'en');
    expect(errors).toContainEqual({ path: 'options.0.translations.en.name', code: 'required' });
    expect(errors).toContainEqual({ path: 'options.0.values.0.translations.en.label', code: 'required' });
    expect(errors).toContainEqual({ path: 'options.1.values', code: 'min_values' });
  });

  it('refuses duplicate option names and duplicate labels within an option (case and spaces ignored)', () => {
    const errors = validateOptions(
      [opt('o1', 'Size', [['a', 'M'], ['b', ' m ']]), opt('o2', ' size', [['c', 'X']])],
      [{ optionValueKeys: ['a', 'c'] }],
      'en'
    );
    expect(errors).toContainEqual({ path: 'options.1.translations.en.name', code: 'duplicate_option' });
    expect(errors).toContainEqual({ path: 'options.0.values.1.translations.en.label', code: 'duplicate_value' });
  });

  it('each variant has one value of each option, and combinations are unique', () => {
    const errors = validateOptions(
      [size, colour],
      [
        { optionValueKeys: ['s', 'black'] },
        { optionValueKeys: ['s'] },
        { optionValueKeys: ['black', 's'] },
        { optionValueKeys: ['s', 'black'] },
        {},
      ],
      'en'
    );
    expect(errors).toEqual([
      { path: 'variants.1.optionValueKeys', code: 'incomplete_combination' },
      { path: 'variants.2.optionValueKeys', code: 'incomplete_combination' },
      { path: 'variants.3.optionValueKeys', code: 'duplicate_combination' },
      { path: 'variants.4.optionValueKeys', code: 'incomplete_combination' },
    ]);
  });

  it('without options at most one variant; never more than 2000 variants', () => {
    expect(validateOptions([], [{}, {}], 'en')).toEqual([{ path: 'variants', code: 'single_variant' }]);
    expect(validateOptions([], [{}], 'en')).toEqual([]);
    const many = opt('o1', 'N', Array.from({ length: 2001 }, (_, i) => [`v${i}`, `V${i}`] as [string, string]));
    const variants = many.values.map((v) => ({ optionValueKeys: [v.key] }));
    expect(validateOptions([many], variants, 'en')).toEqual([{ path: 'variants', code: 'too_many_variants' }]);
  });
});

describe('validateProductInput with options', () => {
  const base = (extra: Partial<ProductInput>): ProductInput => ({
    active: true,
    translations: { en: { name: 'Tee', description: '<p>x</p>' } },
    variants: [{ sku: 'A', price: 100, tax: 23, stock: 0, weight: 0, width: 0, height: 0, depth: 0, active: true, translations: { en: { option: '' } } }],
    ...extra,
  });

  it('with options present the variant text is not required', () => {
    expect(validateProductInput(base({ options: [] }), 'en')).toEqual([]);
  });

  it('without options (legacy payload) the default-locale option text is still required', () => {
    expect(validateProductInput(base({}), 'en')).toContainEqual({ path: 'variants.0.translations.en.option', code: 'required' });
  });

  it('option errors are part of the product errors', () => {
    const errors = validateProductInput(base({ options: [size] }), 'en');
    expect(errors).toContainEqual({ path: 'variants.0.optionValueKeys', code: 'incomplete_combination' });
  });
});

describe('field lengths', () => {
  it('names, labels (every locale) and the composed text fit in 255 characters', () => {
    const long = 'x'.repeat(256);
    const option: OptionInput = {
      key: 'o1',
      translations: { en: { name: 'Size' }, pt: { name: long } },
      values: [
        { key: 'a', translations: { en: { label: long } } },
        { key: 'b', translations: { en: { label: 'y'.repeat(200) } } },
      ],
    };
    const other: OptionInput = {
      key: 'o2',
      translations: { en: { name: 'Colour' } },
      values: [{ key: 'c', translations: { en: { label: 'z'.repeat(60) } } }],
    };
    const errors = validateOptions([option, other], [{ optionValueKeys: ['b', 'c'] }], 'en');
    expect(errors).toContainEqual({ path: 'options.0.translations.pt.name', code: 'too_long' });
    expect(errors).toContainEqual({ path: 'options.0.values.0.translations.en.label', code: 'too_long' });
    // 200 + " / " + 60 = 263 characters.
    expect(errors).toContainEqual({ path: 'variants.0.optionValueKeys', code: 'too_long' });
  });
});
