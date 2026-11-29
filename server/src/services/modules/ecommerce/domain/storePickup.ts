import { randomBytes } from 'node:crypto';
import {
  hasAnyRate,
  normalizeShippingRates,
  readShippingRates,
  type CountryRates,
  type ShippingRates,
  type ZoneRate,
} from './shippingRates';
import { resolveAddress } from './geo/resolve';
import {
  isCountry,
  shippingDestination,
  type ShippingCountry,
  type ShippingDestination,
} from './shippingCountries';

/**
 * Store pickup (store pickup spec 2): the customer collects the order at one of the shop's stores.
 * The whole configuration lives in the `store-pickup` integration config under `storePickup`: the
 * customer-facing name, VAT rate, rates per shipping country and zone (as manual methods) and the
 * stores of each country. A store is offered to an address in the same effective zone (a Madeira
 * store to Madeira when Madeira is a configured zone; to the whole country otherwise).
 *
 * A country with zones (Settings → Shipping → Shipping zones) has no base rate here: each zone has
 * its own rate and its own stores, and a zone without a store is unavailable.
 */
export const STORE_PICKUP_ID = 'store-pickup';
export const STORE_PICKUP_SERVICE_ID = 'STORE';

/** Same shape as a DPD pickup point (`PickupPointInput`), without opening hours. */
export type PickupStore = {
  id: string;
  name: string;
  address: string;
  address2: string | null;
  postalCode: string;
  city: string;
  country: string;
};

export type StorePickupConfig = {
  name: Record<string, string>;
  tax: number;
  rates: ShippingRates;
  /** Key = shipping country; each store belongs to one country only. */
  stores: Record<string, PickupStore[]>;
};

export type FieldError = { path: string; code: string };

export const STORE_PICKUP_DEFAULTS: StorePickupConfig = {
  name: { en: 'Store pickup', pt: 'Levantamento em loja' },
  tax: 23,
  rates: {},
  stores: {},
};

export const MAX_STORES_PER_COUNTRY = 100;

const STORE_FIELDS = [
  { key: 'name', max: 120, required: true },
  { key: 'address', max: 200, required: true },
  { key: 'address2', max: 200, required: false },
  { key: 'postalCode', max: 20, required: true },
  { key: 'city', max: 100, required: true },
] as const;

export const STORE_ID_RE = /^st_[a-z0-9]{10}$/;
const ID_ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';

