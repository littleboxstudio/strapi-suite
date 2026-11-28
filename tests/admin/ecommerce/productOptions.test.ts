import { describe, it, expect } from 'vitest';
import {
  MAX_VARIANTS,
  addOption,
  canRemoveOption,
  countCombinations,
  generateVariants,
  missingCombinations,
  removeValue,
  suggestSku,
  variantLabel,
  firstErrorPage,
  moveItem,
  applyOptionEdit,
  removeOptionWithVariants,
  optionRemovalBlocked,
  cleanOptionDraft,
  validateOptionDraft,
} from '../../../admin/src/ecommerce/utils/productOptions';
import {
  buildProductInput,
  productFormFromDetail,
  validateProductForm,
  type FormOption,
  type FormVariant,
  type ProductForm,
} from '../../../admin/src/ecommerce/utils/productForm';
import { emptyOrganization } from '../../../admin/src/ecommerce/utils/productForm';
import type { ProductDetail } from '../../../admin/src/ecommerce/types';

const option = (key: string, name: string, labels: string[]): FormOption => ({
  key,
  translations: { en: { name }, pt: { name: '' } },
  values: labels.map((label) => ({ key: `${key}-${label}`, translations: { en: { label }, pt: { label: '' } } })),
});

const variant = (keys: string[], over: Partial<FormVariant> = {}): FormVariant => ({
  key: `v-${keys.join('-')}`,
  images: [],
  sku: `SKU-${keys.join('-')}`,
  price: 2990,
  compareAtPrice: null,
  tax: 13,
  stock: 0,
  weight: 1,
  width: 2,
  height: 3,
  depth: 4,
  active: true,
  optionValueKeys: keys,
  ...over,
});

const form = (options: FormOption[], variants: FormVariant[] = []): ProductForm => ({
  active: true,
  translations: { en: { name: 'T-Shirt', shortDescription: '', description: '<p>x</p>' } },
  options,
  variants,
  organization: emptyOrganization(),
});

let n = 0;
const newKey = () => `new-${(n += 1)}`;

