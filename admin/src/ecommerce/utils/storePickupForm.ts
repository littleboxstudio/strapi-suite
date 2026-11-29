import type {
  PickupStoreInput,
  SettingsFieldError,
  StorePickupConfig,
  StorePickupInput,
} from '../settingsTypes';
import {
  draftRatePath,
  draftToManualMethodInput,
  manualMethodToDraft,
  type ManualMethodDraft,
} from './manualMethodForm';

/** The store fields, in form order, with the server's length limits. */
export const STORE_FIELDS = ['name', 'address', 'address2', 'postalCode', 'city'] as const;
export type StoreField = (typeof STORE_FIELDS)[number];

const STORE_FIELD_RULES: Record<StoreField, { max: number; required: boolean }> = {
  name: { max: 120, required: true },
  address: { max: 200, required: true },
  address2: { max: 200, required: false },
  postalCode: { max: 20, required: true },
  city: { max: 100, required: true },
};

/**
 * One store as typed. `key` identifies the row in the list; `id` is null for a new store. `zone`:
 * the zone it belongs to in a country with zones (null: none of the country's zones, or no zones).
 */
export type StoreDraft = { key: string; id: string | null; zone: string | null } & Record<StoreField, string>;

/** The Store pickup modal: edited like a manual method, plus the stores of each country. */
export type StorePickupDraft = ManualMethodDraft & {
  /** Stores per shipping country (only selected ones are saved; deselecting a country asks to drop them). */
  stores: Record<string, StoreDraft[]>;
};

/** Error code per path: `name.<locale>`, `tax`, `rates.<market>…`, `stores.<market>.<i>.<field>`. */
export type StorePickupErrors = Record<string, string>;

let keySeq = 0;
const newKey = () => `new-${++keySeq}`;

export function emptyStoreDraft(): StoreDraft {
  return { key: newKey(), id: null, zone: null, name: '', address: '', address2: '', postalCode: '', city: '' };
}

/** Error code per field of one store (`required`, `too_long`). */
export function validateStoreDraft(store: StoreDraft): Partial<Record<StoreField, string>> {
  const errors: Partial<Record<StoreField, string>> = {};
  STORE_FIELDS.forEach((field) => {
    const value = store[field].trim();
    const rule = STORE_FIELD_RULES[field];
    if (value === '') {
      if (rule.required) errors[field] = 'required';
    } else if (value.length > rule.max) {
      errors[field] = 'too_long';
    }
  });
  return errors;
}

/**
 * Only countries that are still shipping countries (and their configured zones) are kept. A country
 * with zones has no base rate: each zone with stores keeps its rate (or takes the base saved before
 * the zones) and the others are unavailable.
 */
export function storePickupToDraft(
  config: StorePickupConfig,
  localeCodes: string[],
  uiLocale: string,
  markets: string[],
  zonesOf: Record<string, string[]> = {}
): StorePickupDraft {
  const method = manualMethodToDraft({ ...config, active: true }, localeCodes, uiLocale, markets, zonesOf);
  const stores: Record<string, StoreDraft[]> = {};
  Object.entries(config.stores ?? {}).forEach(([market, list]) => {
    if (!markets.includes(market) || !Array.isArray(list)) return;
    stores[market] = list.map((s) => ({
      key: s.id,
      id: s.id,
      zone: s.zone && (zonesOf[market] ?? []).includes(s.zone) ? s.zone : null,
      name: s.name,
      address: s.address,
      address2: s.address2 ?? '',
      postalCode: s.postalCode,
      city: s.city,
    }));
  });
  const draft = { ...method, stores };
  draft.markets.forEach((market) => {
    const zones = zonesOf[market] ?? [];
    if (!zones.length) return;
    const base = method.noBase[market] ? [] : method.brackets[market] ?? [];
    draft.noBase = { ...draft.noBase, [market]: true };
    draft.brackets = { ...draft.brackets, [market]: [] };
    draft.zones = {
      ...draft.zones,
      [market]: Object.fromEntries(
        zones.map((zone) => {
          const own = method.zones[market]?.[zone];
          const hasStores = (stores[market] ?? []).some((st) => st.zone === zone);
          if (hasStores && own?.mode === 'CUSTOM') return [zone, own];
          if (hasStores && !own && base.length) return [zone, { mode: 'CUSTOM' as const, rows: base.map((r) => ({ ...r })) }];
          return [zone, { mode: 'OFF' as const, rows: [] }];
        })
      ),
    };
  });
  return draft;
}

/** The stores of one zone of a country (null: those in none of its zones), with their index. */
export function storesOfZone(
  draft: StorePickupDraft,
  market: string,
  zone: string | null
): { index: number; store: StoreDraft }[] {
  return (draft.stores[market] ?? [])
    .map((store, index) => ({ index, store }))
    .filter(({ store }) => store.zone === zone);
}

/**
 * The draft as saved: in a country with zones, no base rate; a zone with stores is priced (a zone
 * that just got its first store has no ranges yet: `required`), the others unavailable. A country
 * with zones and no store in any of them is left out (not offered).
 */
