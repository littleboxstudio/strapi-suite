import { describe, expect, it } from 'vitest';
import {
  GEO_CATALOG_VERSION,
  catalogCountry,
  catalogRegion,
  normalizePostalCode,
  regionsOf,
  CATALOG_COUNTRIES,
} from '../../../../server/src/services/modules/ecommerce/domain/geo/catalog';
import { resolveAddress, matchingRegions } from '../../../../server/src/services/modules/ecommerce/domain/geo/resolve';

const region = (countryCode: string, postalCode: string | null) => resolveAddress({ countryCode, postalCode });

describe('geo catalog', () => {
  it('is versioned and lists the first countries', () => {
    expect(GEO_CATALOG_VERSION).toBe('2026-11-29');
    expect([...CATALOG_COUNTRIES].sort()).toEqual(['ES', 'FR', 'GB', 'IT', 'PT', 'US']);
    expect(catalogCountry('DE')).toBeNull();
    expect(regionsOf('DE')).toEqual([]);
  });

  it('has unique ids, the right country and en/pt names on every region', () => {
    const ids = new Set<string>();
    for (const code of CATALOG_COUNTRIES) {
      for (const r of regionsOf(code)) {
        expect(ids.has(r.id), r.id).toBe(false);
        ids.add(r.id);
        expect(r.country).toBe(code);
        expect(r.names.en.trim()).not.toBe('');
        expect(r.names.pt.trim()).not.toBe('');
        expect(catalogRegion(r.id)).toEqual(r);
      }
    }
    expect(catalogRegion('PT-ISL')).toBeNull();
  });

  it('lists the PT, ES, IT, FR and GB zones', () => {
    const ids = (c: string) => regionsOf(c).map((r) => r.id);
    expect(ids('PT')).toEqual(['PT-CONTINENTAL', 'PT-MADEIRA', 'PT-AZORES']);
    expect(ids('ES')).toEqual(['ES-PENINSULA', 'ES-BALEARES', 'ES-CANARIAS', 'ES-CEUTA', 'ES-MELILLA']);
    expect(ids('IT')).toEqual(['IT-CONTINENTAL', 'IT-SICILIA', 'IT-SARDEGNA']);
    expect(ids('FR')).toEqual(['FR-METROPOLITAN', 'FR-CORSE']);
    expect(ids('GB')).toEqual(['GB-GREAT-BRITAIN', 'GB-NORTHERN-IRELAND']);
    expect(ids('US')).toHaveLength(56);
    expect(ids('US')).toEqual(expect.arrayContaining(['US-CA', 'US-NY', 'US-DC', 'US-PR', 'US-VI', 'US-GU', 'US-AS', 'US-MP']));
  });
});

describe('normalizePostalCode', () => {
  it('normalizes loose input per country', () => {
    expect(normalizePostalCode('PT', '9000 001')).toBe('9000-001');
    expect(normalizePostalCode('PT', '9000001')).toBe('9000-001');
    expect(normalizePostalCode('GB', 'bt1 1aa')).toBe('BT1 1AA');
    expect(normalizePostalCode('GB', 'sw1a1aa')).toBe('SW1A 1AA');
    expect(normalizePostalCode('US', ' 94103-1234 ')).toBe('94103-1234');
    expect(normalizePostalCode('PT', '  ')).toBeNull();
    expect(normalizePostalCode('PT', null)).toBeNull();
    expect(normalizePostalCode('DE', ' 10115 ')).toBe('10115');
  });
});

