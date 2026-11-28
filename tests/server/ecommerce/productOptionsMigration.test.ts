import { describe, it, expect } from 'vitest';
import { createFakeDb, type FakeRelations } from './helpers/fakeDb';
import { migrateProductOptions } from '../../../server/src/services/modules/ecommerce/productOptionsMigration';

const P = 'plugin::littlebox-strapi-suite.ltb-st-module-ecommerce-';
const U = {
  product: `${P}product`,
  variant: `${P}variant`,
  variantTranslation: `${P}variant-translation`,
  productOption: `${P}product-option`,
  productOptionTranslation: `${P}product-option-translation`,
  productOptionValue: `${P}product-option-value`,
  productOptionValueTranslation: `${P}product-option-value-translation`,
};
const RELATIONS: FakeRelations = {
  [U.product]: { variants: [U.variant, 'product'], options: [U.productOption, 'product'] },
  [U.variant]: {
    translations: [U.variantTranslation, 'variant'],
    optionValues: [U.productOptionValue, 'variant_option_values', 'manyToMany'],
  },
  [U.productOption]: { translations: [U.productOptionTranslation, 'option'], values: [U.productOptionValue, 'option'] },
  [U.productOptionValue]: {
    option: [U.productOption, 'option', 'manyToOne'],
    translations: [U.productOptionValueTranslation, 'value'],
    variants: [U.variant, 'variant_option_values', 'manyToMany'],
  },
};

function setup(locales = ['en', 'pt-PT']) {
  const db = createFakeDb(Object.values(U), RELATIONS);
  const strapi: any = {
    db: { query: db.query, transaction: db.transaction },
    config: { get: () => ({ uuid: { modules: { ecommerce: U } } }) },
    plugin: () => ({
      service: () => ({ getDefaultLocale: async () => 'en', find: async () => locales.map((code) => ({ code })) }),
    }),
  };
  const t = db.tables;
  let vid = 0;
  const product = (id: number, variants: Record<string, string>[]) => {
    t[U.product].push({ id, active: true });
    variants.forEach((texts, position) => {
      vid += 1;
      t[U.variant].push({ id: vid, product: id, sku: `S${vid}`, position });
      for (const [locale, option] of Object.entries(texts)) {
        t[U.variantTranslation].push({ id: vid * 10 + locale.length, variant: vid, locale, option });
      }
    });
  };
  return { db, strapi, t, product };
}

const linksOf = async (db: any, variantId: number) =>
  ((await db.query(U.variant).findOne({ where: { id: variantId }, populate: { optionValues: true } })).optionValues ?? []).map(
    (v: any) => v.id
  );

describe('migrateProductOptions', () => {
  it('gives a multi-variant product one option whose values are the existing texts, per locale', async () => {
    const { db, strapi, t, product } = setup();
    product(1, [{ en: 'Black', 'pt-PT': 'Preto' }, { en: 'White' }]);
    expect(await migrateProductOptions(strapi)).toEqual({ migrated: 1 });

    expect(t[U.productOption]).toEqual([expect.objectContaining({ product: 1, position: 0 })]);
    expect(t[U.productOptionTranslation].map((r: any) => [r.locale, r.name])).toEqual([
      ['en', 'Option'],
      ['pt-PT', 'Opção'],
    ]);
    const labels = t[U.productOptionValueTranslation].map((r: any) => [r.value, r.locale, r.label]);
    const [black, white] = t[U.productOptionValue].map((v: any) => v.id);
    expect(labels).toEqual([
      [black, 'en', 'Black'],
      [black, 'pt-PT', 'Preto'],
      [white, 'en', 'White'],
    ]);
    expect(await linksOf(db, 1)).toEqual([black]);
    expect(await linksOf(db, 2)).toEqual([white]);
    // The texts are unchanged.
    expect(t[U.variantTranslation].map((r: any) => r.option)).toEqual(['Black', 'Preto', 'White']);
  });

  it('variants with the same text (case and spaces ignored) share one value', async () => {
    const { db, strapi, t, product } = setup();
    product(1, [{ en: 'M' }, { en: ' m ' }]);
    await migrateProductOptions(strapi);
    expect(t[U.productOptionValue]).toHaveLength(1);
    expect(await linksOf(db, 1)).toEqual(await linksOf(db, 2));
  });

  it('a blank default text takes another locale, else "Default"', async () => {
    const { strapi, t, product } = setup();
    product(1, [{ en: '', 'pt-PT': 'Azul' }, {}, { en: 'Red' }]);
    await migrateProductOptions(strapi);
    expect(t[U.productOptionValueTranslation].filter((r: any) => r.locale === 'en').map((r: any) => r.label)).toEqual([
      'Azul',
      'Default',
      'Red',
    ]);
  });

  it('a single variant with a blank text stays without options', async () => {
    const { strapi, t, product } = setup();
    product(1, [{ en: '' }]);
    expect(await migrateProductOptions(strapi)).toEqual({ migrated: 0 });
    expect(t[U.productOption]).toHaveLength(0);
  });

  it('a single variant with a text gets the option', async () => {
    const { strapi, t, product } = setup();
    product(1, [{ en: '500 ml' }]);
    expect(await migrateProductOptions(strapi)).toEqual({ migrated: 1 });
    expect(t[U.productOptionValueTranslation].map((r: any) => r.label)).toEqual(['500 ml']);
  });

  it('migration is idempotent', async () => {
    const { strapi, t, product } = setup();
    product(1, [{ en: 'S' }, { en: 'M' }]);
    await migrateProductOptions(strapi);
    const snapshot = JSON.stringify([t[U.productOption], t[U.productOptionValue], t[U.productOptionValueTranslation]]);
    expect(await migrateProductOptions(strapi)).toEqual({ migrated: 0 });
    expect(JSON.stringify([t[U.productOption], t[U.productOptionValue], t[U.productOptionValueTranslation]])).toBe(snapshot);
  });
});
