import { catalogRegion } from './geo/catalog';
import { resolveAddress, type GeoResolution } from './geo/resolve';

/**
 * Where the store ships (setting `shippingCountries`): ISO countries, each active or not, with the
 * catalog zones the admin chose for it (none = whole territory). Zones only decide shipping
 * availability and prices; addresses, VAT and invoicing keep the ISO country.
 */
export type ShippingCountry = { country: string; active: boolean; zones: string[] };

export const DEFAULT_SHIPPING_COUNTRIES: ShippingCountry[] = [{ country: 'PT', active: true, zones: [] }];

type Issue = { path: string; code: string };

// CLDR region codes that are not countries (groupings, pseudo-locales, "Unknown Region").
const NON_COUNTRY_REGIONS = new Set(['EU', 'EZ', 'UN', 'QO', 'XA', 'XB', 'ZZ']);
let regionNames: Intl.DisplayNames | null = null;

/** An ISO 3166-1 alpha-2 country code (upper case). */
export const isCountry = (v: unknown): v is string => {
  if (typeof v !== 'string' || !/^[A-Z]{2}$/.test(v) || NON_COUNTRY_REGIONS.has(v)) return false;
  regionNames ??= new Intl.DisplayNames(['en'], { type: 'region', fallback: 'none' });
  try {
    return regionNames.of(v) !== undefined;
  } catch {
    return false;
  }
};

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** A catalog zone of `country`. */
export const isZoneOf = (zone: unknown, country: string): zone is string =>
  typeof zone === 'string' && catalogRegion(zone)?.country === country;

/** Validates the admin's list; errors under `shippingCountries.<i>…`. */
export function normalizeShippingCountries(input: unknown, errors: Issue[]): ShippingCountry[] {
  const path = 'shippingCountries';
  if (!Array.isArray(input)) {
    errors.push({ path, code: 'invalid' });
    return [];
  }
  if (input.length === 0) errors.push({ path, code: 'required' });
  const out: ShippingCountry[] = [];
  const seen = new Set<string>();
  input.forEach((raw, i) => {
    const at = `${path}.${i}`;
    if (!isRecord(raw)) {
      errors.push({ path: at, code: 'invalid' });
      return;
    }
    const country = typeof raw.country === 'string' ? raw.country.trim().toUpperCase() : '';
    if (!isCountry(country)) {
      errors.push({ path: `${at}.country`, code: 'invalid_country' });
      return;
    }
    if (seen.has(country)) {
      errors.push({ path: `${at}.country`, code: 'duplicate' });
      return;
    }
    seen.add(country);
    let active = true;
    if (raw.active !== undefined) {
      if (typeof raw.active !== 'boolean') errors.push({ path: `${at}.active`, code: 'invalid' });
      else active = raw.active;
    }
    const zones: string[] = [];
    if (raw.zones !== undefined && raw.zones !== null) {
      if (!Array.isArray(raw.zones)) errors.push({ path: `${at}.zones`, code: 'invalid' });
      else
        raw.zones.forEach((zone, j) => {
          if (!isZoneOf(zone, country)) errors.push({ path: `${at}.zones.${j}`, code: 'invalid_zone' });
          else if (zones.includes(zone)) errors.push({ path: `${at}.zones.${j}`, code: 'duplicate' });
          else zones.push(zone);
        });
    }
    out.push({ country, active, zones });
  });
  return out;
}

/** Lenient reader for the stored setting: keeps what is valid. */
export function readShippingCountries(stored: unknown): ShippingCountry[] {
  if (!Array.isArray(stored)) return [];
  const out: ShippingCountry[] = [];
  for (const raw of stored) {
    if (!isRecord(raw) || !isCountry(raw.country) || out.some((c) => c.country === raw.country)) continue;
    const country = raw.country as string;
    const zones = Array.isArray(raw.zones)
      ? [...new Set(raw.zones.filter((z): z is string => isZoneOf(z, country)))]
      : [];
    out.push({ country, active: raw.active !== false, zones });
  }
  return out;
}

/** An address seen by shipping: its country's settings and the zone that decides its rates. */
export type ShippingDestination = {
  country: string;
  postalCode: string | null;
  /** A shipping country of the store. */
  known: boolean;
  active: boolean;
  /** The zones configured for the country. */
  zones: string[];
  resolution: GeoResolution;
  /** The resolved region when it is one of `zones`; null = rest of the country (the base rate). */
  effectiveZone: string | null;
};

export function shippingDestination(
  countries: readonly ShippingCountry[],
  country: string,
  postalCode?: string | null
): ShippingDestination {
  const code = String(country ?? '').trim().toUpperCase();
  const entry = countries.find((c) => c.country === code);
  const resolution = resolveAddress({ countryCode: code, postalCode });
  const zones = entry?.zones ?? [];
  const effectiveZone = resolution.regionId && zones.includes(resolution.regionId) ? resolution.regionId : null;
  return {
    country: code,
    postalCode: resolution.postalCode,
    known: !!entry,
    active: !!entry?.active,
    zones,
    resolution,
    effectiveZone,
  };
}

/** A country's name in `locale`, in English when Intl does not know the locale, else the code. */
export const countryName = (code: string, locale: string): string => {
  for (const tag of [locale, 'en']) {
    try {
      const name = new Intl.DisplayNames([tag], { type: 'region', fallback: 'none' }).of(code);
      if (name) return name;
    } catch {
      // An invalid locale tag: try the next one.
    }
  }
  return code;
};

/**
 * The storefront's destinations: the active shipping countries, named in `locale` and sorted by
 * name. `shipping` = at least one active method may serve the country (`shippable`); the address
 * and the cart still decide each quote. Zones never appear: the customer only picks a country.
 */
export function storefrontCountries(
  countries: readonly ShippingCountry[],
  shippable: ReadonlySet<string>,
  locale: string
): { code: string; name: string; shipping: boolean }[] {
  const list = countries
    .filter((c) => c.active)
    .map((c) => ({ code: c.country, name: countryName(c.country, locale), shipping: shippable.has(c.country) }));
  let collator: Intl.Collator;
  try {
    collator = new Intl.Collator(locale);
  } catch {
    collator = new Intl.Collator('en');
  }
  return list.sort((a, b) => collator.compare(a.name, b.name));
}
