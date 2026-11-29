import { describe, expect, it } from 'vitest';
import {
  normalizeStorePickup,
  PickupStore,
  readStorePickup,
  STORE_PICKUP_DEFAULTS,
  STORE_PICKUP_ID,
  STORE_PICKUP_SERVICE_ID,
  storePickupActivationIssues,
  servedStores,
  storePickupServedCountries,
  StorePickupConfig,
  storesFor,
  storePickupRates,
  storeRegion,
  withStoreRegions,
} from '../../../../server/src/services/modules/ecommerce/domain/storePickup';

const MARKETS = [
  { country: 'PT', active: true, zones: ['PT-MADEIRA', 'PT-AZORES'] },
  { country: 'ES', active: true, zones: [] },
];
/** Portugal without zones. */
const WHOLE = [{ country: 'PT', active: true, zones: [] }, { country: 'ES', active: true, zones: [] }];
const B = (brackets: unknown) => ({ base: brackets, zones: {} });
const RATE = [{ upTo: null, price: 0 }];
const STORE = { name: 'Loja Porto', address: 'Rua X 1', postalCode: '4000-001', city: 'Porto' };

let seq = 0;
const ids = () => `st_${String(++seq).padStart(10, '0')}`;

const normalize = (input: unknown, markets: typeof MARKETS = WHOLE) => {
  const errors: { path: string; code: string }[] = [];
  const config = normalizeStorePickup(input, markets, errors, ids);
  return { config, errors };
};

const stored = (id: string, over: Partial<PickupStore> = {}): PickupStore => ({
  id,
  name: 'Loja',
  address: 'Rua 1',
  address2: null,
  postalCode: '1000-001',
  city: 'Lisboa',
  country: 'PT',
  ...over,
});

const config = (over: Partial<StorePickupConfig> = {}): StorePickupConfig => ({
  ...STORE_PICKUP_DEFAULTS,
  name: { ...STORE_PICKUP_DEFAULTS.name },
  ...over,
});

describe('store pickup constants', () => {
  it('has the provider and service ids and the defaults', () => {
    expect(STORE_PICKUP_ID).toBe('store-pickup');
    expect(STORE_PICKUP_SERVICE_ID).toBe('STORE');
    expect(STORE_PICKUP_DEFAULTS).toEqual({
      name: { en: 'Store pickup', pt: 'Levantamento em loja' },
      tax: 23,
      rates: {},
      stores: {},
    });
  });
});

