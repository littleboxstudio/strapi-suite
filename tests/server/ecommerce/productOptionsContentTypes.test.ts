import { describe, it, expect } from 'vitest';
import contentTypes from '../../../server/src/content-types';
import config from '../../../server/src/config';

const P = 'plugin::littlebox-strapi-suite.ltb-st-module-ecommerce-';
const get = (n: string): any => (contentTypes as any)[`ltb-st-module-ecommerce-${n}`]?.schema;

const collections: Record<string, string> = {
  'product-option': 'ltb_st_module_ecommerce_product_options',
  'product-option-translation': 'ltb_st_module_ecommerce_product_option_translations',
  'product-option-value': 'ltb_st_module_ecommerce_product_option_values',
  'product-option-value-translation': 'ltb_st_module_ecommerce_product_option_value_translations',
};
const names: Record<string, string[]> = {
  'product-option': ['product', 'position', 'values', 'translations'],
  'product-option-translation': ['option', 'locale', 'name'],
  'product-option-value': ['option', 'position', 'translations', 'variants'],
  'product-option-value-translation': ['value', 'locale', 'label'],
};

describe('ecommerce product options content-types', () => {
  for (const [name, attrs] of Object.entries(names)) {
    it(`${name} is registered, hidden and well formed`, () => {
      const s = get(name);
      expect(s).toBeDefined();
      expect(s.kind).toBe('collectionType');
      expect(s.info.singularName).toBe(`ltb-st-module-ecommerce-${name}`);
      expect(s.collectionName).toBe(collections[name]);
      expect(s.pluginOptions['content-manager'].visible).toBe(false);
      expect(s.pluginOptions['content-type-builder'].visible).toBe(false);
      expect(s.pluginOptions.i18n.localized).toBe(false);
      expect(s.options.draftAndPublish).toBe(false);
      expect(Object.keys(s.attributes).sort()).toEqual([...attrs].sort());
    });
  }

  it('registers the config uids', () => {
    const u = (config as any).default.uuid.modules.ecommerce;
    expect(u.productOption).toBe(`${P}product-option`);
    expect(u.productOptionTranslation).toBe(`${P}product-option-translation`);
    expect(u.productOptionValue).toBe(`${P}product-option-value`);
    expect(u.productOptionValueTranslation).toBe(`${P}product-option-value-translation`);
  });

  it('one-to-many / many-to-one pairs are symmetric', () => {
    const pairs: [string, string, string, string][] = [
      ['product', 'options', 'product-option', 'product'],
      ['product-option', 'translations', 'product-option-translation', 'option'],
      ['product-option', 'values', 'product-option-value', 'option'],
      ['product-option-value', 'translations', 'product-option-value-translation', 'value'],
    ];
    for (const [owner, attr, target, back] of pairs) {
      const o = get(owner).attributes[attr];
      const t = get(target).attributes[back];
      expect(o).toMatchObject({ relation: 'oneToMany', target: P + target, mappedBy: back });
      expect(t).toMatchObject({ relation: 'manyToOne', target: P + owner, inversedBy: attr });
    }
  });

  it('variants and values are a symmetric many-to-many; the variant text is no longer required', () => {
    expect(get('variant').attributes.optionValues).toMatchObject({
      type: 'relation', relation: 'manyToMany', target: `${P}product-option-value`, inversedBy: 'variants',
    });
    expect(get('product-option-value').attributes.variants).toMatchObject({
      type: 'relation', relation: 'manyToMany', target: `${P}variant`, mappedBy: 'optionValues',
    });
    expect(get('variant-translation').attributes.option.required).not.toBe(true);
    expect(get('product-option-translation').attributes.name.required).toBe(true);
    expect(get('product-option-value-translation').attributes.label.required).toBe(true);
  });
});
