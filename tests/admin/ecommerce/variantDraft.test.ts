import { describe, it, expect } from 'vitest';
import {
  draftToVariant,
  emptyVariantDraft,
  variantToDraft,
  withAdjustmentKey,
  mintUuid,
  takenCombinationError,
} from '../../../admin/src/ecommerce/utils/variantDraft';
import type { FormVariant } from '../../../admin/src/ecommerce/utils/productForm';

const saved: FormVariant = {
  id: 4,
  key: 'id-4',
  images: [],
  sku: 'TS-BLK',
  price: 2990,
  tax: 13,
  stock: 5,
  weight: 0.25,
  width: 10,
  height: 0,
  depth: 0,
  active: false,
  compareAtPrice: null,
  translations: { en: { option: 'Black' } },
  optionValueKeys: ['black'],
};

describe('variant drafts', () => {
  it('starts a new draft with sensible defaults', () => {
    expect(emptyVariantDraft('new-1')).toEqual({
      key: 'new-1',
      images: [],
      active: true,
      sku: '',
      stock: '0',
      price: '',
      compareAtPrice: '',
      taxChoice: '23',
      taxOther: '',
      weight: '0',
      width: '0',
      height: '0',
      depth: '0',
      optionValueKeys: [],
    });
  });

  it('converts a saved variant into strings (price in the ui locale)', () => {
    const draft = variantToDraft(saved, 'pt-PT');
    expect(draft).toMatchObject({
      id: 4,
      key: 'id-4',
      active: false,
      sku: 'TS-BLK',
      stock: '5',
      savedStock: 5,
      price: '29,90',
      taxChoice: '13',
      taxOther: '',
      weight: '0.25',
      width: '10',
      optionValueKeys: ['black'],
    });
    expect(variantToDraft(saved, 'en').price).toBe('29.90');
  });

  it('uses "other" for a tax outside the presets', () => {
    const draft = variantToDraft({ ...saved, tax: 5.5 }, 'en');
    expect(draft.taxChoice).toBe('other');
    expect(draft.taxOther).toBe('5.5');
  });

  it('round-trips a valid draft back into a variant', () => {
    const { variant, errors } = draftToVariant(variantToDraft(saved, 'pt-PT'));
    expect(errors).toEqual({});
    const { translations: _texts, ...rest } = saved;
    expect(variant).toEqual(rest);
  });

  it('parses decimals with a comma and the "other" tax', () => {
    const draft = {
      ...emptyVariantDraft('new-1'),
      sku: ' A ',
      price: '1 299,5',
      taxChoice: 'other',
      taxOther: '5,5',
      weight: '1,25',
    };
    const { variant, errors } = draftToVariant(draft);
    expect(errors).toEqual({});
    expect(variant).toMatchObject({ sku: 'A', price: 129950, tax: 5.5, weight: 1.25, stock: 0 });
  });

  it('reports field errors with server-compatible paths', () => {
    const draft = {
      ...emptyVariantDraft('new-1'),
      stock: '1.5',
      price: 'abc',
      taxChoice: 'other',
      taxOther: '101',
      width: '-1',
    };
    const { variant, errors } = draftToVariant(draft);
    expect(variant).toBeUndefined();
    expect(errors).toEqual({
      sku: 'required',
      stock: 'invalid_number',
      price: 'invalid_number',
      tax: 'out_of_range',
      width: 'invalid_number',
    });
  });

  it('requires one value of each option and a combination no other variant has', () => {
    const draft = { ...emptyVariantDraft('k', 2), sku: 'A', price: '1' };
    expect(draftToVariant(draft).errors).toEqual({ optionValueKeys: 'incomplete_combination' });
    const chosen = { ...draft, optionValueKeys: ['m', 'black'] };
    expect(draftToVariant(chosen, new Set(['m|black'])).errors).toEqual({ optionValueKeys: 'duplicate_combination' });
    expect(draftToVariant(chosen, new Set(['m|green'])).variant?.optionValueKeys).toEqual(['m', 'black']);
  });

  it('requires a price', () => {
    const draft = { ...emptyVariantDraft('k'), sku: 'A' };
    expect(draftToVariant(draft).errors).toEqual({ price: 'required' });
  });

  describe('compare-at price', () => {
    const named = { sku: 'A', price: '10' };

    it('shows a saved compare-at price in the ui locale, or blank', () => {
      expect(variantToDraft({ ...saved, compareAtPrice: 3990 }, 'pt-PT').compareAtPrice).toBe('39,90');
      expect(variantToDraft(saved, 'en').compareAtPrice).toBe('');
      expect(variantToDraft({ ...saved, compareAtPrice: undefined }, 'en').compareAtPrice).toBe('');
    });

    it('is optional: blank means none (null clears it on the server)', () => {
      const draft = { ...emptyVariantDraft('k'), ...named, compareAtPrice: '  ' };
      expect(draftToVariant(draft).variant).toMatchObject({ price: 1000, compareAtPrice: null });
    });

    it('parses a compare-at price above the price', () => {
      const draft = { ...emptyVariantDraft('k'), ...named, compareAtPrice: '12,5' };
      expect(draftToVariant(draft).variant).toMatchObject({ price: 1000, compareAtPrice: 1250 });
    });

    it('must be above the price', () => {
      for (const compareAtPrice of ['10', '9,99', '0']) {
        const draft = { ...emptyVariantDraft('k'), ...named, compareAtPrice };
        expect(draftToVariant(draft).errors).toEqual({ compareAtPrice: 'compare_at_not_above_price' });
      }
    });

    it('reports an invalid number, and no comparison while the price is invalid', () => {
      const bad = { ...emptyVariantDraft('k'), ...named, compareAtPrice: 'abc' };
      expect(draftToVariant(bad).errors).toEqual({ compareAtPrice: 'invalid_number' });
      const badPrice = { ...emptyVariantDraft('k'), ...named, price: 'x', compareAtPrice: '1' };
      expect(draftToVariant(badPrice).errors).toEqual({ price: 'invalid_number' });
    });
  });

  describe('stock', () => {
    const named = { sku: 'A', price: '1' };

    it('accepts a negative initial stock for a new variant', () => {
      const draft = { ...emptyVariantDraft('k'), ...named, stock: '-2' };
      expect(draftToVariant(draft).variant).toMatchObject({ stock: -2 });
      expect(draftToVariant(draft).variant).not.toHaveProperty('stockAdjustment');
    });

    it('sends the typed current stock of an existing variant as a difference from the saved one', () => {
      const down = { ...variantToDraft(saved, 'en'), stock: ' 2 ' };
      expect(draftToVariant(down).variant).toMatchObject({
        stock: 5,
        stockAdjustment: -3,
        stockExpected: 5,
      });
      const up = { ...variantToDraft(saved, 'en'), stock: '10' };
      expect(draftToVariant(up).variant).toMatchObject({ stock: 5, stockAdjustment: 5, stockExpected: 5 });
      const negative = { ...variantToDraft(saved, 'en'), stock: '-1' };
      expect(draftToVariant(negative).variant).toMatchObject({ stockAdjustment: -6 });
    });

    it('sends no adjustment when the stock is unchanged', () => {
      const draft = variantToDraft(saved, 'en');
      const variant = draftToVariant(draft).variant;
      expect(variant).not.toHaveProperty('stockAdjustment');
      expect(variant).not.toHaveProperty('stockExpected');
    });

    it('rejects an empty or non-integer stock', () => {
      expect(draftToVariant({ ...variantToDraft(saved, 'en'), stock: '' }).errors).toEqual({
        stock: 'required',
      });
      for (const stock of ['1.5', 'abc', '--1']) {
        const draft = { ...variantToDraft(saved, 'en'), stock };
        expect(draftToVariant(draft).errors).toEqual({ stock: 'invalid_number' });
      }
    });

    it('reopens a variant showing the stock its pending change will give', () => {
      const pending = variantToDraft({ ...saved, stockAdjustment: 4 }, 'en');
      expect(pending).toMatchObject({ stock: '9', savedStock: 5 });
      // confirming it again keeps the same difference
      expect(draftToVariant(pending).variant).toMatchObject({ stockAdjustment: 4, stockExpected: 5 });
    });

    it('mints an idempotency key per confirmed adjustment', () => {
      const mint = () => 'new-key';
      expect(withAdjustmentKey({ ...saved, stockAdjustment: 3 }, saved, mint)).toMatchObject({
        stockAdjustment: 3,
        stockAdjustmentKey: 'new-key',
      });
      // Reconfirming the same pending adjustment keeps its key.
      const pending = { ...saved, stockAdjustment: 3, stockAdjustmentKey: 'k1' };
      expect(withAdjustmentKey({ ...saved, stockAdjustment: 3 }, pending, mint).stockAdjustmentKey).toBe('k1');
      // A changed amount is a new adjustment.
      expect(withAdjustmentKey({ ...saved, stockAdjustment: 4 }, pending, mint).stockAdjustmentKey).toBe(
        'new-key'
      );
      // No adjustment, no key.
      expect(withAdjustmentKey(saved, pending, mint)).not.toHaveProperty('stockAdjustmentKey');
    });

    it('mints v4 uuids even without crypto.randomUUID', () => {
      const re = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
      expect(mintUuid()).toMatch(re);
      const original = crypto.randomUUID;
      try {
        (crypto as any).randomUUID = undefined;
        expect(mintUuid()).toMatch(re);
      } finally {
        (crypto as any).randomUUID = original;
      }
    });
  });
});

describe('takenCombinationError', () => {
  const taken = new Set(['red|s', 'blue|m']);
  it('flags a complete combination another variant has, as soon as it is chosen', () => {
    expect(takenCombinationError(['red', 's'], taken)).toBe('duplicate_combination');
    expect(takenCombinationError(['red', 'm'], taken)).toBeNull();
  });
  it('says nothing while the combination is incomplete, or without options', () => {
    expect(takenCombinationError(['red', ''], taken)).toBeNull();
    expect(takenCombinationError([], new Set([''])) ).toBeNull();
  });
});
