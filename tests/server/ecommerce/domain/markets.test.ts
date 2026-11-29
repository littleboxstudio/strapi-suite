import { describe, it, expect } from 'vitest';
import {
  storefrontMarkets,
  ISLANDS_MARKET,
  isMarketCode,
  marketCountry,
  marketOf,
} from '../../../../server/src/services/modules/ecommerce/domain/markets';

describe('marketOf', () => {
  it('a PT island postcode is PT-ISL when the store sells there', () => {
    expect(ISLANDS_MARKET).toBe('PT-ISL');
    expect(marketOf('PT', '9500-123', ['PT', 'PT-ISL'])).toBe('PT-ISL');
    expect(marketOf('PT', ' 9000001 ', ['PT-ISL'])).toBe('PT-ISL');
  });

  it('without PT-ISL in the store markets the islands stay PT', () => {
    expect(marketOf('PT', '9500-123', ['PT'])).toBe('PT');
    expect(marketOf('PT', '9500-123', [])).toBe('PT');
  });

  it('a mainland postcode, a missing one or another country keep the country', () => {
    expect(marketOf('PT', '1000-001', ['PT', 'PT-ISL'])).toBe('PT');
    expect(marketOf('PT', null, ['PT', 'PT-ISL'])).toBe('PT');
    expect(marketOf('PT', undefined, ['PT', 'PT-ISL'])).toBe('PT');
    expect(marketOf('PT', '', ['PT', 'PT-ISL'])).toBe('PT');
    expect(marketOf('ES', '9000', ['ES', 'PT-ISL'])).toBe('ES');
  });
});

describe('marketCountry', () => {
  it('PT-ISL is in PT; a country market is itself', () => {
    expect(marketCountry('PT-ISL')).toBe('PT');
    expect(marketCountry('PT')).toBe('PT');
    expect(marketCountry('ES')).toBe('ES');
  });
});

describe('isMarketCode', () => {
  it('accepts ISO countries and PT-ISL only', () => {
    expect(isMarketCode('PT')).toBe(true);
    expect(isMarketCode('ES')).toBe(true);
    expect(isMarketCode('PT-ISL')).toBe(true);
    for (const bad of ['pt', 'XX-ISL', 'ES-ISL', 'PRT', 'ZZ', 'EU', '']) expect(isMarketCode(bad)).toBe(false);
  });
});

describe('storefrontMarkets', () => {
  it('lists the markets with their address country and whether a method ships there', () => {
    const r = storefrontMarkets(['PT', 'PT-ISL', 'ES'], new Set(['PT', 'ES']), 'en');
    expect(r.markets).toEqual([
      { code: 'PT', country: 'PT', shipping: true },
      { code: 'PT-ISL', country: 'PT', shipping: false },
      { code: 'ES', country: 'ES', shipping: true },
    ]);
  });

  it('lists each address country once, named in the locale and sorted by name', () => {
    const r = storefrontMarkets(['PT', 'PT-ISL', 'ES', 'DE'], new Set(['PT-ISL', 'DE']), 'pt');
    expect(r.countries).toEqual([
      { code: 'DE', name: 'Alemanha', shipping: true },
      { code: 'ES', name: 'Espanha', shipping: false },
      { code: 'PT', name: 'Portugal', shipping: true },
    ]);
  });

  it('names countries in English for a locale Intl does not know', () => {
    const r = storefrontMarkets(['DE'], new Set(), 'xx-invalid-locale-tag-123');
    expect(r.countries).toEqual([{ code: 'DE', name: 'Germany', shipping: false }]);
  });

  it('a store without markets has none', () => {
    expect(storefrontMarkets([], new Set(), 'en')).toEqual({ countries: [], markets: [] });
  });
});
