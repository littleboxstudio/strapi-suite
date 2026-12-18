import { describe, it, expect, vi } from 'vitest';
import { EcommerceValidationError, EcommerceNotFoundError } from '../../../server/src/services/modules/ecommerce/errors';
import EcommerceProductService from '../../../server/src/services/modules/ecommerce/products';
import EcommerceStockService from '../../../server/src/services/modules/ecommerce/stock';
import EcommerceOrganizationService from '../../../server/src/services/modules/ecommerce/organization';
import { createFakeDb, type FakeRelations } from './helpers/fakeDb';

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

describe('EcommerceProductService', () => {
  it('list paginates 50 per page', async () => {
    const { service } = makeStrapi();
    for (let i = 0; i < 120; i += 1) await service.create(input(`P${i}`, [variant(`SKU-${i}`)]));
    const res = await service.list({ page: 2 });
    expect(res.results).toHaveLength(50);
    expect(res.pagination).toEqual({ page: 2, pageSize: 50, total: 120, pageCount: 3 });
    // Catalog order: new products go to the end, so the second page holds the 51st to the 100th.
    expect(res.results.map((r) => r.name)).toEqual(Array.from({ length: 50 }, (_, i) => `P${i + 50}`));
  });

  it('list searches by SKU', async () => {
    const { service, tables } = makeStrapi();
    await service.create(input('Camisa', [variant('CAM-P-M'), variant('CAM-P-L', { price: 2000 })]));
    tables[UIDS.variant][1].stock = -1; // negative stock comes from order flows, not the form
    await service.create(input('Calças', [variant('CAL-1')]));
    const res = await service.list({ page: 1, search: 'cam-p' });
    expect(res.results).toHaveLength(1);
    expect(res.results[0]).toMatchObject({
      name: 'Camisa',
      skus: ['CAM-P-M', 'CAM-P-L'],
      priceMin: 1000,
      priceMax: 2000,
      stockTotal: 4,
      variantCount: 2,
      hasNegativeStock: true,
      thumbnailUrl: null,
    });
  });

  it('list searches by name in any locale', async () => {
    const { service } = makeStrapi();
    await service.create(
      input('Camisa', [variant('A')], {
        translations: { en: { name: 'Shirt', description: '<p>x</p>' }, pt: { name: 'Camisola', description: '' } },
      })
    );
    expect((await service.list({ page: 1, search: 'camis' })).results).toHaveLength(1);
    expect((await service.list({ page: 1, locale: 'pt' })).results[0].name).toBe('Camisola');
  });

  it('generates unique slugs per locale', async () => {
    const { service, tables } = makeStrapi();
    await service.create(input('Camisa', [variant('A')]));
    await service.create(input('Camisa', [variant('B')]));
    expect(tables[UIDS.productTranslation].map((t) => t.slug)).toEqual(['camisa', 'camisa-2']);
  });

  it('falls back to "product" slug for non-latin names and keeps slug on update', async () => {
    const { service, tables } = makeStrapi();
    const { id } = await service.create(input('日本', [variant('A')]));
    expect(tables[UIDS.productTranslation][0].slug).toBe('product');
    await service.update(id, input('日本', [variant('A')]));
    expect(tables[UIDS.productTranslation]).toHaveLength(1);
    expect(tables[UIDS.productTranslation][0].slug).toBe('product');
  });

  it('keeps the slug of an existing translation when the name changes', async () => {
    const { service, tables } = makeStrapi();
    const { id } = await service.create(input('Caneca', [variant('A')]));
    expect(tables[UIDS.productTranslation][0].slug).toBe('caneca');
    await service.update(id, input('Caneca Azul', [variant('A')]));
    expect(tables[UIDS.productTranslation]).toHaveLength(1);
    expect(tables[UIDS.productTranslation][0]).toMatchObject({ name: 'Caneca Azul', slug: 'caneca' });
  });

  it('generates the slug of a new translation and renews it after delete and recreate', async () => {
    const { service, tables } = makeStrapi();
    const { id } = await service.create(input('Caneca', [variant('A')]));
    const base = input('Caneca', [variant('A')]);
    await service.update(id, { ...base, translations: { ...base.translations, pt: { name: 'Chávena Grande', description: '' } } });
    const pt = () => tables[UIDS.productTranslation].find((t) => t.locale === 'pt');
    expect(pt()!.slug).toBe('chavena-grande');
    await service.update(id, { ...base, translations: { ...base.translations, pt: { name: '', description: '' } } });
    expect(pt()).toBeUndefined();
    await service.update(id, { ...base, translations: { ...base.translations, pt: { name: 'Taça', description: '' } } });
    expect(pt()!.slug).toBe('taca');
  });

  it('rejects a SKU used by another product and creates nothing', async () => {
    const { service, tables } = makeStrapi();
    await service.create(input('Camisa', [variant('DUP')]));
    const before = JSON.stringify(tables);
    const err: any = await service.create(input('Outra', [variant('OK'), variant('DUP')])).catch((e) => e);
    expect(err).toBeInstanceOf(EcommerceValidationError);
    expect(err.errors).toContainEqual({ path: 'variants.1.sku', code: 'duplicate_sku' });
    expect(JSON.stringify(tables)).toBe(before);
  });

  it('returns validation errors from domain rules', async () => {
    const { service } = makeStrapi();
    const err: any = await service.create(input('', [])).catch((e) => e);
    expect(err.errors.map((e: any) => e.code)).toEqual(
      expect.arrayContaining(['required', 'min_variants'])
    );
  });

  it('update deletes omitted variants and their images', async () => {
    const { service, tables, imageService } = makeStrapi();
    const { id } = await service.create(input('Camisa', [variant('A'), variant('B')]));
    const detail = await service.get(id);
    const [a, b] = detail.variants;
    tables[UIDS.image].push(
      { id: 10, variant: b.id, position: 1, url: '/b1' },
      { id: 11, variant: b.id, position: 2, url: '/b2' },
      { id: 12, variant: a.id, position: 1, url: '/a1' }
    );
    await service.update(id, { ...input('Camisa', []), variants: [{ ...variant('A'), id: a.id }] });

    expect(imageService.remove).not.toHaveBeenCalled();
    expect(imageService.removeFiles).toHaveBeenCalledTimes(1);
    expect(imageService.removeFiles.mock.calls[0][0].map((r: any) => r.id)).toEqual([10, 11]);
    expect(tables[UIDS.image].map((i) => i.id)).toEqual([12]);
    expect(tables[UIDS.variant].map((v) => v.id)).toEqual([a.id]);
    expect(tables[UIDS.variantTranslation].every((t) => t.variant === a.id)).toBe(true);
  });

  it('does not delete image files when the transaction fails', async () => {
    const { service, tables, imageService, transaction } = makeStrapi();
    const { id } = await service.create(input('Camisa', [variant('A'), variant('B')]));
    const [a, b] = (await service.get(id)).variants;
    tables[UIDS.image].push({ id: 10, variant: b.id, position: 1, url: '/b1' });
    const original = transaction.getMockImplementation()!;
    transaction.mockImplementationOnce((cb: (ctx: { trx: any }) => Promise<any>) =>
      original(async (ctx) => {
        await cb(ctx);
        throw new Error('commit failed');
      })
    );
    await expect(
      service.update(id, { ...input('Camisa', []), variants: [{ ...variant('A'), id: a.id }] })
    ).rejects.toThrow('commit failed');
    expect(imageService.remove).not.toHaveBeenCalled();
    expect(imageService.removeFiles).not.toHaveBeenCalled();
    expect(tables[UIDS.image].map((i) => i.id)).toEqual([10]);
    expect(tables[UIDS.variant]).toHaveLength(2);
  });

  it('update keeps the same SKU on the same product and upserts translations', async () => {
    const { service, tables } = makeStrapi();
    const { id } = await service.create(input('Camisa', [variant('A')]));
    const { variants } = await service.get(id);
    await service.update(id, input('Camisa 2', [{ ...variants[0], price: 3000 }]));
    expect(tables[UIDS.productTranslation]).toHaveLength(1);
    expect(tables[UIDS.productTranslation][0].name).toBe('Camisa 2');
    expect(tables[UIDS.variant][0].price).toBe(3000);
    expect(tables[UIDS.variantTranslation]).toHaveLength(1);
  });

  it('strips links from description', async () => {
    const { service, tables } = makeStrapi();
    await service.create(
      input('Camisa', [variant('A')], {
        translations: { en: { name: 'Camisa', description: '<p>ver <a href="x">aqui</a></p>' } },
      })
    );
    expect(tables[UIDS.productTranslation][0].description).toBe('<p>ver aqui</p>');
  });

  it('get returns detail with thumbnails ordering and list thumbnail fallback', async () => {
    const { service, tables } = makeStrapi();
    const { id } = await service.create(input('Camisa', [variant('A')]));
    const d = await service.get(id);
    tables[UIDS.image].push({ id: 1, variant: d.variants[0].id, position: 1, url: '/v1' });
    expect((await service.list({ page: 1 })).results[0].thumbnailUrl).toBe('/v1');
    tables[UIDS.image].push({ id: 2, product: id, position: 1, url: '/p1' });
    expect((await service.list({ page: 1 })).results[0].thumbnailUrl).toBe('/p1');
    expect((await service.get(id)).translations.en.slug).toBe('camisa');
  });

  it('exposes locales', async () => {
    const { service } = makeStrapi();
    expect(await service.getDefaultLocale()).toBe('en');
    expect(await service.getLocales()).toEqual([
      { code: 'en', name: 'English' },
      { code: 'pt', name: 'Portuguese' },
    ]);
  });

  it('get and update throw EcommerceNotFoundError for a missing product', async () => {
    const { service } = makeStrapi();
    await expect(service.get(999)).rejects.toBeInstanceOf(EcommerceNotFoundError);
    await expect(service.update(999, input('Camisa', [variant('A')]))).rejects.toBeInstanceOf(
      EcommerceNotFoundError
    );
  });

  it('update deletes non-default translations that were cleared', async () => {
    const { service, tables } = makeStrapi();
    const { id } = await service.create(
      input('Camisa', [variant('A', { translations: { en: { option: 'M' }, pt: { option: 'Médio' } } })], {
        translations: {
          en: { name: 'Shirt', description: '<p>x</p>' },
          pt: { name: 'Camisola', shortDescription: 'Curta', description: '<p>y</p>' },
        },
      })
    );
    expect(tables[UIDS.productTranslation].map((t) => t.locale)).toEqual(['en', 'pt']);
    expect(tables[UIDS.variantTranslation].map((t) => t.locale)).toEqual(['en', 'pt']);
    const { variants } = await service.get(id);

    await service.update(
      id,
      input('Camisa', [{ ...variants[0], translations: { en: { option: 'M' }, pt: { option: '  ' } } }], {
        translations: {
          en: { name: 'Shirt', description: '<p>x</p>' },
          pt: { name: '', shortDescription: '', description: '<p><br></p>' },
        },
      })
    );
    expect(tables[UIDS.productTranslation].map((t) => t.locale)).toEqual(['en']);
    expect(tables[UIDS.variantTranslation].map((t) => t.locale)).toEqual(['en']);
  });

  it('rejects a non-default translation with content but no name', async () => {
    const { service } = makeStrapi();
    const err: any = await service
      .create(
        input('Camisa', [variant('A')], {
          translations: {
            en: { name: 'Shirt', description: '<p>x</p>' },
            pt: { name: '', description: '<p>Camisola</p>' },
          },
        })
      )
      .catch((e) => e);
    expect(err).toBeInstanceOf(EcommerceValidationError);
    expect(err.errors).toEqual([{ path: 'translations.pt.name', code: 'required' }]);
  });

  it('still requires default-locale name and description', async () => {
    const { service } = makeStrapi();
    const err: any = await service
      .create(input('Camisa', [variant('A')], { translations: { en: { name: ' ', description: '<p></p>' } } }))
      .catch((e) => e);
    expect(err.errors).toEqual(
      expect.arrayContaining([
        { path: 'translations.en.name', code: 'required' },
        { path: 'translations.en.description', code: 'required' },
      ])
    );
  });

  describe('stock', () => {
    it('saves a product with a variant at negative stock', async () => {
      const { service, tables } = makeStrapi();
      await expect(service.create(input('Camisa', [variant('A', { stock: -2 })]))).resolves.toEqual({
        id: expect.any(Number),
      });
      expect(tables[UIDS.variant][0].stock).toBe(-2);
    });

    it('records the initial stock of a new variant as a MANUAL_ADJUST', async () => {
      const { service, tables } = makeStrapi();
      await service.create(input('Camisa', [variant('A', { stock: 4 }), variant('B', { stock: 0 })]));
      const [a, b] = tables[UIDS.variant];
      expect(a.stock).toBe(4);
      expect(b.stock).toBe(0);
      expect(tables[UIDS.stockMovement]).toEqual([
        expect.objectContaining({
          variantId: a.id,
          type: 'MANUAL_ADJUST',
          quantity: 4,
          operationKey: expect.stringMatching(new RegExp(`^initial:${a.id}:[0-9a-f-]{36}$`)),
          reason: 'initial stock',
          actor: 'system',
        }),
      ]);
    });

    it('stockAdjustment +5 on an existing variant creates a MANUAL_ADJUST and adds 5', async () => {
      const { service, tables } = makeStrapi();
      const { id } = await service.create(input('Camisa', [variant('A', { stock: 3 })]));
      const [v] = (await service.get(id)).variants;
      await service.update(id, input('Camisa', [{ ...v, stockAdjustment: 5 }]), 'user:7');
      expect(tables[UIDS.variant][0].stock).toBe(8);
      const adjust = tables[UIDS.stockMovement].filter((m) => m.actor === 'user:7');
      expect(adjust).toHaveLength(1);
      expect(adjust[0]).toMatchObject({ variantId: v.id, type: 'MANUAL_ADJUST', quantity: 5 });
      expect(adjust[0].operationKey).toMatch(new RegExp(`^adjust:${v.id}:[0-9a-f-]{36}$`));
    });

    it('update ignores a different stock on an existing variant', async () => {
      const { service, tables } = makeStrapi();
      const { id } = await service.create(input('Camisa', [variant('A', { stock: 3 })]));
      const [v] = (await service.get(id)).variants;
      tables[UIDS.variant][0].stock = 1; // an order took two units meanwhile
      await service.update(id, input('Camisa', [{ ...v, stock: 50, stockAdjustment: 0 }]));
      expect(tables[UIDS.variant][0].stock).toBe(1);
      expect(tables[UIDS.stockMovement]).toHaveLength(1); // only the initial stock
    });

    describe('setting the stock from the admin (stockExpected)', () => {
      const KEY = '11111111-2222-4333-8444-555555555555';

      it('applies the difference when the stock is still the one the admin saw', async () => {
        const { service, tables } = makeStrapi();
        const { id } = await service.create(input('Camisa', [variant('A', { stock: 3 })]));
        const [v] = (await service.get(id)).variants;
        // the admin typed 10 over the 3 it saw
        await service.update(
          id,
          input('Camisa', [{ ...v, stockAdjustment: 7, stockAdjustmentKey: KEY, stockExpected: 3 }])
        );
        expect(tables[UIDS.variant][0].stock).toBe(10);
      });

      it('refuses with STOCK_CHANGED when the stock moved meanwhile, and changes nothing', async () => {
        const { service, tables } = makeStrapi();
        const { id } = await service.create(input('Camisa', [variant('A', { stock: 3 })]));
        const [v] = (await service.get(id)).variants;
        tables[UIDS.variant][0].stock = 1; // an order took two units
        const err: any = await service
          .update(
            id,
            input('Camisa', [{ ...v, price: 999, stockAdjustment: 7, stockAdjustmentKey: KEY, stockExpected: 3 }])
          )
          .catch((e) => e);
        expect(err).toBeInstanceOf(EcommerceValidationError);
        expect(err.errors).toEqual([{ path: 'variants.0.stock', code: 'STOCK_CHANGED' }]);
        expect(tables[UIDS.variant][0].stock).toBe(1);
        expect(tables[UIDS.variant][0].price).toBe(1000);
      });

      it('accepts a replay of an adjustment that was already applied', async () => {
        const { service, tables } = makeStrapi();
        const { id } = await service.create(input('Camisa', [variant('A', { stock: 3 })]));
        const [v] = (await service.get(id)).variants;
        const body = input('Camisa', [{ ...v, stockAdjustment: 7, stockAdjustmentKey: KEY, stockExpected: 3 }]);
        await service.update(id, body);
        await service.update(id, body); // the first response was lost
        expect(tables[UIDS.variant][0].stock).toBe(10);
      });
    });

    it('rejects a non-integer stockAdjustment', async () => {
      const { service } = makeStrapi();
      const { id } = await service.create(input('Camisa', [variant('A')]));
      const [v] = (await service.get(id)).variants;
      const err: any = await service
        .update(id, input('Camisa', [{ ...v, stockAdjustment: 0.5 }]))
        .catch((e) => e);
      expect(err).toBeInstanceOf(EcommerceValidationError);
      expect(err.errors).toEqual([{ path: 'variants.0.stockAdjustment', code: 'invalid_number' }]);
    });

    it('uses the client key so a repeated adjustment applies once', async () => {
      const { service, tables } = makeStrapi();
      const { id } = await service.create(input('Camisa', [variant('A', { stock: 3 })]));
      const [v] = (await service.get(id)).variants;
      const key = '0b9c1d4e-5f60-4a7b-8c9d-0e1f2a3b4c5d';
      const body = input('Camisa', [{ ...v, stockAdjustment: 5, stockAdjustmentKey: key }]);
      await service.update(id, body, 'user:1');
      await service.update(id, body, 'user:1');
      expect(tables[UIDS.variant][0].stock).toBe(8);
      const adjust = tables[UIDS.stockMovement].filter((m) => m.actor === 'user:1');
      expect(adjust.map((m) => m.operationKey)).toEqual([`adjust:${v.id}:${key}`]);
    });
  });

  it('update can re-create a removed variant SKU on a new variant', async () => {
    const { service, tables } = makeStrapi();
    const { id } = await service.create(input('Camisa', [variant('A'), variant('B')]));
    const [a, b] = (await service.get(id)).variants;
    await service.update(id, input('Camisa', [{ ...b }, variant('A', { stock: 2 })]));
    expect(tables[UIDS.variant].map((v) => v.sku)).toEqual(['B', 'A']);
    expect(tables[UIDS.variant].find((v) => v.sku === 'A').id).not.toBe(a.id);
  });
  describe('removing a variant used by orders', () => {
    const withOrder = async (orderStatus: string) => {
      const ctx = makeStrapi();
      const { id } = await ctx.service.create(input('Camisa', [variant('A'), variant('B')]));
      const [a, b] = (await ctx.service.get(id)).variants;
      ctx.tables[UIDS.order].push({ id: 50, orderStatus });
      ctx.tables[UIDS.orderLine].push({ id: 60, order: 50, variantId: b.id, quantity: 1 });
      return { ...ctx, id, a, b };
    };

    it.each(['OPEN', 'CANCELLED', 'ARCHIVED'])(
      'is rejected when a %s order used it, and changes nothing',
      async (status) => {
        const { service, tables, id, a } = await withOrder(status);
        const err: any = await service
          .update(id, input('Camisa', [{ ...a, price: 9999 }]))
          .catch((e) => e);
        expect(err).toBeInstanceOf(EcommerceValidationError);
        expect(err.errors).toEqual([{ path: 'variants.1', code: 'VARIANT_IN_ORDERS' }]);
        expect(tables[UIDS.variant].map((v) => v.sku)).toEqual(['A', 'B']);
        expect(tables[UIDS.variant][0].price).toBe(1000);
      }
    );

    it('a variant never ordered can still be removed', async () => {
      const { service, tables, id, b } = await withOrder('OPEN');
      await service.update(id, input('Camisa', [{ ...b }]));
      expect(tables[UIDS.variant].map((v) => v.sku)).toEqual(['B']);
    });
  });
});

