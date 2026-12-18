import { hasAnyRate, normalizeShippingRates, readShippingRates, type ShippingRates } from './shippingRates';
import type { ShippingCountry } from './shippingCountries';

/**
 * CTT Expresso services (spec 3): each one has its own customer-facing name, VAT rate, CTT product
 * code and rate table (rates per shipping country and zone, as manual methods and DPD services).
 * They live in the `ctt-expresso` integration config under `services`; a country with no rates has
 * no such service. The point services serve only Portugal.
 */
export const CTT_EXPRESSO_ID = 'ctt-expresso';

export type CttServiceId =
  | 'EM_2_DIAS'
  | 'PARA_AMANHA'
  | 'EM_2_DIAS_PONTO'
  | 'PARA_AMANHA_PONTO'
  | 'EMS_ECONOMY'
  | 'EMS_INTERNACIONAL';

export type CttService = {
  active: boolean;
  name: Record<string, string>;
  tax: number;
  productCode: string;
  rates: ShippingRates;
};

export type CttServices = Record<CttServiceId, CttService>;

export type FieldError = { path: string; code: string };

export const CTT_SERVICE_IDS: readonly CttServiceId[] = [
  'EM_2_DIAS',
  'PARA_AMANHA',
  'EM_2_DIAS_PONTO',
  'PARA_AMANHA_PONTO',
  'EMS_ECONOMY',
  'EMS_INTERNACIONAL',
];

export const CTT_POINT_SERVICE_IDS: readonly CttServiceId[] = ['EM_2_DIAS_PONTO', 'PARA_AMANHA_PONTO'];

const service = (productCode: string, en: string, pt: string): CttService => ({
  active: false,
  name: { en, pt },
  tax: 23,
  productCode,
  rates: {},
});

export const CTT_SERVICE_DEFAULTS: CttServices = {
  EM_2_DIAS: service('EMSF057.01', 'In 2 Days', 'Em 2 Dias'),
  PARA_AMANHA: service('EMSF056.01', 'Next Day', 'Para Amanhã'),
  EM_2_DIAS_PONTO: service('EMSF057.01', 'In 2 Days – CTT Point', 'Em 2 Dias – Ponto CTT'),
  PARA_AMANHA_PONTO: service('EMSF056.01', 'Next Day – CTT Point', 'Para Amanhã – Ponto CTT'),
  EMS_ECONOMY: service('ENCF008.02', 'EMS Economy', 'EMS Economy'),
  EMS_INTERNACIONAL: service('EMSF001.02', 'EMS International', 'EMS Internacional'),
};

export const CTT_PRODUCT_CODE_MAX = 20;

/** The only country the point services serve. */
export const CTT_POINT_COUNTRIES: readonly string[] = ['PT'];

export const isCttServiceId = (v: unknown): v is CttServiceId =>
  typeof v === 'string' && (CTT_SERVICE_IDS as readonly string[]).includes(v);

export const isCttPointService = (id: string): boolean => (CTT_POINT_SERVICE_IDS as readonly string[]).includes(id);