describe('normalizeStorePickup', () => {
  it('normalizes names, tax and rates like DPD', () => {
    const { config: out, errors } = normalize({ name: { en: ' Pickup ', pt: '' }, tax: 6, rates: { pt: RATE } });
    expect(errors).toEqual([]);
    expect(out).toEqual({ name: { en: 'Pickup' }, tax: 6, rates: { PT: B(RATE) }, stores: {} });

    expect(normalize(undefined).config).toEqual(STORE_PICKUP_DEFAULTS);
    expect(normalize({ name: {} }).config.name).toEqual({ en: 'Store pickup', pt: 'Levantamento em loja' });
    expect(normalize({ tax: 101 }).errors).toEqual([{ path: 'tax', code: 'out_of_range' }]);
    expect(normalize({ tax: 'x' }).errors).toEqual([{ path: 'tax', code: 'invalid_number' }]);
    expect(normalize({ rates: { FR: RATE } }).errors).toEqual([{ path: 'rates.FR', code: 'invalid_country' }]);
    expect(normalize({ rates: { PT: [] } }).errors).toEqual([{ path: 'rates.PT.base', code: 'required' }]);
  });

  it('generates st_ ids for new stores and keeps existing ids', () => {
    const { config: out, errors } = normalize({
      stores: {
        pt: [
          { ...STORE, address2: '  ' },
          { ...STORE, id: 'st_abcde12345', name: ' Loja Lisboa ', address2: ' 2º ', postalCode: '1000-001', city: 'Lisboa' },
        ],
      },
    });
    expect(errors).toEqual([]);
    expect(out.stores.PT).toHaveLength(2);
    expect(out.stores.PT[0]).toEqual({
      id: expect.stringMatching(/^st_[a-z0-9]{10}$/),
      name: 'Loja Porto',
      address: 'Rua X 1',
      address2: null,
      postalCode: '4000-001',
      city: 'Porto',
      country: 'PT',
    });
    expect(out.stores.PT[1]).toEqual({
      id: 'st_abcde12345',
      name: 'Loja Lisboa',
      address: 'Rua X 1',
      address2: '2º',
      postalCode: '1000-001',
      city: 'Lisboa',
      country: 'PT',
    });
  });

  it('the default id generator makes st_ + 10 lowercase alphanumerics, unique ids', () => {
    const errors: { path: string; code: string }[] = [];
    const out = normalizeStorePickup({ stores: { ES: [STORE, STORE, STORE] } }, MARKETS, errors);
    expect(errors).toEqual([]);
    const got = out.stores.ES.map((s) => s.id);
    for (const id of got) expect(id).toMatch(/^st_[a-z0-9]{10}$/);
    expect(new Set(got).size).toBe(3);
    expect(out.stores.ES[0].country).toBe('ES');
  });

  it('a repeated id is replaced by a new one', () => {
    const { config: out } = normalize({
      stores: { PT: [{ ...STORE, id: 'st_abcde12345' }], ES: [{ ...STORE, id: 'st_abcde12345' }] },
    });
    expect(out.stores.PT[0].id).toBe('st_abcde12345');
    expect(out.stores.ES[0].id).not.toBe('st_abcde12345');
    expect(out.stores.ES[0].id).toMatch(/^st_[a-z0-9]{10}$/);
  });

  it('rejects a store without name/address/postalCode/city', () => {
    const { errors } = normalize({ stores: { PT: [{ name: ' ', address2: null }] } });
    expect(errors).toEqual([
      { path: 'stores.PT.0.name', code: 'required' },
      { path: 'stores.PT.0.address', code: 'required' },
      { path: 'stores.PT.0.postalCode', code: 'required' },
      { path: 'stores.PT.0.city', code: 'required' },
    ]);
  });

  it('rejects fields over their limits', () => {
    const { errors } = normalize({
      stores: {
        PT: [
          {
            name: 'n'.repeat(121),
            address: 'a'.repeat(201),
            address2: 'b'.repeat(201),
            postalCode: '1'.repeat(21),
            city: 'c'.repeat(101),
          },
        ],
      },
    });
    expect(errors).toEqual([
      { path: 'stores.PT.0.name', code: 'too_long' },
      { path: 'stores.PT.0.address', code: 'too_long' },
      { path: 'stores.PT.0.address2', code: 'too_long' },
      { path: 'stores.PT.0.postalCode', code: 'too_long' },
      { path: 'stores.PT.0.city', code: 'too_long' },
    ]);
    const atLimit = normalize({
      stores: {
        ES: [
          {
            name: 'n'.repeat(120),
            address: 'a'.repeat(200),
            address2: 'b'.repeat(200),
            postalCode: '1'.repeat(20),
            city: 'c'.repeat(100),
          },
        ],
      },
    });
    expect(atLimit.errors).toEqual([]);
  });

  it('an island store is saved under Portugal (its postal code places it in a zone)', () => {
    const { config: out, errors } = normalize({ stores: { PT: [{ ...STORE, postalCode: '9000-001', city: 'Funchal' }] } });
    expect(errors).toEqual([]);
    expect(out.stores.PT[0]).toMatchObject({ postalCode: '9000-001', country: 'PT' });
  });

  it('rejects more than 100 stores', () => {
    const many = Array.from({ length: 101 }, () => STORE);
    expect(normalize({ stores: { PT: many } }).errors).toEqual([{ path: 'stores.PT', code: 'too_many' }]);
    expect(normalize({ stores: { PT: many.slice(1) } }).errors).toEqual([]);
  });

  it('rejects stores for a country that is not a shipping country', () => {
    expect(normalize({ stores: { FR: [STORE] } }).errors).toEqual([{ path: 'stores.FR', code: 'invalid_country' }]);
  });
});

describe('readStorePickup', () => {
  it('falls back to the defaults', () => {
    expect(readStorePickup(undefined)).toEqual(STORE_PICKUP_DEFAULTS);
    expect(readStorePickup('x')).toEqual(STORE_PICKUP_DEFAULTS);
  });

  it('keeps valid parts and drops invalid stores', () => {
    const out = readStorePickup({
      name: { en: 'Pickup' },
      tax: 6,
      rates: { PT: RATE, ES: 'bad' },
      stores: {
        PT: [stored('st_aaaaaaaaaa'), { ...stored('st_bbbbbbbbbb'), name: '' }, 'x', { ...stored('bad-id') }],
        'not a country': [stored('st_cccccccccc')],
        ES: 'bad',
      },
    });
    expect(out).toEqual({
      name: { en: 'Pickup' },
      tax: 6,
      rates: { PT: B(RATE) },
      stores: { PT: [stored('st_aaaaaaaaaa')] },
    });
  });

  it('old PT-ISL stores are read as Portugal stores', () => {
    const out = readStorePickup({
      stores: { PT: [stored('st_aaaaaaaaaa')], 'PT-ISL': [stored('st_bbbbbbbbbb', { postalCode: '9000-001' })] },
    });
    expect(out.stores.PT.map((x) => x.id)).toEqual(['st_aaaaaaaaaa', 'st_bbbbbbbbbb']);
    expect(out.stores['PT-ISL']).toBeUndefined();
  });
});