describe('EcommerceProductService — deletable and delete', () => {
  const ordered = async (by: 'variant' | 'product') => {
    const ctx = makeStrapi();
    const { id } = await ctx.service.create(input('Camisa', [variant('A'), variant('B')]));
    const [a, b] = (await ctx.service.get(id)).variants;
    ctx.tables[UIDS.order].push({ id: 50, orderStatus: 'ARCHIVED' });
    ctx.tables[UIDS.orderLine].push(
      by === 'variant'
        ? { id: 60, order: 50, variantId: b.id, quantity: 1 }
        : { id: 60, order: 50, productId: id, variantId: b.id, quantity: 1 }
    );
    return { ...ctx, id, a, b };
  };

  it('get reports a never-ordered product and its variants as deletable', async () => {
    const { service } = makeStrapi();
    const { id } = await service.create(input('Camisa', [variant('A')]));
    const detail = await service.get(id);
    expect(detail.deletable).toBe(true);
    expect(detail.variants.map((v) => v.deletable)).toEqual([true]);
  });

  it.each(['variant', 'product'] as const)(
    'get marks the product and the ordered variant as not deletable (line found by %s)',
    async (by) => {
      const { service, id } = await ordered(by);
      const detail = await service.get(id);
      expect(detail.deletable).toBe(false);
      expect(detail.variants.map((v) => v.deletable)).toEqual([true, false]);
    }
  );

  it('delete removes the product, variants, translations and image rows, then the files', async () => {
    const { service, tables, imageService } = makeStrapi();
    const { id } = await service.create(input('Camisa', [variant('A'), variant('B')]));
    const [a] = (await service.get(id)).variants;
    tables[UIDS.image].push({ id: 900, product: id, url: '/p.png' }, { id: 901, variant: a.id, url: '/v.png' });
    await service.create(input('Other', [variant('Z')]));

    await service.delete(id);

    expect(tables[UIDS.product].map((p) => p.id)).not.toContain(id);
    expect(tables[UIDS.variant].map((v) => v.sku)).toEqual(['Z']);
    expect(tables[UIDS.productTranslation].map((t) => t.name)).toEqual(['Other']);
    expect(tables[UIDS.variantTranslation]).toHaveLength(1);
    expect(tables[UIDS.image]).toEqual([]);
    expect(imageService.removeFiles).toHaveBeenCalledWith(
      expect.arrayContaining([expect.objectContaining({ id: 900 }), expect.objectContaining({ id: 901 })])
    );
    // Stock movements stay as history.
    expect(tables[UIDS.stockMovement].length).toBeGreaterThan(0);
  });

  it('delete refuses an ordered product with PRODUCT_IN_ORDERS and changes nothing', async () => {
    const { service, tables, imageService, id } = await ordered('variant');
    const err: any = await service.delete(id).catch((e) => e);
    expect(err).toBeInstanceOf(EcommerceValidationError);
    expect(err.errors).toEqual([{ path: 'product', code: 'PRODUCT_IN_ORDERS' }]);
    expect(tables[UIDS.product].map((p) => p.id)).toContain(id);
    expect(tables[UIDS.variant]).toHaveLength(2);
    expect(imageService.removeFiles).not.toHaveBeenCalled();
  });

  it('delete of an unknown product is a not-found error', async () => {
    const { service } = makeStrapi();
    await expect(service.delete(404)).rejects.toBeInstanceOf(EcommerceNotFoundError);
  });
});

