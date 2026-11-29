import { describe, it, expect } from 'vitest';
import {
  DPD_SERVICE_DEFAULTS,
  DpdServices,
  dpdActivationIssues,
  dpdServedCountries,
  normalizeDpdServices,
  readDpdServices,
} from '../../../../server/src/services/modules/ecommerce/domain/dpdServices';

const MARKETS = [
  { country: 'PT', active: true, zones: [] as string[] },
  { country: 'ES', active: true, zones: [] as string[] },
];
/** Portugal with the island zones: priced per zone, without a base rate. */
const ZONED = [{ country: 'PT', active: true, zones: ['PT-MADEIRA', 'PT-AZORES'] }, MARKETS[1]];
const RATE = [{ upTo: null, price: 500 }];
/** A country's base-only rates, as normalized/stored. */
const B = (brackets: unknown) => ({ base: brackets, zones: {} });

const services = (over: Partial<Record<'EXPRESS' | 'PICKUP', Partial<DpdServices['EXPRESS']>>> = {}): DpdServices => ({
  EXPRESS: { ...DPD_SERVICE_DEFAULTS.EXPRESS, ...over.EXPRESS },
  PICKUP: { ...DPD_SERVICE_DEFAULTS.PICKUP, ...over.PICKUP },
});

describe('DPD_SERVICE_DEFAULTS', () => {
  it('has both services inactive, default names, 23% VAT and no rates', () => {
    expect(DPD_SERVICE_DEFAULTS).toEqual({
      EXPRESS: { active: false, name: { en: 'DPD Express', pt: 'DPD Express' }, tax: 23, rates: {} },
      PICKUP: { active: false, name: { en: 'DPD Pickup', pt: 'DPD Pickup' }, tax: 23, rates: {} },
    });
  });
});

describe('normalizeDpdServices', () => {
  it('normalizes both services, falling back to the defaults', () => {
    const errors: any[] = [];
    const out = normalizeDpdServices(
      { EXPRESS: { active: true, name: { en: ' Fast ', pt: '' }, tax: 6, rates: { pt: RATE } } },
      MARKETS,
      errors
    );
    expect(errors).toEqual([]);
    expect(out.EXPRESS).toEqual({ active: true, name: { en: 'Fast' }, tax: 6, rates: { PT: B(RATE) } });
    expect(out.PICKUP).toEqual(DPD_SERVICE_DEFAULTS.PICKUP);
  });

  it('a service without any name gets the default names', () => {
    const errors: any[] = [];
    const out = normalizeDpdServices({ PICKUP: { active: true, name: { en: '  ' } } }, MARKETS, errors);
    expect(errors).toEqual([]);
    expect(out.PICKUP.name).toEqual({ en: 'DPD Pickup', pt: 'DPD Pickup' });
  });

  it('rates for a non-shipping country fail with the manual-method code, under the service path', () => {
    const errors: any[] = [];
    normalizeDpdServices({ PICKUP: { rates: { FR: RATE } } }, MARKETS, errors);
    expect(errors).toEqual([{ path: 'services.PICKUP.rates.FR', code: 'invalid_country' }]);
  });

  it('accepts zone rates for configured zones', () => {
    const errors: any[] = [];
    const rates = { PT: { base: null, zones: { 'PT-MADEIRA': { mode: 'CUSTOM', brackets: RATE }, 'PT-AZORES': { mode: 'OFF' } } } };
    const out = normalizeDpdServices({ EXPRESS: { rates } }, ZONED, errors);
    expect(errors).toEqual([]);
    expect(out.EXPRESS.rates).toEqual(rates);
  });

  it('PICKUP rates only for Portugal: another shipping country fails with the invalid-country code', () => {
    const errors: any[] = [];
    const out = normalizeDpdServices(
      { PICKUP: { rates: { PT: RATE, es: RATE } }, EXPRESS: { rates: { ES: RATE } } },
      MARKETS,
      errors
    );
    expect(errors).toEqual([{ path: 'services.PICKUP.rates.ES', code: 'invalid_country' }]);
    expect(out.PICKUP.rates).toEqual({ PT: B(RATE) });
    expect(out.EXPRESS.rates).toEqual({ ES: B(RATE) });
  });

  it('only active === true activates a service', () => {
    for (const active of ['false', 'yes', 1, {}]) {
      const errors: any[] = [];
      const out = normalizeDpdServices({ EXPRESS: { active }, PICKUP: { active: true } }, MARKETS, errors);
      expect(errors).toEqual([]);
      expect(out.EXPRESS.active).toBe(false);
      expect(out.PICKUP.active).toBe(true);
    }
  });

  it('validates brackets and tax', () => {
    const errors: any[] = [];
    normalizeDpdServices(
      { EXPRESS: { tax: 120, rates: { PT: [{ upTo: 1, price: -1 }] } }, PICKUP: { tax: 'x' } },
      MARKETS,
      errors
    );
    expect(errors).toEqual(
      expect.arrayContaining([
        { path: 'services.EXPRESS.tax', code: 'out_of_range' },
        { path: 'services.EXPRESS.rates.PT.base.0.price', code: 'out_of_range' },
        { path: 'services.PICKUP.tax', code: 'invalid_number' },
      ])
    );
  });

  it('rejects a non-object input', () => {
    const errors: any[] = [];
    normalizeDpdServices('nope', MARKETS, errors);
    expect(errors).toEqual([{ path: 'services', code: 'invalid_number' }]);
  });
});