/** The shipping countries a service may have rates for: the point services only Portugal. */
export function cttServiceCountries(id: CttServiceId, countries: readonly ShippingCountry[]): ShippingCountry[] {
  return isCttPointService(id) ? countries.filter((c) => CTT_POINT_COUNTRIES.includes(c.country)) : [...countries];
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const defaults = (id: CttServiceId): CttService => ({
  ...CTT_SERVICE_DEFAULTS[id],
  name: { ...CTT_SERVICE_DEFAULTS[id].name },
  rates: {},
});

const allDefaults = (): CttServices =>
  Object.fromEntries(CTT_SERVICE_IDS.map((id) => [id, defaults(id)])) as CttServices;

/** Trimmed non-empty names; none at all falls back to the default names. */
const readNames = (value: unknown, id: CttServiceId): Record<string, string> => {
  const name: Record<string, string> = {};
  if (isRecord(value)) {
    for (const [locale, text] of Object.entries(value)) {
      if (typeof text === 'string' && text.trim() !== '') name[locale] = text.trim();
    }
  }
  return Object.keys(name).length ? name : { ...CTT_SERVICE_DEFAULTS[id].name };
};

/**
 * Validates the services sent by the admin. A missing service keeps its defaults; rate errors use
 * the manual-method codes under `services.<ID>.rates.<country>…` (point services: only Portugal).
 * The CTT product code is editable (default from the table; production may use others): a trimmed
 * non-empty string of at most 20 characters. Only `active: true` activates a service.
 */
export function normalizeCttServices(
  input: unknown,
  countries: readonly ShippingCountry[],
  errors: FieldError[]
): CttServices {
  const result = allDefaults();
  if (input === null || input === undefined) return result;
  if (!isRecord(input)) {
    errors.push({ path: 'services', code: 'invalid_number' });
    return result;
  }
  for (const id of CTT_SERVICE_IDS) {
    const raw = input[id];
    if (raw === undefined || raw === null) continue;
    const at = `services.${id}`;
    if (!isRecord(raw)) {
      errors.push({ path: at, code: 'invalid_number' });
      continue;
    }
    const tax = raw.tax ?? CTT_SERVICE_DEFAULTS[id].tax;
    if (typeof tax !== 'number' || !Number.isFinite(tax)) errors.push({ path: `${at}.tax`, code: 'invalid_number' });
    else if (tax < 0 || tax > 100) errors.push({ path: `${at}.tax`, code: 'out_of_range' });

    const rawCode = raw.productCode ?? CTT_SERVICE_DEFAULTS[id].productCode;
    const productCode = typeof rawCode === 'string' ? rawCode.trim() : '';
    if (productCode === '') errors.push({ path: `${at}.productCode`, code: 'required' });
    else if (productCode.length > CTT_PRODUCT_CODE_MAX) errors.push({ path: `${at}.productCode`, code: 'too_long' });

    const rateErrors: FieldError[] = [];
    const rates = normalizeShippingRates(raw.rates, cttServiceCountries(id, countries), rateErrors);
    errors.push(...rateErrors.map((e) => ({ ...e, path: `${at}.${e.path}` })));

    result[id] = {
      active: raw.active === true,
      name: readNames(raw.name, id),
      tax: typeof tax === 'number' ? tax : CTT_SERVICE_DEFAULTS[id].tax,
      productCode: productCode !== '' ? productCode : CTT_SERVICE_DEFAULTS[id].productCode,
      rates,
    };
  }
  return result;
}

/** Lenient reader for the stored config: invalid parts fall back to the defaults. */
export function readCttServices(stored: unknown): CttServices {
  const result = allDefaults();
  if (!isRecord(stored)) return result;
  for (const id of CTT_SERVICE_IDS) {
    const raw = stored[id];
    if (!isRecord(raw)) continue;
    const tax = typeof raw.tax === 'number' && Number.isFinite(raw.tax) ? raw.tax : CTT_SERVICE_DEFAULTS[id].tax;
    const allowed = (c: string) => !isCttPointService(id) || CTT_POINT_COUNTRIES.includes(c);
    const rates = Object.fromEntries(Object.entries(readShippingRates(raw.rates)).filter(([c]) => allowed(c)));
    result[id] = {
      active: raw.active === true,
      name: readNames(raw.name, id),
      tax,
      productCode:
        typeof raw.productCode === 'string' && raw.productCode.trim() !== ''
          ? raw.productCode.trim()
          : CTT_SERVICE_DEFAULTS[id].productCode,
      rates,
    };
  }
  return result;
}

/** What activating the integration still needs: an active service. */
export const anyCttServiceActive = (services: CttServices): boolean =>
  CTT_SERVICE_IDS.some((id) => services[id].active);

export function cttActivationIssues(services: CttServices): FieldError[] {
  return anyCttServiceActive(services) ? [] : [{ path: 'services', code: 'NO_ACTIVE_SERVICE' }];
}

/** Active shipping countries some active service may serve (a base or a specific zone rate), in their order. */
export function cttServedCountries(services: CttServices, countries: readonly ShippingCountry[]): string[] {
  return countries
    .filter((c) => c.active && CTT_SERVICE_IDS.some((id) => services[id].active && hasAnyRate(services[id].rates, c.country)))
    .map((c) => c.country);
}

/** Every CTT credential a shipment needs, whether the integration is active or not. */
const CTT_CREDENTIALS = ['baseUrl', 'clientId', 'contractId'] as const;
const CTT_SECRETS = ['authenticationId', 'userId'] as const;

export const hasCttCredentials = (rt: { config: Record<string, unknown>; secrets: Record<string, string> }): boolean =>
  CTT_CREDENTIALS.every((k) => typeof rt.config?.[k] === 'string' && (rt.config[k] as string).trim() !== '') &&
  CTT_SECRETS.every((k) => typeof rt.secrets?.[k] === 'string' && rt.secrets[k].trim() !== '');
