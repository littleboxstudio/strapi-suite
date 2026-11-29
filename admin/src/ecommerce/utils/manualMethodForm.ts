import type {
  CountryRates,
  ManualMethod,
  ManualMethodInput,
  SettingsFieldError,
  ShippingRates,
  WeightBracket,
  ZoneRate,
} from '../settingsTypes';
import { MAX_MONEY_CENTS, parseMoneyToCents } from './money';
import { TAX_OTHER, TAX_PRESETS, centsToText, parseDecimal } from './variantDraft';

/** One weight bracket as typed: `upTo` in kg (`''` = no limit, last row only), `price` in euros. */
export type BracketDraft = { upTo: string; price: string };

/** A configured zone's own rate: specific ranges, or unavailable. Inherit = no entry. */
export type ZoneDraft = { mode: 'CUSTOM' | 'OFF'; rows: BracketDraft[] };

/** What the manual method modal edits: numbers kept as typed text until saved. */
export type ManualMethodDraft = {
  names: Record<string, string>;
  /** Shipping countries the method ships to, in the order chosen (country codes). */
  markets: string[];
  /** The base weight ranges per selected country. */
  brackets: Record<string, BracketDraft[]>;
  /** Countries without a base rate: the method serves only their zones with a specific rate. */
  noBase: Record<string, boolean>;
  /** Per selected country, the zones with their own rate (specific or unavailable). */
  zones: Record<string, Record<string, ZoneDraft>>;
  taxChoice: string;
  taxOther: string;
  active: boolean;
};

/** Error code per path: `name.<locale>`, `markets`, `rates.<CC>.<i>.upTo|price`, `tax`. */
export type ManualMethodErrors = Record<string, string>;

export const newBracketRows = (): BracketDraft[] => [{ upTo: '', price: '' }];

export function emptyManualMethodDraft(localeCodes: string[]): ManualMethodDraft {
  return {
    names: Object.fromEntries(localeCodes.map((code) => [code, ''])),
    markets: [],
    brackets: {},
    noBase: {},
    zones: {},
    taxChoice: String(TAX_PRESETS[0]),
    taxOther: '',
    active: true,
  };
}

const kgToText = (kg: number, uiLocale: string) =>
  new Intl.NumberFormat(uiLocale, { maximumFractionDigits: 3, useGrouping: false }).format(kg);

const isRecord = (v: unknown): v is Record<string, any> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** A stored country rate: the current `{ base, zones }`, or a bare bracket list (saved before zones). */
function readCountryRates(value: unknown): CountryRates | null {
  if (Array.isArray(value)) return { base: value as WeightBracket[], zones: {} };
  if (!isRecord(value) || !('base' in value)) return null;
  const base = Array.isArray(value.base) ? (value.base as WeightBracket[]) : null;
  const zones: Record<string, ZoneRate> = {};
  if (isRecord(value.zones)) {
    for (const [zone, rate] of Object.entries(value.zones)) {
      if (isRecord(rate) && rate.mode === 'OFF') zones[zone] = { mode: 'OFF' };
      else if (isRecord(rate) && rate.mode === 'CUSTOM' && Array.isArray(rate.brackets)) {
        zones[zone] = { mode: 'CUSTOM', brackets: rate.brackets as WeightBracket[] };
      }
    }
  }
  return { base, zones };
}

const toRows = (brackets: WeightBracket[], uiLocale: string): BracketDraft[] =>
  brackets.map((b) => ({
    upTo: b.upTo === null ? '' : kgToText(b.upTo, uiLocale),
    price: centsToText(b.price, uiLocale),
  }));

/**
 * Only the countries that are still shipping countries, and only their configured zones (`zonesOf`);
 * stale entries in the stored rates are dropped. A country with zones has no base rate: every zone
 * gets its own rate or is unavailable (a zone that used the base saved before the zones gets it).
 */
