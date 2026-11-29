import { describe, it, expect } from 'vitest';
import { createFakeDb } from './helpers/fakeDb';
import { migrateShippingZones } from '../../../server/src/services/modules/ecommerce/shippingZonesMigration';
import {
  orderWeightGrams,
  priceForWeight,
  readShippingRates,
  selectRate,
} from '../../../server/src/services/modules/ecommerce/domain/shippingRates';
import {
  readShippingCountries,
  shippingDestination,
} from '../../../server/src/services/modules/ecommerce/domain/shippingCountries';

const P = 'plugin::littlebox-strapi-suite.ltb-st-module-ecommerce-';
const U = {
  storeSetting: `${P}store-setting`,
  manualShippingMethod: `${P}manual-shipping-method`,
  integration: `${P}integration`,
};
const flat = (price: number) => [{ upTo: null, price }];
const ISLANDS = (brackets: unknown) => ({
  'PT-MADEIRA': { mode: 'CUSTOM', brackets },
  'PT-AZORES': { mode: 'CUSTOM', brackets },
});
const OFF = { 'PT-MADEIRA': { mode: 'OFF' }, 'PT-AZORES': { mode: 'OFF' } };

function setup(markets: string[] | null, methods: Record<string, unknown>[] = []) {
  const db = createFakeDb(Object.values(U));
  const strapi: any = {
    db: { query: db.query, transaction: db.transaction },
    config: { get: () => ({ uuid: { modules: { ecommerce: U } } }) },
    log: { info: () => undefined },
  };
  const t = db.tables;
  if (markets) t[U.storeSetting].push({ id: 1, key: 'markets', value: { v: markets } });
  methods.forEach((rates, i) => t[U.manualShippingMethod].push({ id: i + 1, name: { en: `M${i + 1}` }, rates, tax: 23, active: true, position: i }));
  const setting = (key: string) => {
    const row = t[U.storeSetting].find((r) => r.key === key);
    return row ? row.value?.v ?? row.value : undefined;
  };
  const rates = (id: number) => t[U.manualShippingMethod].find((r) => r.id === id).rates;
  return { strapi, t, setting, rates };
}