describe('EcommerceProductService — setActive', () => {
  it('changes only the active flag', async () => {
    const { service, tables } = makeStrapi();
    const { id } = await service.create(input('Camisa', [variant('A')]));
    expect(await service.setActive(id, false)).toEqual({ active: false });
    const row = tables[UIDS.product].find((p) => p.id === id);
    expect(row.active).toBe(false);
    expect((await service.get(id)).translations.en.name).toBe('Camisa');
    await service.setActive(id, true);
    expect(tables[UIDS.product].find((p) => p.id === id).active).toBe(true);
  });

  it('is a not-found error for an unknown product', async () => {
    const { service } = makeStrapi();
    await expect(service.setActive(404, true)).rejects.toBeInstanceOf(EcommerceNotFoundError);
  });
});

describe('EcommerceProductService — setVariantActive', () => {
  it('changes only that variant', async () => {
    const { service, tables } = makeStrapi();
    const { id } = await service.create(input('Camisa', [variant('A'), variant('B')]));
    const [a, b] = (await service.get(id)).variants;
    expect(await service.setVariantActive(a.id, false)).toEqual({ active: false });
    expect(tables[UIDS.variant].find((v) => v.id === a.id).active).toBe(false);
    expect(tables[UIDS.variant].find((v) => v.id === b.id).active).toBe(true);
  });

  it('is a not-found error for an unknown variant', async () => {
    const { service } = makeStrapi();
    await expect(service.setVariantActive(404, true)).rejects.toBeInstanceOf(EcommerceNotFoundError);
  });
});

