import type {
  CustomerAccountsMode,
  SettingsErrorCode,
  SettingsFieldError,
  StoreSettings,
  StoreSettingsInput,
} from '../settingsTypes';
import { DEFAULT_CURRENCY, STORE_CURRENCIES } from './money';

/** ISO 3166-1 alpha-2 country codes. */
export const COUNTRY_CODES = [
  'AD', 'AE', 'AF', 'AG', 'AI', 'AL', 'AM', 'AO', 'AQ', 'AR', 'AS', 'AT', 'AU', 'AW', 'AX', 'AZ',
  'BA', 'BB', 'BD', 'BE', 'BF', 'BG', 'BH', 'BI', 'BJ', 'BL', 'BM', 'BN', 'BO', 'BQ', 'BR', 'BS',
  'BT', 'BV', 'BW', 'BY', 'BZ', 'CA', 'CC', 'CD', 'CF', 'CG', 'CH', 'CI', 'CK', 'CL', 'CM', 'CN',
  'CO', 'CR', 'CU', 'CV', 'CW', 'CX', 'CY', 'CZ', 'DE', 'DJ', 'DK', 'DM', 'DO', 'DZ', 'EC', 'EE',
  'EG', 'EH', 'ER', 'ES', 'ET', 'FI', 'FJ', 'FK', 'FM', 'FO', 'FR', 'GA', 'GB', 'GD', 'GE', 'GF',
  'GG', 'GH', 'GI', 'GL', 'GM', 'GN', 'GP', 'GQ', 'GR', 'GS', 'GT', 'GU', 'GW', 'GY', 'HK', 'HM',
  'HN', 'HR', 'HT', 'HU', 'ID', 'IE', 'IL', 'IM', 'IN', 'IO', 'IQ', 'IR', 'IS', 'IT', 'JE', 'JM',
  'JO', 'JP', 'KE', 'KG', 'KH', 'KI', 'KM', 'KN', 'KP', 'KR', 'KW', 'KY', 'KZ', 'LA', 'LB', 'LC',
  'LI', 'LK', 'LR', 'LS', 'LT', 'LU', 'LV', 'LY', 'MA', 'MC', 'MD', 'ME', 'MF', 'MG', 'MH', 'MK',
  'ML', 'MM', 'MN', 'MO', 'MP', 'MQ', 'MR', 'MS', 'MT', 'MU', 'MV', 'MW', 'MX', 'MY', 'MZ', 'NA',
  'NC', 'NE', 'NF', 'NG', 'NI', 'NL', 'NO', 'NP', 'NR', 'NU', 'NZ', 'OM', 'PA', 'PE', 'PF', 'PG',
  'PH', 'PK', 'PL', 'PM', 'PN', 'PR', 'PS', 'PT', 'PW', 'PY', 'QA', 'RE', 'RO', 'RS', 'RU', 'RW',
  'SA', 'SB', 'SC', 'SD', 'SE', 'SG', 'SH', 'SI', 'SJ', 'SK', 'SL', 'SM', 'SN', 'SO', 'SR', 'SS',
  'ST', 'SV', 'SX', 'SY', 'SZ', 'TC', 'TD', 'TF', 'TG', 'TH', 'TJ', 'TK', 'TL', 'TM', 'TN', 'TO',
  'TR', 'TT', 'TV', 'TW', 'TZ', 'UA', 'UG', 'UM', 'US', 'UY', 'UZ', 'VA', 'VC', 'VE', 'VG', 'VI',
  'VN', 'VU', 'WF', 'WS', 'YE', 'YT', 'ZA', 'ZM', 'ZW',
] as const;

const COUNTRY_SET = new Set<string>(COUNTRY_CODES);

/** Portugal - Ilhas (Azores and Madeira): the only market that is not a country. */
export const ISLANDS_MARKET = 'PT-ISL';

/** The store settings as the form keeps them: optional fields are empty strings, never null. */
export type StoreForm = {
  storeName: string;
  brandColor: string;
  storefrontUrl: string;
  supportEmail: string;
  timezone: string;
  markets: string[];
  /** Carried through untouched so saving another section never loses the session lifetime. */
  checkoutSessionTtlHours?: number;
  customerAccountsMode: CustomerAccountsMode;
  /** ISO 4217 code (`STORE_CURRENCIES`). */
  currency: string;
};

