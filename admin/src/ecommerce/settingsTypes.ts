// Mirrors of the server settings and e-mail template types (admin cannot import server code).

export type StoreSettings = {
  storeName: string;
  logo: { url: string; width: number; height: number } | null;
  brandColor: string;
  storefrontUrl: string | null;
  timezone: string;
  /** Where the store ships, with the zones chosen per country (Settings → Shipping → Shipping zones). */
  shippingCountries: ShippingCountry[];
  supportEmail: string | null;
  /**
   * Storefront (BFF) API; optional here so older payloads and fixtures still type-check.
   * Read-only: only the storefront token endpoints (generate/regenerate) set the token id.
   */
  storefrontApiTokenId?: number | null;
  checkoutSessionTtlHours?: number;
  /** Optional here so older payloads and fixtures still type-check; the server always sends them. */
  customerAccountsMode?: CustomerAccountsMode;
  /** ISO 4217 store currency (EUR on older payloads); cannot change while something is pending. */
  currency?: string;
  /** Only on the GET: which server env the registered-customer modes still need (flags, no values). */
  accountsReadiness?: AccountsReadiness;
};

export type CustomerAccountsMode = 'GUEST_ONLY' | 'REGISTERED_ONLY' | 'BOTH';
export type AccountsReadiness = { pepperConfigured: boolean; keyConfigured: boolean };

/** What PUT /store accepts: the logo and the storefront token have their own endpoints. */
export type StoreSettingsInput = Omit<
  StoreSettings,
  'logo' | 'storefrontApiTokenId' | 'accountsReadiness' | 'shippingCountries'
> & {
  /** Saved from Settings → Shipping → Shipping zones (General never sends it). */
  shippingCountries?: ShippingCountry[];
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

/** Generate/regenerate result: `accessKey` is the plain token, shown this one time only. */
export type GeneratedStorefrontToken = StorefrontTokenState & {
  accessKey: string;
  /** Regenerate only: false when the previous token could not be deleted. */
  previousTokenDeleted?: boolean;
};

export type ProviderCategory = 'payment' | 'billing' | 'carrier' | 'email';

export type ProviderField = {
  key: string;
  /** `countries`: a list of upper-case country codes (`string[]`), each a shipping country. */
  type: 'string' | 'secret' | 'boolean' | 'number' | 'select' | 'countries';
  required: boolean;
  default?: unknown;
  options?: string[];
  /** Extra validation for `string` fields (checked by the server). */
  format?: 'email' | 'path';
  /** Admin i18n key */
  label: string;
  /** Admin i18n key of a plain-text "how to find this value" explanation (paragraphs split by blank lines). */
  help?: string;
  /** `credentials`: step 1 of a two-step configure form; the other fields form step 2. */
  group?: 'credentials';
  /** Name of the lookup list (`GET /integrations/:id/lookups`) offered as options for this field. */
  lookup?: string;
};

export type LookupOption = { value: string; label: string };

/** Lists read from the provider with the saved credentials, keyed by lookup name. */
export type LookupResult = {
  lists: Record<string, LookupOption[]>;
  /** Lists the provider could not return: those fields fall back to a plain input. */
  failed: string[];
};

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
  /** A blank or omitted secret keeps the stored value; null deletes a stored optional secret. */
  secrets?: Record<string, string | null>;
};

export type ConnectionResult = {
  ok: boolean;
  code?: 'INVALID_CREDENTIALS' | 'UNREACHABLE' | 'BLOCKED' | 'NOT_IMPLEMENTED' | 'MISSING_FIELDS';
  message?: string;
};

/** `upTo` in kg (at most 3 decimals; null = no upper limit, last bracket only); `price` in cents (VAT included). */
export type WeightBracket = { upTo: number | null; price: number };

/** A zone's own rate for a method: specific brackets, or unavailable there. Absent = inherit the base. */
export type ZoneRate = { mode: 'CUSTOM'; brackets: WeightBracket[] } | { mode: 'OFF' };

/** `base` null = the method serves only the zones with a CUSTOM rate. */
export type CountryRates = { base: WeightBracket[] | null; zones: Record<string, ZoneRate> };

/** Key = ISO country (a shipping country of the store). */
export type ShippingRates = Record<string, CountryRates>;

/** A country the store ships to, with the catalog zones chosen for it (none = whole territory). */
export type ShippingCountry = { country: string; active: boolean; zones: string[] };

export type ManualMethod = {
  id: number;
  name: Record<string, string>;
  /** Weight brackets per country (upper-case code); a country without one is not served. */
  rates: ShippingRates;
  tax: number;
  active: boolean;
  position: number;
  /** False once an order used it: it can be disabled but not deleted. */
  deletable?: boolean;
};

export type ManualMethodInput = Partial<Omit<ManualMethod, 'id' | 'deletable'>>;

/** DPD Portugal services (stored in the `dpd-portugal` integration config). */
export type DpdServiceId = 'EXPRESS' | 'PICKUP';

export type DpdService = {
  active: boolean;
  name: Record<string, string>;
  /** VAT rate (%). */
  tax: number;
  /** Weight brackets per store market; a market without one has no such service. */
  rates: ShippingRates;
};

export type DpdServices = Record<DpdServiceId, DpdService>;

/** PUT result: the integration is turned off when no service is active. */
export type DpdServicesSaveResult = { services: DpdServices; active: boolean };

/** CTT Expresso services (stored in the `ctt-expresso` integration config, spec 3.2). */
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
  /** VAT rate (%). */
  tax: number;
  /** The CTT product code sent with each shipment (editable; production may use others). */
  productCode: string;
  /** Weight brackets per shipping country and zone; a country without one has no such service. */
  rates: ShippingRates;
};