describe('served countries and activation', () => {
  const both = config({
    rates: { PT: B(RATE), ES: B(RATE) } as any,
    stores: { PT: [stored('st_aaaaaaaaaa'), stored('st_bbbbbbbbbb', { postalCode: '9000-001' })] },
  });

  it('served countries need a rate and a store, and an active country', () => {
    expect(storePickupServedCountries(both, MARKETS)).toEqual(['PT']);
    expect(storePickupServedCountries(both, [{ ...MARKETS[0], active: false }, MARKETS[1]])).toEqual([]);
    expect(storePickupServedCountries(config({ stores: { PT: [stored('st_aaaaaaaaaa')] } }), MARKETS)).toEqual([]);
    expect(storePickupServedCountries(config({ rates: { PT: B(RATE) } as any }), MARKETS)).toEqual([]);
  });

  it('activation issues when no country has a rate and stores', () => {
    expect(storePickupActivationIssues(both, MARKETS)).toEqual([]);
    expect(storePickupActivationIssues(config({ rates: { PT: B(RATE) } as any }), MARKETS)).toEqual([
      { path: 'rates', code: 'NO_COUNTRY_WITH_STORES' },
    ]);
    expect(storePickupActivationIssues(both, [MARKETS[1]])).toEqual([{ path: 'rates', code: 'NO_COUNTRY_WITH_STORES' }]);
  });

  it('storesFor returns the country stores or none', () => {
    expect(storesFor(both, 'PT').map((x) => x.id)).toEqual(['st_aaaaaaaaaa', 'st_bbbbbbbbbb']);
    expect(storesFor(both, 'ES')).toEqual([]);
  });
});

describe('servedStores', () => {
  const pt = config({
    rates: { PT: B(RATE) } as any,
    stores: { PT: [stored('st_aaaaaaaaaa'), stored('st_bbbbbbbbbb', { postalCode: '9000-001' })] },
  });

  it('with island zones, mainland stores serve the mainland and island stores their island', () => {
    expect(servedStores(pt, { country: 'PT', effectiveZone: null }, MARKETS).map((x) => x.id)).toEqual(['st_aaaaaaaaaa']);
    expect(servedStores(pt, { country: 'PT', effectiveZone: 'PT-MADEIRA' }, MARKETS).map((x) => x.id)).toEqual([
      'st_bbbbbbbbbb',
    ]);
    expect(servedStores(pt, { country: 'PT', effectiveZone: 'PT-AZORES' }, MARKETS)).toEqual([]);
  });

  it('without zones, every store of the country is offered', () => {
    expect(servedStores(pt, { country: 'PT', effectiveZone: null }, WHOLE).map((x) => x.id)).toEqual([
      'st_aaaaaaaaaa',
      'st_bbbbbbbbbb',
    ]);
  });
});