describe('resolveAddress', () => {
  it('PT: Madeira, Azores and the mainland, with the ISO subdivision', () => {
    expect(region('PT', '9000-001')).toEqual({
      countryCode: 'PT',
      postalCode: '9000-001',
      regionId: 'PT-MADEIRA',
      subdivisionCode: 'PT-30',
      status: 'RESOLVED',
    });
    expect(region('PT', '9500-123')).toMatchObject({ regionId: 'PT-AZORES', subdivisionCode: 'PT-20' });
    expect(region('PT', '1000-001')).toMatchObject({ regionId: 'PT-CONTINENTAL', status: 'RESOLVED' });
    // Porto Santo is Madeira (9400-xxx); every old island (9…) code is an island zone.
    expect(region('PT', '9400-011').regionId).toBe('PT-MADEIRA');
    for (let p = 90; p <= 99; p++) {
      expect(['PT-MADEIRA', 'PT-AZORES']).toContain(region('PT', `${p}00-001`).regionId);
    }
    expect(region('pt', '9000001')).toMatchObject({ countryCode: 'PT', regionId: 'PT-MADEIRA' });
  });

  it('missing and invalid postal codes', () => {
    expect(region('PT', '')).toMatchObject({ status: 'MISSING_POSTAL_CODE', regionId: null, postalCode: null });
    expect(region('PT', null)).toMatchObject({ status: 'MISSING_POSTAL_CODE' });
    expect(region('PT', '90001')).toMatchObject({ status: 'INVALID_POSTAL_CODE', regionId: null });
    expect(region('GB', '12345')).toMatchObject({ status: 'INVALID_POSTAL_CODE' });
  });

  it('ES, IT, FR, GB', () => {
    expect(region('ES', '07001').regionId).toBe('ES-BALEARES');
    expect(region('ES', '35001').regionId).toBe('ES-CANARIAS');
    expect(region('ES', '38001').regionId).toBe('ES-CANARIAS');
    expect(region('ES', '51001').regionId).toBe('ES-CEUTA');
    expect(region('ES', '52001').regionId).toBe('ES-MELILLA');
    expect(region('ES', '28001').regionId).toBe('ES-PENINSULA');
    expect(region('IT', '90100').regionId).toBe('IT-SICILIA');
    expect(region('IT', '09100').regionId).toBe('IT-SARDEGNA');
    expect(region('IT', '00100').regionId).toBe('IT-CONTINENTAL');
    expect(region('FR', '20000').regionId).toBe('FR-CORSE');
    expect(region('FR', '75001').regionId).toBe('FR-METROPOLITAN');
    expect(region('GB', 'bt1 1aa')).toMatchObject({ postalCode: 'BT1 1AA', regionId: 'GB-NORTHERN-IRELAND' });
    expect(region('GB', 'SW1A 1AA').regionId).toBe('GB-GREAT-BRITAIN');
    expect(region('GB', 'B1 1AA').regionId).toBe('GB-GREAT-BRITAIN');
  });

  it('US: states and territories by ZIP; an unassigned prefix is UNRESOLVED', () => {
    expect(region('US', '94103-1234')).toMatchObject({ regionId: 'US-CA', subdivisionCode: 'US-CA' });
    expect(region('US', '10001').regionId).toBe('US-NY');
    expect(region('US', '00901').regionId).toBe('US-PR');
    expect(region('US', '00802').regionId).toBe('US-VI');
    expect(region('US', '99501').regionId).toBe('US-AK');
    expect(region('US', '96799').regionId).toBe('US-AS');
    expect(region('US', '96813').regionId).toBe('US-HI');
    expect(region('US', '96910').regionId).toBe('US-GU');
    expect(region('US', '96950').regionId).toBe('US-MP');
    expect(region('US', '20500').regionId).toBe('US-DC');
    expect(region('US', '00001')).toMatchObject({ status: 'UNRESOLVED', regionId: null });
  });

  it('a country without catalog zones never needs the postal code', () => {
    expect(region('DE', '10115')).toMatchObject({ status: 'NO_ZONES', regionId: null, postalCode: '10115' });
    expect(region('AO', null)).toMatchObject({ status: 'NO_ZONES', regionId: null });
  });

  it('partition: every valid code of a catalog country matches at most one region (exactly one with a rest region)', () => {
    const samples: Record<string, string[]> = {
      PT: Array.from({ length: 100 }, (_, i) => `${String(i).padStart(2, '0')}00-001`),
      ES: Array.from({ length: 100 }, (_, i) => `${String(i).padStart(2, '0')}001`),
      IT: Array.from({ length: 100 }, (_, i) => `${String(i).padStart(2, '0')}001`),
      FR: Array.from({ length: 100 }, (_, i) => `${String(i).padStart(2, '0')}001`),
      US: Array.from({ length: 1000 }, (_, i) => `${String(i).padStart(3, '0')}01`),
      GB: ['AB1 1AA', 'B1 1AA', 'BT1 1AA', 'BT92 1AA', 'BS1 1AA', 'E1 6AN', 'EC1A 1BB', 'W1A 0AX', 'ZE1 0AA', 'CF10 1AA'],
    };
    for (const [country, codes] of Object.entries(samples)) {
      const hasRest = regionsOf(country).length > 0 && country !== 'US';
      for (const code of codes) {
        const n = matchingRegions(country, code).length;
        if (hasRest) expect([country, code, n]).toEqual([country, code, 1]);
        else expect(n, `${country} ${code}`).toBeLessThanOrEqual(1);
      }
    }
  });
});