export function isValidHttpUrl(value: string): boolean {
  try {
    const url = new URL(value.trim());
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

/** `#RRGGBB`, the only format the server accepts. */
export function isValidHexColor(value: string): boolean {
  return /^#[0-9a-fA-F]{6}$/.test(value);
}

/**
 * Upper-cased, de-duplicated market codes (ISO countries or `PT-ISL`), in their first-seen order;
 * anything else is dropped.
 */
export function normalizeMarkets(values: string[]): string[] {
  const result: string[] = [];
  values.forEach((value) => {
    const code = value.trim().toUpperCase();
    if ((COUNTRY_SET.has(code) || code === ISLANDS_MARKET) && !result.includes(code)) result.push(code);
  });
  return result;
}

/** Every country with its name in `locale`, sorted by name. */
export function countryOptions(locale: string): { code: string; name: string }[] {
  let names: Intl.DisplayNames | null = null;
  try {
    names = new Intl.DisplayNames([locale, 'en'], { type: 'region' });
  } catch {
    names = null;
  }
  return COUNTRY_CODES.map((code) => ({ code, name: names?.of(code) ?? code })).sort((a, b) =>
    a.name.localeCompare(b.name, locale)
  );
}

/**
 * Every market a store can sell to: the countries plus Portugal - Ilhas (`islandsName`, translated
 * by the caller), sorted by name. Address forms use `countryOptions`: an address is never `PT-ISL`.
 */
export function marketOptions(locale: string, islandsName: string): { code: string; name: string }[] {
  return [...countryOptions(locale), { code: ISLANDS_MARKET, name: islandsName }].sort((a, b) =>
    a.name.localeCompare(b.name, locale)
  );
}

/** The IANA time zones of the browser, plus `current` when the browser does not list it. */
export function timezoneOptions(current: string): string[] {
  const intl = Intl as typeof Intl & { supportedValuesOf?: (key: string) => string[] };
  const zones = intl.supportedValuesOf ? intl.supportedValuesOf('timeZone') : [];
  return current && !zones.includes(current) ? [current, ...zones] : zones;
}

const isTimezone = (value: string) => {
  try {
    new Intl.DateTimeFormat('en', { timeZone: value });
    return true;
  } catch {
    return false;
  }
};

export const isEmail = (value: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);

export function storeFormFromSettings(settings: StoreSettings): StoreForm {
  return {
    storeName: settings.storeName,
    brandColor: settings.brandColor,
    storefrontUrl: settings.storefrontUrl ?? '',
    supportEmail: settings.supportEmail ?? '',
    timezone: settings.timezone,
    markets: [...settings.markets],
    customerAccountsMode: settings.customerAccountsMode ?? 'GUEST_ONLY',
    currency: settings.currency ?? DEFAULT_CURRENCY,
    ...(settings.checkoutSessionTtlHours !== undefined && {
      checkoutSessionTtlHours: settings.checkoutSessionTtlHours,
    }),
  };
}

export function buildStoreSettingsInput(form: StoreForm): StoreSettingsInput {
  const optional = (value: string) => (value.trim() === '' ? null : value.trim());
  return {
    storeName: form.storeName.trim(),
    brandColor: form.brandColor.trim(),
    storefrontUrl: optional(form.storefrontUrl),
    supportEmail: optional(form.supportEmail),
    timezone: form.timezone,
    markets: normalizeMarkets(form.markets),
    customerAccountsMode: form.customerAccountsMode,
    currency: form.currency,
    ...(form.checkoutSessionTtlHours !== undefined && {
      checkoutSessionTtlHours: form.checkoutSessionTtlHours,
    }),
  };
}

/** Client-side checks with the server's error codes; the server validates everything again. */
export function validateStoreForm(form: StoreForm): SettingsFieldError[] {
  const errors: SettingsFieldError[] = [];
  const push = (path: string, code: SettingsFieldError['code']) => errors.push({ path, code });
  const optionalUrl = (path: 'storefrontUrl') => {
    const value = form[path].trim();
    if (value !== '' && !isValidHttpUrl(value)) push(path, 'invalid_url');
  };

  if (form.storeName.trim() === '') push('storeName', 'required');
  if (!isValidHexColor(form.brandColor.trim())) push('brandColor', 'invalid_color');
  optionalUrl('storefrontUrl');
  const email = form.supportEmail.trim();
  if (email !== '' && !isEmail(email)) push('supportEmail', 'invalid_email');
  if (form.timezone === '' || !isTimezone(form.timezone)) push('timezone', 'invalid_timezone');
  if (normalizeMarkets(form.markets).length === 0) push('markets', 'required');
  if (!(STORE_CURRENCIES as readonly string[]).includes(form.currency)) push('currency', 'invalid_currency');
  if (form.customerAccountsMode !== 'GUEST_ONLY' && form.storefrontUrl.trim() === '')
    push('customerAccountsMode', 'storefront_url_required');
  return errors;
}

/** Every store currency with its name in `locale` ("Euro", "US Dollar"), sorted by name. */
export function currencyOptions(locale: string): { code: string; name: string }[] {
  let names: Intl.DisplayNames | null = null;
  try {
    names = new Intl.DisplayNames([locale, 'en'], { type: 'currency' });
  } catch {
    names = null;
  }
  return STORE_CURRENCIES.map((code) => ({ code, name: names?.of(code) ?? code })).sort((a, b) =>
    a.name.localeCompare(b.name, locale)
  );
}

export type CurrencyLockCode =
  | 'CURRENCY_LOCKED_ORDERS'
  | 'CURRENCY_LOCKED_REFUNDS'
  | 'CURRENCY_LOCKED_STORE_CREDITS';

/** What stops the currency from changing, as the server answers it (`detail` is the count). */
export function currencyLocks(errors: SettingsFieldError[]): { code: CurrencyLockCode; count: number }[] {
  return errors
    .filter((e) => e.path === 'currency' && e.code.startsWith('CURRENCY_LOCKED_'))
    .map((e) => ({ code: e.code as CurrencyLockCode, count: Number(e.detail) || 0 }));
}

/** Names of the shipping methods and carriers that still use markets the save tried to remove. */
export function marketInUseNames(errors: SettingsFieldError[]): string[] {
  return errors
    .filter((e) => e.code === 'MARKET_IN_USE' && typeof e.detail === 'string')
    .map((e) => e.detail as string);
}

/** `details.code` of a secret or e-mail error thrown by Strapi's fetch client, or null. */
export function extractErrorCode(err: unknown): SettingsErrorCode | null {
  const code = (err as any)?.response?.data?.error?.details?.code;
  return typeof code === 'string' ? (code as SettingsErrorCode) : null;
}