describe('readDpdServices', () => {
  it('reads stored services leniently', () => {
    expect(readDpdServices(undefined)).toEqual(DPD_SERVICE_DEFAULTS);
    const read = readDpdServices({ EXPRESS: { active: true, name: { en: 'X' }, tax: 6, rates: { PT: RATE, bad: 1 } } });
    expect(read.EXPRESS).toEqual({ active: true, name: { en: 'X' }, tax: 6, rates: { PT: B(RATE) } });
    expect(read.PICKUP).toEqual(DPD_SERVICE_DEFAULTS.PICKUP);
  });

  it('PICKUP keeps only its Portugal rates; old PT-ISL rates become the island zones', () => {
    const read = readDpdServices({ PICKUP: { rates: { PT: RATE, ES: RATE, 'PT-ISL': RATE } }, EXPRESS: { rates: { ES: RATE } } });
    expect(read.PICKUP.rates).toEqual({
      PT: {
        base: RATE,
        zones: { 'PT-MADEIRA': { mode: 'CUSTOM', brackets: RATE }, 'PT-AZORES': { mode: 'CUSTOM', brackets: RATE } },
      },
    });
    expect(read.EXPRESS.rates).toEqual({ ES: B(RATE) });
  });
});

describe('dpdActivationIssues', () => {
  const config = { accountHome: 'H1', accountShop: 'S1' };
  const has = () => true;

  it('needs an active service', () => {
    expect(dpdActivationIssues(services(), config, has)).toEqual([{ path: 'services', code: 'NO_ACTIVE_SERVICE' }]);
  });

  it('EXPRESS needs accountHome', () => {
    expect(dpdActivationIssues(services({ EXPRESS: { active: true } }), {}, has)).toEqual([
      { path: 'config.accountHome', code: 'required' },
    ]);
    expect(dpdActivationIssues(services({ EXPRESS: { active: true } }), config, () => false)).toEqual([]);
  });

  it('PICKUP needs accountShop and pickupKey', () => {
    expect(dpdActivationIssues(services({ PICKUP: { active: true } }), { accountShop: ' ' }, () => false)).toEqual([
      { path: 'config.accountShop', code: 'required' },
      { path: 'secrets.pickupKey', code: 'required' },
    ]);
    expect(dpdActivationIssues(services({ PICKUP: { active: true } }), config, (k) => k === 'pickupKey')).toEqual([]);
  });
});

describe('dpdServedCountries', () => {
  it('active countries with a rate in an active service, in their order', () => {
    const s = services({
      EXPRESS: { active: true, rates: { ES: B(RATE) } as any },
      PICKUP: { active: true, rates: { PT: { base: null, zones: { 'PT-MADEIRA': { mode: 'CUSTOM', brackets: RATE } } } } as any },
    });
    expect(dpdServedCountries(s, MARKETS)).toEqual(['PT', 'ES']);
    expect(dpdServedCountries(s, [{ ...MARKETS[0], active: false }, MARKETS[1]])).toEqual(['ES']);
  });

  it('ignores inactive services and countries with only unavailable zones', () => {
    const s = services({
      EXPRESS: { active: false, rates: { PT: B(RATE) } as any },
      PICKUP: { active: true, rates: { PT: { base: null, zones: { 'PT-AZORES': { mode: 'OFF' } } } } as any },
    });
    expect(dpdServedCountries(s, MARKETS)).toEqual([]);
  });
});
