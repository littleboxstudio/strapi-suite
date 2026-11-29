import { describe, it, expect } from 'vitest';
import {
  dependsOnZone,
  hasAnyRate,
  normalizeShippingRates,
  orderWeightGrams,
  priceForWeight,
  ratesUseCountry,
  ratesUseZone,
  readShippingRates,
  selectRate,
  type ShippingRates,
} from '../../../server/src/services/modules/ecommerce/domain/shippingRates';
import {
  shippingDestination,
  type ShippingCountry,
} from '../../../server/src/services/modules/ecommerce/domain/shippingCountries';
import { MAX_MONEY_CENTS } from '../../../server/src/services/modules/ecommerce/domain/orders';

const PT_ONLY: ShippingCountry[] = [{ country: 'PT', active: true, zones: [] }];
const PT_ISLANDS: ShippingCountry[] = [{ country: 'PT', active: true, zones: ['PT-MADEIRA', 'PT-AZORES'] }];
const run = (input: unknown, countries: ShippingCountry[] = PT_ONLY) => {
  const errs: { path: string; code: string }[] = [];
  const out = normalizeShippingRates(input, countries, errs);
  return { out, errs };
};
const flat = (price: number) => [{ upTo: null, price }];

describe('normalizeShippingRates', () => {
  it('a country with zones is priced per zone: no base rate', () => {
    const rates = {
      PT: {
        base: null,
        zones: { 'PT-MADEIRA': { mode: 'CUSTOM', brackets: flat(990) }, 'PT-AZORES': { mode: 'OFF' } },
      },
    };
    const { out, errs } = run(rates, PT_ISLANDS);
    expect(errs).toEqual([]);
    expect(out).toEqual(rates);
  });

  it('a base rate sent for a country with zones (saved before the zones) becomes the rate of the zones that used it', () => {
    expect(run({ PT: { base: flat(300), zones: { 'PT-AZORES': { mode: 'OFF' } } } }, PT_ISLANDS)).toEqual({
      errs: [],
      out: { PT: { base: null, zones: { 'PT-MADEIRA': { mode: 'CUSTOM', brackets: flat(300) }, 'PT-AZORES': { mode: 'OFF' } } } },
    });
    expect(run({ PT: flat(300) }, PT_ISLANDS)).toEqual({
      errs: [],
      out: {
        PT: {
          base: null,
          zones: { 'PT-MADEIRA': { mode: 'CUSTOM', brackets: flat(300) }, 'PT-AZORES': { mode: 'CUSTOM', brackets: flat(300) } },
        },
      },
    });
  });

  it('upper-cases country keys; null/undefined give {}; a missing zones map is {}', () => {
    expect(run({ pt: { base: flat(1) } }).out).toEqual({ PT: { base: flat(1), zones: {} } });
    expect(run(null).out).toEqual({});
    expect(run(undefined).out).toEqual({});
  });

  it('a base price of 0 is a rate', () => {
    expect(run({ PT: { base: flat(0), zones: {} } })).toEqual({ out: { PT: { base: flat(0), zones: {} } }, errs: [] });
  });

  it('rejects a country that is not a shipping country, and zones not configured for it', () => {
    expect(run({ ES: { base: flat(1) } }).errs).toContainEqual({ path: 'rates.ES', code: 'invalid_country' });
    expect(run({ PRT: { base: flat(1) } }).errs).toContainEqual({ path: 'rates.PRT', code: 'invalid_country' });
    expect(
      run({ PT: { base: flat(1), zones: { 'PT-MADEIRA': { mode: 'OFF' } } } }).errs
    ).toContainEqual({ path: 'rates.PT.zones.PT-MADEIRA', code: 'invalid_zone' });
    expect(
      run({ PT: { base: flat(1), zones: { 'ES-CANARIAS': { mode: 'OFF' } } } }, PT_ISLANDS).errs
    ).toContainEqual({ path: 'rates.PT.zones.ES-CANARIAS', code: 'invalid_zone' });
  });

  it('a country needs a base (no zones) or a specific zone rate; a specific zone needs brackets', () => {
    expect(run({ PT: { base: null, zones: {} } }).errs).toContainEqual({ path: 'rates.PT.base', code: 'required' });
    expect(
      run({ PT: { base: null, zones: { 'PT-MADEIRA': { mode: 'OFF' } } } }, PT_ISLANDS).errs
    ).toContainEqual({ path: 'rates.PT', code: 'required' });
    expect(run({ PT: { base: null, zones: { 'PT-MADEIRA': { mode: 'CUSTOM', brackets: flat(5) } } } }, PT_ISLANDS).errs).toEqual([]);
    expect(
      run({ PT: { base: null, zones: { 'PT-MADEIRA': { mode: 'CUSTOM', brackets: [] } } } }, PT_ISLANDS).errs
    ).toContainEqual({ path: 'rates.PT.zones.PT-MADEIRA', code: 'required' });
    expect(
      run({ PT: { base: null, zones: { 'PT-MADEIRA': { mode: 'MAYBE' } } } }, PT_ISLANDS).errs
    ).toContainEqual({ path: 'rates.PT.zones.PT-MADEIRA', code: 'invalid' });
  });

  it('rejects an empty base list', () => {
    expect(run({ PT: { base: [] } }).errs).toContainEqual({ path: 'rates.PT.base', code: 'required' });
  });

  it('rejects bad upTo', () => {
    const b = (brackets: unknown) => run({ PT: { base: brackets } }).errs;
    expect(b([{ upTo: 5, price: 1 }, { upTo: 1, price: 1 }])).toContainEqual({ path: 'rates.PT.base.1.upTo', code: 'out_of_range' });
    expect(b([{ upTo: 0, price: 1 }])).toContainEqual({ path: 'rates.PT.base.0.upTo', code: 'out_of_range' });
    expect(b([{ upTo: -1, price: 1 }])).toContainEqual({ path: 'rates.PT.base.0.upTo', code: 'out_of_range' });
    expect(b([{ upTo: 1.2345, price: 1 }])).toContainEqual({ path: 'rates.PT.base.0.upTo', code: 'invalid_number' });
    expect(b([{ upTo: null, price: 1 }, { upTo: 2, price: 1 }])).toContainEqual({ path: 'rates.PT.base.0.upTo', code: 'out_of_range' });
  });

  it('rejects bad price (base and zone)', () => {
    const b = (brackets: unknown) => run({ PT: { base: brackets } }).errs;
    expect(b([{ upTo: null, price: 1.5 }])).toContainEqual({ path: 'rates.PT.base.0.price', code: 'invalid_number' });
    expect(b([{ upTo: null, price: -1 }])).toContainEqual({ path: 'rates.PT.base.0.price', code: 'out_of_range' });
    expect(b([{ upTo: null, price: MAX_MONEY_CENTS + 1 }])).toContainEqual({ path: 'rates.PT.base.0.price', code: 'out_of_range' });
    expect(
      run({ PT: { base: flat(1), zones: { 'PT-MADEIRA': { mode: 'CUSTOM', brackets: [{ upTo: null, price: -2 }] } } } }, PT_ISLANDS).errs
    ).toContainEqual({ path: 'rates.PT.zones.PT-MADEIRA.0.price', code: 'out_of_range' });
  });

  it('rejects non-object input', () => {
    expect(run('x').errs).toContainEqual({ path: 'rates', code: 'invalid_number' });
    expect(run({ PT: 'x' }).errs).toContainEqual({ path: 'rates.PT', code: 'invalid' });
    // A bare bracket list is the base (the shape before zones).
    expect(run({ PT: flat(5) })).toEqual({ out: { PT: { base: flat(5), zones: {} } }, errs: [] });
    expect(run({ PT: [] }).errs).toContainEqual({ path: 'rates.PT.base', code: 'required' });
  });
});