export type CttServices = Record<CttServiceId, CttService>;

/** PUT result: the integration is turned off when no service is active. */
export type CttServicesSaveResult = { services: CttServices; active: boolean };

/** The local copy of the CTT points: how many and when (null before the first copy). */
export type CttPointsStatus = { count: number; syncedAt: string | null };

/** "Atualizar pontos": the new copy, or `alreadyRunning` while the daily job or first copy runs. */
export type CttPointsSyncResult = { count: number; syncedAt: string } | { alreadyRunning: true };

/** A store where customers collect their orders (Store pickup); the country is the market's. */
export type PickupStore = {
  id: string;
  name: string;
  address: string;
  address2: string | null;
  postalCode: string;
  city: string;
  country: string;
  /** The catalog zone of its postal code (sent by the server to the admin; null without zones). */
  zone?: string | null;
};

/** The Store pickup module (stored in the `store-pickup` integration config). */
export type StorePickupConfig = {
  name: Record<string, string>;
  /** VAT rate (%). */
  tax: number;
  /** Weight brackets per store market; a market without one is not served. */
  rates: ShippingRates;
  /** Stores per shipping country; a country with rates and no store is not served. */
  stores: Record<string, PickupStore[]>;
};

/** What PUT sends per store: a new store has no id (the server creates it) nor country. */
export type PickupStoreInput = Omit<PickupStore, 'id' | 'country'> & { id?: string };

export type StorePickupInput = Omit<StorePickupConfig, 'stores'> & {
  stores: Record<string, PickupStoreInput[]>;
};

/** PUT result: the integration is turned off when no country has a rate and a store. */
export type StorePickupSaveResult = { config: StorePickupConfig; active: boolean };

export type EmailTemplateType =
  | 'ORDER_CONFIRMATION'
  | 'PAYMENT_CONFIRMATION'
  | 'PAYMENT_INSTRUCTIONS'
  | 'SUPPLEMENTARY_PAYMENT'
  | 'PARTIAL_SHIPMENT'
  | 'FULL_SHIPMENT'
  | 'TRACKING_UPDATED'
  | 'DELIVERY_STATUS_UPDATED'
  | 'READY_FOR_PICKUP'
  | 'DELIVERY_CONFIRMATION'
  | 'CANCELLATION'
  | 'REFUND_STARTED'
  | 'REFUND_COMPLETED'
  | 'INVOICE_AVAILABLE'
  | 'CREDIT_NOTE_ISSUED'
  | 'STORE_CREDIT_ISSUED'
  | 'STORE_CREDIT_UPDATED'
  | 'EMAIL_VERIFICATION'
  | 'ACCOUNT_VERIFICATION'
  | 'PASSWORD_RESET'
  | 'PASSWORD_CHANGED'
  | 'EMAIL_CHANGE_VERIFICATION'
  | 'EMAIL_CHANGED'
  | 'REGISTRATION_ATTEMPT';

export type CronRunStatus = 'RUNNING' | 'SUCCESS' | 'FAILED' | 'TIMEOUT' | 'INTERRUPTED';
/** One run of a scheduled job, as the cron log keeps it (newest 50). */
export type CronRun = {
  id: number;
  job: string;
  status: CronRunStatus;
  startedAt: string;
  finishedAt: string | null;
  /** Rows deleted per task: guestSessions, customerSessions, linkTokens. */
  results: Record<string, number>;
  failures: { task: string; error: string }[];
};

export type EmailTemplateSummary = { type: EmailTemplateType; customLocales: string[] };

export type VariableDef = {
  path: string;
  description: string;
  kind: 'value' | 'list';
  itemFields?: string[];
};

export type TemplateContent = { subject: string; html: string };

export type EmailTemplateView = TemplateContent & {
  type: EmailTemplateType;
  locale: string;
  isCustom: boolean;
  version: number;
  variables: VariableDef[];
};

export type EmailTemplateVersionView = TemplateContent & {
  id: number;
  version: number;
  authorId: string | null;
  authorName: string | null;
  createdAt: string | null;
};

export type TemplateIssue = {
  code: 'UNKNOWN_VARIABLE' | 'UNSAFE_HTML' | 'SYNTAX';
  detail: string;
};

export type EmailPreview = TemplateContent & { issues: TemplateIssue[] };

/** Field error returned in `details.errors` by the settings endpoints. */
export type SettingsFieldError = {
  path: string;
  code:
    | 'required'
    | 'invalid_url'
    | 'invalid_color'
    | 'invalid_timezone'
    | 'invalid_country'
    | 'invalid_email'
    | 'out_of_range'
    | 'invalid_number'
    | 'invalid_option'
    | 'COUNTRY_IN_USE'
    | 'ZONE_IN_USE'
    | (string & {});
  /** Extra context, e.g. the method or provider name of `COUNTRY_IN_USE` / `ZONE_IN_USE`. */
  detail?: string;
};

/** `details.code` of the secret and e-mail errors. */
export type SettingsErrorCode =
  | 'ENCRYPTION_KEY_MISSING'
  | 'SECRET_UNREADABLE'
  | 'EMAIL_NOT_CONFIGURED'
  | 'EMAIL_SEND_FAILED'
  | 'INVALID_IMAGE'
  | 'UPLOAD_FAILED'
  /** 409: generate was asked while a storefront token is configured. */
  | 'STOREFRONT_TOKEN_EXISTS';

/** Where Stripe must send its webhooks: `path` is relative to the Strapi origin. */
export type StripeWebhookInfo = { path: string; events: string[] };
