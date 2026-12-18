import type {
  CttPointsStatus,
  CttPointsSyncResult,
  CttService,
  CttServiceId,
  CttServices,
  SettingsFieldError,
} from '../settingsTypes';
import {
  draftRatePath,
  draftToManualMethodInput,
  manualMethodToDraft,
  type ManualMethodDraft,
} from './manualMethodForm';

import { CTT_EXPRESSO_ID } from '../cttTypes';

export { CTT_EXPRESSO_ID };

/** Spec 3.2, in the order of the services table. */
export const CTT_SERVICE_IDS: readonly CttServiceId[] = [
  'EM_2_DIAS',
  'PARA_AMANHA',
  'EM_2_DIAS_PONTO',
  'PARA_AMANHA_PONTO',
  'EMS_ECONOMY',
  'EMS_INTERNACIONAL',
];

export const CTT_POINT_SERVICE_IDS: readonly CttServiceId[] = ['EM_2_DIAS_PONTO', 'PARA_AMANHA_PONTO'];

/** Same limit as the server (`CTT_PRODUCT_CODE_MAX`). */
export const CTT_PRODUCT_CODE_MAX = 20;

/** The countries the CTT point services serve: Portugal (mainland and islands, as zones). */
const POINT_COUNTRIES: readonly string[] = ['PT'];

/** A service draft: a manual-method draft plus the CTT product code. */
export type CttServiceDraft = ManualMethodDraft & { productCode: string };

/** Error code per path: `productCode`, `name.<locale>`, `tax`, `rates.<country>.<i>.upTo|price`. */
export type CttServicesErrors = Record<string, string>;

export const isCttPointService = (id: CttServiceId): boolean => CTT_POINT_SERVICE_IDS.includes(id);

/** The shipping countries a service may have prices for: the point services only Portugal. */
export function cttServiceMarkets(id: CttServiceId, markets: string[]): string[] {
  return isCttPointService(id) ? markets.filter((m) => POINT_COUNTRIES.includes(m)) : markets;
}

export function cttServiceToDraft(
  service: CttService,
  localeCodes: string[],
  uiLocale: string,
  markets: string[],
  zonesOf: Record<string, string[]> = {}
): CttServiceDraft {
  return {
    ...manualMethodToDraft(service, localeCodes, uiLocale, markets, zonesOf),
    productCode: service.productCode ?? '',
  };
}

const productCodeError = (code: string): string | null => {
  if (code === '') return 'required';
  if (code.length > CTT_PRODUCT_CODE_MAX) return 'too_long';
  return null;
};

/**
 * Validates one service like a manual method (no country is required: a service without a rate
 * table serves none) plus the product code (trimmed, required, at most 20 characters).
 */
export function draftToCttService(
  draft: CttServiceDraft,
  defaultLocale: string
): { service?: CttService; errors: CttServicesErrors } {
  const productCode = draft.productCode.trim();
  const codeError = productCodeError(productCode);
  const { input, errors } = draftToManualMethodInput(draft, defaultLocale, {
    marketsRequired: false,
  });
  if (codeError) return { errors: { productCode: codeError, ...errors } };
  if (!input) return { errors };
  return {
    errors,
    service: {
      active: !!input.active,
      name: input.name ?? {},
      tax: input.tax ?? 0,
      productCode,
      rates: input.rates ?? {},
    },
  };
}

export function activeCttServiceCount(services: Record<CttServiceId, { active: boolean }>): number {
  return CTT_SERVICE_IDS.filter((id) => services[id].active).length;
}

/** A copy with one service switched on or off. */
export function withCttServiceActive(
  services: CttServices,
  id: CttServiceId,
  active: boolean
): CttServices {
  return { ...services, [id]: { ...services[id], active } };
}

/**
 * Server errors keyed like the form errors (`services.EM_2_DIAS.productCode` →
 * `EM_2_DIAS.productCode`); other paths (`services`, `config.*`, `secrets.*`) are kept as they
 * are. First error per path wins.
 */
export function cttServicesErrorMap(errors: SettingsFieldError[]): CttServicesErrors {
  const map: CttServicesErrors = {};
  errors.forEach(({ path, code }) => {
    const key = draftRatePath(path.startsWith('services.') ? path.slice('services.'.length) : path);
    if (!(key in map)) map[key] = code;
  });
  return map;
}

const PRODUCT_CODE_ERRORS = ['required', 'too_long'];

/** The message of a service field error (the product code has its own texts). */
export function cttServiceErrorMessageId(path: string, code: string): string {
  if (path === 'productCode') {
    return PRODUCT_CODE_ERRORS.includes(code)
      ? `ecommerce.settings.cttServices.errors.productCode.${code}`
      : 'ecommerce.settings.errors.invalid';
  }
  return `ecommerce.settings.errors.${code}`;
}

/**
 * The message of an activation refused for a module issue (`services` path). The shared
 * NO_ACTIVE_SERVICE text names the DPD services, so CTT has its own.
 */
export function cttModuleIssueMessageId(integrationId: string, code: string): string {
  if (integrationId === CTT_EXPRESSO_ID && code === 'NO_ACTIVE_SERVICE') {
    return 'ecommerce.settings.cttServices.errors.NO_ACTIVE_SERVICE';
  }
  return `ecommerce.settings.errors.${code}`;
}

/** Loja CTT 8, Posto CTT 9, Agente Payshop 3, Cacifo CTT24H 4 (spec 3.1), in this order. */
export const CTT_POINT_TYPES: readonly string[] = ['8', '9', '3', '4'];