describe('readShippingRates', () => {
  it('reads the new shape and drops what is not valid', () => {
    const rates = { PT: { base: flat(350), zones: { 'PT-AZORES': { mode: 'OFF' } } } };
    expect(readShippingRates(rates)).toEqual(rates);
    expect(readShippingRates({ '3': 350, PT: { base: flat(1), zones: { X: 'nope' } } })).toEqual({
      PT: { base: flat(1), zones: {} },
    });
    expect(readShippingRates(null)).toEqual({});
  });

  it('reads the old market shape: brackets become the base, PT-ISL the island zones', () => {
    expect(readShippingRates({ PT: flat(350), ES: flat(650) })).toEqual({
      PT: { base: flat(350), zones: {} },
      ES: { base: flat(650), zones: {} },
    });
    expect(readShippingRates({ PT: flat(350), 'PT-ISL': flat(900) })).toEqual({
      PT: {
        base: flat(350),
        zones: {
          'PT-MADEIRA': { mode: 'CUSTOM', brackets: flat(900) },
          'PT-AZORES': { mode: 'CUSTOM', brackets: flat(900) },
        },
      },
    });
    expect(readShippingRates({ 'PT-ISL': flat(900) })).toEqual({
      PT: {
        base: null,
        zones: {
          'PT-MADEIRA': { mode: 'CUSTOM', brackets: flat(900) },
          'PT-AZORES': { mode: 'CUSTOM', brackets: flat(900) },
        },
      },
    });
  });
});

