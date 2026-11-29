import { catalogRegion, countryRules, normalizePostalCode, type RegionDef } from './catalog';

export type GeoResolution = {
  countryCode: string;
  /** Normalized; null when none was given. */
  postalCode: string | null;
  regionId: string | null;
  subdivisionCode: string | null;
  /**
   * RESOLVED: in one catalog region. NO_ZONES: the country has no catalog zones (the postal code is
   * not needed). MISSING/INVALID_POSTAL_CODE: none, or not in the country's format. UNRESOLVED: well
   * formed but in no region (e.g. an unassigned US ZIP prefix).
   */
  status: 'RESOLVED' | 'NO_ZONES' | 'MISSING_POSTAL_CODE' | 'INVALID_POSTAL_CODE' | 'UNRESOLVED';
};

const matches = (def: RegionDef, key: string): boolean => {
  const m = def.match;
  if ('prefixes' in m) return m.prefixes.some((p) => key.startsWith(p));
  if ('ranges' in m) return m.ranges.some(([from, to]) => key.length === from.length && key >= from && key <= to);
  return false;
};

/** Every non-`rest` region a normalized code matches, plus the `rest` one when none does. */
export function matchingRegions(country: string, postalCode: string): string[] {
  const rules = countryRules(country);
  if (!rules) return [];
  const key = rules.key(postalCode);
  const hits = rules.regions.filter((d) => matches(d, key)).map((d) => d.id);
  if (hits.length) return hits;
  const rest = rules.regions.find((d) => 'rest' in d.match);
  return rest ? [rest.id] : [];
}

/**
 * The catalog region of an address, from its country and postal code only (no I/O, no external
 * service). Pure and deterministic.
 */
export function resolveAddress(input: { countryCode: string; postalCode?: string | null }): GeoResolution {
  const countryCode = String(input.countryCode ?? '').trim().toUpperCase();
  const postalCode = normalizePostalCode(countryCode, input.postalCode);
  const base = { countryCode, postalCode, regionId: null, subdivisionCode: null };
  const rules = countryRules(countryCode);
  if (!rules) return { ...base, status: 'NO_ZONES' };
  if (!postalCode) return { ...base, status: 'MISSING_POSTAL_CODE' };
  if (!rules.pattern.test(postalCode)) return { ...base, status: 'INVALID_POSTAL_CODE' };
  const [regionId] = matchingRegions(countryCode, postalCode);
  if (!regionId) return { ...base, status: 'UNRESOLVED' };
  return { ...base, regionId, subdivisionCode: catalogRegion(regionId)?.subdivision ?? null, status: 'RESOLVED' };
}
