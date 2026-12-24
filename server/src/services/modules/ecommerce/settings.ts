import type { Core } from '@strapi/strapi';
import { readPeppers } from './domain/accounts/peppers';
import { isValidEmailFormat } from './domain/email';
import { PLUGIN_ID, LtbConfigs } from '../../../config';
import {
  ConnectionResult,
  LookupResult,
  ProviderCategory,
  ProviderDefinition,
  ProviderField,
  ProviderRuntime,
  getProviderDefinition,
  getProviderDefinitions,
  validateProviderInput,
} from './providers/registry';
import {
  EncryptedValue,
  decryptSecret,
  encryptSecret,
  isMaskedEcho,
  maskSecret,
  resolveEncryptionKey,
  resolveEncryptionKeySource,
} from './secrets';
import {
  EcommerceNotFoundError,
  EcommerceSecretError,
  EcommerceValidationError,
  ValidationIssue,
} from './errors';
import type { AuditEntry } from './audit';
import {
  normalizeShippingRates,
  pruneShippingRates,
  ratesUseCountry,
  ratesUseZone,
  readShippingRates,
  type ShippingRates,
} from './domain/shippingRates';
import {
  DEFAULT_SHIPPING_COUNTRIES,
  normalizeShippingCountries,
  readShippingCountries,
  type ShippingCountry,
} from './domain/shippingCountries';
import {
  DPD_SERVICE_IDS,
  DpdServices,
  dpdActivationIssues,
  normalizeDpdServices,
  readDpdServices,
} from './domain/dpdServices';
import { DPD_PORTUGAL_ID } from './providers/definitions/dpd-portugal';
import {
  CTT_EXPRESSO_ID,
  CTT_SERVICE_IDS,
  CttServices,
  anyCttServiceActive,
  cttActivationIssues,
  normalizeCttServices,
  readCttServices,
} from './domain/cttServices';
import {
  PickupStore,
  STORE_PICKUP_ID,
  StorePickupConfig,
  normalizeStorePickup,
  readStorePickup,
  storePickupActivationIssues,
  storePickupServedCountries,
  storesFor,
} from './domain/storePickup';
import type { StoreLogoFile } from './images';
import { DEFAULT_CURRENCY, isSupportedCurrency } from './domain/currency';
import { isSafeCttUrl } from './providers/carriers/ctt/soap';

/** CTT's base URL carries the credentials: blank is the required check's; anything else must be safe. */
const cttBaseUrlIssues = (config: Record<string, unknown>): ValidationIssue[] => {
  const url = config.baseUrl;
  if (url === undefined || url === null || (typeof url === 'string' && url.trim() === '')) return [];
  return isSafeCttUrl(url) ? [] : [{ path: 'config.baseUrl', code: 'invalid' }];
};

const AREA = 'settings';
const RUNTIME_TTL_MS = 60_000;

export type IntegrationView = {
  id: string;
  category: ProviderCategory;
  name: string;
  active: boolean;
  fields: ProviderField[];
  config: Record<string, unknown>;
  /** Masked values; null when not set or unreadable. */
  secrets: Record<string, string | null>;
  secretsStatus: 'ok' | 'unreadable' | 'none';
  encryptionKeyConfigured: boolean;
};

export type IntegrationInput = {
  config?: Record<string, unknown>;
  /** A blank or omitted secret keeps the stored value; null clears a stored optional secret. */
  secrets?: Record<string, string | null>;
};

/** The stored store logo (a file in the upload provider). */
export type StoreLogo = StoreLogoFile;

export type CustomerAccountsMode = 'GUEST_ONLY' | 'REGISTERED_ONLY' | 'BOTH';
export const CUSTOMER_ACCOUNTS_MODES: readonly CustomerAccountsMode[] = ['GUEST_ONLY', 'REGISTERED_ONLY', 'BOTH'];

export type AccountsReadiness = { pepperConfigured: boolean; keyConfigured: boolean };

export type StoreSettings = {
  storeName: string;
  logo: StoreLogo | null;
  brandColor: string;
  storefrontUrl: string | null;
  timezone: string;
  /** Where the store ships, with the catalog zones chosen per country (shipping zones design). */
  shippingCountries: ShippingCountry[];
  supportEmail: string | null;
  storefrontApiTokenId: number | null;
  checkoutSessionTtlHours: number;
  /** Who may buy: guests only (default), registered customers only, or both. */
  customerAccountsMode: CustomerAccountsMode;
  /**
   * ISO 4217 code of the store currency (`SUPPORTED_CURRENCIES`). New orders are made in it; amounts
   * are never converted when it changes, and it cannot change while something is pending.
   */
  currency: string;
};

export const STORE_SETTINGS_DEFAULTS: StoreSettings = {
  storeName: '',
  logo: null,
  brandColor: '#4945ff',
  storefrontUrl: null,
  timezone: 'Europe/Lisbon',
  shippingCountries: DEFAULT_SHIPPING_COUNTRIES,
  supportEmail: null,
  storefrontApiTokenId: null,
  checkoutSessionTtlHours: 168,
  customerAccountsMode: 'GUEST_ONLY',
  currency: DEFAULT_CURRENCY,
};

/** The storefront (BFF) API token as the admin sees it: never its value. */
export type StorefrontTokenView = {
  id: number;
  name: string;
  description: string | null;
  type: 'read-only' | 'full-access' | 'custom';
  createdAt: string | null;
  lastUsedAt: string | null;
  expiresAt: string | null;
};

export type StorefrontTokenState = {
  token: StorefrontTokenView | null;
  /** A token id is stored but that token no longer exists. */
  missing: boolean;
};

/** Generate/regenerate result: `accessKey` is the plain token, returned this one time only. */
export type GeneratedStorefrontToken = StorefrontTokenState & {
  accessKey: string;
  /** Regenerate only: false when deleting the previous token failed (it may still work). */
  previousTokenDeleted?: boolean;
};

export const STOREFRONT_TOKEN_NAME = 'Littlebox storefront BFF';
export const STOREFRONT_TOKEN_DESCRIPTION =
  'Managed by the Littlebox e-commerce module for the storefront server (BFF). Do not edit or delete it here: use E-commerce → Settings → API to regenerate it.';
const MAX_NAME_ATTEMPTS = 10;

const toDateString = (v: unknown): string | null => {
  if (v === null || v === undefined || v === '') return null;
  const d = v instanceof Date ? v : new Date(v as string);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
};

const toTokenView = (t: any): StorefrontTokenView => ({
  id: Number(t.id),
  name: String(t.name ?? ''),
  description: t.description ?? null,
  type: t.type,
  createdAt: toDateString(t.createdAt),
  lastUsedAt: toDateString(t.lastUsedAt),
  expiresAt: toDateString(t.expiresAt),
});

