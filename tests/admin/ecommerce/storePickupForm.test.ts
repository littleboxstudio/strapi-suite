import { describe, it, expect } from 'vitest';
import {
  draftToStorePickup,
  emptyStoreDraft,
  marketsWithoutStores,
  storePickupErrorMap,
  storePickupSummary,
  storePickupToDraft,
  storesOfRemovedMarkets,
  storesOfZone,
  validateStoreDraft,
  withoutMarketStores,
  withoutStoreErrors,
} from '../../../admin/src/ecommerce/utils/storePickupForm';
import type { StorePickupConfig } from '../../../admin/src/ecommerce/settingsTypes';

const PORTO = {
  id: 'st_abcdefghij',
  name: 'Loja Porto',
  address: 'Rua X 1',
  address2: null,
  postalCode: '4000-001',
  city: 'Porto',
  country: 'PT',
};
const FUNCHAL = {
  id: 'st_0123456789',
  name: 'Loja Funchal',
  address: 'Rua Y 2',
  address2: '1.º andar',
  postalCode: '9000-001',
  city: 'Funchal',
  country: 'PT',
};

const CONFIG: StorePickupConfig = {
  name: { en: 'Store pickup', pt: 'Levantamento em loja' },
  tax: 23,
  rates: {
    PT: { base: [{ upTo: null, price: 0 }], zones: {} },
    ES: {
      base: [
        { upTo: 2, price: 150 },
        { upTo: null, price: 300 },
      ],
      zones: {},
    },
  },
  stores: { PT: [PORTO], ES: [FUNCHAL] },
};

const STORE_MARKETS = ['PT', 'ES', 'FR'];

