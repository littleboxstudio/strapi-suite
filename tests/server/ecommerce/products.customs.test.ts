import { describe, it, expect, vi } from 'vitest';
import { EcommerceValidationError } from '../../../server/src/services/modules/ecommerce/errors';
import EcommerceProductService from '../../../server/src/services/modules/ecommerce/products';
import EcommerceStockService from '../../../server/src/services/modules/ecommerce/stock';
import EcommerceOrganizationService from '../../../server/src/services/modules/ecommerce/organization';
import { validateProductInput } from '../../../server/src/services/modules/ecommerce/domain/catalog';
import { duplicateProductInput } from '../../../server/src/services/modules/ecommerce/domain/productDuplicate';
import { createFakeDb, type FakeRelations } from './helpers/fakeDb';

// The product service over the fake DB, as in products.test.ts.
const P = 'plugin::littlebox-strapi-suite.ltb-st-module-ecommerce-';
const UIDS = {
  product: `${P}product`,
  productTranslation: `${P}product-translation`,
  variant: `${P}variant`,
  variantTranslation: `${P}variant-translation`,
  image: `${P}image`,
  stockMovement: `${P}stock-movement`,
  order: `${P}order`,
  orderLine: `${P}order-line`,
  category: `${P}product-category`,
  categoryTranslation: `${P}product-category-translation`,
  tag: `${P}product-tag`,
  tagTranslation: `${P}product-tag-translation`,
  collection: `${P}collection`,
  collectionTranslation: `${P}collection-translation`,
  collectionProduct: `${P}collection-product`,
};

// relation name -> [target uid, foreign key on target]
const RELATIONS: FakeRelations = {
  [UIDS.product]: {
    translations: [UIDS.productTranslation, 'product'],
    variants: [UIDS.variant, 'product'],
    images: [UIDS.image, 'product'],
    category: [UIDS.category, 'category', 'manyToOne'],
    tags: [UIDS.tag, 'product_tags', 'manyToMany'],
    collectionMembers: [UIDS.collectionProduct, 'product'],
  },
  [UIDS.variant]: {
    product: [UIDS.product, 'product', 'manyToOne'],
    translations: [UIDS.variantTranslation, 'variant'],
    images: [UIDS.image, 'variant'],
  },
  [UIDS.orderLine]: { order: [UIDS.order, 'order', 'manyToOne'] },
  [UIDS.category]: {
    parent: [UIDS.category, 'parent', 'manyToOne'],
    children: [UIDS.category, 'parent'],
    translations: [UIDS.categoryTranslation, 'category'],
    products: [UIDS.product, 'category'],
  },
  [UIDS.tag]: {
    translations: [UIDS.tagTranslation, 'tag'],
    products: [UIDS.product, 'product_tags', 'manyToMany'],
  },
  [UIDS.collection]: {
    translations: [UIDS.collectionTranslation, 'collection'],
    members: [UIDS.collectionProduct, 'collection'],
  },
  [UIDS.collectionProduct]: {
    collection: [UIDS.collection, 'collection', 'manyToOne'],
    product: [UIDS.product, 'product', 'manyToOne'],
  },
};

function makeStrapi() {
  const { tables, query, transaction, connection, metadata } = createFakeDb(
    Object.values(UIDS),
    RELATIONS,
    { enforceUnique: [UIDS.stockMovement, UIDS.variant, UIDS.tag, UIDS.collectionProduct] }
  );

  const imageService = { remove: vi.fn(), removeFiles: vi.fn(async (_rows: any[]) => undefined) };
  const collectionService = { syncProducts: vi.fn(async (_ids: number[]) => undefined) };
  let stockService: any;
  let organizationService: any;

  const strapi: any = {
    db: { query, transaction, connection, metadata },
    config: { get: () => ({ uuid: { modules: { ecommerce: UIDS } } }) },
    plugin: (id: string) =>
      id === 'i18n'
        ? {
            service: () => ({
              getDefaultLocale: async () => 'en',
              find: async () => [
                { code: 'en', name: 'English' },
                { code: 'pt', name: 'Portuguese' },
              ],
            }),
          }
        : {
            service: (name: string) =>
              name === 'EcommerceStockService'
                ? stockService
                : name === 'EcommerceOrganizationService'
                  ? organizationService
                  : name === 'EcommerceCollectionService'
                    ? collectionService
                    : imageService,
          },
    log: { warn: vi.fn() },
  };
  stockService = EcommerceStockService({ strapi });
  organizationService = EcommerceOrganizationService({ strapi });
  return {
    service: EcommerceProductService({ strapi }),
    tables,
    imageService,
    collectionService,
    organizationService,
    transaction,
    query,
    strapi,
  };
}