/** `Littlebox storefront BFF 2026-11-11 09:08:07` (UTC). */
const tokenBaseName = (now: Date) =>
  `${STOREFRONT_TOKEN_NAME} ${now.toISOString().slice(0, 19).replace('T', ' ')}`;

export type ManualMethod = {
  id: number;
  name: Record<string, string>;
  /** Rates per shipping country and zone (cents, VAT included); a country without a key has no service. */
  rates: ShippingRates;
  tax: number;
  active: boolean;
  position: number;
  /** False once an order used it: such a method can be disabled but not deleted. */
  deletable: boolean;
};

export type ManualMethodInput = Partial<Omit<ManualMethod, 'id' | 'deletable'>>;

type IntegrationRow = {
  id: number;
  providerId: string;
  category: ProviderCategory;
  active: boolean;
  config: Record<string, unknown> | null;
  secrets: Record<string, EncryptedValue> | null;
};

type DecryptedSecrets = { values: Record<string, string>; unreadable: boolean };

// ---------------------------------------------------------------------------
// Pure validators
// ---------------------------------------------------------------------------

const isBlank = (v: unknown) => v === undefined || v === null || (typeof v === 'string' && v.trim() === '');

const isHttpUrl = (v: string) => {
  try {
    const u = new URL(v);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
};

const isTimezone = (v: string) => {
  try {
    new Intl.DateTimeFormat('en', { timeZone: v });
    return true;
  } catch {
    return false;
  }
};

/** True for values shaped like a mask (`********`, `sk_********9876`): never accepted as a secret. */
const isMaskShaped = (v: string) => maskSecret(v) === v || /^.{0,3}\*{8}.{0,4}$/.test(v);

export const isEmail = (v: string) => isValidEmailFormat(v);

/** Validates a store settings patch and returns the normalized values to persist. */
function normalizeStorePatch(patch: Record<string, unknown>): {
  values: Partial<StoreSettings>;
  errors: ValidationIssue[];
} {
  const errors: ValidationIssue[] = [];
  const values: Record<string, unknown> = {};
  const has = (k: keyof StoreSettings) => Object.prototype.hasOwnProperty.call(patch, k);
  const str = (v: unknown) => (typeof v === 'string' ? v.trim() : v);

  if (has('storeName')) {
    const v = str(patch.storeName);
    if (typeof v !== 'string' || v === '') errors.push({ path: 'storeName', code: 'required' });
    else values.storeName = v;
  }
  for (const key of ['storefrontUrl'] as const) {
    if (!has(key)) continue;
    const v = str(patch[key]);
    if (isBlank(v)) values[key] = null;
    else if (typeof v !== 'string' || !isHttpUrl(v)) errors.push({ path: key, code: 'invalid_url' });
    else values[key] = v;
  }
  if (has('brandColor')) {
    const v = str(patch.brandColor);
    if (typeof v !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(v)) errors.push({ path: 'brandColor', code: 'invalid_color' });
    else values.brandColor = v;
  }
  if (has('timezone')) {
    const v = str(patch.timezone);
    if (typeof v !== 'string' || v === '' || !isTimezone(v)) errors.push({ path: 'timezone', code: 'invalid_timezone' });
    else values.timezone = v;
  }
  if (has('shippingCountries')) {
    const before = errors.length;
    const countries = normalizeShippingCountries(patch.shippingCountries, errors);
    if (errors.length === before) values.shippingCountries = countries;
  }
  if (has('supportEmail')) {
    const v = str(patch.supportEmail);
    if (isBlank(v)) values.supportEmail = null;
    else if (typeof v !== 'string' || !isEmail(v)) errors.push({ path: 'supportEmail', code: 'invalid_email' });
    else values.supportEmail = v;
  }
  // `storefrontApiTokenId` is ignored here: only generate/regenerate set it.
  if (has('checkoutSessionTtlHours')) {
    const v = patch.checkoutSessionTtlHours;
    if (typeof v !== 'number' || !Number.isInteger(v) || v < 1 || v > 720)
      errors.push({ path: 'checkoutSessionTtlHours', code: 'invalid_number' });
    else values.checkoutSessionTtlHours = v;
  }
  if (has('currency')) {
    const v = patch.currency;
    if (!isSupportedCurrency(v)) errors.push({ path: 'currency', code: 'invalid_currency' });
    else values.currency = v;
  }
  if (has('customerAccountsMode')) {
    const v = patch.customerAccountsMode;
    if (!CUSTOMER_ACCOUNTS_MODES.includes(v as CustomerAccountsMode))
      errors.push({ path: 'customerAccountsMode', code: 'invalid' });
    else values.customerAccountsMode = v;
  }
  return { values: values as Partial<StoreSettings>, errors };
}

/**
 * `store-setting.value` is a json column. MariaDB/MySQL enforce CHECK(json_valid(value)) and the
 * Query Engine passes strings through unencoded, so every value is stored as `{ v: <value> }`.
 */
const wrapStoreValue = (value: unknown): { v: unknown } => ({ v: value ?? null });

/** Unwraps `{ v }`; rows written before the wrapper existed hold the raw value. */
const unwrapStoreValue = (stored: unknown): unknown =>
  stored && typeof stored === 'object' && !Array.isArray(stored) && 'v' in stored
    ? (stored as { v: unknown }).v
    : stored;

function normalizeManualMethod(
  input: ManualMethodInput,
  defaultLocale: string,
  countries: readonly ShippingCountry[]
): { values: Omit<ManualMethod, 'id' | 'position' | 'deletable'> & { position?: number }; errors: ValidationIssue[] } {
  const errors: ValidationIssue[] = [];

  const name: Record<string, string> = {};
  if (input.name && typeof input.name === 'object' && !Array.isArray(input.name)) {
    for (const [locale, text] of Object.entries(input.name)) {
      if (typeof text === 'string' && text.trim() !== '') name[locale] = text.trim();
    }
  }
  if (!name[defaultLocale]) errors.push({ path: `name.${defaultLocale}`, code: 'required' });

  const rates = normalizeShippingRates(input.rates, countries, errors);
  if (!errors.some((e) => e.path.startsWith('rates')) && Object.keys(rates).length === 0) {
    errors.push({ path: 'rates', code: 'required' });
  }

  const tax = input.tax ?? 23;
  if (typeof tax !== 'number' || !Number.isFinite(tax)) errors.push({ path: 'tax', code: 'invalid_number' });
  else if (tax < 0 || tax > 100) errors.push({ path: 'tax', code: 'out_of_range' });

  const position = input.position;
  if (position !== undefined && position !== null && (typeof position !== 'number' || !Number.isInteger(position))) {
    errors.push({ path: 'position', code: 'invalid_number' });
  }

  return {
    values: {
      name,
      rates,
      tax: tax as number,
      active: input.active === undefined ? true : Boolean(input.active),
      ...(typeof position === 'number' ? { position } : {}),
    },
    errors,
  };
}

const toManualMethod = (r: any, used: ReadonlySet<number> = new Set()): ManualMethod => ({
  id: r.id,
  name: r.name ?? {},
  rates: readShippingRates(r.rates),
  tax: r.tax === null || r.tax === undefined ? 23 : Number(r.tax),
  active: r.active ?? true,
  position: r.position ?? 0,
  deletable: !used.has(r.id),
});

/** The manual method id of an order's stored shipping method (`{ providerId: 'manual', serviceId }`). */
const manualMethodId = (value: unknown): number | null => {
  let m = value;
  if (typeof m === 'string') {
    try {
      m = JSON.parse(m);
    } catch {
      return null;
    }
  }
  if (!m || typeof m !== 'object' || (m as any).providerId !== 'manual') return null;
  const id = Number((m as any).serviceId);
  return Number.isInteger(id) && id > 0 ? id : null;
};

const ORDER_SCAN_PAGE = 500;

// ---------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------

const EcommerceSettingsService = ({ strapi }: { strapi: Core.Strapi }) => {
  const uids = () => {
    const config: LtbConfigs = strapi.config.get(`plugin::${PLUGIN_ID}`);
    return config.uuid.modules.ecommerce;
  };
  const audit = (entry: AuditEntry): Promise<void> =>
    strapi.plugin(PLUGIN_ID).service('EcommerceAuditService').log(entry);
  const getDefaultLocale = async (): Promise<string> =>
    strapi.plugin('i18n').service('locales').getDefaultLocale();

  /**
   * Ids of the manual methods some order used: its current shipping method, or the one it had
   * before a shipping change. JSON columns cannot be filtered portably, so orders are read in pages.
   */
  const manualMethodsInOrders = async (): Promise<Set<number>> => {
    const u = uids();
    const used = new Set<number>();
    const add = (value: unknown) => {
      const id = manualMethodId(value);
      if (id !== null) used.add(id);
    };
    for (let offset = 0; ; offset += ORDER_SCAN_PAGE) {
      const rows: { shippingMethod?: unknown }[] = await strapi.db.query(u.order).findMany({
        select: ['id', 'shippingMethod'],
        orderBy: { id: 'asc' },
        limit: ORDER_SCAN_PAGE,
        offset,
      });
      rows.forEach((r) => add(r.shippingMethod));
      if (rows.length < ORDER_SCAN_PAGE) break;
    }
    for (let offset = 0; ; offset += ORDER_SCAN_PAGE) {
      const rows: { previousValue?: any }[] = await strapi.db.query(u.orderHistory).findMany({
        where: { type: 'SHIPPING_CHANGED' },
        select: ['id', 'previousValue'],
        orderBy: { id: 'asc' },
        limit: ORDER_SCAN_PAGE,
        offset,
      });
      rows.forEach((r) => {
        let previous = r.previousValue;
        if (typeof previous === 'string') {
          try {
            previous = JSON.parse(previous);
          } catch {
            previous = null;
          }
        }
        add(previous?.shippingMethod);
      });
      if (rows.length < ORDER_SCAN_PAGE) break;
    }
    return used;
  };

  const runtimeCache = new Map<string, { value: ProviderRuntime & { active: boolean }; expiresAt: number }>();
  // Bumped on every invalidation so a read that started before it cannot repopulate the cache.
  let cacheGeneration = 0;
  const invalidate = () => {
    cacheGeneration += 1;
    runtimeCache.clear();
  };
  const copyRuntime = (rt: ProviderRuntime & { active: boolean }) => ({
    config: { ...rt.config },
    secrets: { ...rt.secrets },
    active: rt.active,
  });

  const requireDefinition = (id: string): ProviderDefinition => {
    const def = getProviderDefinition(id);
    if (!def) throw new EcommerceNotFoundError('Integration not found');
    return def;
  };

  const findRow = async (providerId: string): Promise<IntegrationRow | null> =>
    strapi.db.query(uids().integration).findOne({ where: { providerId } });

  const decryptAll = (stored: Record<string, EncryptedValue> | null, key: Buffer | null): DecryptedSecrets => {
    const values: Record<string, string> = {};
    let unreadable = false;
    for (const [k, enc] of Object.entries(stored ?? {})) {
      if (!enc) continue;
      if (!key) {
        unreadable = true;
        continue;
      }
      try {
        values[k] = decryptSecret(enc, key);
      } catch {
        unreadable = true;
      }
    }
    return { values, unreadable };
  };

  const configWithDefaults = (def: ProviderDefinition, stored: Record<string, unknown> | null) => {
    const config: Record<string, unknown> = {};
    for (const field of def.fields) {
      if (field.type === 'secret') continue;
      // A blank value counts as missing, like on save, so it falls back to the default.
      const value = stored?.[field.key];
      if (!isBlank(value)) config[field.key] = value;
      else if (field.default !== undefined) config[field.key] = field.default;
    }
    return config;
  };

  /**
   * Whether an integration row is active. A CTT Expresso row with no active service is not: the
   * server turns it off when its last service goes off, and a row activated before the services
   * existed (the old CTT skeleton) must not block saving its configuration nor read as active.
   */
  const isRowActive = (row: IntegrationRow | null): boolean =>
    Boolean(row?.active) &&
    (row?.providerId !== CTT_EXPRESSO_ID || anyCttServiceActive(readCttServices(row?.config?.services)));

  const toView = (def: ProviderDefinition, row: IntegrationRow | null, key: Buffer | null): IntegrationView => {
    const { values, unreadable } = decryptAll(row?.secrets ?? null, key);
    const secrets: Record<string, string | null> = {};
    for (const field of def.fields) {
      if (field.type === 'secret') secrets[field.key] = maskSecret(values[field.key] ?? null);
    }
    const hasStored = Object.values(row?.secrets ?? {}).some(Boolean);
    return {
      id: def.id,
      category: def.category,
      name: def.name,
      active: isRowActive(row),
      fields: def.fields,
      config: configWithDefaults(def, row?.config ?? null),
      secrets,
      secretsStatus: !hasStored ? 'none' : unreadable ? 'unreadable' : 'ok',
      encryptionKeyConfigured: key !== null,
    };
  };

  const buildRuntime = (def: ProviderDefinition, row: IntegrationRow | null) => ({
    config: {
      ...configWithDefaults(def, row?.config ?? null),
      // DPD services are stored next to the fields (saved by `saveDpdServices`).
      ...(def.id === DPD_PORTUGAL_ID ? { services: readDpdServices(row?.config?.services) } : {}),
      // CTT services likewise (saved by `saveCttServices`).
      ...(def.id === CTT_EXPRESSO_ID ? { services: readCttServices(row?.config?.services) } : {}),
      // The store pickup config likewise (saved by `saveStorePickup`).
      ...(def.id === STORE_PICKUP_ID ? { storePickup: readStorePickup(row?.config?.storePickup) } : {}),
    },
    secrets: decryptAll(row?.secrets ?? null, resolveEncryptionKey(strapi)).values,
  });

  /** Normalizes a non-secret config value for storage (numbers from strings, trimmed strings). */
  const normalizeConfigValue = (field: ProviderField, value: unknown): unknown => {
    if (field.type === 'countries') {
      if (!Array.isArray(value) || value.length === 0) return undefined;
      return [...new Set(value)];
    }
    if (isBlank(value)) return undefined;
    if (field.type === 'number' && typeof value === 'string') return Number(value.trim());
    if (typeof value === 'string') return value.trim();
    return value;
  };

  const getStoreSettings = async (): Promise<StoreSettings> => {
    const rows: { key: string; value: unknown }[] = await strapi.db.query(uids().storeSetting).findMany({});
    const settings: Record<string, unknown> = { ...STORE_SETTINGS_DEFAULTS };
    for (const r of rows) {
      if (!(r.key in STORE_SETTINGS_DEFAULTS)) continue;
      const value = unwrapStoreValue(r.value);
      if (value !== undefined) settings[r.key] = value;
    }
    if (!CUSTOMER_ACCOUNTS_MODES.includes(settings.customerAccountsMode as CustomerAccountsMode))
      settings.customerAccountsMode = STORE_SETTINGS_DEFAULTS.customerAccountsMode;
    if (!isSupportedCurrency(settings.currency)) settings.currency = STORE_SETTINGS_DEFAULTS.currency;
    const countries = readShippingCountries(settings.shippingCountries);
    settings.shippingCountries = countries.length ? countries : DEFAULT_SHIPPING_COUNTRIES;
    return settings as StoreSettings;
  };

  /** Writes the changed store values in one transaction; returns the changed keys. */
  const writeStoreValues = async (values: Record<string, unknown>): Promise<string[]> => {
    const q = () => strapi.db.query(uids().storeSetting);
    const current = (await getStoreSettings()) as Record<string, unknown>;
    const changedFields = Object.keys(values).filter(
      (k) => JSON.stringify(values[k]) !== JSON.stringify(current[k])
    );
    await strapi.db.transaction(async () => {
      for (const k of changedFields) {
        const value = wrapStoreValue(values[k]);
        const existing = await q().findOne({ where: { key: k } });
        if (existing) await q().update({ where: { id: existing.id }, data: { value } });
        else await q().create({ data: { key: k, value } });
      }
    });
    return changedFields;
  };

  /**
   * What stops the store currency from changing (amounts are never converted): unpaid orders
   * (and orders owing a refund), refunds in progress, and store credit with a balance left.
   */
  const currencyLocks = async (): Promise<ValidationIssue[]> => {
    const u = uids() as any;
    const now = new Date().toISOString();
    const counts: [string, number][] = [
      [
        'CURRENCY_LOCKED_ORDERS',
        await strapi.db.query(u.order).count({
          where: { orderStatus: 'OPEN', paymentStatus: { $in: ['PENDING', 'PARTIALLY_PAID', 'REFUND_DUE'] } },
        }),
      ],
      [
        'CURRENCY_LOCKED_REFUNDS',
        await strapi.db.query(u.refund).count({ where: { status: { $in: ['PENDING', 'PROCESSING'] } } }),
      ],
      [
        'CURRENCY_LOCKED_STORE_CREDITS',
        await strapi.db.query(u.storeCredit).count({
          where: {
            status: 'ACTIVE',
            balance: { $gt: 0 },
            $or: [{ expiresAt: { $null: true } }, { expiresAt: { $gt: now } }],
          },
        }),
      ],
    ];
    return counts
      .filter(([, n]) => n > 0)
      .map(([code, n]) => ({ path: 'currency', code, detail: String(n) }));
  };

  const auditStoreUpdate = (changedFields: string[], userId?: string | number) =>
    audit({
      area: AREA,
      action: 'store.update',
      userId: userId === undefined ? undefined : String(userId),
      details: { changedFields },
    });

  const apiTokens = (): any => strapi.service('admin::api-token');

  const getStorefrontToken = async (): Promise<StorefrontTokenState> => {
    const id = (await getStoreSettings()).storefrontApiTokenId;
    if (typeof id !== 'number') return { token: null, missing: false };
    const token = await apiTokens().getById(id);
    return token ? { token: toTokenView(token), missing: false } : { token: null, missing: true };
  };

  /**
   * Creates a content-API token for the BFF: type custom, no permissions, unlimited lifespan.
   * Names are unique in Strapi, so a taken name gets a ` (n)` suffix; a create that fails while
   * the name now exists (a concurrent insert) is retried with the next name.
   */
  const createStorefrontApiToken = async (): Promise<{ id: number; accessKey: string; token: any }> => {
    const base = tokenBaseName(new Date());
    for (let attempt = 1; attempt <= MAX_NAME_ATTEMPTS; attempt += 1) {
      const name = attempt === 1 ? base : `${base} (${attempt})`;
      if (await apiTokens().exists({ name })) continue;
      try {
        const created = await apiTokens().create({
          name,
          description: STOREFRONT_TOKEN_DESCRIPTION,
          type: 'custom',
          permissions: [],
          lifespan: null,
        });
        return { id: Number(created.id), accessKey: created.accessKey, token: created };
      } catch (err) {
        if (await apiTokens().exists({ name })) continue;
        throw err;
      }
    }
    throw new Error('Could not find a free API token name');
  };

  /** Stores the new token id; on failure the new token is deleted (best effort) and nothing changes. */
  const saveStorefrontTokenId = async (id: number): Promise<void> => {
    try {
      await writeStoreValues({ storefrontApiTokenId: id });
    } catch (err) {
      try {
        await apiTokens().revoke(id);
      } catch {
        strapi.log.warn(`[ecommerce] Could not delete the unused storefront API token ${id}.`);
      }
      throw err;
    }
  };

  /** The token is committed: an audit failure must not lose the one-time key. */
  const auditStorefrontToken = async (entry: AuditEntry): Promise<void> => {
    try {
      await audit(entry);
    } catch {
      strapi.log.warn(`[ecommerce] Could not write the audit entry for the storefront API token (${entry.details?.storefrontToken}).`);
    }
  };

  return {
    getStorefrontToken,

    /** First token for the BFF; refused (409) while the configured token exists. */
    async generateStorefrontToken(userId?: string | number): Promise<GeneratedStorefrontToken> {
      const current = await getStorefrontToken();
      if (current.token) {
        throw new EcommerceValidationError('Invalid settings', [
          { path: 'storefrontApiTokenId', code: 'STOREFRONT_TOKEN_EXISTS' },
        ]);
      }
      const created = await createStorefrontApiToken();
      await saveStorefrontTokenId(created.id);
      await auditStorefrontToken({
        area: AREA,
        action: 'store.update',
        userId: userId === undefined ? undefined : String(userId),
        details: { changedFields: ['storefrontApiTokenId'], storefrontToken: 'generated', tokenId: created.id },
      });
      return { token: toTokenView(created.token), missing: false, accessKey: created.accessKey };
    },

    /**
     * Replaces the BFF token: the new one is created and stored first, then the previous one
     * (whatever it was) is deleted, so it stops working at once. A create failure changes nothing.
     */
    async regenerateStorefrontToken(userId?: string | number): Promise<GeneratedStorefrontToken> {
      const previousId = (await getStoreSettings()).storefrontApiTokenId;
      const created = await createStorefrontApiToken();
      await saveStorefrontTokenId(created.id);
      let previousTokenDeleted = true;
      if (typeof previousId === 'number' && previousId !== created.id) {
        try {
          // Only a content-API token is deleted (the scoped lookup never sees admin tokens);
          // one that no longer exists is not an error.
          if (await apiTokens().getById(previousId)) await apiTokens().revoke(previousId);
        } catch {
          previousTokenDeleted = false;
          strapi.log.warn(`[ecommerce] Could not delete the previous storefront API token ${previousId}.`);
        }
      }
      await auditStorefrontToken({
        area: AREA,
        action: 'store.update',
        userId: userId === undefined ? undefined : String(userId),
        details: {
          changedFields: ['storefrontApiTokenId'],
          storefrontToken: 'regenerated',
          tokenId: created.id,
          previousTokenId: previousId ?? null,
        },
      });
      return {
        token: toTokenView(created.token),
        missing: false,
        accessKey: created.accessKey,
        previousTokenDeleted,
      };
    },

    async listIntegrations(): Promise<IntegrationView[]> {
      const rows: IntegrationRow[] = await strapi.db.query(uids().integration).findMany({});
      const byId = new Map(rows.map((r) => [r.providerId, r]));
      const key = resolveEncryptionKey(strapi);
      return getProviderDefinitions().map((def) => toView(def, byId.get(def.id) ?? null, key));
    },

    async updateIntegration(id: string, input: IntegrationInput, userId?: string | number): Promise<IntegrationView> {
      const def = requireDefinition(id);
      const row = await findRow(id);
      const key = resolveEncryptionKey(strapi);
      const storedSecrets = row?.secrets ?? {};
      const { values: plainStored } = decryptAll(storedSecrets, key);

      // Secrets: empty values and echoes of the stored mask keep the stored value; null clears.
      const newSecrets: Record<string, string> = {};
      const cleared: string[] = [];
      const clearIssues: ValidationIssue[] = [];
      for (const field of def.fields) {
        if (field.type !== 'secret') continue;
        const v = input.secrets?.[field.key];
        if (v === null) {
          if (field.required) clearIssues.push({ path: `secrets.${field.key}`, code: 'required' });
          else if (storedSecrets[field.key]) cleared.push(field.key);
          continue;
        }
        if (typeof v !== 'string' || v.trim() === '') continue;
        const stored = plainStored[field.key];
        if (stored !== undefined && isMaskedEcho(v, stored)) continue;
        // A mask-shaped value is an echo of a mask we cannot verify (unreadable or absent): keep stored.
        if (isMaskShaped(v)) continue;
        newSecrets[field.key] = v;
      }

      // Config: patch on top of the stored values, limited to declared fields.
      const nextConfig: Record<string, unknown> = { ...(row?.config ?? {}) };
      for (const field of def.fields) {
        if (field.type === 'secret' || !input.config || !(field.key in input.config)) continue;
        nextConfig[field.key] = input.config[field.key];
      }

      if (clearIssues.length) throw new EcommerceValidationError('Invalid settings', clearIssues);

      const issues: ValidationIssue[] = validateProviderInput(
        def,
        { config: configWithDefaults(def, nextConfig), secrets: newSecrets },
        (k) => Boolean(storedSecrets[k])
      );
      // Countries must be shipping countries, whether the integration is active or not.
      const countryFields = def.fields.filter((f) => f.type === 'countries');
      if (countryFields.length && !issues.some((i) => i.code === 'invalid_country')) {
        const shipping = new Set((await getStoreSettings()).shippingCountries.map((c) => c.country));
        for (const field of countryFields) {
          const value = nextConfig[field.key];
          if (Array.isArray(value) && value.some((c) => !shipping.has(c))) {
            issues.push({ path: `config.${field.key}`, code: 'invalid_country' });
          }
        }
      }
      if (def.id === DPD_PORTUGAL_ID && row?.active) {
        // An active DPD integration must keep what its active services need.
        issues.push(
          ...dpdActivationIssues(
            readDpdServices(row.config?.services),
            configWithDefaults(def, nextConfig),
            (k) => Boolean(newSecrets[k]) || (Boolean(storedSecrets[k]) && !cleared.includes(k))
          )
        );
      }
      // A CTT row active without an active service (a stale state) saves as inactive instead.
      const cttStale = def.id === CTT_EXPRESSO_ID && Boolean(row?.active) && !isRowActive(row);
      if (def.id === CTT_EXPRESSO_ID) issues.push(...cttBaseUrlIssues(configWithDefaults(def, nextConfig)));
      if (def.id === STORE_PICKUP_ID && row?.active) {
        // An active store pickup integration must keep a served country.
        issues.push(
          ...storePickupActivationIssues(
            readStorePickup(row.config?.storePickup),
            (await getStoreSettings()).shippingCountries
          )
        );
      }
      // Missing required fields only block saving an active integration; activation checks them.
      const blocking = row?.active && !cttStale ? issues : issues.filter((i) => i.code !== 'required');
      if (blocking.length) throw new EcommerceValidationError('Invalid settings', blocking);

      if (Object.keys(newSecrets).length && !key) throw new EcommerceSecretError('ENCRYPTION_KEY_MISSING');

      const config: Record<string, unknown> = {};
      const changedFields: string[] = [];
      for (const field of def.fields) {
        if (field.type === 'secret') continue;
        const value = normalizeConfigValue(field, nextConfig[field.key]);
        if (value !== undefined) config[field.key] = value;
        if (JSON.stringify(value) !== JSON.stringify(row?.config?.[field.key] ?? undefined)) {
          changedFields.push(field.key);
        }
      }
      // Not a field: the DPD services are saved by `saveDpdServices` and kept here.
      if (def.id === DPD_PORTUGAL_ID && row?.config?.services !== undefined) config.services = row.config.services;
      if (def.id === CTT_EXPRESSO_ID && row?.config?.services !== undefined) config.services = row.config.services;
      // Likewise the store pickup config, saved by `saveStorePickup`.
      if (def.id === STORE_PICKUP_ID && row?.config?.storePickup !== undefined) {
        config.storePickup = row.config.storePickup;
      }
      const secrets: Record<string, EncryptedValue> = { ...storedSecrets };
      for (const k of cleared) {
        delete secrets[k];
        changedFields.push(k);
      }
      for (const [k, v] of Object.entries(newSecrets)) {
        secrets[k] = encryptSecret(v, key as Buffer);
        changedFields.push(k);
      }

      if (!changedFields.length && !cttStale) return toView(def, row, key);

      const data = {
        config,
        secrets,
        editorId: userId === undefined ? null : String(userId),
        ...(cttStale ? { active: false } : {}),
      };
      if (row) {
        await strapi.db.query(uids().integration).update({ where: { id: row.id }, data });
      } else {
        await strapi.db
          .query(uids().integration)
          .create({ data: { providerId: def.id, category: def.category, active: false, ...data } });
      }
      invalidate();

      await audit({
        area: AREA,
        action: 'integration.update',
        targetId: def.id,
        userId: userId === undefined ? undefined : String(userId),
        details: { changedFields },
      });

      return toView(def, await findRow(id), key);
    },

    async setActive(id: string, active: boolean, userId?: string | number): Promise<IntegrationView> {
      const def = requireDefinition(id);
      const row = await findRow(id);
      const key = resolveEncryptionKey(strapi);

      if (active) {
        const { values } = decryptAll(row?.secrets ?? null, key);
        const issues: ValidationIssue[] = validateProviderInput(
          def,
          { config: configWithDefaults(def, row?.config ?? null) },
          (k) => values[k] !== undefined
        );
        if (def.id === DPD_PORTUGAL_ID) {
          issues.push(
            ...dpdActivationIssues(
              readDpdServices(row?.config?.services),
              configWithDefaults(def, row?.config ?? null),
              (k) => values[k] !== undefined
            )
          );
        }
        if (def.id === CTT_EXPRESSO_ID) {
          issues.push(...cttActivationIssues(readCttServices(row?.config?.services)));
          issues.push(...cttBaseUrlIssues(configWithDefaults(def, row?.config ?? null)));
        }
        if (def.id === STORE_PICKUP_ID) {
          issues.push(
            ...storePickupActivationIssues(
              readStorePickup(row?.config?.storePickup),
              (await getStoreSettings()).shippingCountries
            )
          );
        }
        if (issues.length) throw new EcommerceValidationError('Invalid settings', issues);
      }

      // A category is exclusive when any of its providers is (billing: one active at a time).
      const exclusive =
        active && getProviderDefinitions().some((d) => d.category === def.category && d.exclusive);
      const deactivated: string[] = [];

      await strapi.db.transaction(async () => {
        const q = strapi.db.query(uids().integration);
        if (exclusive) {
          const others: IntegrationRow[] = await q.findMany({
            where: { category: def.category, active: true, providerId: { $ne: def.id } },
          });
          if (others.length) {
            deactivated.push(...others.map((o) => o.providerId));
            await q.updateMany({ where: { id: { $in: others.map((o) => o.id) } }, data: { active: false } });
          }
        }
        const editorId = userId === undefined ? null : String(userId);
        if (row) {
          await q.update({ where: { id: row.id }, data: { active, editorId } });
        } else {
          await q.create({
            data: { providerId: def.id, category: def.category, active, config: {}, secrets: {}, editorId },
          });
        }
      });
      invalidate();

      await audit({
        area: AREA,
        action: active ? 'integration.activate' : 'integration.deactivate',
        targetId: def.id,
        userId: userId === undefined ? undefined : String(userId),
        details: deactivated.length ? { deactivated } : undefined,
      });

      return toView(def, await findRow(id), key);
    },

    async testConnection(id: string): Promise<ConnectionResult> {
      const def = requireDefinition(id);
      if (!def.testConnection) return { ok: false, code: 'NOT_IMPLEMENTED' };
      return def.testConnection(buildRuntime(def, await findRow(id)));
    },

    /**
     * Options for the `lookup` fields, read from the provider with the saved credentials.
     * `companyId` (a positive integer, else ignored) selects the company-specific lists.
     */
    async integrationLookups(id: string, companyId?: unknown): Promise<LookupResult> {
      const def = requireDefinition(id);
      if (!def.lookups) return { lists: {}, failed: [] };
      const n = Number(companyId);
      const company = Number.isInteger(n) && n > 0 ? n : null;
      return def.lookups(buildRuntime(def, await findRow(id)), { companyId: company });
    },

    /** Server-side only: returns decrypted secrets. Never send the result to a client. */
    async getRuntime(id: string): Promise<(ProviderRuntime & { active: boolean }) | null> {
      const def = getProviderDefinition(id);
      if (!def) return null;
      const cached = runtimeCache.get(id);
      if (cached && cached.expiresAt > Date.now()) return copyRuntime(cached.value);
      const generation = cacheGeneration;
      const row = await findRow(id);
      const value = { ...buildRuntime(def, row), active: isRowActive(row) };
      if (generation === cacheGeneration) {
        runtimeCache.set(id, { value, expiresAt: Date.now() + RUNTIME_TTL_MS });
      }
      return copyRuntime(value);
    },

    async getActiveProviders(category: ProviderCategory): Promise<string[]> {
      const rows: IntegrationRow[] = await strapi.db
        .query(uids().integration)
        .findMany({ where: { category, active: true } });
      return rows
        .filter((r) => isRowActive(r))
        .map((r) => r.providerId)
        .filter((id) => getProviderDefinition(id) !== undefined);
    },

    getStoreSettings,

    /** Which env a registered-customer mode still needs; flags only, never values. */
    async accountsReadiness(): Promise<AccountsReadiness> {
      return {
        pepperConfigured: readPeppers(process.env) !== null,
        keyConfigured: resolveEncryptionKeySource(strapi) !== null,
      };
    },

    async updateStoreSettings(
      patch: Partial<StoreSettings>,
      userId?: string | number
    ): Promise<StoreSettings> {
      const { values, errors } = normalizeStorePatch((patch ?? {}) as Record<string, unknown>);
      if (errors.length) throw new EcommerceValidationError('Invalid settings', errors);

      if (values.shippingCountries) {
        // A country or zone still used by a shipping method or a carrier cannot go: nothing of this
        // patch is saved. Deactivating a country is allowed.
        const next = values.shippingCountries;
        const current = (await getStoreSettings()).shippingCountries;
        const removedCountries = current.map((c) => c.country).filter((c) => !next.some((n) => n.country === c));
        const removedZones = current.flatMap((c) => {
          const kept = next.find((n) => n.country === c.country);
          return kept ? c.zones.filter((z) => !kept.zones.includes(z)).map((zone) => ({ country: c.country, zone })) : [];
        });
        if (removedCountries.length || removedZones.length) {
          const inUse: ValidationIssue[] = [];
          const check = (name: string, rates: ShippingRates, countriesUsed: string[] = []) => {
            for (const country of removedCountries) {
              if (ratesUseCountry(rates, country) || countriesUsed.includes(country)) {
                inUse.push({ path: `shippingCountries.${country}`, code: 'COUNTRY_IN_USE', detail: name });
              }
            }
            for (const { country, zone } of removedZones) {
              if (ratesUseZone(rates, country, zone)) {
                inUse.push({ path: `shippingCountries.${country}.${zone}`, code: 'ZONE_IN_USE', detail: name });
              }
            }
          };
          const defaultLocale = await getDefaultLocale();
          const methodRows = await strapi
            .db.query(uids().manualShippingMethod)
            .findMany({ orderBy: [{ position: 'asc' }, { id: 'asc' }] });
          for (const row of methodRows) {
            const m = toManualMethod(row);
            check(m.name[defaultLocale] ?? '', m.rates);
          }
          const integrations: IntegrationRow[] = await strapi.db.query(uids().integration).findMany({});
          for (const row of integrations) {
            const def = getProviderDefinition(row.providerId);
            if (!def || !row.config) continue;
            const listed = def.fields.flatMap((f) => {
              const value = row.config?.[f.key];
              return f.type === 'countries' && Array.isArray(value) ? value.filter((c): c is string => typeof c === 'string') : [];
            });
            if (def.id === DPD_PORTUGAL_ID) {
              const services = readDpdServices(row.config.services);
              const merged: ShippingRates = {};
              for (const id of DPD_SERVICE_IDS) {
                for (const [country, rates] of Object.entries(services[id].rates)) {
                  merged[country] = { base: rates.base, zones: { ...(merged[country]?.zones ?? {}), ...rates.zones } };
                }
              }
              check(def.name, merged, listed);
            } else if (def.id === CTT_EXPRESSO_ID) {
              const services = readCttServices(row.config.services);
              const merged: ShippingRates = {};
              for (const id of CTT_SERVICE_IDS) {
                for (const [country, rates] of Object.entries(services[id].rates)) {
                  merged[country] = { base: rates.base, zones: { ...(merged[country]?.zones ?? {}), ...rates.zones } };
                }
              }
              check(def.name, merged, listed);
            } else if (def.id === STORE_PICKUP_ID) {
              const pickup = readStorePickup(row.config.storePickup);
              check(def.name, pickup.rates, [...listed, ...Object.keys(pickup.stores)]);
            } else if (listed.length) {
              check(def.name, {}, listed);
            }
          }
          if (inUse.length) throw new EcommerceValidationError('Invalid settings', inUse);
        }
      }

      if (values.currency && values.currency !== (await getStoreSettings()).currency) {
        const locks = await currencyLocks();
        if (locks.length) throw new EcommerceValidationError('Invalid settings', locks);
      }

      if ('customerAccountsMode' in values || 'storefrontUrl' in values) {
        const current = await getStoreSettings();
        const mode = values.customerAccountsMode ?? current.customerAccountsMode;
        const url = 'storefrontUrl' in values ? values.storefrontUrl : current.storefrontUrl;
        if (mode !== 'GUEST_ONLY' && !url) {
          throw new EcommerceValidationError('Invalid settings', [
            { path: 'customerAccountsMode', code: 'storefront_url_required' },
          ]);
        }
      }

      const changedFields = await writeStoreValues(values as Record<string, unknown>);
      if (changedFields.length) await auditStoreUpdate(changedFields, userId);
      return getStoreSettings();
    },

    /** Processes and uploads a new logo, saves it, then deletes the previous file (best effort). */
    async uploadStoreLogo(
      file: { buffer: Buffer; originalName: string },
      userId?: string | number
    ): Promise<StoreSettings> {
      const images = strapi.plugin(PLUGIN_ID).service('EcommerceImageService');
      const previous = (await getStoreSettings()).logo;
      const logo: StoreLogo = await images.uploadStoreLogo(file);
      try {
        await writeStoreValues({ logo });
      } catch (err) {
        await images.removeFiles([logo]);
        throw err;
      }
      // The new logo is saved: remove the old file before the (best-effort) audit.
      if (previous) await images.removeFiles([previous]);
      await auditStoreUpdate(['logo'], userId);
      return getStoreSettings();
    },

    async removeStoreLogo(userId?: string | number): Promise<StoreSettings> {
      const previous = (await getStoreSettings()).logo;
      if (!previous) return getStoreSettings();
      await writeStoreValues({ logo: null });
      await strapi.plugin(PLUGIN_ID).service('EcommerceImageService').removeFiles([previous]);
      await auditStoreUpdate(['logo'], userId);
      return getStoreSettings();
    },

    /** The DPD Portugal services as stored (defaults before the first save). */
    async getDpdServices(): Promise<DpdServices> {
      return readDpdServices((await findRow(DPD_PORTUGAL_ID))?.config?.services);
    },

    /**
     * Saves the DPD Portugal services (spec 3.2). With no active service the integration is turned
     * off; an active integration refuses services its configuration cannot serve.
     */
    async saveDpdServices(
      input: unknown,
      userId?: string | number
    ): Promise<{ services: DpdServices; active: boolean }> {
      const def = requireDefinition(DPD_PORTUGAL_ID);
      const row = await findRow(DPD_PORTUGAL_ID);
      const errors: ValidationIssue[] = [];
      const services = normalizeDpdServices(input, (await getStoreSettings()).shippingCountries, errors);
      if (errors.length) throw new EcommerceValidationError('Invalid settings', errors);

      const wasActive = row?.active ?? false;
      const anyActive = services.EXPRESS.active || services.PICKUP.active;
      if (wasActive && anyActive) {
        const { values } = decryptAll(row?.secrets ?? null, resolveEncryptionKey(strapi));
        const issues = dpdActivationIssues(
          services,
          configWithDefaults(def, row?.config ?? null),
          (k) => values[k] !== undefined
        );
        if (issues.length) throw new EcommerceValidationError('Invalid settings', issues);
      }
      const active = wasActive && anyActive;

      const q = strapi.db.query(uids().integration);
      const editorId = userId === undefined ? null : String(userId);
      if (row) {
        await q.update({
          where: { id: row.id },
          data: { config: { ...(row.config ?? {}), services }, active, editorId },
        });
      } else {
        await q.create({
          data: {
            providerId: def.id,
            category: def.category,
            active: false,
            config: { services },
            secrets: {},
            editorId,
          },
        });
      }
      invalidate();

      await audit({
        area: AREA,
        action: 'integration.update',
        targetId: def.id,
        userId: userId === undefined ? undefined : String(userId),
        details: { changedFields: ['services'] },
      });
      if (wasActive && !active) {
        await audit({
          area: AREA,
          action: 'integration.deactivate',
          targetId: def.id,
          userId: userId === undefined ? undefined : String(userId),
        });
      }
      return { services, active };
    },

    /** The CTT Expresso services as stored (defaults before the first save). */
    async getCttServices(): Promise<CttServices> {
      return readCttServices((await findRow(CTT_EXPRESSO_ID))?.config?.services);
    },

    /**
     * Saves the CTT Expresso services (spec 3). With no active service the integration is turned
     * off, as with DPD.
     */
    async saveCttServices(
      input: unknown,
      userId?: string | number
    ): Promise<{ services: CttServices; active: boolean }> {
      const def = requireDefinition(CTT_EXPRESSO_ID);
      const row = await findRow(CTT_EXPRESSO_ID);
      const errors: ValidationIssue[] = [];
      const services = normalizeCttServices(input, (await getStoreSettings()).shippingCountries, errors);
      if (errors.length) throw new EcommerceValidationError('Invalid settings', errors);

      const wasActive = row?.active ?? false;
      const active = wasActive && anyCttServiceActive(services);

      const q = strapi.db.query(uids().integration);
      const editorId = userId === undefined ? null : String(userId);
      if (row) {
        await q.update({
          where: { id: row.id },
          data: { config: { ...(row.config ?? {}), services }, active, editorId },
        });
      } else {
        await q.create({
          data: {
            providerId: def.id,
            category: def.category,
            active: false,
            config: { services },
            secrets: {},
            editorId,
          },
        });
      }
      invalidate();

      await audit({
        area: AREA,
        action: 'integration.update',
        targetId: def.id,
        userId: userId === undefined ? undefined : String(userId),
        details: { changedFields: ['services'] },
      });
      if (wasActive && !active) {
        await audit({
          area: AREA,
          action: 'integration.deactivate',
          targetId: def.id,
          userId: userId === undefined ? undefined : String(userId),
        });
      }
      return { services, active };
    },

    /** The store pickup config as stored (defaults before the first save). */
    async getStorePickup(): Promise<StorePickupConfig> {
      return readStorePickup((await findRow(STORE_PICKUP_ID))?.config?.storePickup);
    },

    /**
     * A store of `country` in the current store pickup config, or null (store pickup spec 5). The
     * module's active flag is not read: an unquoted method is already refused by the checkout.
     */
    async findStore(country: string, id: string): Promise<PickupStore | null> {
      const config = readStorePickup((await findRow(STORE_PICKUP_ID))?.config?.storePickup);
      return storesFor(config, country).find((s) => s.id === id) ?? null;
    },

    /**
     * Saves the store pickup config (store pickup spec 2). With no served market (a rate table and
     * a store) the integration is turned off.
     */
    async saveStorePickup(
      input: unknown,
      userId?: string | number
    ): Promise<{ config: StorePickupConfig; active: boolean }> {
      const def = requireDefinition(STORE_PICKUP_ID);
      const row = await findRow(STORE_PICKUP_ID);
      const countries = (await getStoreSettings()).shippingCountries;
      const errors: ValidationIssue[] = [];
      const config = normalizeStorePickup(input, countries, errors);
      if (errors.length) throw new EcommerceValidationError('Invalid settings', errors);

      const wasActive = row?.active ?? false;
      const active = wasActive && storePickupServedCountries(config, countries).length > 0;

      const q = strapi.db.query(uids().integration);
      const editorId = userId === undefined ? null : String(userId);
      if (row) {
        await q.update({
          where: { id: row.id },
          data: { config: { ...(row.config ?? {}), storePickup: config }, active, editorId },
        });
      } else {
        await q.create({
          data: {
            providerId: def.id,
            category: def.category,
            active: false,
            config: { storePickup: config },
            secrets: {},
            editorId,
          },
        });
      }
      invalidate();

      await audit({
        area: AREA,
        action: 'integration.update',
        targetId: def.id,
        userId: userId === undefined ? undefined : String(userId),
        details: { changedFields: ['storePickup'] },
      });
      if (wasActive && !active) {
        await audit({
          area: AREA,
          action: 'integration.deactivate',
          targetId: def.id,
          userId: userId === undefined ? undefined : String(userId),
        });
      }
      return { config, active };
    },

    async listManualMethods(): Promise<ManualMethod[]> {
      const rows = await strapi.db
        .query(uids().manualShippingMethod)
        .findMany({ orderBy: [{ position: 'asc' }, { id: 'asc' }] });
      const used = rows.length ? await manualMethodsInOrders() : new Set<number>();
      return rows.map((r: any) => toManualMethod(r, used));
    },

    async createManualMethod(input: ManualMethodInput, userId?: string | number): Promise<ManualMethod> {
      const { values, errors } = normalizeManualMethod(
        input ?? {},
        await getDefaultLocale(),
        (await getStoreSettings()).shippingCountries
      );
      if (errors.length) throw new EcommerceValidationError('Invalid settings', errors);
      const q = strapi.db.query(uids().manualShippingMethod);
      if (values.position === undefined) {
        const all = await q.findMany({});
        values.position = all.reduce((max: number, r: any) => Math.max(max, r.position ?? 0), 0) + 1;
      }
      const created = await q.create({ data: values });
      await audit({
        area: AREA,
        action: 'manual_method.create',
        targetId: String(created.id),
        userId: userId === undefined ? undefined : String(userId),
      });
      return toManualMethod(created);
    },

    async updateManualMethod(id: number, input: ManualMethodInput, userId?: string | number): Promise<ManualMethod> {
      const q = strapi.db.query(uids().manualShippingMethod);
      const existing = await q.findOne({ where: { id } });
      if (!existing) throw new EcommerceNotFoundError('Shipping method not found');
      const { id: _id, deletable: _deletable, ...current } = toManualMethod(existing);
      // Stored rates of countries or zones no longer configured are dropped, so they cannot block the update.
      const countries = (await getStoreSettings()).shippingCountries;
      const storedRates = pruneShippingRates(current.rates, countries);
      const { values, errors } = normalizeManualMethod(
        { ...current, rates: storedRates, ...(input ?? {}) },
        await getDefaultLocale(),
        countries
      );
      if (errors.length) throw new EcommerceValidationError('Invalid settings', errors);
      const updated = await q.update({ where: { id }, data: values });
      await audit({
        area: AREA,
        action: 'manual_method.update',
        targetId: String(id),
        userId: userId === undefined ? undefined : String(userId),
      });
      return toManualMethod(updated, await manualMethodsInOrders());
    },

    /**
     * Deletes a manual method no order ever used; a used one is refused with
     * `SHIPPING_METHOD_IN_ORDERS` (409): disable it instead.
     */
    async deleteManualMethod(id: number, userId?: string | number): Promise<void> {
      const q = strapi.db.query(uids().manualShippingMethod);
      const existing = await q.findOne({ where: { id } });
      if (!existing) throw new EcommerceNotFoundError('Shipping method not found');
      if ((await manualMethodsInOrders()).has(id)) {
        throw new EcommerceValidationError('Invalid shipping method', [
          { path: 'method', code: 'SHIPPING_METHOD_IN_ORDERS' },
        ]);
      }
      await q.delete({ where: { id } });
      await audit({
        area: AREA,
        action: 'manual_method.delete',
        targetId: String(id),
        userId: userId === undefined ? undefined : String(userId),
      });
    },
  };
};

export default EcommerceSettingsService;