describe('product options in the form', () => {
  it('counts the combinations (no options = one)', () => {
    expect(countCombinations([])).toBe(1);
    expect(countCombinations([option('a', 'A', ['1', '2']), option('b', 'B', ['1', '2', '3']), option('c', 'C', ['1', '2', '3', '4'])])).toBe(24);
    expect(countCombinations([option('a', 'A', [])])).toBe(0);
    expect(MAX_VARIANTS).toBe(2000);
  });

  it('lists the missing combinations in option / value order, skipping existing ones', () => {
    const size = option('size', 'Size', ['S', 'M']);
    const colour = option('colour', 'Colour', ['Black', 'Green']);
    const existing = [variant(['size-S', 'colour-Green'])];
    expect(missingCombinations([size, colour], existing, 10)).toEqual([
      ['size-S', 'colour-Black'],
      ['size-M', 'colour-Black'],
      ['size-M', 'colour-Green'],
    ]);
    expect(missingCombinations([size, colour], existing, 1)).toEqual([['size-S', 'colour-Black']]);
  });

  it('generate fills up to 2000 counting existing variants', () => {
    const big = option('a', 'A', Array.from({ length: 50 }, (_, i) => `A${i}`));
    const other = option('b', 'B', Array.from({ length: 50 }, (_, i) => `B${i}`));
    const existing = Array.from({ length: 10 }, (_, i) => variant([`a-A${i}`, 'b-B0']));
    const variants = generateVariants(form([big, other], existing), 'en', newKey);
    expect(variants).toHaveLength(2000);
    const keys = new Set(variants.map((v) => v.optionValueKeys!.join('|')));
    expect(keys.size).toBe(2000);
    expect(variants.slice(0, 10)).toEqual(existing);
  });

  it('generated variants copy price, tax and dimensions from the first variant, with stock 0 and a suggested SKU', () => {
    const size = option('size', 'Size', ['M']);
    const colour = option('colour', 'Colour', ['Black', 'Green']);
    const first = variant(['size-M', 'colour-Black'], { sku: 'T-SHIRT-M-GREEN', price: 1500, compareAtPrice: 2000, stock: 9 });
    const [, generated] = generateVariants(form([size, colour], [first]), 'en', newKey);
    expect(generated).toMatchObject({
      price: 1500,
      compareAtPrice: 2000,
      tax: 13,
      weight: 1,
      width: 2,
      height: 3,
      depth: 4,
      stock: 0,
      active: true,
      optionValueKeys: ['size-M', 'colour-Green'],
      sku: 'T-SHIRT-M-GREEN-2',
      images: [],
    });
    expect(generated.id).toBeUndefined();
  });

  it('without variants, generated ones start at price 0 and tax 23', () => {
    const [generated] = generateVariants(form([option('size', 'Size', ['S'])]), 'en', newKey);
    expect(generated).toMatchObject({ price: 0, tax: 23, stock: 0, sku: 'T-SHIRT-S' });
  });

  it('suggests an upper-case SKU from the name and labels, unique among the taken ones', () => {
    expect(suggestSku('T-shirt Algodão', ['M', 'Preto'], new Set())).toBe('T-SHIRT-ALGODAO-M-PRETO');
    expect(suggestSku('Tee', ['M'], new Set(['TEE-M', 'TEE-M-2']))).toBe('TEE-M-3');
  });

  it('adding an option assigns its first value to existing variants', () => {
    const size = option('size', 'Size', ['S', 'M']);
    const f = addOption(form([size], [variant(['size-S']), variant(['size-M'])]), option('colour', 'Colour', ['Black', 'Green']));
    expect(f.options).toHaveLength(2);
    expect(f.variants.map((v) => v.optionValueKeys)).toEqual([
      ['size-S', 'colour-Black'],
      ['size-M', 'colour-Black'],
    ]);
  });

  it('an option can be removed only with a single value', () => {
    expect(canRemoveOption(option('a', 'A', ['1']))).toBe(true);
    expect(canRemoveOption(option('a', 'A', []))).toBe(true);
    expect(canRemoveOption(option('a', 'A', ['1', '2']))).toBe(false);
  });

  it('removing a value removes the variants that use it', () => {
    const size = option('size', 'Size', ['S', 'M']);
    const keep = variant(['size-S']);
    const gone = variant(['size-M']);
    const { form: next, removedVariants } = removeValue(form([size], [keep, gone]), 0, 'size-M');
    expect(next.options[0].values.map((v) => v.key)).toEqual(['size-S']);
    expect(next.variants).toEqual([keep]);
    expect(removedVariants).toEqual([gone]);
  });

  it('labels a variant with its values in the locale, default-locale label when blank', () => {
    const size = option('size', 'Size', ['M']);
    const colour: FormOption = {
      key: 'colour',
      translations: { en: { name: 'Colour' } },
      values: [{ key: 'black', translations: { en: { label: 'Black' }, pt: { label: 'Preto' } } }],
    };
    const f = form([size, colour], [variant(['size-M', 'black'])]);
    expect(variantLabel(f, f.variants[0], 'pt', 'en')).toBe('M / Preto');
    expect(variantLabel(form([]), variant([]), 'en', 'en')).toBe('');
  });
});

