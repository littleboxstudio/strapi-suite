import { describe, it, expect } from 'vitest';
import {
  CTT_EXPRESSO_ID,
  CTT_POINT_SERVICE_IDS,
  CTT_SERVICE_DEFAULTS,
  CTT_SERVICE_IDS,
  cttActivationIssues,
  cttServedCountries,
  hasCttCredentials,
  isCttPointService,
  normalizeCttServices,
  readCttServices,
} from '../../../../server/src/services/modules/ecommerce/domain/cttServices';

const MARKETS = [
  { country: 'PT', active: true, zones: [] as string[] },
  { country: 'ES', active: true, zones: [] as string[] },
];
const RATE = [{ upTo: null, price: 500 }];

describe('CTT service defaults (Ruling 1)', () => {
  it('has the six services, inactive, 23% VAT, no rates and the CTT product codes', () => {
    expect(CTT_EXPRESSO_ID).toBe('ctt-expresso');
    expect([...CTT_SERVICE_IDS]).toEqual([
      'EM_2_DIAS', 'PARA_AMANHA', 'EM_2_DIAS_PONTO', 'PARA_AMANHA_PONTO', 'EMS_ECONOMY', 'EMS_INTERNACIONAL',
    ]);
    expect([...CTT_POINT_SERVICE_IDS]).toEqual(['EM_2_DIAS_PONTO', 'PARA_AMANHA_PONTO']);
    const codes = Object.fromEntries(CTT_SERVICE_IDS.map((id) => [id, CTT_SERVICE_DEFAULTS[id].productCode]));
    expect(codes).toEqual({
      EM_2_DIAS: 'EMSF057.01',
      PARA_AMANHA: 'EMSF056.01',
      EM_2_DIAS_PONTO: 'EMSF057.01',
      PARA_AMANHA_PONTO: 'EMSF056.01',
      EMS_ECONOMY: 'ENCF008.02',
      EMS_INTERNACIONAL: 'EMSF001.02',
    });
    for (const id of CTT_SERVICE_IDS) {
      expect(CTT_SERVICE_DEFAULTS[id]).toMatchObject({ active: false, tax: 23, rates: {} });
    }
    expect(CTT_SERVICE_DEFAULTS.EM_2_DIAS.name).toEqual({ en: 'In 2 Days', pt: 'Em 2 Dias' });
    expect(CTT_SERVICE_DEFAULTS.PARA_AMANHA_PONTO.name).toEqual({ en: 'Next Day – CTT Point', pt: 'Para Amanhã – Ponto CTT' });
    expect(CTT_SERVICE_DEFAULTS.EMS_INTERNACIONAL.name).toEqual({ en: 'EMS International', pt: 'EMS Internacional' });
  });

  it('isCttPointService', () => {
    expect(isCttPointService('EM_2_DIAS_PONTO')).toBe(true);
    expect(isCttPointService('EM_2_DIAS')).toBe(false);
  });
});

describe('normalizeCttServices', () => {
  it('keeps defaults for missing services and normalizes the sent one', () => {
    const errors: any[] = [];
    const out = normalizeCttServices({ EM_2_DIAS: { active: true, name: { en: ' Fast ', pt: '' }, tax: 6, rates: { PT: RATE } } }, MARKETS, errors);
    expect(errors).toEqual([]);
    expect(out.EM_2_DIAS).toEqual({
      active: true, name: { en: 'Fast' }, tax: 6, productCode: 'EMSF057.01', rates: { PT: { base: RATE, zones: {} } },
    });
    expect(out.EMS_ECONOMY).toEqual(CTT_SERVICE_DEFAULTS.EMS_ECONOMY);
  });

  it('a point service accepts only PT rates: ES gives the manual invalid_country code', () => {
    const errors: any[] = [];
    normalizeCttServices({ EM_2_DIAS_PONTO: { rates: { ES: RATE } } }, MARKETS, errors);
    expect(errors).toEqual([{ path: 'services.EM_2_DIAS_PONTO.rates.ES', code: 'invalid_country' }]);
    const ok: any[] = [];
    normalizeCttServices({ EM_2_DIAS: { rates: { ES: RATE } } }, MARKETS, ok);
    expect(ok).toEqual([]);
  });

  it('accepts a custom product code, trimmed; blank is required, over 20 is too_long', () => {
    const errors: any[] = [];
    const out = normalizeCttServices({ EM_2_DIAS: { productCode: ' EMSF999.01 ' } }, MARKETS, errors);
    expect(errors).toEqual([]);
    expect(out.EM_2_DIAS.productCode).toBe('EMSF999.01');
    expect(readCttServices({ EM_2_DIAS: { productCode: 'EMSF999.01' } }).EM_2_DIAS.productCode).toBe('EMSF999.01');
    expect(readCttServices({ EM_2_DIAS: { productCode: ' ' } }).EM_2_DIAS.productCode).toBe('EMSF057.01');
    const bad: any[] = [];
    normalizeCttServices({ EM_2_DIAS: { productCode: '  ' }, PARA_AMANHA: { productCode: 'x'.repeat(21) } }, MARKETS, bad);
    expect(bad).toEqual([
      { path: 'services.EM_2_DIAS.productCode', code: 'required' },
      { path: 'services.PARA_AMANHA.productCode', code: 'too_long' },
    ]);
  });

  it('rejects a bad tax', () => {
    const errors: any[] = [];
    normalizeCttServices({ EMS_ECONOMY: { tax: 150 } }, MARKETS, errors);
    expect(errors).toEqual([{ path: 'services.EMS_ECONOMY.tax', code: 'out_of_range' }]);
  });
});

describe('readCttServices', () => {
  it('falls back to the defaults and drops non-PT rates of a point service', () => {
    expect(readCttServices(undefined)).toEqual(CTT_SERVICE_DEFAULTS);
    const out = readCttServices({
      EM_2_DIAS_PONTO: { active: true, rates: { PT: { base: RATE, zones: {} }, ES: { base: RATE, zones: {} } } },
    });
    expect(Object.keys(out.EM_2_DIAS_PONTO.rates)).toEqual(['PT']);
    expect(out.EM_2_DIAS_PONTO.active).toBe(true);
  });
});

describe('activation and served countries', () => {
  it('needs an active service', () => {
    expect(cttActivationIssues(readCttServices({}))).toEqual([{ path: 'services', code: 'NO_ACTIVE_SERVICE' }]);
    expect(cttActivationIssues(readCttServices({ EM_2_DIAS: { active: true } }))).toEqual([]);
  });

  it('serves the active countries an active service has a rate for', () => {
    const services = readCttServices({
      EM_2_DIAS: { active: true, rates: { PT: { base: RATE, zones: {} } } },
      EMS_ECONOMY: { active: false, rates: { ES: { base: RATE, zones: {} } } },
    });
    expect(cttServedCountries(services, MARKETS)).toEqual(['PT']);
  });

  it('hasCttCredentials needs the url, ids and both secrets', () => {
    const rt = { config: { baseUrl: 'https://x', clientId: 'c', contractId: 'k' }, secrets: { authenticationId: 'a', userId: 'u' } };
    expect(hasCttCredentials(rt)).toBe(true);
    expect(hasCttCredentials({ ...rt, secrets: { authenticationId: 'a' } })).toBe(false);
    expect(hasCttCredentials({ ...rt, config: { ...rt.config, clientId: ' ' } })).toBe(false);
  });
});