function zonedRates(draft: StorePickupDraft, zonesOf: Record<string, string[]>): StorePickupDraft {
  let next = draft;
  draft.markets.forEach((market) => {
    const zones = zonesOf[market] ?? [];
    if (!zones.length) return;
    const stores = draft.stores[market] ?? [];
    if (!stores.some((st) => st.zone !== null && zones.includes(st.zone))) {
      next = { ...next, markets: next.markets.filter((m) => m !== market) };
      return;
    }
    next = {
      ...next,
      noBase: { ...next.noBase, [market]: true },
      zones: {
        ...next.zones,
        [market]: Object.fromEntries(
          zones.map((zone) => {
            const own = draft.zones[market]?.[zone];
            if (!stores.some((st) => st.zone === zone)) return [zone, { mode: 'OFF' as const, rows: [] }];
            return [zone, own?.mode === 'CUSTOM' ? own : { mode: 'CUSTOM' as const, rows: [] }];
          })
        ),
      },
    };
  });
  return next;
}

/**
 * Validates the draft like a manual method without required markets, and the stores of the
 * selected markets (the only ones sent). Returns the PUT body only when there are no errors.
 */
export function draftToStorePickup(
  draft: StorePickupDraft,
  defaultLocale: string,
  zonesOf: Record<string, string[]> = {}
): { config?: StorePickupInput; errors: StorePickupErrors } {
  const { input, errors } = draftToManualMethodInput(zonedRates(draft, zonesOf), defaultLocale, {
    marketsRequired: false,
  });
  const stores: Record<string, PickupStoreInput[]> = {};
  draft.markets.forEach((market) => {
    const list = draft.stores[market] ?? [];
    if (list.length === 0) return;
    const zoned = (zonesOf[market] ?? []).length > 0;
    stores[market] = list.map((store, i) => {
      Object.entries(validateStoreDraft(store)).forEach(([field, code]) => {
        errors[`stores.${market}.${i}.${field}`] = code;
      });
      if (zoned && store.zone === null && !errors[`stores.${market}.${i}.postalCode`]) {
        errors[`stores.${market}.${i}.postalCode`] = 'outside_zones';
      }
      return {
        ...(store.id ? { id: store.id } : {}),
        name: store.name.trim(),
        address: store.address.trim(),
        address2: store.address2.trim() || null,
        postalCode: store.postalCode.trim(),
        city: store.city.trim(),
        ...(zoned ? { zone: store.zone } : {}),
      };
    });
  });
  if (!input || Object.keys(errors).length) return { errors };
  return {
    errors,
    config: { name: input.name ?? {}, tax: input.tax ?? 0, rates: input.rates ?? {}, stores },
  };
}

/** Selected markets without any store: they are not offered (warned in the modal). */
export function marketsWithoutStores(draft: StorePickupDraft): string[] {
  return draft.markets.filter((m) => (draft.stores[m] ?? []).length === 0);
}

/**
 * The stores lost when the selected markets become `next`: those of each deselected market, in
 * the order of the selected markets (the modal asks before removing them).
 */
export function storesOfRemovedMarkets(
  draft: StorePickupDraft,
  next: string[]
): { market: string; store: StoreDraft }[] {
  return draft.markets
    .filter((m) => !next.includes(m))
    .flatMap((market) => (draft.stores[market] ?? []).map((store) => ({ market, store })));
}

/** A copy without the stores of `markets`. */
export function withoutMarketStores(draft: StorePickupDraft, markets: string[]): StorePickupDraft {
  return {
    ...draft,
    stores: Object.fromEntries(Object.entries(draft.stores).filter(([m]) => !markets.includes(m))),
  };
}

/** The shipping countries with a rate and their store count, in the order of the shipping countries. */
export function storePickupSummary(
  config: StorePickupConfig,
  markets: string[]
): { market: string; stores: number }[] {
  const hasRate = (code: string) => {
    const r = config.rates[code] as unknown;
    if (Array.isArray(r)) return true;
    const c = config.rates[code];
    return !!c && (c.base !== null || Object.values(c.zones ?? {}).some((z) => z.mode === 'CUSTOM'));
  };
  return markets
    .filter(hasRate)
    .map((market) => ({ market, stores: (config.stores[market] ?? []).length }));
}

/** Server errors keyed like the form errors (same paths); first error per path wins. */
export function storePickupErrorMap(errors: SettingsFieldError[]): StorePickupErrors {
  const map: StorePickupErrors = {};
  errors.forEach(({ path, code }) => {
    const key = draftRatePath(path);
    if (!(key in map)) map[key] = code;
  });
  return map;
}

/** A copy without the errors of `market`'s stores (their indexes change when one is removed). */
export function withoutStoreErrors(errors: StorePickupErrors, market: string): StorePickupErrors {
  const prefix = `stores.${market}`;
  return Object.fromEntries(
    Object.entries(errors).filter(([path]) => path !== prefix && !path.startsWith(`${prefix}.`))
  );
}
