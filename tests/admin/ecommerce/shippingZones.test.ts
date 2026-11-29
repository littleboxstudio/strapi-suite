import { describe, expect, it } from 'vitest';
import {
  ZONE_CATALOG,
  addCountry,
  blockedRemovals,
  catalogZones,
  filterCountries,
  inUseNames,
  removeCountry,
  setCountryActive,
  setZones,
  zoneName,
  zonesOf,
} from '../../../admin/src/ecommerce/utils/shippingZones';
import { regionsOf, CATALOG_COUNTRIES } from '../../../server/src/services/modules/ecommerce/domain/geo/catalog';

const PT = { country: 'PT', active: true, zones: [] as string[] };

describe('zone catalog (admin mirror)', () => {
  it('has exactly the server catalog ids and names, in order', () => {
    expect(Object.keys(ZONE_CATALOG).sort()).toEqual([...CATALOG_COUNTRIES].sort());
    for (const country of CATALOG_COUNTRIES) {
      expect(ZONE_CATALOG[country]).toEqual(regionsOf(country).map((r) => ({ id: r.id, names: r.names })));
    }
  });

  it('names a zone in pt or en (en for any other locale); unknown ids stay as they are', () => {
    expect(zoneName('PT-AZORES', 'pt-PT')).toBe('Açores');
    expect(zoneName('PT-AZORES', 'en')).toBe('Azores');
    expect(zoneName('PT-AZORES', 'fr')).toBe('Azores');
    expect(zoneName('XX-NOPE', 'pt')).toBe('XX-NOPE');
  });
});

describe('shipping countries list', () => {
  it('adds a country once, active, whole territory; removes it', () => {
    const one = addCountry([], 'PT');
    expect(one).toEqual([PT]);
    expect(addCountry(one, 'PT')).toBe(one);
    expect(addCountry(one, '')).toBe(one);
    expect(addCountry(one, 'ES')).toEqual([PT, { country: 'ES', active: true, zones: [] }]);
    expect(removeCountry(addCountry(one, 'ES'), 'PT')).toEqual([{ country: 'ES', active: true, zones: [] }]);
  });

  it('switches a country on and off without touching the others', () => {
    const list = addCountry([PT], 'ES');
    const next = setCountryActive(list, 'ES', false);
    expect(next[1].active).toBe(false);
    expect(next[0]).toBe(list[0]);
  });

  it('setZones keeps only catalog zones of the country, once, in catalog order', () => {
    const list = setZones([PT, { country: 'ES', active: true, zones: ['ES-CANARIAS'] }], 'PT', [
      'PT-AZORES',
      'ES-CANARIAS',
      'PT-MADEIRA',
      'PT-AZORES',
    ]);
    expect(list).toEqual([
      { ...PT, zones: ['PT-MADEIRA', 'PT-AZORES'] },
      { country: 'ES', active: true, zones: ['ES-CANARIAS'] },
    ]);
    expect(setZones(list, 'PT', [])[0].zones).toEqual([]);
    expect(setZones(list, 'FR', ['FR-CORSE'])).toBe(list);
  });

  it('catalogZones lists every catalog zone of a country, named; none for a country without zones', () => {
    expect(catalogZones('PT', 'pt')).toEqual([
      { id: 'PT-CONTINENTAL', name: 'Portugal Continental' },
      { id: 'PT-MADEIRA', name: 'Madeira' },
      { id: 'PT-AZORES', name: 'Açores' },
    ]);
    expect(catalogZones('DE', 'pt')).toEqual([]);
  });

  it('filterCountries finds the added countries by name, accents and case ignored', () => {
    const list = [PT, { country: 'ES', active: true, zones: [] }, { country: 'FR', active: false, zones: [] }];
    const names: Record<string, string> = { PT: 'Portugal', ES: 'Espanha', FR: 'França' };
    const nameOf = (c: string) => names[c];
    expect(filterCountries(list, nameOf, 'franca').map((c) => c.country)).toEqual(['FR']);
    expect(filterCountries(list, nameOf, ' ')).toBe(list);
  });

  it('zonesOf maps each country to its zones', () => {
    expect(zonesOf([{ ...PT, zones: ['PT-MADEIRA'] }, { country: 'ES', active: false, zones: [] }])).toEqual({
      PT: ['PT-MADEIRA'],
      ES: [],
    });
  });

  it('inUseNames groups the methods named by COUNTRY_IN_USE / ZONE_IN_USE per country or zone', () => {
    expect(
      inUseNames([
        { path: 'shippingCountries.PT', code: 'COUNTRY_IN_USE', detail: 'Correio' },
        { path: 'shippingCountries.PT', code: 'COUNTRY_IN_USE', detail: 'CTT Expresso' },
        { path: 'shippingCountries.PT.PT-AZORES', code: 'ZONE_IN_USE', detail: 'Correio' },
        { path: 'shippingCountries.0.zones.0', code: 'invalid_zone' },
      ])
    ).toEqual({ PT: ['Correio', 'CTT Expresso'], 'PT.PT-AZORES': ['Correio'] });
  });
});

describe('blockedRemovals', () => {
  it('lists each removed country or zone a method still uses, named, with the methods', () => {
    const names = (code: string) => ({ PT: 'Portugal', ES: 'Espanha' })[code] ?? code;
    expect(
      blockedRemovals({ ES: ['Correio'], 'PT.PT-AZORES': ['Correio', 'DPD Portugal'] }, names, 'pt')
    ).toEqual([
      { label: 'Espanha', names: ['Correio'] },
      { label: 'Portugal · Açores', names: ['Correio', 'DPD Portugal'] },
    ]);
    expect(blockedRemovals({}, names, 'pt')).toEqual([]);
  });
});