describe('countries with zones: a rate and stores per zone', () => {
  /** Portugal priced per zone (Mainland, Madeira); Spain as a whole. */
  const ZONED = [
    { country: 'PT', active: true, zones: ['PT-CONTINENTAL', 'PT-MADEIRA'] },
    { country: 'ES', active: true, zones: [] },
  ];
  const LISBOA = { ...STORE, name: 'Loja Lisboa', postalCode: '1500-001', city: 'Lisboa' };
  const FUNCHAL = { ...STORE, name: 'Loja Funchal', postalCode: '9000-001', city: 'Funchal' };
  const CUSTOM = { mode: 'CUSTOM', brackets: RATE };

  it('accepts a rate per zone with stores, and unavailable zones without stores', () => {
    const { config: out, errors } = normalize(
      {
        rates: { PT: { base: null, zones: { 'PT-CONTINENTAL': CUSTOM, 'PT-MADEIRA': { mode: 'OFF' } } } },
        stores: { PT: [{ ...LISBOA, zone: 'PT-CONTINENTAL' }] },
      },
      ZONED
    );
    expect(errors).toEqual([]);
    expect(out.rates.PT).toEqual({ base: null, zones: { 'PT-CONTINENTAL': CUSTOM, 'PT-MADEIRA': { mode: 'OFF' } } });
    expect(out.stores.PT[0]).not.toHaveProperty('zone');
  });

  it('refuses a base rate: each zone has its own', () => {
    const { errors } = normalize(
      { rates: { PT: { base: RATE, zones: { 'PT-CONTINENTAL': CUSTOM } } }, stores: { PT: [LISBOA] } },
      ZONED
    );
    expect(errors).toEqual([{ path: 'rates.PT.base', code: 'zone_rates_only' }]);
  });

  it('a zone without a store cannot have a rate; a zone with stores needs one', () => {
    const { errors } = normalize(
      { rates: { PT: { base: null, zones: { 'PT-MADEIRA': CUSTOM } } }, stores: { PT: [LISBOA] } },
      ZONED
    );
    expect(errors).toEqual([
      { path: 'rates.PT.zones.PT-CONTINENTAL', code: 'required' },
      { path: 'rates.PT.zones.PT-MADEIRA', code: 'no_store' },
    ]);
  });

  it("a store's postal code must be in its zone, and in one of the country's zones", () => {
    const { errors } = normalize(
      {
        rates: { PT: { base: null, zones: { 'PT-CONTINENTAL': CUSTOM, 'PT-MADEIRA': CUSTOM } } },
        stores: {
          PT: [
            { ...LISBOA, zone: 'PT-MADEIRA' },
            { ...FUNCHAL, zone: 'PT-MADEIRA' },
            { ...STORE, postalCode: '9500-001', city: 'Ponta Delgada' },
          ],
        },
      },
      ZONED
    );
    expect(errors).toEqual([
      { path: 'stores.PT.0.postalCode', code: 'postal_code_not_in_zone' },
      { path: 'stores.PT.2.postalCode', code: 'outside_zones' },
    ]);
  });

  it('withStoreRegions gives the admin each store with its catalog zone', () => {
    const out = withStoreRegions(config({ stores: { PT: [stored('st_aaaaaaaaaa', { postalCode: '9000-001' })] } }));
    expect(out.stores.PT[0]).toEqual({ ...stored('st_aaaaaaaaaa', { postalCode: '9000-001' }), zone: 'PT-MADEIRA' });
  });

  it('storeRegion is the catalog zone of the postal code', () => {
    expect(storeRegion(stored('st_aaaaaaaaaa', { postalCode: '9000-001' }))).toBe('PT-MADEIRA');
    expect(storeRegion(stored('st_aaaaaaaaaa'))).toBe('PT-CONTINENTAL');
    expect(storeRegion(stored('st_aaaaaaaaaa', { country: 'DE', postalCode: '10115' }))).toBeNull();
  });

  it('storePickupRates: a base saved before the zones prices the zones with stores; the others are unavailable', () => {
    const legacy = config({
      rates: { PT: B(RATE), ES: B(RATE) } as any,
      stores: { PT: [stored('st_aaaaaaaaaa', { postalCode: '1500-001' })] },
    });
    expect(storePickupRates(legacy, ZONED)).toEqual({
      PT: { base: null, zones: { 'PT-CONTINENTAL': CUSTOM, 'PT-MADEIRA': { mode: 'OFF' } } },
      ES: B(RATE),
    });
    // A zone's own rate stays; a zone that lost its stores is unavailable.
    const own = config({
      rates: { PT: { base: null, zones: { 'PT-MADEIRA': CUSTOM, 'PT-CONTINENTAL': { mode: 'CUSTOM', brackets: [{ upTo: null, price: 300 }] } } } } as any,
      stores: { PT: [stored('st_aaaaaaaaaa', { postalCode: '1500-001' })] },
    });
    expect(storePickupRates(own, ZONED).PT).toEqual({
      base: null,
      zones: { 'PT-CONTINENTAL': { mode: 'CUSTOM', brackets: [{ upTo: null, price: 300 }] }, 'PT-MADEIRA': { mode: 'OFF' } },
    });
  });

  it('a country is served only when a zone has a rate and a store', () => {
    const lisboa = config({ rates: { PT: B(RATE) } as any, stores: { PT: [stored('st_aaaaaaaaaa', { postalCode: '1500-001' })] } });
    expect(storePickupServedCountries(lisboa, ZONED)).toEqual(['PT']);
    // Only Madeira is a zone: the Lisbon store is outside every zone, so nothing is offered.
    expect(storePickupServedCountries(lisboa, [{ country: 'PT', active: true, zones: ['PT-MADEIRA'] }])).toEqual([]);
  });
});
