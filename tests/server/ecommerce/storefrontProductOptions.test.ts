import { describe, it, expect } from 'vitest';
import EcommerceStorefrontCatalogService from '../../../server/src/services/modules/ecommerce/storefrontCatalog';
import { createFakeDb, type FakeRelations } from './helpers/fakeDb';

const P = 'plugin::littlebox-strapi-suite.ltb-st-module-ecommerce-';
const UIDS = {
  product: `${P}product`,
  productTranslation: `${P}product-translation`,
  variant: `${P}variant`,
  variantTranslation: `${P}variant-translation`,
  productOption: `${P}product-option`,
  productOptionTranslation: `${P}product-option-translation`,
  productOptionValue: `${P}product-option-value`,
  productOptionValueTranslation: `${P}product-option-value-translation`,
  image: `${P}image`,
};
const RELATIONS: FakeRelations = {
  [UIDS.product]: {
    translations: [UIDS.productTranslation, 'product'],
    variants: [UIDS.variant, 'product'],
    options: [UIDS.productOption, 'product'],
    images: [UIDS.image, 'product'],
  },
  [UIDS.variant]: {
    translations: [UIDS.variantTranslation, 'variant'],
    images: [UIDS.image, 'variant'],
    optionValues: [UIDS.productOptionValue, 'variant_option_values', 'manyToMany'],
  },
  [UIDS.productOption]: {
    translations: [UIDS.productOptionTranslation, 'option'],
    values: [UIDS.productOptionValue, 'option'],
  },
  [UIDS.productOptionValue]: {
    translations: [UIDS.productOptionValueTranslation, 'value'],
    variants: [UIDS.variant, 'variant_option_values', 'manyToMany'],
  },
};

function setup() {
  const fake = createFakeDb(Object.values(UIDS), RELATIONS);
  const strapi: any = {
    db: { query: fake.query },
    config: { get: () => ({ uuid: { modules: { ecommerce: UIDS } } }) },
    plugin: () => ({
      service: () => ({
        getDefaultLocale: async () => 'en',
        find: async () => [{ code: 'en' }, { code: 'pt' }],
        getStoreSettings: async () => ({}),
      }),
    }),
  };
  return { service: EcommerceStorefrontCatalogService({ strapi }), fake };
}

describe('storefront product options', () => {
  it('returns the options for selectors and each variant value ids; unused values are hidden', async () => {
    const { service, fake } = setup();
    const t = fake.tables;
    t[UIDS.product].push({ id: 1, active: true });
    t[UIDS.productTranslation].push({ id: 1, product: 1, locale: 'en', name: 'Tee', slug: 'tee', description: '' });
    // Size (S, M) and Colour (Black, Green); Green's only variant is inactive.
    t[UIDS.productOption].push({ id: 1, product: 1, position: 1 }, { id: 2, product: 1, position: 0 });
    t[UIDS.productOptionTranslation].push(
      { id: 1, option: 1, locale: 'en', name: 'Colour' },
      { id: 2, option: 1, locale: 'pt', name: 'Cor' },
      { id: 3, option: 2, locale: 'en', name: 'Size' }
    );
    t[UIDS.productOptionValue].push(
      { id: 10, option: 2, position: 0 },
      { id: 11, option: 2, position: 1 },
      { id: 20, option: 1, position: 0 },
      { id: 21, option: 1, position: 1 }
    );
    t[UIDS.productOptionValueTranslation].push(
      { id: 1, value: 10, locale: 'en', label: 'S' },
      { id: 2, value: 11, locale: 'en', label: 'M' },
      { id: 3, value: 20, locale: 'en', label: 'Black' },
      { id: 4, value: 20, locale: 'pt', label: 'Preto' },
      { id: 5, value: 21, locale: 'en', label: 'Green' }
    );
    const variant = (id: number, active: boolean, position: number) => {
      t[UIDS.variant].push({ id, product: 1, sku: `V${id}`, price: 100, tax: 23, stock: 1, active, position });
      t[UIDS.variantTranslation].push({ id, variant: id, locale: 'en', option: `text ${id}` });
    };
    variant(100, true, 0);
    variant(101, true, 1);
    variant(102, false, 2);
    // Links through the many-to-many (written the way the service writes them).
    for (const [vid, values] of [[100, [10, 20]], [101, [11, 20]], [102, [11, 21]]] as [number, number[]][]) {
      await fake.query(UIDS.variant).update({ where: { id: vid }, data: { optionValues: { set: values } } });
    }

    const detail: any = await service.getProduct('tee', 'pt');
    expect(detail.options).toEqual([
      { id: 2, name: 'Size', values: [{ id: 10, label: 'S' }, { id: 11, label: 'M' }] },
      { id: 1, name: 'Cor', values: [{ id: 20, label: 'Preto' }] },
    ]);
    expect(detail.variants.map((v: any) => [v.id, v.optionValueIds, v.option])).toEqual([
      [100, [10, 20], 'text 100'],
      [101, [11, 20], 'text 101'],
    ]);
  });

  it('a product without options returns an empty list and no value ids', async () => {
    const { service, fake } = setup();
    const t = fake.tables;
    t[UIDS.product].push({ id: 1, active: true });
    t[UIDS.productTranslation].push({ id: 1, product: 1, locale: 'en', name: 'Mug', slug: 'mug', description: '' });
    t[UIDS.variant].push({ id: 5, product: 1, sku: 'MUG', price: 100, tax: 23, stock: 1, active: true, position: 0 });
    const detail: any = await service.getProduct('mug', 'en');
    expect(detail.options).toEqual([]);
    expect(detail.variants[0].optionValueIds).toEqual([]);
  });
});