describe('selectRate', () => {
  const ISL: ShippingCountry[] = [{ country: 'PT', active: true, zones: ['PT-MADEIRA', 'PT-AZORES'] }];
  const dest = (countries: ShippingCountry[], postal: string | null, country = 'PT') =>
    shippingDestination(countries, country, postal);
  const pick = (rates: ShippingRates, countries: ShippingCountry[], postal: string | null, grams = 500, country = 'PT') =>
    selectRate(rates, dest(countries, postal, country), grams);
  const base = (price: number, zones: Record<string, any> = {}): ShippingRates => ({ PT: { base: flat(price), zones } });

  it('A: a country without zones applies its base, without a postal code', () => {
    expect(pick(base(590), PT_ONLY, null)).toEqual({ ok: true, price: 590, zoneRate: 'BASE' });
  });

  it('B: a configured zone with a specific rate applies it', () => {
    const rates = base(590, { 'PT-MADEIRA': { mode: 'CUSTOM', brackets: flat(990) } });
    expect(pick(rates, ISL, '9000-001')).toEqual({ ok: true, price: 990, zoneRate: 'PT-MADEIRA' });
  });

  it('C: the mainland and a zone without its own rate use the base', () => {
    const rates = base(590, { 'PT-MADEIRA': { mode: 'CUSTOM', brackets: flat(990) } });
    expect(pick(rates, ISL, '1000-001')).toEqual({ ok: true, price: 590, zoneRate: 'BASE' });
    expect(pick(rates, ISL, '9500-001')).toEqual({ ok: true, price: 590, zoneRate: 'BASE' });
  });

  it('D: a zone marked unavailable excludes the method (never the base)', () => {
    const rates = base(590, { 'PT-AZORES': { mode: 'OFF' } });
    expect(pick(rates, ISL, '9500-001')).toEqual({ ok: false, reason: 'ZONE_OFF' });
    expect(pick(rates, ISL, '9000-001')).toEqual({ ok: true, price: 590, zoneRate: 'BASE' });
  });

  it('E: without a base the method serves only its specific zones', () => {
    const rates: ShippingRates = { PT: { base: null, zones: { 'PT-MADEIRA': { mode: 'CUSTOM', brackets: flat(990) } } } };
    expect(pick(rates, ISL, '1000-001')).toEqual({ ok: false, reason: 'NO_RATE' });
    expect(pick(rates, ISL, '9000-001')).toEqual({ ok: true, price: 990, zoneRate: 'PT-MADEIRA' });
  });

  it('F: a zone-dependent method needs a valid postal code; never falls back to the base', () => {
    const rates = base(590, { 'PT-MADEIRA': { mode: 'CUSTOM', brackets: flat(990) } });
    expect(pick(rates, ISL, null)).toEqual({ ok: false, reason: 'POSTAL_CODE_REQUIRED' });
    expect(pick(rates, ISL, '9000')).toEqual({ ok: false, reason: 'POSTAL_CODE_INVALID' });
    // Zones configured, but nothing set for this method: the base applies without a postal code.
    expect(pick(base(590), ISL, null)).toEqual({ ok: true, price: 590, zoneRate: 'BASE' });
    expect(dependsOnZone(base(590).PT, ['PT-MADEIRA'])).toBe(false);
    expect(dependsOnZone(rates.PT, ['PT-MADEIRA'])).toBe(true);
    expect(dependsOnZone({ base: null, zones: {} }, ['PT-MADEIRA'])).toBe(true);
    expect(dependsOnZone(rates.PT, [])).toBe(false);
  });

  it('G: a specific rate without a fitting bracket never falls back to a cheaper base', () => {
    const rates = base(100, { 'PT-MADEIRA': { mode: 'CUSTOM', brackets: [{ upTo: 1, price: 990 }] } });
    expect(pick(rates, ISL, '9000-001', 2000)).toEqual({ ok: false, reason: 'NO_BRACKET' });
    expect(pick({ PT: { base: [{ upTo: 1, price: 590 }], zones: {} } }, PT_ONLY, null, 2000)).toEqual({ ok: false, reason: 'NO_BRACKET' });
  });

  it('a price of 0 is a rate', () => {
    expect(pick(base(0), PT_ONLY, null)).toEqual({ ok: true, price: 0, zoneRate: 'BASE' });
  });

  it('the mainland can be a zone of its own', () => {
    const countries: ShippingCountry[] = [{ country: 'PT', active: true, zones: ['PT-CONTINENTAL'] }];
    const rates = base(590, { 'PT-CONTINENTAL': { mode: 'CUSTOM', brackets: flat(390) } });
    expect(pick(rates, countries, '1000-001')).toEqual({ ok: true, price: 390, zoneRate: 'PT-CONTINENTAL' });
    expect(pick(rates, countries, '9000-001')).toEqual({ ok: true, price: 590, zoneRate: 'BASE' });
  });

  it('a stale zone entry (zone no longer configured) is ignored', () => {
    const rates = base(590, { 'PT-MADEIRA': { mode: 'CUSTOM', brackets: flat(990) } });
    expect(pick(rates, PT_ONLY, '9000-001')).toEqual({ ok: true, price: 590, zoneRate: 'BASE' });
  });

  it('an inactive or unknown country, or no rates for it, is unavailable', () => {
    expect(pick(base(590), [{ country: 'PT', active: false, zones: [] }], null)).toEqual({ ok: false, reason: 'COUNTRY' });
    expect(pick(base(590), PT_ONLY, '28001', 500, 'ES')).toEqual({ ok: false, reason: 'COUNTRY' });
    expect(pick({}, PT_ONLY, null)).toEqual({ ok: false, reason: 'NO_RATE' });
  });

  it('usage helpers', () => {
    const rates = base(590, { 'PT-AZORES': { mode: 'OFF' } });
    expect(ratesUseCountry(rates, 'PT')).toBe(true);
    expect(ratesUseCountry(rates, 'ES')).toBe(false);
    expect(ratesUseZone(rates, 'PT', 'PT-AZORES')).toBe(true);
    expect(ratesUseZone(rates, 'PT', 'PT-MADEIRA')).toBe(false);
    expect(hasAnyRate(rates, 'PT')).toBe(true);
    expect(hasAnyRate({ PT: { base: null, zones: { 'PT-AZORES': { mode: 'OFF' } } } }, 'PT')).toBe(false);
    expect(hasAnyRate({ PT: { base: null, zones: { 'PT-AZORES': { mode: 'CUSTOM', brackets: flat(1) } } } }, 'PT')).toBe(true);
  });
});

describe('orderWeightGrams', () => {
  it('sums in grams', () => {
    expect(orderWeightGrams([{ weight: 0.1, quantity: 3 }])).toBe(300);
    expect(orderWeightGrams([{ weight: 1.25, quantity: 2 }, { weight: 0, quantity: 9 }])).toBe(2500);
  });
  it('missing or negative weight counts as 0', () => {
    expect(orderWeightGrams([{ weight: undefined as unknown as number, quantity: 2 }, { weight: -1, quantity: 2 }])).toBe(0);
  });
});

describe('priceForWeight', () => {
  const B = [{ upTo: 1, price: 300 }, { upTo: 5, price: 1000 }];
  it('picks the covering bracket', () => {
    expect(priceForWeight(B, 0)).toBe(300);
    expect(priceForWeight(B, 1000)).toBe(300);
    expect(priceForWeight(B, 1001)).toBe(1000);
    expect(priceForWeight(B, 5000)).toBe(1000);
    expect(priceForWeight(B, 5001)).toBeNull();
    expect(priceForWeight([...B, { upTo: null, price: 2000 }], 9_999_000)).toBe(2000);
  });
});
