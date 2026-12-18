import { describe, it, expect, vi } from 'vitest';
import { EcommerceValidationError } from '../../../server/src/services/modules/ecommerce/errors';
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
  productOption: `${P}product-option`,
  productOptionTranslation: `${P}product-option-translation`,
  productOptionValue: `${P}product-option-value`,
  productOptionValueTranslation: `${P}product-option-value-translation`,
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

const RELATIONS: FakeRelations = {
  [UIDS.product]: {
    translations: [UIDS.productTranslation, 'product'],
    variants: [UIDS.variant, 'product'],
    options: [UIDS.productOption, 'product'],
    images: [UIDS.image, 'product'],
    category: [UIDS.category, 'category', 'manyToOne'],
    tags: [UIDS.tag, 'product_tags', 'manyToMany'],
    collectionMembers: [UIDS.collectionProduct, 'product'],
  },
  [UIDS.variant]: {
    product: [UIDS.product, 'product', 'manyToOne'],
    translations: [UIDS.variantTranslation, 'variant'],
    images: [UIDS.image, 'variant'],
    optionValues: [UIDS.productOptionValue, 'variant_option_values', 'manyToMany'],
  },
  [UIDS.productOption]: {
    product: [UIDS.product, 'product', 'manyToOne'],
    translations: [UIDS.productOptionTranslation, 'option'],
    values: [UIDS.productOptionValue, 'option'],
  },
  [UIDS.productOptionValue]: {
    option: [UIDS.productOption, 'option', 'manyToOne'],
    translations: [UIDS.productOptionValueTranslation, 'value'],
    variants: [UIDS.variant, 'variant_option_values', 'manyToMany'],
  },
  [UIDS.orderLine]: { order: [UIDS.order, 'order', 'manyToOne'] },
  [UIDS.tag]: { translations: [UIDS.tagTranslation, 'tag'], products: [UIDS.product, 'product_tags', 'manyToMany'] },
  [UIDS.collectionProduct]: {
    collection: [UIDS.collection, 'collection', 'manyToOne'],
    product: [UIDS.product, 'product', 'manyToOne'],
  },
};

function makeStrapi() {
  const db = createFakeDb(Object.values(UIDS), RELATIONS, { enforceUnique: [UIDS.stockMovement, UIDS.variant] });
  let stockService: any;
  let organizationService: any;
  const imageService = {
    remove: vi.fn(),
    removeFiles: vi.fn(async () => undefined),
    copyGallery: vi.fn(async (_from: any, _to: any) => 0),
  };
  const strapi: any = {
    db: { query: db.query, transaction: db.transaction, connection: db.connection, metadata: db.metadata },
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
                    ? { syncProducts: vi.fn(async () => undefined) }
                    : imageService,
          },
    log: { warn: vi.fn() },
  };
  stockService = EcommerceStockService({ strapi });
  organizationService = EcommerceOrganizationService({ strapi });
  /** Writes per uid, to check that an unchanged save does not rewrite links and texts. */
  const writes: { uid: string; op: string; data: any }[] = [];
  strapi.db.query = (uid: string) => {
    const q = db.query(uid);
    const track = (op: string) => async (params: any) => {
      writes.push({ uid, op, data: params?.data });
      return (q as any)[op](params);
    };
    return { ...q, update: track('update'), create: track('create'), delete: track('delete') };
  };
  return { service: EcommerceProductService({ strapi }), tables: db.tables, writes, imageService };
}

const variant = (sku: string, optionValueKeys: string[], extra: any = {}) => ({
  sku,
  price: 1000,
  tax: 23,
  stock: 0,
  weight: 0,
  width: 0,
  height: 0,
  depth: 0,
  active: true,
  optionValueKeys,
  ...extra,
});

const options = () => [
  {
    key: 'size',
    translations: { en: { name: 'Size' }, pt: { name: 'Tamanho' } },
    values: [
      { key: 's', translations: { en: { label: 'S' } } },
      { key: 'm', translations: { en: { label: 'M' } } },
    ],
  },
  {
    key: 'colour',
    translations: { en: { name: 'Colour' }, pt: { name: 'Cor' } },
    values: [
      { key: 'black', translations: { en: { label: 'Black' }, pt: { label: 'Preto' } } },
      { key: 'green', translations: { en: { label: 'Green' }, pt: { label: 'Verde' } } },
    ],
  },
];

const input = (opts: any, variants: any[]) => ({
  active: true,
  translations: { en: { name: 'Tee', description: '<p>x</p>' } },
  options: opts,
  variants,
});

const textsOf = (tables: any, variantId: number) =>
  Object.fromEntries(
    tables[UIDS.variantTranslation].filter((t: any) => t.variant === variantId).map((t: any) => [t.locale, t.option])
  );