describe('product form with options', () => {
  it('sends the options and each variant value keys, without client-only fields', () => {
    const size = option('size', 'Size', ['S']);
    size.values[0].deletable = false;
    const input = buildProductInput(form([size], [variant(['size-S'], { deletable: true })]));
    expect(input.options).toEqual([
      { key: 'size', translations: { en: { name: 'Size' }, pt: { name: '' } }, values: [{ key: 'size-S', translations: { en: { label: 'S' }, pt: { label: '' } } }] },
    ]);
    expect(input.variants[0].optionValueKeys).toEqual(['size-S']);
    expect(input.variants[0]).not.toHaveProperty('deletable');
    expect(input.variants[0]).not.toHaveProperty('translations');
  });

  it('loads options from the detail, every locale filled', () => {
    const detail = {
      id: 1,
      active: true,
      deletable: true,
      translations: { en: { name: 'Tee', description: '<p>x</p>' } },
      categoryId: null,
      categoryPath: [],
      tags: [],
      collections: [],
      images: [],
      options: [{ key: 'id-5', id: 5, translations: { en: { name: 'Size' } }, values: [{ key: 'id-9', id: 9, translations: { en: { label: 'S' } }, deletable: false }] }],
      variants: [{ id: 3, sku: 'A', price: 1, tax: 23, stock: 0, weight: 0, width: 0, height: 0, depth: 0, active: true, compareAtPrice: null, images: [], deletable: true, translations: { en: { option: 'S' } }, optionValueKeys: ['id-9'] }],
    } as unknown as ProductDetail;
    const f = productFormFromDetail(detail, ['en', 'pt']);
    expect(f.options[0]).toEqual({
      key: 'id-5',
      id: 5,
      translations: { en: { name: 'Size' }, pt: { name: '' } },
      values: [{ key: 'id-9', id: 9, translations: { en: { label: 'S' }, pt: { label: '' } }, deletable: false }],
    });
    expect(f.variants[0].optionValueKeys).toEqual(['id-9']);
  });

  it('checks options and combinations before sending', () => {
    const size = option('size', 'Size', ['S', 's']);
    const errors = validateProductForm(form([size], [variant(['size-S']), variant(['size-S'])]), 'en');
    expect(errors).toContainEqual({ path: 'options.0.values.1.translations.en.label', code: 'duplicate_value' });
    expect(errors).toContainEqual({ path: 'variants.1.optionValueKeys', code: 'duplicate_combination' });
  });
});

describe('field lengths in the form', () => {
  it('refuses names, labels and composed texts over 255 characters', () => {
    const size = option('size', 'Size', ['y'.repeat(200)]);
    const colour = option('colour', 'Colour', ['z'.repeat(60), 'w'.repeat(256)]);
    const errors = validateProductForm(form([size, colour], [variant([size.values[0].key, colour.values[0].key])]), 'en');
    expect(errors).toContainEqual({ path: 'options.1.values.1.translations.en.label', code: 'too_long' });
    expect(errors).toContainEqual({ path: 'variants.0.optionValueKeys', code: 'too_long' });
  });
});

describe('variants table paging', () => {
  it('finds the page of the first variant with an error (50 rows per page)', () => {
    expect(firstErrorPage({ 'variants.1234.sku': 'duplicate_sku', 'variants.70.price': 'required' }, 50)).toBe(2);
    expect(firstErrorPage({ variants: 'min_variants', 'translations.en.name': 'required' }, 50)).toBeNull();
    expect(firstErrorPage({ 'variants.3.optionValueKeys': 'too_long' }, 50)).toBe(1);
  });
});