describe('EcommerceProductService — organization', () => {
  const setupOrg = async () => {
    const env = makeStrapi();
    const { query } = env;
    const addCategory = async (name: string, parent: number | null, pt?: string) => {
      const c = await query(UIDS.category).create({ data: { parent, position: 0, active: true } });
      await query(UIDS.categoryTranslation).create({
        data: { category: c.id, locale: 'en', name, slug: name.toLowerCase() },
      });
      if (pt) {
        await query(UIDS.categoryTranslation).create({
          data: { category: c.id, locale: 'pt', name: pt, slug: pt.toLowerCase() },
        });
      }
      return c.id as number;
    };
    const addCollection = async (title: string, type: 'MANUAL' | 'AUTOMATED') => {
      const c = await query(UIDS.collection).create({
        data: { type, match: 'ALL', sortOrder: type === 'MANUAL' ? 'MANUAL' : 'NEWEST', active: true, conditions: [] },
      });
      await query(UIDS.collectionTranslation).create({
        data: { collection: c.id, locale: 'en', title, slug: title.toLowerCase() },
      });
      return c.id as number;
    };
    const clothing = await addCategory('Clothing', null, 'Roupa');
    const shirts = await addCategory('Shirts', clothing);
    const linen = await addCategory('Linen', shirts);
    const [summer, sale] = await env.organizationService.ensureTags(['Summer', 'Sale']);
    return { ...env, addCategory, addCollection, clothing, shirts, linen, summer, sale };
  };

  const errorsOf = async (p: Promise<unknown>) => {
    const err: any = await p.catch((e) => e);
    expect(err).toBeInstanceOf(EcommerceValidationError);
    return err.errors;
  };

  it('persists category, tags and compare-at price; get() returns them', async () => {
    const s = await setupOrg();
    const { id } = await s.service.create(
      input('Linen shirt', [variant('LS-1', { compareAtPrice: 1500 })], {
        categoryId: s.linen,
        tagIds: [s.summer, s.sale, s.summer],
      })
    );
    const detail = await s.service.get(id);
    expect(detail).toMatchObject({
      categoryId: s.linen,
      categoryPath: [
        { id: s.clothing, name: 'Clothing' },
        { id: s.shirts, name: 'Shirts' },
        { id: s.linen, name: 'Linen' },
      ],
      collections: [],
    });
    expect(detail.tags).toEqual([
      { id: s.summer, name: 'Summer' },
      { id: s.sale, name: 'Sale' },
    ]);
    expect(detail.variants[0].compareAtPrice).toBe(1500);
  });

  it('a product without organization reads as empty', async () => {
    const s = await setupOrg();
    const { id } = await s.service.create(input());
    expect(await s.service.get(id)).toMatchObject({
      categoryId: null,
      categoryPath: [],
      tags: [],
      collections: [],
    });
    expect((await s.service.get(id)).variants[0].compareAtPrice).toBeNull();
  });

  it('omitted fields keep the stored values on update; null clears them', async () => {
    const s = await setupOrg();
    const { id } = await s.service.create(
      input('A', [variant('A-1')], { categoryId: s.shirts, tagIds: [s.sale] })
    );
    const v = (await s.service.get(id)).variants[0];
    await s.service.update(id, input('A', [variant('A-1', { id: v.id })]));
    expect(await s.service.get(id)).toMatchObject({
      categoryId: s.shirts,
      tags: [{ id: s.sale, name: 'Sale' }],
    });
    await s.service.update(
      id,
      input('A', [variant('A-1', { id: v.id })], { categoryId: null, tagIds: [] })
    );
    expect(await s.service.get(id)).toMatchObject({
      categoryId: null,
      tags: [],
    });
  });

  it('resolves tagNames by name key, creating missing ones, merged with tagIds', async () => {
    const s = await setupOrg();
    const { id } = await s.service.create(
      input('A', [variant('A-1')], { tagNames: ['SUMMER', 'New in', 'new  in'], tagIds: [s.sale] })
    );
    const d = await s.service.get(id);
    expect(d.tags.map((t) => t.name).sort()).toEqual(['New in', 'Sale', 'Summer']);
    expect(s.tables[UIDS.tag]).toHaveLength(3);
  });

  it('refuses unknown category, tag and collection ids', async () => {
    const s = await setupOrg();
    const errors = await errorsOf(
      s.service.create(input('A', [variant('A-1')], { categoryId: 999, tagIds: [s.sale, 997], collectionIds: [996] }))
    );
    expect(errors).toEqual(
      expect.arrayContaining([
        { path: 'categoryId', code: 'unknown' },
        { path: 'tagIds.1', code: 'unknown' },
        { path: 'collectionIds.0', code: 'unknown' },
      ])
    );
    expect(s.tables[UIDS.product]).toHaveLength(0);
  });

  it('refuses an automated collection in collectionIds', async () => {
    const s = await setupOrg();
    const auto = await s.addCollection('Sale', 'AUTOMATED');
    const errors = await errorsOf(s.service.create(input('A', [variant('A-1')], { collectionIds: [auto] })));
    expect(errors).toEqual([{ path: 'collectionIds.0', code: 'automated_collection' }]);
  });

  it('refuses a compare-at price not above the price', async () => {
    const s = await setupOrg();
    const errors = await errorsOf(s.service.create(input('A', [variant('A-1', { compareAtPrice: 1000 })])));
    expect(errors).toEqual([{ path: 'variants.0.compareAtPrice', code: 'compare_at_not_above_price' }]);
  });

  it('an omitted compare-at price keeps the stored one, which must stay above a changed price', async () => {
    const s = await setupOrg();
    const { id } = await s.service.create(input('A', [variant('A-1', { compareAtPrice: 1500 })]));
    const v = (await s.service.get(id)).variants[0];
    const { compareAtPrice: _omit, ...withoutCap } = variant('A-1', { id: v.id, price: 1200 });
    await s.service.update(id, input('A', [withoutCap]));
    expect((await s.service.get(id)).variants[0]).toMatchObject({ price: 1200, compareAtPrice: 1500 });
    const errors = await errorsOf(s.service.update(id, input('A', [{ ...withoutCap, price: 1500 }])));
    expect(errors).toEqual([{ path: 'variants.0.compareAtPrice', code: 'compare_at_not_above_price' }]);
    await s.service.update(id, input('A', [{ ...withoutCap, compareAtPrice: null }]));
    expect((await s.service.get(id)).variants[0].compareAtPrice).toBeNull();
  });

  it('collectionIds sets the manual memberships (position max+1, uniqueKey), leaving automated ones alone', async () => {
    const s = await setupOrg();
    const summerCol = await s.addCollection('Summer', 'MANUAL');
    const gifts = await s.addCollection('Gifts', 'MANUAL');
    const auto = await s.addCollection('Auto', 'AUTOMATED');
    const { id: first } = await s.service.create(input('First', [variant('F-1')], { collectionIds: [summerCol] }));
    const { id } = await s.service.create(input('A', [variant('A-1')], { collectionIds: [summerCol, gifts] }));
    // An automated membership computed elsewhere.
    await s.query(UIDS.collectionProduct).create({
      data: { collection: auto, product: id, position: 0, uniqueKey: `${auto}:${id}` },
    });

    const rows = () =>
      s.tables[UIDS.collectionProduct]
        .filter((r: any) => r.product === id)
        .map((r: any) => ({ collection: r.collection, position: r.position, uniqueKey: r.uniqueKey }));
    expect(rows()).toEqual([
      { collection: summerCol, position: 1, uniqueKey: `${summerCol}:${id}` },
      { collection: gifts, position: 0, uniqueKey: `${gifts}:${id}` },
      { collection: auto, position: 0, uniqueKey: `${auto}:${id}` },
    ]);
    expect(s.tables[UIDS.collectionProduct].find((r: any) => r.product === first)).toMatchObject({ position: 0 });

    const d = await s.service.get(id);
    expect(d.collections).toEqual([
      { id: summerCol, title: 'Summer', type: 'MANUAL' },
      { id: gifts, title: 'Gifts', type: 'MANUAL' },
      { id: auto, title: 'Auto', type: 'AUTOMATED' },
    ]);

    const v = d.variants[0];
    await s.service.update(id, input('A', [variant('A-1', { id: v.id })], { collectionIds: [gifts] }));
    expect(rows()).toEqual([
      { collection: gifts, position: 0, uniqueKey: `${gifts}:${id}` },
      { collection: auto, position: 0, uniqueKey: `${auto}:${id}` },
    ]);
    // Omitted: unchanged.
    await s.service.update(id, input('A', [variant('A-1', { id: v.id })]));
    expect(rows()).toHaveLength(2);
  });

  it('delete removes the product\'s collection memberships', async () => {
    const s = await setupOrg();
    const col = await s.addCollection('Summer', 'MANUAL');
    const { id } = await s.service.create(input('A', [variant('A-1')], { collectionIds: [col] }));
    await s.service.delete(id);
    expect(s.tables[UIDS.collectionProduct]).toHaveLength(0);
  });

  it('list filters by category subtree, tag and collection', async () => {
    const s = await setupOrg();
    const col = await s.addCollection('Summer', 'MANUAL');
    const { id: a } = await s.service.create(
      input('A', [variant('A-1')], { categoryId: s.linen, tagIds: [s.summer], collectionIds: [col] })
    );
    const { id: b } = await s.service.create(
      input('B', [variant('B-1')], { categoryId: s.shirts })
    );
    const { id: c } = await s.service.create(input('C', [variant('C-1')], { tagIds: [s.sale] }));
    const ids = async (filters: any) => (await s.service.list({ page: 1, ...filters })).results.map((r: any) => r.id);

    // Catalog order: new products go to the end.
    expect(await ids({ categoryId: s.clothing })).toEqual([a, b]);
    expect(await ids({ categoryId: s.linen })).toEqual([a]);
    expect(await ids({ tagId: s.summer })).toEqual([a]);
    expect(await ids({ tagId: s.sale })).toEqual([c]);
    expect(await ids({ collectionId: col })).toEqual([a]);
    expect(await ids({ categoryId: s.clothing, tagId: s.summer })).toEqual([a]);
    const combinedPage = await s.service.list({ page: 1, categoryId: s.clothing, tagId: s.summer });
    expect(combinedPage.pagination.total).toBe(1);
  });

  it('list filter keeps pagination correct', async () => {
    const s = await setupOrg();
    for (let i = 0; i < 60; i += 1) {
      await s.service.create(input(`P${i}`, [variant(`S-${i}`)], { tagIds: i % 2 ? [s.sale] : [s.summer] }));
    }
    const p1 = await s.service.list({ page: 1, tagId: s.sale });
    const p2 = await s.service.list({ page: 2, tagId: s.sale });
    expect(p1.pagination).toEqual({ page: 1, pageSize: 50, total: 30, pageCount: 1 });
    expect(p1.results).toHaveLength(30);
    expect(p2.results).toHaveLength(0);
  });

  it('calls the collection sync with [id] after create, update, setActive, setVariantActive and delete', async () => {
    const s = await setupOrg();
    const { id } = await s.service.create(input());
    expect(s.collectionService.syncProducts).toHaveBeenLastCalledWith([id]);
    const v = (await s.service.get(id)).variants[0];
    s.collectionService.syncProducts.mockClear();
    await s.service.update(id, input('Camisa', [variant('CAM-P-M', { id: v.id })]));
    await s.service.setActive(id, false);
    await s.service.setVariantActive(v.id, false);
    await s.service.delete(id);
    expect(s.collectionService.syncProducts.mock.calls).toEqual([[[id]], [[id]], [[id]], [[id]]]);
  });

  it('does not call the sync when the save fails, and a sync failure does not fail the save', async () => {
    const s = await setupOrg();
    await s.service.create(input('A', [variant('A-1', { compareAtPrice: 10 })])).catch(() => undefined);
    expect(s.collectionService.syncProducts).not.toHaveBeenCalled();
    s.collectionService.syncProducts.mockRejectedValueOnce(Object.assign(new Error('boom secret'), { name: 'SyncError' }));
    const { id } = await s.service.create(input());
    expect(id).toBeGreaterThan(0);
    expect(s.strapi.log.warn).toHaveBeenCalledWith(expect.stringContaining('SyncError'));
    expect(s.strapi.log.warn).not.toHaveBeenCalledWith(expect.stringContaining('boom secret'));
  });
});