describe('migrateShippingZones', () => {
  it('countries without islands: rates become base rates; the markets row goes', async () => {
    const { strapi, setting, rates } = setup(['PT', 'ES'], [{ PT: flat(350), ES: flat(650) }]);
    expect(await migrateShippingZones(strapi)).toEqual({ migrated: true });
    expect(setting('markets')).toBeUndefined();
    expect(setting('shippingCountries')).toEqual([
      { country: 'PT', active: true, zones: [] },
      { country: 'ES', active: true, zones: [] },
    ]);
    expect(rates(1)).toEqual({ PT: { base: flat(350), zones: {} }, ES: { base: flat(650), zones: {} } });
  });

  it('PT and PT-ISL: island zones, CUSTOM from PT-ISL rates, OFF without them, base null with islands only', async () => {
    const { strapi, setting, rates } = setup(
      ['PT', 'PT-ISL', 'ES'],
      [{ PT: flat(350), 'PT-ISL': flat(900) }, { PT: flat(350), ES: flat(650) }, { 'PT-ISL': flat(900) }]
    );
    await migrateShippingZones(strapi);
    expect(setting('shippingCountries')).toEqual([
      { country: 'PT', active: true, zones: ['PT-CONTINENTAL', 'PT-MADEIRA', 'PT-AZORES'] },
      { country: 'ES', active: true, zones: [] },
    ]);
    expect(rates(1)).toEqual({ PT: { base: flat(350), zones: ISLANDS(flat(900)) } });
    expect(rates(2)).toEqual({ PT: { base: flat(350), zones: OFF }, ES: { base: flat(650), zones: {} } });
    expect(rates(3)).toEqual({ PT: { base: null, zones: ISLANDS(flat(900)) } });
  });

  it('only PT-ISL: Portugal is added with the island zones; mainland stays without shipping', async () => {
    const { strapi, setting, rates } = setup(['PT-ISL'], [{ 'PT-ISL': flat(900) }]);
    await migrateShippingZones(strapi);
    expect(setting('shippingCountries')).toEqual([{ country: 'PT', active: true, zones: ['PT-CONTINENTAL', 'PT-MADEIRA', 'PT-AZORES'] }]);
    expect(rates(1)).toEqual({ PT: { base: null, zones: ISLANDS(flat(900)) } });
  });

  it('a stale PT-ISL rate in a store without PT-ISL is dropped (the islands were Portugal)', async () => {
    const { strapi, rates } = setup(['PT'], [{ PT: flat(350), 'PT-ISL': flat(900) }]);
    await migrateShippingZones(strapi);
    expect(rates(1)).toEqual({ PT: { base: flat(350), zones: {} } });
  });

  it('converts DPD services, store pickup rates and stores, and CTT countries', async () => {
    const { strapi, t } = setup(['PT', 'PT-ISL']);
    const store = (id: string, postalCode: string) => ({ id, name: 'Loja', address: 'Rua 1', address2: null, postalCode, city: 'X', country: 'PT' });
    t[U.integration].push(
      {
        id: 1,
        providerId: 'dpd-portugal',
        active: true,
        config: { services: { EXPRESS: { active: true, rates: { PT: flat(500) } }, PICKUP: { active: true, rates: { 'PT-ISL': flat(700) } } } },
      },
      {
        id: 2,
        providerId: 'store-pickup',
        active: true,
        config: { storePickup: { rates: { PT: flat(0), 'PT-ISL': flat(0) }, stores: { PT: [store('st_aaaaaaaaaa', '1000-001')], 'PT-ISL': [store('st_bbbbbbbbbb', '9000-001')] } } },
      },
      { id: 3, providerId: 'ctt-expresso', active: false, config: { markets: ['PT', 'PT-ISL'], clientId: 'c' } }
    );
    await migrateShippingZones(strapi);
    const cfg = (id: number) => t[U.integration].find((r) => r.id === id).config;
    expect(cfg(1).services.EXPRESS.rates).toEqual({ PT: { base: flat(500), zones: OFF } });
    expect(cfg(1).services.PICKUP.rates).toEqual({ PT: { base: null, zones: ISLANDS(flat(700)) } });
    expect(cfg(2).storePickup.rates).toEqual({ PT: { base: flat(0), zones: ISLANDS(flat(0)) } });
    expect(cfg(2).storePickup.stores).toEqual({ PT: [store('st_aaaaaaaaaa', '1000-001'), store('st_bbbbbbbbbb', '9000-001')] });
    expect(cfg(3)).toEqual({ countries: ['PT'], clientId: 'c' });
  });

  it('runs once: a second run changes nothing', async () => {
    const { strapi, t } = setup(['PT', 'PT-ISL'], [{ PT: flat(350) }]);
    expect(await migrateShippingZones(strapi)).toEqual({ migrated: true });
    const snapshot = JSON.stringify(t);
    expect(await migrateShippingZones(strapi)).toEqual({ migrated: false });
    expect(JSON.stringify(t)).toBe(snapshot);
  });

  it('old-shape rates without a markets row (default PT market) are converted too', async () => {
    const { strapi, setting, rates } = setup(null, [{ PT: flat(350) }]);
    expect(await migrateShippingZones(strapi)).toEqual({ migrated: true });
    expect(setting('shippingCountries')).toBeUndefined();
    expect(rates(1)).toEqual({ PT: { base: flat(350), zones: {} } });
  });

  it('quotes the same as before for the mainland, Madeira and the Azores', async () => {
    const cases: { markets: string[]; rates: Record<string, unknown> }[] = [
      { markets: ['PT'], rates: { PT: flat(350) } },
      { markets: ['PT', 'PT-ISL'], rates: { PT: flat(350), 'PT-ISL': flat(900) } },
      { markets: ['PT', 'PT-ISL'], rates: { PT: flat(350) } },
      { markets: ['PT', 'PT-ISL'], rates: { 'PT-ISL': flat(900) } },
      { markets: ['PT-ISL'], rates: { 'PT-ISL': flat(900) } },
    ];
    const grams = orderWeightGrams([{ weight: 1, quantity: 1 }]);
    for (const c of cases) {
      const before = (postal: string) => {
        const market = postal.startsWith('9') && c.markets.includes('PT-ISL') ? 'PT-ISL' : 'PT';
        const b = c.markets.includes(market) ? (c.rates as any)[market] : undefined;
        return Array.isArray(b) ? priceForWeight(b, grams) : null;
      };
      const { strapi, setting, rates } = setup(c.markets, [c.rates]);
      await migrateShippingZones(strapi);
      const countries = readShippingCountries(setting('shippingCountries'));
      for (const postal of ['1000-001', '9000-001', '9500-001']) {
        const choice = selectRate(readShippingRates(rates(1)), shippingDestination(countries, 'PT', postal), grams);
        expect([c, postal, choice.ok ? choice.price : null]).toEqual([c, postal, before(postal)]);
      }
    }
  });
});
