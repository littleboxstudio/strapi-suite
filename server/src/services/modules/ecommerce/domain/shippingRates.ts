import { MAX_MONEY_CENTS } from './orders';

/** `upTo` in kg (at most 3 decimals; null = no upper limit); `price` in cents. */
export type WeightBracket = { upTo: number | null; price: number };

type RateError = { path: string; code: string };

const COUNTRY_RE = /^[A-Z]{2}$/;

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const toGrams = (kg: number): number => Math.round(kg * 1000);

/** Validates one country's brackets, pushing errors under `path`; returns the clean list. */
function normalizeBrackets(value: unknown, path: string, errors: RateError[]): WeightBracket[] {
  if (!Array.isArray(value)) {
    errors.push({ path, code: 'invalid_number' });
    return [];
  }
  if (value.length === 0) {
    errors.push({ path, code: 'required' });
    return [];
  }
  const out: WeightBracket[] = [];
  let prevGrams = 0;
  value.forEach((raw, i) => {
    const at = `${path}.${i}`;
    if (!isRecord(raw)) {
      errors.push({ path: at, code: 'invalid_number' });
      return;
    }
    const { upTo, price } = raw;
    if (upTo === null) {
      if (i !== value.length - 1) errors.push({ path: `${at}.upTo`, code: 'out_of_range' });
    } else if (typeof upTo !== 'number' || !Number.isFinite(upTo)) {
      errors.push({ path: `${at}.upTo`, code: 'invalid_number' });
    } else if (Math.abs(upTo * 1000 - toGrams(upTo)) > 1e-6) {
      errors.push({ path: `${at}.upTo`, code: 'invalid_number' });
    } else if (toGrams(upTo) <= prevGrams) {
      // Covers zero, negatives and non-increasing limits.
      errors.push({ path: `${at}.upTo`, code: 'out_of_range' });
    } else {
      prevGrams = toGrams(upTo);
    }
    if (typeof price !== 'number' || !Number.isInteger(price)) {
      errors.push({ path: `${at}.price`, code: 'invalid_number' });
    } else if (price < 0 || price > MAX_MONEY_CENTS) {
      errors.push({ path: `${at}.price`, code: 'out_of_range' });
    }
    out.push({ upTo: upTo as number | null, price: price as number });
  });
  return out;
}

/** Total weight in grams; a missing or negative weight (kg) counts as 0. */
export function orderWeightGrams(items: { weight: number; quantity: number }[]): number {
  let grams = 0;
  for (const { weight, quantity } of items) {
    const w = typeof weight === 'number' && weight > 0 ? weight : 0;
    grams += Math.round(w * 1000) * quantity;
  }
  return grams;
}

