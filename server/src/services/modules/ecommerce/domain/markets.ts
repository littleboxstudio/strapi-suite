/**
 * Market codes (DPD Portugal spec 8): a store market is an ISO country, or `PT-ISL` (Portugal -
 * Ilhas: Azores and Madeira). The market only decides shipping prices and availability; addresses,
 * VAT and invoicing keep the ISO country.
 */

/** The only market that is not a country: PT addresses whose postcode starts with 9. */
export const ISLANDS_MARKET = 'PT-ISL';

// CLDR region codes that are not countries (groupings, pseudo-locales, "Unknown Region").
const NON_COUNTRY_REGIONS = new Set(['EU', 'EZ', 'UN', 'QO', 'XA', 'XB', 'ZZ']);
let regionNames: Intl.DisplayNames | null = null;

/** An ISO 3166-1 alpha-2 country code (upper case). */
export const isCountry = (v: unknown): boolean => {
  if (typeof v !== 'string' || !/^[A-Z]{2}$/.test(v) || NON_COUNTRY_REGIONS.has(v)) return false;
  regionNames ??= new Intl.DisplayNames(['en'], { type: 'region', fallback: 'none' });
  try {
    return regionNames.of(v) !== undefined;
  } catch {
    return false;
  }
};

/** An ISO country code, or `PT-ISL`. */
export function isMarketCode(code: string): boolean {
  return code === ISLANDS_MARKET || isCountry(code);
}

/**
 * The market of an address. A PT postcode starting with 9 is `PT-ISL` only when the store sells to
 * `PT-ISL`; without it the islands stay in `PT`, as before the market existed.
 */
export function marketOf(
  country: string,
  postalCode: string | null | undefined,
  storeMarkets: readonly string[]
): string {
  if (
    country === 'PT' &&
    String(postalCode ?? '').replace(/\D/g, '').startsWith('9') &&
    storeMarkets.includes(ISLANDS_MARKET)
  ) {
    return ISLANDS_MARKET;
  }
  return country;
}

/** The address country of a market: `PT` for `PT-ISL`, the market itself otherwise. */
export function marketCountry(market: string): string {
  return market === ISLANDS_MARKET ? 'PT' : market;
}

export type StorefrontMarkets = {
  /** Address countries (ISO), each once, named in the locale, sorted by name. */
  countries: { code: string; name: string; shipping: boolean }[];
  /** The store markets in their configured order, with their address country. */
  markets: { code: string; country: string; shipping: boolean }[];
};

/** A country's name in `locale`, in English when Intl does not know the locale, else the code. */
const countryName = (code: string, locale: string): string => {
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
 * What the storefront needs to offer destinations: the markets (with their address country) and
 * the address countries. `shipping` is true when at least one active shipping method serves the
 * market (for a country: any of its markets); weight brackets still decide each quote.
 */
export function storefrontMarkets(
  storeMarkets: readonly string[],
  shippable: ReadonlySet<string>,
  locale: string
): StorefrontMarkets {
  const markets = storeMarkets.map((code) => ({
    code,
    country: marketCountry(code),
    shipping: shippable.has(code),
  }));
  const byCountry = new Map<string, boolean>();
  for (const m of markets) byCountry.set(m.country, (byCountry.get(m.country) ?? false) || m.shipping);
  const countries = [...byCountry].map(([code, shipping]) => ({ code, name: countryName(code, locale), shipping }));
  let collator: Intl.Collator;
  try {
    collator = new Intl.Collator(locale);
  } catch {
    collator = new Intl.Collator('en');
  }
  countries.sort((a, b) => collator.compare(a.name, b.name));
  return { countries, markets };
}
