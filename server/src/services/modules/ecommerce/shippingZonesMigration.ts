import type { Core } from '@strapi/strapi';
import { PLUGIN_ID, type LtbConfigs } from '../../../config';

/**
 * Markets → shipping countries and zones (shipping zones design, "Migration"). Reproduces every
 * store's availability and prices exactly:
 *
 * - the `markets` setting becomes `shippingCountries` (same order); `PT-ISL` becomes the Madeira and
 *   Azores zones of Portugal, next to a Mainland zone (Portugal is added when only `PT-ISL` was there);
 * - every rate table (manual methods, DPD services, store pickup) becomes `{ base, zones }` per
 *   country. With `PT-ISL` in the store, a method with `PT-ISL` rates gets them as both island zones'
 *   specific rate (base = its PT rates, or none); a method without them is unavailable on the islands
 *   (it was: the islands were their own market). Rates of countries that were not markets are dropped;
 * - store pickup stores of `PT-ISL` join Portugal's; CTT `markets` becomes `countries`.
 *
 * Idempotent: runs only while the `markets` row or an old-shape rate table exists.
 */

const ISLANDS = 'PT-ISL';
const ISLAND_ZONES = ['PT-MADEIRA', 'PT-AZORES'];

const isRecord = (v: unknown): v is Record<string, any> => typeof v === 'object' && v !== null && !Array.isArray(v);

const unwrap = (stored: unknown): unknown => (isRecord(stored) && 'v' in stored ? stored.v : stored);

/** A rate table still keyed by market with bracket lists. */
const isOldRates = (rates: unknown): boolean =>
  isRecord(rates) && Object.values(rates).some((v) => Array.isArray(v));

type Ctx = { markets: Set<string>; islands: boolean };

function convertRates(old: unknown, ctx: Ctx): Record<string, unknown> {
  if (!isRecord(old)) return {};
  const out: Record<string, any> = {};
  for (const [key, value] of Object.entries(old)) {
    if (key === ISLANDS) continue;
    if (!Array.isArray(value)) {
      if (isRecord(value)) out[key] = value; // already converted
      continue;
    }
    if (!ctx.markets.has(key)) continue; // not a market: it never quoted
    out[key] = { base: value, zones: {} };
  }
  if (ctx.islands) {
    const island = Array.isArray(old[ISLANDS]) ? old[ISLANDS] : null;
    if (island) {
      out.PT = {
        base: out.PT?.base ?? null,
        zones: Object.fromEntries(ISLAND_ZONES.map((z) => [z, { mode: 'CUSTOM', brackets: island }])),
      };
    } else if (out.PT) {
      out.PT = { ...out.PT, zones: Object.fromEntries(ISLAND_ZONES.map((z) => [z, { mode: 'OFF' }])) };
    }
  }
  return out;
}

export async function migrateShippingZones(strapi: Core.Strapi): Promise<{ migrated: boolean }> {
  const config: LtbConfigs = strapi.config.get(`plugin::${PLUGIN_ID}`);
  const u = config.uuid.modules.ecommerce;
  const settingQ = () => strapi.db.query(u.storeSetting);
  const methodQ = () => strapi.db.query(u.manualShippingMethod);
  const integrationQ = () => strapi.db.query(u.integration);

  const marketsRow = await settingQ().findOne({ where: { key: 'markets' } });
  const methods: any[] = await methodQ().findMany({});
  const integrations: any[] = await integrationQ().findMany({});
  const byProvider = (id: string) => integrations.find((r) => r.providerId === id);
  const dpd = byProvider('dpd-portugal');
  const pickup = byProvider('store-pickup');
  const ctt = byProvider('ctt-expresso');

  const pending =
    !!marketsRow ||
    methods.some((m) => isOldRates(m.rates)) ||
    ['EXPRESS', 'PICKUP'].some((id) => isOldRates(dpd?.config?.services?.[id]?.rates)) ||
    isOldRates(pickup?.config?.storePickup?.rates) ||
    (isRecord(pickup?.config?.storePickup?.stores) && ISLANDS in pickup.config.storePickup.stores) ||
    (isRecord(ctt?.config) && 'markets' in ctt.config);
  if (!pending) return { migrated: false };

  const stored = unwrap(marketsRow?.value);
  const markets: string[] = Array.isArray(stored) ? stored.filter((m): m is string => typeof m === 'string') : ['PT'];
  const ctx: Ctx = { markets: new Set(markets), islands: markets.includes(ISLANDS) };

  await strapi.db.transaction(async () => {
    if (marketsRow) {
      const countries: { country: string; active: boolean; zones: string[] }[] = [];
      for (const market of markets) {
        const country = market === ISLANDS ? 'PT' : market;
        if (!countries.some((c) => c.country === country)) countries.push({ country, active: true, zones: [] });
      }
      // Mainland is a zone too: it inherits the base (no change for any method), and store pickup,
      // priced per zone in a country with zones, keeps its mainland stores.
      if (ctx.islands) countries.find((c) => c.country === 'PT')!.zones = ['PT-CONTINENTAL', ...ISLAND_ZONES];
      const value = { v: countries };
      const existing = await settingQ().findOne({ where: { key: 'shippingCountries' } });
      if (existing) await settingQ().update({ where: { id: existing.id }, data: { value } });
      else await settingQ().create({ data: { key: 'shippingCountries', value } });
      await settingQ().delete({ where: { id: marketsRow.id } });
    }

    for (const m of methods) {
      if (isOldRates(m.rates)) await methodQ().update({ where: { id: m.id }, data: { rates: convertRates(m.rates, ctx) } });
    }

    if (dpd?.config?.services && isRecord(dpd.config.services)) {
      const services = { ...dpd.config.services };
      for (const id of ['EXPRESS', 'PICKUP']) {
        if (isRecord(services[id]) && isOldRates(services[id].rates)) {
          services[id] = { ...services[id], rates: convertRates(services[id].rates, ctx) };
        }
      }
      await integrationQ().update({ where: { id: dpd.id }, data: { config: { ...dpd.config, services } } });
    }

    const sp = pickup?.config?.storePickup;
    if (isRecord(sp)) {
      const stores: Record<string, unknown[]> = {};
      if (isRecord(sp.stores)) {
        for (const [key, list] of Object.entries(sp.stores)) {
          if (!Array.isArray(list)) continue;
          const country = key === ISLANDS ? 'PT' : key;
          stores[country] = [...(stores[country] ?? []), ...list];
        }
      }
      const rates = isOldRates(sp.rates) ? convertRates(sp.rates, ctx) : sp.rates;
      await integrationQ().update({
        where: { id: pickup.id },
        data: { config: { ...pickup.config, storePickup: { ...sp, rates, stores } } },
      });
    }

    if (isRecord(ctt?.config) && 'markets' in ctt.config) {
      const { markets: old, ...rest } = ctt.config;
      const countries = Array.isArray(old)
        ? [...new Set(old.filter((m: unknown): m is string => typeof m === 'string').map((m) => (m === ISLANDS ? 'PT' : m)))]
        : [];
      await integrationQ().update({
        where: { id: ctt.id },
        data: { config: { ...rest, ...(countries.length ? { countries } : {}) } },
      });
    }
  });
  strapi.log?.info?.('[ecommerce] shipping markets migrated to shipping countries and zones');
  return { migrated: true };
}