/** Price of the first bracket covering `weightGrams` (bracket i covers (prev, limit]); null if none. */
export function priceForWeight(brackets: WeightBracket[], weightGrams: number): number | null {
  for (const b of brackets) {
    if (b.upTo === null || weightGrams <= toGrams(b.upTo)) return b.price;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Rates by country and zone (shipping zones design)
// ---------------------------------------------------------------------------

/** A zone's own rate for a method: specific brackets, or unavailable there. Absent = inherit. */
export type ZoneRate = { mode: 'CUSTOM'; brackets: WeightBracket[] } | { mode: 'OFF' };

/** `base` null = the method serves only the zones with a CUSTOM rate. */
export type CountryRates = { base: WeightBracket[] | null; zones: Record<string, ZoneRate> };

/** Key = ISO country (a shipping country of the store). */
export type ShippingRates = Record<string, CountryRates>;

const OLD_ISLANDS_KEY = 'PT-ISL';
const ISLAND_ZONES = ['PT-MADEIRA', 'PT-AZORES'];

function normalizeZoneRate(value: unknown, path: string, errors: RateError[]): ZoneRate | null {
  if (!isRecord(value) || (value.mode !== 'CUSTOM' && value.mode !== 'OFF')) {
    errors.push({ path, code: 'invalid' });
    return null;
  }
  if (value.mode === 'OFF') return { mode: 'OFF' };
  if (!Array.isArray(value.brackets) || value.brackets.length === 0) {
    errors.push({ path, code: 'required' });
    return null;
  }
  return { mode: 'CUSTOM', brackets: normalizeBrackets(value.brackets, path, errors) };
}

/**
 * A country with zones is priced per zone only. A base rate sent for it (a rate table saved before
 * the zones, sent back unchanged) becomes the rate of every zone without its own: the same prices.
 */
function perZone(rates: CountryRates, zones: readonly string[]): CountryRates {
  if (!zones.length || rates.base === null) return rates;
  const base = rates.base;
  return {
    base: null,
    zones: Object.fromEntries(zones.map((z) => [z, rates.zones[z] ?? ({ mode: 'CUSTOM', brackets: base } as ZoneRate)])),
  };
}

/**
 * Validates the rates the admin sends, against the store's shipping countries and their zones.
 * Paths: `rates.<CC>`, `rates.<CC>.base[.<i>.upTo|price]`, `rates.<CC>.zones.<ZONE>[.<i>…]`.
 */
export function normalizeShippingRates(
  input: unknown,
  countries: readonly { country: string; zones: string[] }[],
  errors: RateError[]
): ShippingRates {
  if (input === null || input === undefined) return {};
  if (!isRecord(input)) {
    errors.push({ path: 'rates', code: 'invalid_number' });
    return {};
  }
  const result: ShippingRates = {};
  for (const [key, value] of Object.entries(input)) {
    const country = key.toUpperCase();
    const path = `rates.${country}`;
    const entry = countries.find((c) => c.country === country);
    if (!entry) {
      errors.push({ path, code: 'invalid_country' });
      continue;
    }
    if (Array.isArray(value)) {
      // A bare bracket list is the country's base rate (the shape before zones).
      result[country] = perZone({ base: normalizeBrackets(value, `${path}.base`, errors), zones: {} }, entry.zones);
      continue;
    }
    if (!isRecord(value)) {
      errors.push({ path, code: 'invalid' });
      continue;
    }
    const base =
      value.base === null || value.base === undefined ? null : normalizeBrackets(value.base, `${path}.base`, errors);
    const zones: Record<string, ZoneRate> = {};
    if (value.zones !== undefined && value.zones !== null) {
      if (!isRecord(value.zones)) errors.push({ path: `${path}.zones`, code: 'invalid' });
      else
        for (const [zone, raw] of Object.entries(value.zones)) {
          const zonePath = `${path}.zones.${zone}`;
          if (!entry.zones.includes(zone)) {
            errors.push({ path: zonePath, code: 'invalid_zone' });
            continue;
          }
          const rate = normalizeZoneRate(raw, zonePath, errors);
          if (rate) zones[zone] = rate;
        }
    }
    const rates = perZone({ base, zones }, entry.zones);
    if (rates.base === null && !Object.values(rates.zones).some((z) => z.mode === 'CUSTOM')) {
      errors.push({ path: entry.zones.length ? path : `${path}.base`, code: 'required' });
    }
    result[country] = rates;
  }
  return result;
}

const readBrackets = (value: unknown): WeightBracket[] | null => {
  const errors: RateError[] = [];
  const brackets = normalizeBrackets(value, '', errors);
  return errors.length === 0 ? brackets : null;
};

/**
 * Lenient reader for stored rows. Also reads the old market shape: brackets per country become the
 * base, and `PT-ISL` brackets become a CUSTOM rate for Madeira and the Azores.
 */
export function readShippingRates(stored: unknown): ShippingRates {
  if (!isRecord(stored)) return {};
  const result: ShippingRates = {};
  for (const [key, value] of Object.entries(stored)) {
    if (key === OLD_ISLANDS_KEY || !COUNTRY_RE.test(key)) continue;
    if (Array.isArray(value)) {
      const base = readBrackets(value);
      if (base) result[key] = { base, zones: {} };
      continue;
    }
    if (!isRecord(value)) continue;
    const base = value.base === null ? null : readBrackets(value.base);
    if (value.base !== null && base === null) continue;
    const zones: Record<string, ZoneRate> = {};
    if (isRecord(value.zones)) {
      for (const [zone, raw] of Object.entries(value.zones)) {
        if (!isRecord(raw)) continue;
        if (raw.mode === 'OFF') zones[zone] = { mode: 'OFF' };
        else if (raw.mode === 'CUSTOM') {
          const brackets = readBrackets(raw.brackets);
          if (brackets) zones[zone] = { mode: 'CUSTOM', brackets };
        }
      }
    }
    result[key] = { base, zones };
  }
  const islands = Array.isArray(stored[OLD_ISLANDS_KEY]) ? readBrackets(stored[OLD_ISLANDS_KEY]) : null;
  if (islands) {
    const pt = (result.PT ??= { base: null, zones: {} });
    for (const zone of ISLAND_ZONES) pt.zones[zone] ??= { mode: 'CUSTOM', brackets: islands };
  }
  return result;
}

/**
 * Whether the method's price or availability in the country depends on the zone: some configured
 * zone has its own entry, or the country has no base. Only then is the postal code needed.
 */
export function dependsOnZone(rates: CountryRates | undefined, configuredZones: readonly string[]): boolean {
  if (!rates || configuredZones.length === 0) return false;
  return rates.base === null || configuredZones.some((z) => rates.zones[z] !== undefined);
}

export type RateChoice =
  | { ok: true; price: number; zoneRate: 'BASE' | string }
  | {
      ok: false;
      reason: 'COUNTRY' | 'NO_RATE' | 'ZONE_OFF' | 'POSTAL_CODE_REQUIRED' | 'POSTAL_CODE_INVALID' | 'NO_BRACKET';
    };

/** The destination as `selectRate` needs it (see `shippingDestination`). */
type RateDestination = {
  country: string;
  active: boolean;
  zones: string[];
  effectiveZone: string | null;
  resolution: { status: string };
};

/**
 * The rate of one method for one destination and weight (shipping zones design, rules 1–7): the
 * zone's own rate has priority, an unavailable zone excludes the method, a missing or invalid postal
 * code never falls back to the base when the zone matters, and a rate without a fitting bracket never
 * falls back to a cheaper one.
 */
export function selectRate(rates: ShippingRates, dest: RateDestination, grams: number): RateChoice {
  if (!dest.active) return { ok: false, reason: 'COUNTRY' };
  const country = rates[dest.country];
  if (!country) return { ok: false, reason: 'NO_RATE' };
  let brackets: WeightBracket[] | null = country.base;
  let zoneRate: string = 'BASE';
  if (dependsOnZone(country, dest.zones)) {
    const status = dest.resolution.status;
    if (status === 'MISSING_POSTAL_CODE') return { ok: false, reason: 'POSTAL_CODE_REQUIRED' };
    if (status === 'INVALID_POSTAL_CODE' || status === 'UNRESOLVED') return { ok: false, reason: 'POSTAL_CODE_INVALID' };
    const own = dest.effectiveZone ? country.zones[dest.effectiveZone] : undefined;
    if (own?.mode === 'OFF') return { ok: false, reason: 'ZONE_OFF' };
    if (own?.mode === 'CUSTOM') {
      brackets = own.brackets;
      zoneRate = dest.effectiveZone as string;
    }
  }
  if (!brackets) return { ok: false, reason: 'NO_RATE' };
  const price = priceForWeight(brackets, grams);
  return price === null ? { ok: false, reason: 'NO_BRACKET' } : { ok: true, price, zoneRate };
}

/** Only the shipping countries and their configured zones (stale entries dropped). */
export function pruneShippingRates(
  rates: ShippingRates,
  countries: readonly { country: string; zones: string[] }[]
): ShippingRates {
  const out: ShippingRates = {};
  for (const [country, value] of Object.entries(rates)) {
    const entry = countries.find((c) => c.country === country);
    if (!entry) continue;
    out[country] = {
      base: value.base,
      zones: Object.fromEntries(Object.entries(value.zones).filter(([z]) => entry.zones.includes(z))),
    };
  }
  return out;
}

export const ratesUseCountry = (rates: ShippingRates, country: string): boolean => rates[country] !== undefined;

export const ratesUseZone = (rates: ShippingRates, country: string, zone: string): boolean =>
  rates[country]?.zones[zone] !== undefined;

/** A base rate or a CUSTOM zone rate for the country: the method may serve it. */
export const hasAnyRate = (rates: ShippingRates, country: string): boolean => {
  const c = rates[country];
  return !!c && (c.base !== null || Object.values(c.zones).some((z) => z.mode === 'CUSTOM'));
};
