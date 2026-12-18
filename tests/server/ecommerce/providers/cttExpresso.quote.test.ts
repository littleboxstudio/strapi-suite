import { beforeEach, describe, expect, it } from 'vitest';
import EcommerceShippingService, {
  __resetCarrierQuotersForTests,
  getCarrierAdapter,
} from '../../../../server/src/services/modules/ecommerce/shipping';
import type { CttServices } from '../../../../server/src/services/modules/ecommerce/domain/cttServices';
import { readCttServices } from '../../../../server/src/services/modules/ecommerce/domain/cttServices';
import { toShippingCountries } from '../helpers/shippingCountries';

const ID = 'ctt-expresso';
const BRACKETS = (price: number) => [
  { upTo: 1, price },
  { upTo: 5, price: price + 200 },
];

const services = (over: Record<string, any> = {}): CttServices =>
  readCttServices({
    EM_2_DIAS: { active: true, name: { en: 'In 2 Days', pt: 'Em 2 Dias' }, rates: { PT: { base: BRACKETS(500), zones: {} } } },
    PARA_AMANHA_PONTO: { active: true, rates: { PT: { base: BRACKETS(300), zones: {} } } },
    ...over,
  });

const CREDS = {
  config: { baseUrl: 'https://ctt.example.test/', clientId: 'c', contractId: 'k' },
  secrets: { authenticationId: 'a', userId: 'u' },
};

function setup(opts: { services?: CttServices; active?: boolean; runtime?: any; pointCount?: number | (() => Promise<number>) } = {}) {
  const runtime =
    opts.runtime === undefined
      ? { config: { ...CREDS.config, services: opts.services ?? services() }, secrets: { ...CREDS.secrets }, active: opts.active ?? true }
      : opts.runtime;
  const settings = {
    listManualMethods: async () => [],
    getStoreSettings: async () => ({ shippingCountries: toShippingCountries(['PT', 'ES']) }),
    getActiveProviders: async () => (opts.active === false ? [] : [ID]),
    getRuntime: async (id: string) => (id === ID ? runtime : null),
  };
  const count = opts.pointCount;
  const points = {
    count: typeof count === 'function' ? count : async () => (count === undefined ? 1600 : count),
  };
  const strapi: any = {
    log: { warn: () => {} },
    plugin: (id: string) =>
      id === 'i18n'
        ? { service: () => ({ getDefaultLocale: async () => 'pt' }) }
        : { service: (name: string) => (name === 'EcommerceCttPickupPointService' ? points : settings) },
  };
  return EcommerceShippingService({ strapi });
}

const item = (weight: number, quantity = 1) => ({ variantId: 1, quantity, weight, width: 0, height: 0, depth: 0 });
const req = (over: Record<string, unknown> = {}) => ({
  country: 'PT',
  postalCode: '1000-001',
  items: [item(0.5)],
  subtotal: 1000,
  locale: 'en',
  ...over,
});

beforeEach(() => __resetCarrierQuotersForTests());

describe('CTT Expresso quotes: point services need the points copy', () => {
  it('an empty copy → no point options; the home services are still offered', async () => {
    const s = setup({ pointCount: 0 });
    const { options, failures } = await s.quote(req());
    expect(options.map((o) => o.serviceId)).toEqual(['EM_2_DIAS']);
    expect(failures).toEqual([]);
  });

  it('with points the point services are offered', async () => {
    const s = setup({ pointCount: 1600 });
    expect((await s.quote(req())).options.map((o) => o.serviceId).sort()).toEqual(['EM_2_DIAS', 'PARA_AMANHA_PONTO']);
  });

  it('the copy is counted only when a point option is quoted', async () => {
    let n = 0;
    const s = setup({
      services: services({ PARA_AMANHA_PONTO: { active: false, rates: {} } }),
      pointCount: async () => {
        n++;
        return 0;
      },
    });
    expect((await s.quote(req())).options.map((o) => o.serviceId)).toEqual(['EM_2_DIAS']);
    expect(n).toBe(0);
  });
});

describe('CTT Expresso quotes', () => {
  it('is a built-in adapter that quotes locally', () => {
    expect(getCarrierAdapter(ID)?.quote).toBeTypeOf('function');
  });

  it('EM_2_DIAS + PARA_AMANHA_PONTO with PT rates give two options; the point one requires a pickup point', async () => {
    const { options, failures } = await setup().quote(req());
    expect(failures).toEqual([]);
    expect(options).toEqual([
      { providerId: ID, serviceId: 'PARA_AMANHA_PONTO', name: 'Next Day – CTT Point', price: 300, tax: 23, requiresPickupPoint: true, zoneRate: 'BASE' },
      { providerId: ID, serviceId: 'EM_2_DIAS', name: 'In 2 Days', price: 500, tax: 23, zoneRate: 'BASE' },
    ]);
  });

  it('uses the bracket that fits the weight; a weight over the last bracket gives no option', async () => {
    expect((await setup().quote(req({ items: [item(1.5, 2)] }))).options.map((o) => o.price)).toEqual([500, 700]);
    expect(await setup().quote(req({ items: [item(6)] }))).toEqual({ options: [], failures: [], hint: null });
  });

  it('uses the request locale name, then the default locale', async () => {
    const { options } = await setup().quote(req({ locale: 'pt' }));
    expect(options.map((o) => o.name)).toEqual(['Para Amanhã – Ponto CTT', 'Em 2 Dias']);
  });

  it('a country without rates has no option and is not a failure', async () => {
    expect(await setup().quote(req({ country: 'ES', postalCode: '28001' }))).toEqual({ options: [], failures: [], hint: null });
  });

  it('an inactive service gives no option', async () => {
    const s = setup({ services: services({ EM_2_DIAS: { active: false } }) });
    expect((await s.quote(req())).options.map((o) => o.serviceId)).toEqual(['PARA_AMANHA_PONTO']);
  });

  describe('carrierFor', () => {
    it('with forShipment, an inactive integration with credentials is accepted', async () => {
      const r = await setup({ active: false }).carrierFor(ID, { forShipment: true });
      expect(r.adapter.quote).toBeTypeOf('function');
      expect(r.runtime.secrets).toEqual(CREDS.secrets);
    });

    it('without the flag an inactive integration throws CARRIER_NOT_CONFIGURED', async () => {
      await expect(setup({ active: false }).carrierFor(ID)).rejects.toMatchObject({ code: 'CARRIER_NOT_CONFIGURED' });
    });

    it('with forShipment, missing credentials still throw', async () => {
      for (const missing of ['baseUrl', 'clientId', 'contractId', 'authenticationId', 'userId']) {
        const config: Record<string, unknown> = { ...CREDS.config, services: services() };
        const secrets: Record<string, string> = { ...CREDS.secrets };
        delete config[missing];
        delete secrets[missing];
        const s = setup({ runtime: { config, secrets, active: false } });
        await expect(s.carrierFor(ID, { forShipment: true })).rejects.toMatchObject({ code: 'CARRIER_NOT_CONFIGURED' });
      }
    });
  });
});