describe('options table and modal', () => {
  it('moveItem moves an item to another place', () => {
    expect(moveItem(['a', 'b', 'c'], 0, 2)).toEqual(['b', 'c', 'a']);
    expect(moveItem(['a', 'b', 'c'], 2, 0)).toEqual(['c', 'a', 'b']);
    expect(moveItem(['a', 'b'], 1, 1)).toEqual(['a', 'b']);
    expect(moveItem(['a', 'b'], 5, 0)).toEqual(['a', 'b']);
  });

  it('applyOptionEdit adds a new option: existing variants take its first value', () => {
    const size = option('s', 'Size', ['M', 'L']);
    const f = form([size], [variant(['s-M'])]);
    const colour = option('c', 'Colour', ['Black', 'White']);
    const { form: next, removedVariants } = applyOptionEdit(f, null, colour);
    expect(next.options.map((o) => o.key)).toEqual(['s', 'c']);
    expect(next.variants[0].optionValueKeys).toEqual(['s-M', 'c-Black']);
    expect(removedVariants).toEqual([]);
  });

  it('applyOptionEdit replaces an option and removes the variants of deleted values', () => {
    const size = option('s', 'Size', ['M', 'L']);
    const f = form([size], [variant(['s-M']), variant(['s-L'])]);
    const edited = { ...size, values: [size.values[1]] };
    const { form: next, removedVariants } = applyOptionEdit(f, 0, edited);
    expect(next.options[0].values.map((v) => v.key)).toEqual(['s-L']);
    expect(next.variants.map((v) => v.sku)).toEqual(['SKU-s-L']);
    expect(removedVariants.map((v) => v.sku)).toEqual(['SKU-s-M']);
  });

  it('removeOptionWithVariants keeps the first variant of each remaining combination', () => {
    const size = option('s', 'Size', ['M', 'L']);
    const colour = option('c', 'Colour', ['Black', 'White']);
    const f = form([size, colour], [
      variant(['s-M', 'c-Black']),
      variant(['s-L', 'c-Black']),
      variant(['s-M', 'c-White']),
    ]);
    const { form: next, removedVariants } = removeOptionWithVariants(f, 0);
    expect(next.options.map((o) => o.key)).toEqual(['c']);
    expect(next.variants.map((v) => v.optionValueKeys)).toEqual([['c-Black'], ['c-White']]);
    expect(removedVariants.map((v) => v.sku)).toEqual(['SKU-s-L-c-Black']);
  });

  it('removeOptionWithVariants of the last option keeps a single variant', () => {
    const size = option('s', 'Size', ['M', 'L']);
    const f = form([size], [variant(['s-M']), variant(['s-L'])]);
    const { form: next, removedVariants } = removeOptionWithVariants(f, 0);
    expect(next.options).toEqual([]);
    expect(next.variants.map((v) => v.optionValueKeys)).toEqual([[]]);
    expect(removedVariants).toHaveLength(1);
  });

  it('optionRemovalBlocked when a value or a variant to remove was ordered', () => {
    const size = option('s', 'Size', ['M', 'L']);
    expect(optionRemovalBlocked(form([size], [variant(['s-M'])]), 0)).toBe(false);
    const ordered = { ...size, values: [{ ...size.values[0], deletable: false }, size.values[1]] };
    expect(optionRemovalBlocked(form([ordered], [variant(['s-M'])]), 0)).toBe(true);
    expect(
      optionRemovalBlocked(form([size], [variant(['s-M']), variant(['s-L'], { deletable: false })]), 0)
    ).toBe(true);
  });

  it('cleanOptionDraft drops new rows left blank in every locale', () => {
    const size = option('s', 'Size', ['M']);
    const draft = {
      ...size,
      values: [
        ...size.values,
        { key: 'new-1', translations: { en: { label: '  ' } } },
        { key: 'new-2', translations: { pt: { label: 'G' } } },
      ],
    };
    expect(cleanOptionDraft(draft).values.map((v) => v.key)).toEqual(['s-M', 'new-2']);
  });

  it('validateOptionDraft checks the name, the values and duplicates', () => {
    const size = option('s', 'Size', ['M', 'L']);
    const colour = option('c', 'Colour', ['Black']);
    expect(validateOptionDraft(size, [colour], 'en')).toEqual({});
    expect(validateOptionDraft({ ...size, translations: { en: { name: ' ' } } }, [], 'en')).toEqual({
      name: 'required',
    });
    expect(validateOptionDraft({ ...size, translations: { en: { name: 'colour' } } }, [colour], 'en')).toEqual({
      name: 'duplicate_option',
    });
    expect(validateOptionDraft({ ...size, values: [] }, [], 'en')).toEqual({ values: 'min_values' });
    const dup = { ...size, values: [size.values[0], { key: 'x', translations: { en: { label: ' m ' } } }] };
    expect(validateOptionDraft(dup, [], 'en')).toEqual({ 'values.1': 'duplicate_value' });
    const blank = { ...size, values: [size.values[0], { key: 'y', translations: { pt: { label: 'G' } } }] };
    expect(validateOptionDraft(blank, [], 'en')).toEqual({ 'values.1': 'required' });
  });
});