describe('EcommerceProductService — catalog order', () => {
  const position = (tables: any, id: number) => tables[UIDS.product].find((p: any) => p.id === id).position;

  it('create puts a new product at max + 1 when every product is positioned (0 for the first)', async () => {
    const { service, tables } = makeStrapi();
    const a = await service.create(input('A', [variant('A1')]));
    expect(position(tables, a.id)).toBe(0);
    const b = await service.create(input('B', [variant('B1')]));
    expect(position(tables, b.id)).toBe(1);
    tables[UIDS.product].find((p: any) => p.id === a.id).position = 7;
    const c = await service.create(input('C', [variant('C1')]));
    expect(position(tables, c.id)).toBe(8);
    expect((await service.list({ page: 1 })).results.map((r) => r.id)).toEqual([b.id, a.id, c.id]);
  });

  it('create leaves the position null when products without one exist, and lists it last', async () => {
    const { service, tables } = makeStrapi();
    const a = await service.create(input('A', [variant('A1')]));
    const b = await service.create(input('B', [variant('B1')]));
    // A store from before the ordering: no product has a position.
    for (const p of tables[UIDS.product]) p.position = null;
    const c = await service.create(input('C', [variant('C1')]));
    expect(position(tables, c.id)).toBeNull();
    expect((await service.list({ page: 1 })).results.map((r) => r.id)).toEqual([a.id, b.id, c.id]);
    // Once a product is moved every product is positioned, and new ones go to max + 1.
    await service.move(c.id, 1);
    const d = await service.create(input('D', [variant('D1')]));
    expect(position(tables, d.id)).toBe(3);
  });

  it('list follows the catalog order (unpositioned last, by id), search included', async () => {
    const { service, tables } = makeStrapi();
    const a = await service.create(input('Camisa A', [variant('A1')]));
    const b = await service.create(input('Camisa B', [variant('B1')]));
    const c = await service.create(input('Calças C', [variant('C1')]));
    tables[UIDS.product].find((p: any) => p.id === a.id).position = null;
    tables[UIDS.product].find((p: any) => p.id === b.id).position = 5;
    tables[UIDS.product].find((p: any) => p.id === c.id).position = 1;
    expect((await service.list({ page: 1 })).results.map((r) => r.id)).toEqual([c.id, b.id, a.id]);
    expect((await service.list({ page: 1, search: 'camisa' })).results.map((r) => r.id)).toEqual([b.id, a.id]);
  });

  it("list answers each product's 1-based place among ALL products, also when searching", async () => {
    const { service } = makeStrapi();
    const a = await service.create(input('Camisa A', [variant('A1')]));
    const b = await service.create(input('Calças B', [variant('B1')]));
    const c = await service.create(input('Camisa C', [variant('C1')]));
    await service.move(c.id, 1);
    const all = await service.list({ page: 1 });
    expect(all.results.map((r) => [r.id, r.position])).toEqual([
      [c.id, 1],
      [a.id, 2],
      [b.id, 3],
    ]);
    expect(all.catalogTotal).toBe(3);
    const found = await service.list({ page: 1, search: 'camisa' });
    expect(found.results.map((r) => [r.id, r.position])).toEqual([
      [c.id, 1],
      [a.id, 2],
    ]);
    expect(found.pagination.total).toBe(2);
    expect(found.catalogTotal).toBe(3);
    expect((await service.list({ page: 1, search: 'calças' })).results.map((r) => r.position)).toEqual([3]);
  });

  describe('move', () => {
    const four = async () => {
      const ctx = makeStrapi();
      const ids = [
        (await ctx.service.create(input('A', [variant('A1')]))).id,
        (await ctx.service.create(input('B', [variant('B1')]))).id,
        (await ctx.service.create(input('C', [variant('C1')]))).id,
        (await ctx.service.create(input('D', [variant('D1')]))).id,
      ];
      const order = async () => (await ctx.service.list({ page: 1 })).results.map((r) => r.id);
      return { ...ctx, ids, order };
    };

    it('moves to the top, in one transaction', async () => {
      const { service, ids: [a, b, c, d], order, transaction, tables } = await four();
      const before = transaction.mock.calls.length;
      expect(await service.move(c, 1)).toEqual({ position: 1 });
      expect(transaction.mock.calls.length).toBe(before + 1);
      expect(await order()).toEqual([c, a, b, d]);
      expect([c, a, b, d].map((id) => position(tables, id))).toEqual([0, 1, 2, 3]);
    });

    it('moves to the bottom and to the middle', async () => {
      const { service, ids: [a, b, c, d], order } = await four();
      expect(await service.move(a, 4)).toEqual({ position: 4 });
      expect(await order()).toEqual([b, c, d, a]);
      expect(await service.move(d, 2)).toEqual({ position: 2 });
      expect(await order()).toEqual([b, d, c, a]);
    });

    it('clamps a place past the end to the last one', async () => {
      const { service, ids: [a, b, c, d], order } = await four();
      expect(await service.move(b, 99)).toEqual({ position: 4 });
      expect(await order()).toEqual([a, c, d, b]);
    });

    it('rewrites only the products whose place changes', async () => {
      const { service, ids: [a, b, c, d], tables } = await four();
      const before = new Map(tables[UIDS.product].map((p: any) => [p.id, p.position]));
      await service.move(c, 2);
      const changed = tables[UIDS.product].filter((p: any) => before.get(p.id) !== p.position).map((p: any) => p.id);
      expect(changed.sort()).toEqual([b, c].sort());
      expect([position(tables, a), position(tables, d)]).toEqual([0, 3]);
    });

    it.each([0, -1, 1.5, '2', null, undefined])('refuses the place %s as invalid and changes nothing', async (bad) => {
      const { service, ids, tables } = await four();
      const err: any = await service.move(ids[2], bad).catch((e) => e);
      expect(err).toBeInstanceOf(EcommerceValidationError);
      expect(err.errors).toEqual([{ path: 'position', code: 'invalid' }]);
      expect(ids.map((id) => position(tables, id))).toEqual([0, 1, 2, 3]);
    });

    it('is a not-found error for an unknown product', async () => {
      const { service } = await four();
      await expect(service.move(404, 1)).rejects.toBeInstanceOf(EcommerceNotFoundError);
    });

    it('gives every product a position in a never-ordered store', async () => {
      const { service, ids: [a, b, c, d], tables, order } = await four();
      for (const p of tables[UIDS.product]) p.position = null;
      await service.move(d, 2);
      expect(await order()).toEqual([a, d, b, c]);
      expect([a, d, b, c].map((id) => position(tables, id))).toEqual([0, 1, 2, 3]);
      const e = await service.create(input('E', [variant('E1')]));
      expect(position(tables, e.id)).toBe(4);
    });
  });
});