export function manualMethodToDraft(
  method: Pick<ManualMethod, 'name' | 'rates' | 'tax' | 'active'>,
  localeCodes: string[],
  uiLocale: string,
  markets: string[],
  zonesOf: Record<string, string[]> = {}
): ManualMethodDraft {
  const preset = TAX_PRESETS.includes(method.tax);
  const stored: [string, CountryRates][] = Object.entries(method.rates ?? {})
    .filter(([code]) => markets.includes(code))
    .map(([code, value]) => [code, readCountryRates(value)] as [string, CountryRates | null])
    .filter((entry): entry is [string, CountryRates] => entry[1] !== null);
  const zoned = (code: string) => (zonesOf[code] ?? []).length > 0;
  const zoneDraft = (rate: ZoneRate | undefined, base: WeightBracket[] | null): ZoneDraft => {
    if (rate?.mode === 'CUSTOM') return { mode: 'CUSTOM', rows: toRows(rate.brackets, uiLocale) };
    if (!rate && base) return { mode: 'CUSTOM', rows: toRows(base, uiLocale) };
    return { mode: 'OFF', rows: [] };
  };
  return {
    names: Object.fromEntries(localeCodes.map((code) => [code, method.name[code] ?? ''])),
    markets: stored.map(([code]) => code),
    brackets: Object.fromEntries(
      stored.map(([code, r]) => [code, r.base && !zoned(code) ? toRows(r.base, uiLocale) : []])
    ),
    noBase: Object.fromEntries(stored.map(([code, r]) => [code, zoned(code) || r.base === null])),
    zones: Object.fromEntries(
      stored.map(([code, r]) => [
        code,
        Object.fromEntries((zonesOf[code] ?? []).map((zone) => [zone, zoneDraft(r.zones[zone], r.base)])),
      ])
    ),
    taxChoice: preset ? String(method.tax) : TAX_OTHER,
    taxOther: preset ? '' : String(method.tax),
    active: method.active,
  };
}

/** A newly selected country: one empty range, or (with zones) one empty range in each zone. */
export function newMarketRates(
  zones: string[]
): { brackets: BracketDraft[]; noBase: boolean; zones: Record<string, ZoneDraft> } {
  if (!zones.length) return { brackets: newBracketRows(), noBase: false, zones: {} };
  return {
    brackets: [],
    noBase: true,
    zones: Object.fromEntries(zones.map((z) => [z, { mode: 'CUSTOM' as const, rows: newBracketRows() }])),
  };
}

/**
 * Every selected market gets its own copy of `rows` (their current ranges are replaced); in a
 * country priced per zone, each zone with its own rate does (unavailable zones stay so).
 */
export function fillAllMarkets<D extends Pick<ManualMethodDraft, 'markets' | 'brackets' | 'noBase' | 'zones'>>(
  draft: D,
  rows: BracketDraft[]
): D {
  const copy = () => rows.map((b) => ({ ...b }));
  const perZone = (code: string) => !!draft.noBase?.[code] && Object.keys(draft.zones?.[code] ?? {}).length > 0;
  return {
    ...draft,
    brackets: Object.fromEntries(draft.markets.map((code) => [code, perZone(code) ? [] : copy()])),
    zones: {
      ...(draft.zones ?? {}),
      ...Object.fromEntries(
        draft.markets.filter(perZone).map((code) => [
          code,
          Object.fromEntries(
            Object.entries(draft.zones[code]).map(([zone, z]) => [
              zone,
              z.mode === 'CUSTOM' ? { mode: 'CUSTOM' as const, rows: copy() } : z,
            ])
          ),
        ])
      ),
    },
  };
}

/** Kilograms with at most 3 decimals, comma or dot; null when not that shape. */
function parseKg(text: string): number | null {
  const s = text.trim().replace(',', '.');
  return /^\d+(\.\d{1,3})?$/.test(s) ? Number(s) : null;
}

/**
 * Checks one market's ranges: each 'Up to' above the previous one, only the last may be empty
 * (no limit), prices in euros. Errors are keyed `<prefix>.<row>.<upTo|price>`.
 */