/** The saved form as the admin would send it back (keys are `id-<id>`). */
const echo = (detail: any) => ({
  active: detail.active,
  translations: { en: { name: 'Tee', description: '<p>x</p>' } },
  options: detail.options.map((o: any) => ({
    key: o.key,
    id: o.id,
    translations: o.translations,
    values: o.values.map((v: any) => ({ key: v.key, id: v.id, translations: v.translations })),
  })),
  variants: detail.variants.map((v: any) => variant(v.sku, v.optionValueKeys, { id: v.id })),
});

describe('product options — saving', () => {
  const create = async () => {
    const ctx = makeStrapi();
    const { id } = await ctx.service.create(
      input(options(), [variant('S-B', ['s', 'black']), variant('M-B', ['m', 'black']), variant('M-G', ['m', 'green'])])
    );
    return { ...ctx, id, detail: await ctx.service.get(id) };
  };

  it('stores options, values, links and composes the variant texts per locale', async () => {
    const { tables, detail } = await create();
    expect(tables[UIDS.productOption]).toHaveLength(2);
    expect(tables[UIDS.productOptionValue]).toHaveLength(4);
    const mb = detail.variants.find((v: any) => v.sku === 'M-B');
    expect(textsOf(tables, mb.id)).toEqual({ en: 'M / Black', pt: 'M / Preto' });
    expect(detail.options.map((o: any) => o.translations.en.name)).toEqual(['Size', 'Colour']);
    expect(detail.options[0]).toMatchObject({ key: `id-${detail.options[0].id}` });
    const [s, m] = detail.options[0].values;
    const [black] = detail.options[1].values;
    expect(mb.optionValueKeys).toEqual([m.key, black.key]);
    expect(s.deletable).toBe(true);
  });

  it('saving without changes rewrites no link and no text', async () => {
    const { service, id, detail, writes } = await create();
    writes.length = 0;
    await service.update(id, echo(detail));
    expect(writes.filter((w) => w.uid === UIDS.variant && w.data && 'optionValues' in w.data)).toEqual([]);
    expect(writes.filter((w) => w.uid === UIDS.variantTranslation)).toEqual([]);
  });

  it('renaming a value recomposes the variant texts', async () => {
    const { service, tables, id, detail } = await create();
    const payload = echo(detail);
    payload.options[1].values[0].translations = { en: { label: 'Jet black' }, pt: { label: 'Preto azeviche' } };
    await service.update(id, payload);
    const mb = (await service.get(id)).variants.find((v: any) => v.sku === 'M-B');
    expect(textsOf(tables, mb.id)).toEqual({ en: 'M / Jet black', pt: 'M / Preto azeviche' });
  });

  it('removing an unused value deletes it with its translations', async () => {
    const { service, tables, id, detail } = await create();
    const payload = echo(detail);
    payload.options[1].values = payload.options[1].values.slice(0, 1); // drop Green
    payload.variants = payload.variants.filter((v: any) => v.sku !== 'M-G');
    await service.update(id, payload);
    expect(tables[UIDS.productOptionValue]).toHaveLength(3);
    expect(tables[UIDS.productOptionValueTranslation].some((t: any) => t.label === 'Green')).toBe(false);
  });

  it('removing a value whose variant was ordered is refused', async () => {
    const { service, tables, id, detail } = await create();
    const mg = detail.variants.find((v: any) => v.sku === 'M-G');
    tables[UIDS.order].push({ id: 50, orderStatus: 'OPEN' });
    tables[UIDS.orderLine].push({ id: 60, order: 50, variantId: mg.id, quantity: 1 });
    expect((await service.get(id)).options[1].values[1].deletable).toBe(false);
    const payload = echo(detail);
    payload.options[1].values = payload.options[1].values.slice(0, 1);
    payload.variants = payload.variants.filter((v: any) => v.sku !== 'M-G');
    const err: any = await service.update(id, payload).catch((e: any) => e);
    expect(err).toBeInstanceOf(EcommerceValidationError);
    expect(err.errors).toEqual([{ path: 'variants.2', code: 'VARIANT_IN_ORDERS' }]);
    expect(tables[UIDS.productOptionValue]).toHaveLength(4);
    expect(tables[UIDS.variant]).toHaveLength(3);
  });

  it('a product without options has one variant and no text rows', async () => {
    const { service, tables } = makeStrapi();
    const { id } = await service.create(input([], [variant('ONE', [], { translations: { en: { option: 'ignored' } } })]));
    const detail = await service.get(id);
    expect(detail.options).toEqual([]);
    expect(tables[UIDS.variantTranslation]).toHaveLength(0);
  });

  it('a legacy payload (no options) keeps the typed text while the product has no options', async () => {
    const { service, tables } = makeStrapi();
    await service.create({
      active: true,
      translations: { en: { name: 'Mug', description: '<p>x</p>' } },
      variants: [{ ...variant('MUG', []), optionValueKeys: undefined, translations: { en: { option: '300 ml' } } }],
    });
    expect(tables[UIDS.variantTranslation].map((t: any) => t.option)).toEqual(['300 ml']);
  });

  it('a legacy payload on a product with options is refused', async () => {
    const { service, id, detail } = await create();
    const err: any = await service
      .update(id, { ...echo(detail), options: undefined })
      .catch((e: any) => e);
    expect(err).toBeInstanceOf(EcommerceValidationError);
    expect(err.errors).toEqual([{ path: 'options', code: 'options_required' }]);
  });

  it('removing every option of a single-variant product deletes the options and the texts', async () => {
    const { service, tables } = makeStrapi();
    const { id } = await service.create(input([options()[0]], [variant('S', ['s'])]));
    const detail = await service.get(id);
    await service.update(id, { ...echo(detail), options: [], variants: [variant('S', [], { id: detail.variants[0].id })] });
    expect(tables[UIDS.productOption]).toHaveLength(0);
    expect(tables[UIDS.productOptionValue]).toHaveLength(0);
    expect(tables[UIDS.productOptionTranslation]).toHaveLength(0);
    expect(tables[UIDS.variantTranslation]).toHaveLength(0);
  });
});