/** `st_` + 10 random lowercase alphanumerics (rejection sampling keeps them uniform). */
export function newStoreId(): string {
  let id = '';
  while (id.length < 10) {
    for (const byte of randomBytes(16)) {
      if (byte >= 252) continue; // 252 = 7 * 36
      id += ID_ALPHABET[byte % 36];
      if (id.length === 10) break;
    }
  }
  return `st_${id}`;
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const defaults = (): StorePickupConfig => ({
  ...STORE_PICKUP_DEFAULTS,
  name: { ...STORE_PICKUP_DEFAULTS.name },
  rates: {},
  stores: {},
});

/** Trimmed non-empty names; none at all falls back to the default names. */
const readNames = (value: unknown): Record<string, string> => {
  const name: Record<string, string> = {};
  if (isRecord(value)) {
    for (const [locale, text] of Object.entries(value)) {
      if (typeof text === 'string' && text.trim() !== '') name[locale] = text.trim();
    }
  }
  return Object.keys(name).length ? name : { ...STORE_PICKUP_DEFAULTS.name };
};

const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

/** Validates one store's fields, pushing errors under `at`; returns the trimmed values. */
function readStoreFields(raw: Record<string, unknown>, at: string, errors: FieldError[]) {
  const values: Record<string, string> = {};
  for (const field of STORE_FIELDS) {
    const value = text(raw[field.key]);
    if (value === '') {
      if (field.required) errors.push({ path: `${at}.${field.key}`, code: 'required' });
    } else if (value.length > field.max) {
      errors.push({ path: `${at}.${field.key}`, code: 'too_long' });
    }
    values[field.key] = value;
  }
  return values;
}

/**
 * Validates the configuration sent by the admin. Rate errors use the manual-method codes under
 * `rates.<country>…`; store errors are under `stores.<country>.<index>.<field>`. A store without a
 * (well-formed, unused) id gets a new one; its country is the key's.
 */
export function normalizeStorePickup(
  input: unknown,
  countries: readonly ShippingCountry[],
  errors: FieldError[],
  newId: () => string = newStoreId
): StorePickupConfig {
  const result = defaults();
  if (input === null || input === undefined) return result;
  if (!isRecord(input)) {
    errors.push({ path: 'storePickup', code: 'invalid_number' });
    return result;
  }

  const tax = input.tax ?? STORE_PICKUP_DEFAULTS.tax;
  if (typeof tax !== 'number' || !Number.isFinite(tax)) errors.push({ path: 'tax', code: 'invalid_number' });
  else if (tax < 0 || tax > 100) errors.push({ path: 'tax', code: 'out_of_range' });

  result.name = readNames(input.name);
  result.tax = typeof tax === 'number' ? tax : STORE_PICKUP_DEFAULTS.tax;
  // Store pickup is priced per zone with stores: a base rate for a country with zones is refused
  // (unlike manual methods and DPD, which turn it into zone rates), as the admin never sends one.
  const zoneBase = isRecord(input.rates)
    ? Object.entries(input.rates).filter(([key, value]) => {
        const zones = countries.find((c) => c.country === key.toUpperCase())?.zones ?? [];
        return zones.length > 0 && (Array.isArray(value) || (isRecord(value) && value.base != null));
      })
    : [];
  zoneBase.forEach(([key]) => errors.push({ path: `rates.${key.toUpperCase()}.base`, code: 'zone_rates_only' }));
  result.rates = normalizeShippingRates(input.rates, countries, errors);

  if (input.stores === null || input.stores === undefined) return result;
  if (!isRecord(input.stores)) {
    errors.push({ path: 'stores', code: 'invalid_number' });
    return result;
  }
  const usedIds = new Set<string>();
  const freshId = () => {
    let id = newId();
    while (usedIds.has(id)) id = newId();
    return id;
  };
  for (const [key, list] of Object.entries(input.stores)) {
    const country = key.toUpperCase();
    const at = `stores.${country}`;
    if (!countries.some((c) => c.country === country)) {
      errors.push({ path: at, code: 'invalid_country' });
      continue;
    }
    if (!Array.isArray(list)) {
      errors.push({ path: at, code: 'invalid_number' });
      continue;
    }
    if (list.length > MAX_STORES_PER_COUNTRY) {
      errors.push({ path: at, code: 'too_many' });
      continue;
    }
    const stores: PickupStore[] = [];
    list.forEach((raw, i) => {
      const storeAt = `${at}.${i}`;
      if (!isRecord(raw)) {
        errors.push({ path: storeAt, code: 'invalid_number' });
        return;
      }
      const v = readStoreFields(raw, storeAt, errors);
      const zones = countries.find((c) => c.country === country)?.zones ?? [];
      if (zones.length && v.postalCode) {
        const zone = shippingDestination(countries, country, v.postalCode).effectiveZone;
        if (typeof raw.zone === 'string' && raw.zone !== zone) {
          errors.push({ path: `${storeAt}.postalCode`, code: 'postal_code_not_in_zone' });
        } else if (zone === null) {
          errors.push({ path: `${storeAt}.postalCode`, code: 'outside_zones' });
        }
      }
      const id = typeof raw.id === 'string' && STORE_ID_RE.test(raw.id) && !usedIds.has(raw.id) ? raw.id : freshId();
      usedIds.add(id);
      stores.push({
        id,
        name: v.name,
        address: v.address,
        address2: v.address2 || null,
        postalCode: v.postalCode,
        city: v.city,
        country,
      });
    });
    if (stores.length) result.stores[country] = stores;
  }
  if (!zoneBase.length) checkZoneRates(result, countries, errors);
  return result;
}

/** Each configured zone of a country, with the number of its stores. */
const storesPerZone = (c: StorePickupConfig, sc: ShippingCountry, countries: readonly ShippingCountry[]) =>
  sc.zones.map((zone) => ({
    zone,
    stores: storesFor(c, sc.country).filter(
      (s) => shippingDestination(countries, s.country, s.postalCode).effectiveZone === zone
    ).length,
  }));

/**
 * Countries with zones (no base rate): a zone with stores needs its own rate (`required`), a zone
 * without stores cannot have one (`no_store`).
 */
function checkZoneRates(c: StorePickupConfig, countries: readonly ShippingCountry[], errors: FieldError[]) {
  for (const sc of countries) {
    const rates = c.rates[sc.country];
    if (!sc.zones.length || !rates) continue;
    for (const { zone, stores } of storesPerZone(c, sc, countries)) {
      const custom = rates.zones[zone]?.mode === 'CUSTOM';
      if (stores && !custom) errors.push({ path: `rates.${sc.country}.zones.${zone}`, code: 'required' });
      if (!stores && custom) errors.push({ path: `rates.${sc.country}.zones.${zone}`, code: 'no_store' });
    }
  }
}

/**
 * The rates store pickup prices with. A country with zones has no base rate: each zone with stores
 * uses its own rate (or, saved before the zones, the old base), and every other zone is unavailable.
 */
export function storePickupRates(c: StorePickupConfig, countries: readonly ShippingCountry[]): ShippingRates {
  const out: ShippingRates = {};
  for (const [country, rates] of Object.entries(c.rates)) {
    const sc = countries.find((x) => x.country === country);
    if (!sc?.zones.length) {
      out[country] = rates;
      continue;
    }
    const zones: Record<string, ZoneRate> = {};
    for (const { zone, stores } of storesPerZone(c, sc, countries)) {
      const own = rates.zones[zone];
      if (stores && own?.mode === 'CUSTOM') zones[zone] = own;
      else if (stores && !own && rates.base) zones[zone] = { mode: 'CUSTOM', brackets: rates.base };
      else zones[zone] = { mode: 'OFF' };
    }
    out[country] = { base: null, zones } satisfies CountryRates;
  }
  return out;
}

/** The catalog zone a store's postal code is in (null when its country has no catalog zones). */
export function storeRegion(store: Pick<PickupStore, 'country' | 'postalCode'>): string | null {
  return resolveAddress({ countryCode: store.country, postalCode: store.postalCode }).regionId;
}

/** The config for the admin: each store with its catalog zone (`zone`), to group stores by zone. */
export function withStoreRegions(c: StorePickupConfig): StorePickupConfig & {
  stores: Record<string, (PickupStore & { zone: string | null })[]>;
} {
  return {
    ...c,
    stores: Object.fromEntries(
      Object.entries(c.stores).map(([country, list]) => [country, list.map((s) => ({ ...s, zone: storeRegion(s) }))])
    ),
  };
}

/**
 * Lenient reader for the stored config: invalid parts fall back to the defaults, invalid stores are
 * dropped. Old `PT-ISL` stores are read as Portugal's (their postal code places them in a zone).
 */
export function readStorePickup(stored: unknown): StorePickupConfig {
  const result = defaults();
  if (!isRecord(stored)) return result;
  result.name = readNames(stored.name);
  if (typeof stored.tax === 'number' && Number.isFinite(stored.tax)) result.tax = stored.tax;
  result.rates = readShippingRates(stored.rates);
  if (!isRecord(stored.stores)) return result;
  for (const [key, list] of Object.entries(stored.stores)) {
    const country = key === 'PT-ISL' ? 'PT' : key;
    if (!isCountry(country) || !Array.isArray(list)) continue;
    const stores: PickupStore[] = result.stores[country] ?? [];
    for (const raw of list.slice(0, MAX_STORES_PER_COUNTRY)) {
      if (stores.length >= MAX_STORES_PER_COUNTRY) break;
      if (!isRecord(raw) || typeof raw.id !== 'string' || !STORE_ID_RE.test(raw.id)) continue;
      const errors: FieldError[] = [];
      const v = readStoreFields(raw, '', errors);
      if (errors.length) continue;
      stores.push({
        id: raw.id,
        name: v.name,
        address: v.address,
        address2: v.address2 || null,
        postalCode: v.postalCode,
        city: v.city,
        country,
      });
    }
    if (stores.length) result.stores[country] = stores;
  }
  return result;
}

/** The stores saved for `country` (raw: see `servedStores`). */
export function storesFor(c: StorePickupConfig, country: string): PickupStore[] {
  return c.stores[country] ?? [];
}

/** The stores offered to `dest`: its country's, in the same effective zone. */
export function servedStores(
  c: StorePickupConfig,
  dest: Pick<ShippingDestination, 'country' | 'effectiveZone'>,
  countries: readonly ShippingCountry[]
): PickupStore[] {
  return storesFor(c, dest.country).filter(
    (s) => shippingDestination(countries, s.country, s.postalCode).effectiveZone === dest.effectiveZone
  );
}

/** Active shipping countries with a rate (base or specific zone) and at least one store, in their order. */
export function storePickupServedCountries(c: StorePickupConfig, countries: readonly ShippingCountry[]): string[] {
  return countries
    .filter((sc) => {
      if (!sc.active || !storesFor(c, sc.country).length) return false;
      const rates = storePickupRates(c, countries);
      return sc.zones.length
        ? Object.values(rates[sc.country]?.zones ?? {}).some((z) => z.mode === 'CUSTOM')
        : hasAnyRate(rates, sc.country);
    })
    .map((sc) => sc.country);
}

/** What activating the integration still needs (spec 2): a country with a rate and a store. */
export function storePickupActivationIssues(c: StorePickupConfig, countries: readonly ShippingCountry[]): FieldError[] {
  return storePickupServedCountries(c, countries).length ? [] : [{ path: 'rates', code: 'NO_COUNTRY_WITH_STORES' }];
}