export function validateBracketRows(
  rows: BracketDraft[],
  prefix: string
): { brackets: { upTo: number | null; price: number }[]; errors: ManualMethodErrors } {
  const errors: ManualMethodErrors = {};
  let previousGrams = 0;
  const brackets = rows.map((row, i) => {
    const at = `${prefix}.${i}`;
    let upTo: number | null = null;
    if (row.upTo.trim() === '') {
      if (i !== rows.length - 1) errors[`${at}.upTo`] = 'required';
    } else {
      const kg = parseKg(row.upTo);
      if (kg === null) errors[`${at}.upTo`] = 'invalid_number';
      else if (Math.round(kg * 1000) <= previousGrams) errors[`${at}.upTo`] = 'out_of_range';
      else {
        upTo = kg;
        previousGrams = Math.round(kg * 1000);
      }
    }
    const cents = parseMoneyToCents(row.price);
    if (cents === null) errors[`${at}.price`] = 'invalid_number';
    else if (cents > MAX_MONEY_CENTS) errors[`${at}.price`] = 'out_of_range';
    return { upTo, price: cents ?? 0 };
  });
  return { brackets, errors };
}

/**
 * Validates the draft; returns the input only when there are no errors. `marketsRequired: false`
 * accepts a draft without markets (empty rates), as the DPD services do.
 */
export function draftToManualMethodInput(
  draft: ManualMethodDraft,
  defaultLocale: string,
  { marketsRequired = true }: { marketsRequired?: boolean } = {}
): { input?: ManualMethodInput; errors: ManualMethodErrors } {
  const errors: ManualMethodErrors = {};

  const name: Record<string, string> = {};
  Object.entries(draft.names).forEach(([code, text]) => {
    if (text.trim() !== '') name[code] = text.trim();
  });
  if (!name[defaultLocale]) errors[`name.${defaultLocale}`] = 'required';

  const rates: ShippingRates = {};
  if (marketsRequired && draft.markets.length === 0) errors.markets = 'required';
  draft.markets.forEach((code) => {
    // Base ranges (errors keyed `rates.<CC>.<row>…`), unless the country has no base rate.
    let base: WeightBracket[] | null = null;
    if (!draft.noBase?.[code]) {
      const rows = draft.brackets[code] ?? [];
      if (rows.length === 0) errors[`rates.${code}`] = 'required';
      else {
        const result = validateBracketRows(rows, `rates.${code}`);
        base = result.brackets;
        Object.assign(errors, result.errors);
      }
    }
    // Each zone with its own rate (errors keyed `rates.<CC>.zones.<ZONE>…`).
    const zones: Record<string, ZoneRate> = {};
    Object.entries(draft.zones?.[code] ?? {}).forEach(([zone, z]) => {
      if (z.mode === 'OFF') {
        zones[zone] = { mode: 'OFF' };
        return;
      }
      const at = `rates.${code}.zones.${zone}`;
      if (z.rows.length === 0) {
        errors[at] = 'required';
        return;
      }
      const result = validateBracketRows(z.rows, at);
      zones[zone] = { mode: 'CUSTOM', brackets: result.brackets };
      Object.assign(errors, result.errors);
    });
    if (draft.noBase?.[code] && !Object.values(zones).some((z) => z.mode === 'CUSTOM')) {
      errors[`rates.${code}`] = 'required';
    }
    rates[code] = { base, zones };
  });

  const taxText = draft.taxChoice === TAX_OTHER ? draft.taxOther : draft.taxChoice;
  const tax = parseDecimal(taxText);
  if (taxText.trim() === '') errors.tax = 'required';
  else if (tax === null) errors.tax = 'invalid_number';
  else if (tax > 100) errors.tax = 'out_of_range';

  if (Object.keys(errors).length) return { errors };
  return { errors, input: { name, rates, tax: tax as number, active: draft.active } };
}

/** A server rate path keyed like the draft: the base's `rates.<CC>.base…` is `rates.<CC>…`. */
export const draftRatePath = (path: string): string => path.replace(/^((?:[A-Z]+\.)?rates\.[A-Z]{2})\.base(?=\.|$)/, '$1');

/** Server errors keyed like the draft errors; first error per path wins. */
export function manualMethodErrorMap(errors: SettingsFieldError[]): ManualMethodErrors {
  const map: ManualMethodErrors = {};
  errors.forEach(({ path, code }) => {
    const key = draftRatePath(path);
    if (!(key in map)) map[key] = code;
  });
  return map;
}
