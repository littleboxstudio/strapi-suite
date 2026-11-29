import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SHIPPING_COUNTRIES,
  normalizeShippingCountries,
  readShippingCountries,
  shippingDestination,
} from '../../../../server/src/services/modules/ecommerce/domain/shippingCountries';

const run = (input: unknown) => {
  const errors: { path: string; code: string }[] = [];
  const out = normalizeShippingCountries(input, errors);
  return { out, errors };
};

describe('shipping countries', () => {
  it('defaults to Portugal, whole territory', () => {
    expect(DEFAULT_SHIPPING_COUNTRIES).toEqual([{ country: 'PT', active: true, zones: [] }]);
  });

  it('normalizes: upper-cases, keeps order, active defaults to true', () => {
    expect(run([{ country: 'pt', zones: ['PT-MADEIRA'] }, { country: 'ES', active: false }])).toEqual({
      out: [
        { country: 'PT', active: true, zones: ['PT-MADEIRA'] },
        { country: 'ES', active: false, zones: [] },
      ],
      errors: [],
    });
  });

  it('refuses unknown countries, PT-ISL, foreign or unknown zones, duplicates and an empty list', () => {
    expect(run([{ country: 'XX' }]).errors).toContainEqual({ path: 'shippingCountries.0.country', code: 'invalid_country' });
    expect(run([{ country: 'PT-ISL' }]).errors).toContainEqual({ path: 'shippingCountries.0.country', code: 'invalid_country' });
    expect(run([{ country: 'PT', zones: ['ES-CANARIAS'] }]).errors).toContainEqual({
      path: 'shippingCountries.0.zones.0',
      code: 'invalid_zone',
    });
    expect(run([{ country: 'DE', zones: ['DE-BY'] }]).errors).toContainEqual({
      path: 'shippingCountries.0.zones.0',
      code: 'invalid_zone',
    });
    expect(run([{ country: 'PT', zones: ['PT-MADEIRA', 'PT-MADEIRA'] }]).errors).toContainEqual({
      path: 'shippingCountries.0.zones.1',
      code: 'duplicate',
    });
    expect(run([{ country: 'PT' }, { country: 'PT' }]).errors).toContainEqual({ path: 'shippingCountries.1.country', code: 'duplicate' });
    expect(run([]).errors).toContainEqual({ path: 'shippingCountries', code: 'required' });
    expect(run('x').errors).toContainEqual({ path: 'shippingCountries', code: 'invalid' });
    expect(run([{ country: 'PT', active: 'yes' }]).errors).toContainEqual({ path: 'shippingCountries.0.active', code: 'invalid' });
  });

  it('reads leniently: drops what is invalid', () => {
    expect(readShippingCountries([{ country: 'PT', active: true, zones: ['PT-MADEIRA', 'X'] }, { country: 'ZZ' }, 3])).toEqual([
      { country: 'PT', active: true, zones: ['PT-MADEIRA'] },
    ]);
    expect(readShippingCountries(null)).toEqual([]);
  });

  it('destination: the effective zone is the resolved region only when it is configured', () => {
    const countries = [{ country: 'PT', active: true, zones: ['PT-MADEIRA'] }];
    expect(shippingDestination(countries, 'PT', '9000-001')).toMatchObject({
      country: 'PT',
      known: true,
      active: true,
      zones: ['PT-MADEIRA'],
      effectiveZone: 'PT-MADEIRA',
    });
    expect(shippingDestination(countries, 'PT', '9500-001').effectiveZone).toBeNull();
    expect(shippingDestination(countries, 'pt', '1000-001')).toMatchObject({ country: 'PT', effectiveZone: null });
    expect(shippingDestination(countries, 'ES', '28001')).toMatchObject({ known: false, active: false, zones: [] });
  });
});

describe('isCountry', () => {
  it('accepts ISO countries only', async () => {
    const { isCountry } = await import('../../../../server/src/services/modules/ecommerce/domain/shippingCountries');
    expect(isCountry('PT')).toBe(true);
    expect(isCountry('US')).toBe(true);
    for (const v of ['PT-ISL', 'pt', 'EU', 'ZZ', 'XX', '', null, 1]) expect(isCountry(v)).toBe(false);
  });
});

describe('storefrontCountries', () => {
  it('lists the active countries, named in the locale and sorted by name, with whether a method ships there', async () => {
    const { storefrontCountries } = await import('../../../../server/src/services/modules/ecommerce/domain/shippingCountries');
    const countries = [
      { country: 'PT', active: true, zones: ['PT-MADEIRA'] },
      { country: 'ES', active: true, zones: [] },
      { country: 'FR', active: false, zones: [] },
    ];
    expect(storefrontCountries(countries, new Set(['PT']), 'en')).toEqual([
      { code: 'PT', name: 'Portugal', shipping: true },
      { code: 'ES', name: 'Spain', shipping: false },
    ].sort((a, b) => a.name.localeCompare(b.name)));
    expect(storefrontCountries(countries, new Set(), 'pt').map((c) => c.name)).toEqual(['Espanha', 'Portugal']);
    expect(storefrontCountries(countries, new Set(), 'xx-invalid-!!')[0].name).toBe('Portugal');
    expect(storefrontCountries([], new Set(), 'en')).toEqual([]);
  });
});