describe('store pickup form', () => {
  it('round-trips the stored config (store ids kept, country left to the server)', () => {
    const draft = storePickupToDraft(CONFIG, ['pt', 'en'], 'pt', STORE_MARKETS);
    expect(draft).toMatchObject({
      names: { pt: 'Levantamento em loja', en: 'Store pickup' },
      markets: ['PT', 'ES'],
      taxChoice: '23',
    });
    expect(draft.stores.PT).toEqual([
      expect.objectContaining({
        id: 'st_abcdefghij',
        name: 'Loja Porto',
        address2: '',
        postalCode: '4000-001',
      }),
    ]);
    expect(draftToStorePickup(draft, 'pt')).toEqual({
      errors: {},
      config: {
        name: CONFIG.name,
        tax: 23,
        rates: CONFIG.rates,
        stores: {
          PT: [
            {
              id: 'st_abcdefghij',
              name: 'Loja Porto',
              address: 'Rua X 1',
              address2: null,
              postalCode: '4000-001',
              city: 'Porto',
            },
          ],
          'ES': [
            {
              id: 'st_0123456789',
              name: 'Loja Funchal',
              address: 'Rua Y 2',
              address2: '1.º andar',
              postalCode: '9000-001',
              city: 'Funchal',
            },
          ],
        },
      },
    });
  });

  it('gives every store draft a distinct key', () => {
    const draft = storePickupToDraft(CONFIG, ['pt'], 'pt', STORE_MARKETS);
    const keys = [
      ...draft.stores.PT,
      ...draft.stores.ES,
      emptyStoreDraft(),
      emptyStoreDraft(),
    ].map((s) => s.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('sends a new store without id, trimmed, and an empty address 2 as null', () => {
    const draft = storePickupToDraft(CONFIG, ['pt'], 'pt', STORE_MARKETS);
    draft.stores.PT = [
      ...draft.stores.PT,
      {
        ...emptyStoreDraft(),
        name: ' Loja Lisboa ',
        address: 'Av. Z 3',
        address2: ' ',
        postalCode: '1000-001',
        city: 'Lisboa',
      },
    ];
    expect(draftToStorePickup(draft, 'pt').config?.stores.PT[1]).toEqual({
      name: 'Loja Lisboa',
      address: 'Av. Z 3',
      address2: null,
      postalCode: '1000-001',
      city: 'Lisboa',
    });
  });

  it('sends only the stores of markets with a rate table; drops stale markets', () => {
    const draft = storePickupToDraft(
      { ...CONFIG, stores: { ...CONFIG.stores, DE: [{ ...PORTO, id: 'st_dededede00' }] } },
      ['pt'],
      'pt',
      STORE_MARKETS
    );
    expect(Object.keys(draft.stores)).toEqual(['PT', 'ES']);
    draft.markets = ['PT'];
    expect(Object.keys(draftToStorePickup(draft, 'pt').config?.stores ?? {})).toEqual(['PT']);
  });

  it('allows no markets at all (nothing is offered)', () => {
    const draft = storePickupToDraft(
      { name: { pt: 'Levantamento' }, tax: 6, rates: {}, stores: {} },
      ['pt'],
      'pt',
      STORE_MARKETS
    );
    expect(draftToStorePickup(draft, 'pt')).toEqual({
      errors: {},
      config: { name: { pt: 'Levantamento' }, tax: 6, rates: {}, stores: {} },
    });
  });

  it('validates the name, the rates and the stores, keyed like the server', () => {
    const draft = storePickupToDraft(CONFIG, ['pt'], 'pt', STORE_MARKETS);
    draft.names.pt = '';
    draft.brackets.PT = [{ upTo: '', price: 'x' }];
    draft.stores.ES = [{ ...draft.stores.ES[0], city: ' ', name: 'a'.repeat(121) }];
    expect(draftToStorePickup(draft, 'pt')).toEqual({
      errors: {
        'name.pt': 'required',
        'rates.PT.0.price': 'invalid_number',
        'stores.ES.0.name': 'too_long',
        'stores.ES.0.city': 'required',
      },
    });
  });

  it('validates one store: required fields and lengths', () => {
    expect(validateStoreDraft(emptyStoreDraft())).toEqual({
      name: 'required',
      address: 'required',
      postalCode: 'required',
      city: 'required',
    });
    expect(
      validateStoreDraft({
        ...emptyStoreDraft(),
        name: 'Loja',
        address: 'Rua',
        address2: 'x'.repeat(201),
        postalCode: '1'.repeat(21),
        city: 'Lisboa',
      })
    ).toEqual({ address2: 'too_long', postalCode: 'too_long' });
  });

  it('lists the markets with a rate table and no store', () => {
    const draft = storePickupToDraft(CONFIG, ['pt'], 'pt', STORE_MARKETS);
    draft.markets = ['PT', 'ES', 'FR'];
    draft.stores.ES = [];
    expect(marketsWithoutStores(draft)).toEqual(['ES', 'FR']);
  });

  it('summarises the store markets with a rate table, in store order', () => {
    expect(
      storePickupSummary({ ...CONFIG, rates: { ...CONFIG.rates, FR: { base: [], zones: {} } } }, ['FR', 'ES', 'PT', 'DE'])
    ).toEqual([
      { market: 'FR', stores: 0 },
      { market: 'ES', stores: 1 },
      { market: 'PT', stores: 1 },
    ]);
  });

  it('maps server errors to the form paths, first error wins', () => {
    expect(
      storePickupErrorMap([
        { path: 'stores.PT.0.postalCode', code: 'too_long' },
        { path: 'stores.PT.0.postalCode', code: 'too_long' },
        { path: 'tax', code: 'out_of_range' },
      ] as any)
    ).toEqual({ 'stores.PT.0.postalCode': 'too_long', tax: 'out_of_range' });
  });

  it("drops the errors of a market's stores (indexes shift when one is removed)", () => {
    expect(
      withoutStoreErrors(
        {
          'stores.PT.0.name': 'required',
          'stores.PT': 'too_many',
          'stores.ES.0.city': 'required',
          tax: 'required',
        },
        'PT'
      )
    ).toEqual({ 'stores.ES.0.city': 'required', tax: 'required' });
  });
});

describe('store pickup translations', () => {
  const en = require('../../../admin/src/core/translations/en.json');
  const pt = require('../../../admin/src/core/translations/pt.json');
  const P = 'littlebox-strapi-suite.ecommerce.settings';
  it.each([
    `${P}.providers.store-pickup.name`,
    `${P}.providers.store-pickup.description`,
    `${P}.errors.NO_COUNTRY_WITH_STORES`,
    `${P}.errors.too_many`,
    `${P}.errors.invalid_country`,
    `${P}.storePickup.noStores`,
    `${P}.storePickup.configure`,
    `${P}.storePickup.deactivated`,
    `${P}.storePickup.stores.add`,
    `${P}.storePickup.store.fields.postalCode`,
  ])('%s is translated in en and pt', (key) => {
    expect(en[key]).toEqual(expect.any(String));
    expect(pt[key]).toEqual(expect.any(String));
  });

  it('uses the agreed warning', () => {
    expect(en[`${P}.storePickup.noStores`]).toBe('Not offered until it has a store');
    expect(pt[`${P}.storePickup.noStores`]).toBe('Não é oferecido enquanto não tiver uma loja');
  });
});

describe('removing markets with stores', () => {
  const draft = () => storePickupToDraft(CONFIG, ['pt', 'en'], 'pt', STORE_MARKETS);

  it('storesOfRemovedMarkets lists the stores of each deselected market', () => {
    expect(storesOfRemovedMarkets(draft(), ['PT', 'ES', 'FR'])).toEqual([]);
    expect(storesOfRemovedMarkets(draft(), ['PT', 'ES'])).toEqual([]);
    expect(storesOfRemovedMarkets(draft(), ['PT']).map((r) => [r.market, r.store.name])).toEqual([
      ['ES', 'Loja Funchal'],
    ]);
    expect(storesOfRemovedMarkets(draft(), []).map((r) => [r.market, r.store.name])).toEqual([
      ['PT', 'Loja Porto'],
      ['ES', 'Loja Funchal'],
    ]);
    // A market without stores loses nothing.
    const noStores = { ...draft(), stores: { PT: draft().stores.PT } };
    expect(storesOfRemovedMarkets(noStores, ['PT'])).toEqual([]);
  });

  it('withoutMarketStores drops the stores of the given markets only', () => {
    const next = withoutMarketStores(draft(), ['ES']);
    expect(Object.keys(next.stores)).toEqual(['PT']);
    expect(next.stores.PT).toEqual(draft().stores.PT);
    expect(next.markets).toEqual(['PT', 'ES']);
  });
});

describe('countries with zones: a rate and stores per zone', () => {
  const ZONES = { PT: ['PT-CONTINENTAL', 'PT-MADEIRA'] };
  const LISBOA = { ...PORTO, id: 'st_lisboa0000', name: 'Loja Lisboa', postalCode: '1500-001', city: 'Lisboa', zone: 'PT-CONTINENTAL' };
  const legacy: StorePickupConfig = {
    name: { pt: 'Levantamento' },
    tax: 23,
    rates: { PT: { base: [{ upTo: 99, price: 0 }], zones: {} } },
    stores: { PT: [LISBOA] },
  };
  const draft = () => storePickupToDraft(legacy, ['pt'], 'pt', ['PT'], ZONES);

  it('a base saved before the zones becomes the rate of the zones with stores; the others are unavailable', () => {
    const d = draft();
    expect(d.noBase.PT).toBe(true);
    expect(d.brackets.PT).toEqual([]);
    expect(d.zones.PT).toEqual({
      'PT-CONTINENTAL': { mode: 'CUSTOM', rows: [{ upTo: '99', price: '0,00' }] },
      'PT-MADEIRA': { mode: 'OFF', rows: [] },
    });
    expect(d.stores.PT[0].zone).toBe('PT-CONTINENTAL');
  });

  it('saves no base, each zone with stores priced, the others unavailable, and each store with its zone', () => {
    expect(draftToStorePickup(draft(), 'pt', ZONES)).toEqual({
      errors: {},
      config: {
        name: { pt: 'Levantamento' },
        tax: 23,
        rates: {
          PT: {
            base: null,
            zones: { 'PT-CONTINENTAL': { mode: 'CUSTOM', brackets: [{ upTo: 99, price: 0 }] }, 'PT-MADEIRA': { mode: 'OFF' } },
          },
        },
        stores: {
          PT: [
            {
              id: 'st_lisboa0000',
              name: 'Loja Lisboa',
              address: 'Rua X 1',
              address2: null,
              postalCode: '1500-001',
              city: 'Lisboa',
              zone: 'PT-CONTINENTAL',
            },
          ],
        },
      },
    });
  });

  it('a zone that gets a store needs a rate', () => {
    const d = draft();
    d.stores.PT = [...d.stores.PT, { ...emptyStoreDraft(), name: 'Loja Funchal', address: 'Rua Y', postalCode: '9000-001', city: 'Funchal', zone: 'PT-MADEIRA' }];
    expect(draftToStorePickup(d, 'pt', ZONES).errors).toEqual({ 'rates.PT.zones.PT-MADEIRA': 'required' });
  });

  it('a country with zones and no store at all is not sent; a store outside the zones is an error', () => {
    const empty = { ...draft(), stores: { PT: [] } };
    expect(draftToStorePickup(empty, 'pt', ZONES).config?.rates).toEqual({});
    const outside = draft();
    outside.stores.PT = [{ ...outside.stores.PT[0], zone: null }];
    expect(draftToStorePickup(outside, 'pt', ZONES).errors).toEqual({ 'stores.PT.0.postalCode': 'outside_zones' });
  });

  it('storesOfZone keeps each store with its index in the country list', () => {
    const d = draft();
    d.stores.PT = [...d.stores.PT, { ...emptyStoreDraft(), name: 'Funchal', zone: 'PT-MADEIRA' }];
    expect(storesOfZone(d, 'PT', 'PT-MADEIRA').map((s) => [s.index, s.store.name])).toEqual([[1, 'Funchal']]);
    expect(storesOfZone(d, 'PT', null)).toEqual([]);
  });
});