describe('duplicating a product', () => {
  it('creates an inactive "(copy)" with the same options, new SKUs, no stock and copied images', async () => {
    const { service, imageService } = makeStrapi();
    const { id } = await service.create({
      active: true,
      translations: { en: { name: 'Tee', description: '<p>x</p>' }, pt: { name: 'Camisola', description: '<p>y</p>' } },
      options: options(),
      variants: [variant('TEE-S-B', ['s', 'black'], { stock: 5 }), variant('TEE-M-G', ['m', 'green'], { stock: 2 })],
    });

    const copy = await service.duplicate(id, 'user:1');
    expect(copy.id).not.toBe(id);

    const original = await service.get(id);
    const detail = await service.get(copy.id);
    expect(detail.active).toBe(false);
    expect(detail.translations.en.name).toBe('Tee (copy)');
    expect(detail.translations.pt.name).toBe('Camisola (copy)');
    expect(detail.translations.en.slug).not.toBe(original.translations.en.slug);
    expect(detail.options.map((o) => o.translations.en.name)).toEqual(['Size', 'Colour']);
    expect(detail.options.map((o) => o.id)).not.toEqual(original.options.map((o) => o.id));
    expect(detail.variants.map((v) => [v.sku, v.stock])).toEqual([
      ['TEE-S-B-COPY', 0],
      ['TEE-M-G-COPY', 0],
    ]);
    const label = (key: string) =>
      detail.options.flatMap((o) => o.values).find((v) => v.key === key)?.translations.en.label;
    expect(detail.variants.map((v) => v.optionValueKeys!.map(label))).toEqual([
      ['S', 'Black'],
      ['M', 'Green'],
    ]);
    expect(original.variants.map((v) => v.stock)).toEqual([5, 2]);

    expect(imageService.copyGallery).toHaveBeenCalledWith({ productId: id }, { productId: copy.id });
    original.variants.forEach((v, i) => {
      expect(imageService.copyGallery).toHaveBeenCalledWith({ variantId: v.id }, { variantId: detail.variants[i].id });
    });
  });

  it('a second copy gets -COPY-2 SKUs', async () => {
    const { service } = makeStrapi();
    const { id } = await service.create({
      active: true,
      translations: { en: { name: 'Tee', description: '<p>x</p>' } },
      options: [],
      variants: [variant('TEE', [])],
    });
    await service.duplicate(id);
    const second = await service.duplicate(id);
    expect((await service.get(second.id)).variants.map((v) => v.sku)).toEqual(['TEE-COPY-2']);
  });

  it('puts the copy at the end of the catalog order', async () => {
    const { service, tables } = makeStrapi();
    const one = { active: true, translations: { en: { name: 'Tee', description: '<p>x</p>' } }, options: [] };
    const { id } = await service.create({ ...one, variants: [variant('TEE', [])] });
    await service.create({ ...one, variants: [variant('MUG', [])] });
    const copy = await service.duplicate(id);
    expect(tables[UIDS.product].find((p: any) => p.id === copy.id).position).toBe(2);
  });

  it('leaves the copy without a position when products without one exist (it sorts last by id)', async () => {
    const { service, tables } = makeStrapi();
    const one = { active: true, translations: { en: { name: 'Tee', description: '<p>x</p>' } }, options: [] };
    const { id } = await service.create({ ...one, variants: [variant('TEE', [])] });
    for (const p of tables[UIDS.product]) p.position = null;
    const copy = await service.duplicate(id);
    expect(tables[UIDS.product].find((p: any) => p.id === copy.id).position).toBeNull();
  });

  it('a missing product is not found', async () => {
    const { service } = makeStrapi();
    await expect(service.duplicate(999)).rejects.toThrow('Product not found');
  });
});