/** The `pointTypes` config as a list; blank or missing means every type (the server default). */
export function parseCttPointTypes(value: unknown): string[] {
  if (typeof value !== 'string' || value.trim() === '') return [...CTT_POINT_TYPES];
  const chosen = new Set(value.split(',').map((t) => t.trim()));
  return CTT_POINT_TYPES.filter((t) => chosen.has(t));
}

/** The chosen types as the stored comma list, in the canonical order. */
export function formatCttPointTypes(selected: string[]): string {
  return CTT_POINT_TYPES.filter((t) => selected.includes(t)).join(',');
}

/**
 * CTT checks of the configure form. No point type chosen is refused: a blank value would be saved
 * as "not set", which the server reads as every type.
 */
export function validateCttConfigForm(values: Record<string, unknown>): Record<string, string> {
  const errors: Record<string, string> = {};
  if (formatCttPointTypes(parseCttPointTypesStrict(values.pointTypes)) === '') errors.pointTypes = 'required';
  const url = values.baseUrl;
  // Blank is the required check's; anything else must be safe for the credentials.
  if (typeof url === 'string' && url.trim() !== '' && !isSafeCttUrl(url)) errors.baseUrl = 'invalid';
  return errors;
}

/** `https:` and no user info, as the server's `isSafeCttUrl` (the credentials travel in the envelope). */
export function isSafeCttUrl(url: unknown): boolean {
  if (typeof url !== 'string' || url.trim() === '') return false;
  try {
    const u = new URL(url.trim());
    return u.protocol === 'https:' && !u.username && !u.password && !!u.hostname;
  } catch {
    return false;
  }
}

/** The text of a CTT Expresso field error: its own for the point types and the base URL. */
export function cttFieldErrorId(field: string, code: string): string {
  if (field === 'pointTypes' && code === 'required') return 'ecommerce.settings.ctt.pointTypes.required';
  if (field === 'baseUrl' && code === 'invalid') return 'ecommerce.settings.ctt.baseUrl.invalid';
  return `ecommerce.settings.errors.${code}`;
}

/** Like `parseCttPointTypes`, but blank stays empty (the form's own value). */
const parseCttPointTypesStrict = (value: unknown): string[] =>
  typeof value === 'string' && value.trim() !== '' ? parseCttPointTypes(value) : [];

/**
 * The validation generator only runs against the sandbox over TLS (`https://*.qa.ctt.pt`, no user
 * info, no trailing dot), as the server does.
 */
export function isCttSandboxUrl(url: unknown): boolean {
  if (!isSafeCttUrl(url)) return false;
  try {
    return new URL((url as string).trim()).hostname.toLowerCase().endsWith('.qa.ctt.pt');
  } catch {
    return false;
  }
}

/** The server answered 409 `{ alreadyRunning: true }`: another validation run is in progress. */
export function isCttValidationRunning(err: unknown): boolean {
  return (err as any)?.response?.data?.error?.details?.alreadyRunning === true;
}

/**
 * The downloaded zip's name (its content goes to `~/Downloads/comprovantes-ctt/`), dated in Lisbon
 * as the server's `Content-Disposition`.
 */
export function cttValidationFilename(now: Date = new Date()): string {
  const day = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Lisbon',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
  return `comprovantes-ctt-${day}.zip`;
}

/** The status line of the points copy; the component formats `syncedAt`. */
export function cttPointsStatusMessage(
  status: CttPointsStatus
): { id: string; values: Record<string, number>; syncedAt?: string } {
  if (!status.count || !status.syncedAt) return { id: 'ecommerce.settings.ctt.points.never', values: {} };
  return {
    id: 'ecommerce.settings.ctt.points.status',
    values: { count: status.count },
    syncedAt: status.syncedAt,
  };
}

/** The notification after "Atualizar pontos". */
export function cttPointsSyncNotice(result: CttPointsSyncResult): {
  id: string;
  values: Record<string, number>;
  type: 'success' | 'warning';
} {
  if ('alreadyRunning' in result && result.alreadyRunning) {
    return { id: 'ecommerce.settings.ctt.points.alreadyRunning', values: {}, type: 'warning' };
  }
  return {
    id: 'ecommerce.settings.ctt.points.synced',
    values: { count: (result as { count: number }).count },
    type: 'success',
  };
}

const CTT_SETTINGS_ERRORS = [
  'CTT_POINTS_SYNC_FAILED',
  'CARRIER_NOT_CONFIGURED',
  'CTT_SANDBOX_ONLY',
  'CTT_REQUEST_FAILED',
];

/**
 * A failed points sync or validation run: the message id (`fallback` for other errors) and CTT's
 * own messages (`details`, Ruling 4), joined, or null.
 */
export function cttSettingsError(err: unknown, fallback: string): { id: string; detail: string | null } {
  const error = (err as any)?.response?.data?.error;
  const code = error?.details?.code;
  const id =
    typeof code === 'string' && CTT_SETTINGS_ERRORS.includes(code)
      ? `ecommerce.settings.ctt.errors.${code}`
      : fallback;
  const raw: unknown[] = Array.isArray(error?.details?.details) ? error.details.details : [];
  const messages = raw.map((d) => (typeof d === 'string' ? d.trim() : '')).filter((d) => d !== '');
  return { id, detail: messages.length ? messages.join('; ') : null };
}