const variant = (sku: string, extra: any = {}) => ({
  sku,
  price: 1000,
  tax: 23,
  stock: 5,
  weight: 1,
  width: 1,
  height: 1,
  depth: 1,
  active: true,
  translations: { en: { option: 'M' } },
  ...extra,
});

const input = (name = 'Camisa', variants: any[] = [variant('CAM-P-M')], extra: any = {}) => ({
  active: true,
  translations: { en: { name, description: '<p>x</p>' } },
  variants,
  ...extra,
});


const errorsOf = async (p: Promise<unknown>) => {
  const err: any = await p.then(
    () => {
      throw new Error('expected a rejection');
    },
    (e) => e
  );
  expect(err).toBeInstanceOf(EcommerceValidationError);
  return err.errors;
};

describe('product customs fields (spec 10, Ruling 16)', () => {
  it('saves hsCode 61091000 and originCountry PT, and returns them', async () => {
    const { service, tables } = makeStrapi();
    const { id } = await service.create(input('Camisa', [variant('A')], { hsCode: '61091000', originCountry: 'PT' }));
    expect(tables[UIDS.product][0]).toMatchObject({ hsCode: '61091000', originCountry: 'PT' });
    expect(await service.get(id)).toMatchObject({ hsCode: '61091000', originCountry: 'PT' });
  });

  it('normalizes: blanks become null, the country is upper-cased, spaces and dots leave the HS code', async () => {
    const { service, tables } = makeStrapi();
    await service.create(input('Camisa', [variant('A')], { hsCode: ' 6109.10 00 ', originCountry: 'pt' }));
    expect(tables[UIDS.product][0]).toMatchObject({ hsCode: '61091000', originCountry: 'PT' });
    await service.create(input('Calças', [variant('B')], { hsCode: '  ', originCountry: '' }));
    expect(tables[UIDS.product][1]).toMatchObject({ hsCode: null, originCountry: null });
  });

  it('a product without customs data gets nulls; an update that omits them keeps them', async () => {
    const { service, tables } = makeStrapi();
    const { id } = await service.create(input('Camisa', [variant('A')]));
    expect(tables[UIDS.product][0]).toMatchObject({ hsCode: null, originCountry: null });
    expect(await service.get(id)).toMatchObject({ hsCode: null, originCountry: null });

    await service.update(id, input('Camisa', [variant('A', { id: tables[UIDS.variant][0].id })], { hsCode: '610910', originCountry: 'CN' }));
    await service.update(id, input('Camisa', [variant('A', { id: tables[UIDS.variant][0].id })]));
    expect(tables[UIDS.product][0]).toMatchObject({ hsCode: '610910', originCountry: 'CN' });
    await service.update(id, input('Camisa', [variant('A', { id: tables[UIDS.variant][0].id })], { hsCode: null, originCountry: null }));
    expect(tables[UIDS.product][0]).toMatchObject({ hsCode: null, originCountry: null });
  });

  it.each(['12ab', '12345', '12345678901', 123456])('hsCode %s is invalid', async (hsCode) => {
    const { service, tables } = makeStrapi();
    expect(await errorsOf(service.create(input('Camisa', [variant('A')], { hsCode })))).toEqual([
      { path: 'hsCode', code: 'invalid' },
    ]);
    expect(tables[UIDS.product]).toHaveLength(0);
  });

  it.each(['XX', 'PRT', 'EU', 1])('originCountry %s is invalid', async (originCountry) => {
    const { service } = makeStrapi();
    expect(await errorsOf(service.create(input('Camisa', [variant('A')], { originCountry })))).toEqual([
      { path: 'originCountry', code: 'invalid' },
    ]);
  });

  it('validateProductInput checks the customs fields', () => {
    const base = input('Camisa', [variant('A')]);
    expect(validateProductInput({ ...base, hsCode: '6109100000', originCountry: 'US' } as any, 'en')).toEqual([]);
    expect(validateProductInput({ ...base, hsCode: '12ab' } as any, 'en')).toEqual([{ path: 'hsCode', code: 'invalid' }]);
  });

  it('a duplicate keeps the customs data', () => {
    const detail: any = {
      translations: { en: { name: 'Camisa', description: '<p>x</p>' } },
      categoryId: null,
      tags: [],
      collections: [],
      options: [],
      variants: [variant('A')],
      hsCode: '61091000',
      originCountry: 'PT',
    };
    expect(duplicateProductInput(detail, new Set())).toMatchObject({ hsCode: '61091000', originCountry: 'PT' });
    const none = duplicateProductInput({ ...detail, hsCode: null, originCountry: null }, new Set());
    expect(none).toMatchObject({ hsCode: null, originCountry: null });
  });
});
