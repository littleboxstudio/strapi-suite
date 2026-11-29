import { describe, it, expect } from 'vitest';
import {
  COUNTRY_CODES,
  buildStoreSettingsInput,
  countryOptions,
  currencyLocks,
  currencyOptions,
  extractErrorCode,
  isValidHexColor,
  isValidHttpUrl,
  storeFormFromSettings,
  timezoneOptions,
  validateStoreForm,
  type StoreForm,
} from '../../../admin/src/ecommerce/utils/settingsForm';
import type { StoreSettings } from '../../../admin/src/ecommerce/settingsTypes';

const SETTINGS: StoreSettings = {
  storeName: 'Littlebox',
  logo: null,
  brandColor: '#4945ff',
  storefrontUrl: 'https://shop.example.com',
  timezone: 'Europe/Lisbon',
  shippingCountries: [{ country: 'PT', active: true, zones: [] }],
  supportEmail: null,
};

describe('isValidHttpUrl', () => {
  it('accepts http and https urls', () => {
    expect(isValidHttpUrl('https://shop.example.com')).toBe(true);
    expect(isValidHttpUrl('http://localhost:3000/logo.png')).toBe(true);
  });

  it('rejects other protocols, relative paths and garbage', () => {
    expect(isValidHttpUrl('ftp://example.com')).toBe(false);
    expect(isValidHttpUrl('javascript:alert(1)')).toBe(false);
    expect(isValidHttpUrl('/logo.png')).toBe(false);
    expect(isValidHttpUrl('example.com')).toBe(false);
    expect(isValidHttpUrl('')).toBe(false);
  });

  it('ignores surrounding whitespace', () => {
    expect(isValidHttpUrl('  https://example.com  ')).toBe(true);
  });
});

describe('isValidHexColor', () => {
  it('accepts six-digit hex colours in any case', () => {
    expect(isValidHexColor('#4945ff')).toBe(true);
    expect(isValidHexColor('#ABCDEF')).toBe(true);
  });

  it('rejects short, alpha, named and unprefixed colours', () => {
    expect(isValidHexColor('#fff')).toBe(false);
    expect(isValidHexColor('#4945ff80')).toBe(false);
    expect(isValidHexColor('red')).toBe(false);
    expect(isValidHexColor('4945ff')).toBe(false);
    expect(isValidHexColor('#gggggg')).toBe(false);
  });
});

describe('country and timezone options', () => {
  it('lists every ISO country once, sorted by the localized name', () => {
    const options = countryOptions('en');
    expect(options).toHaveLength(COUNTRY_CODES.length);
    expect(new Set(options.map((o) => o.code)).size).toBe(COUNTRY_CODES.length);
    expect(options.find((o) => o.code === 'PT')?.name).toBe('Portugal');
    const names = options.map((o) => o.name);
    expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b, 'en')));
  });

  it('uses the admin locale for country names', () => {
    expect(countryOptions('pt').find((o) => o.code === 'DE')?.name).toBe('Alemanha');
  });

  it('always includes the current timezone', () => {
    expect(timezoneOptions('Europe/Lisbon')).toContain('Europe/Lisbon');
    expect(timezoneOptions('Etc/Custom')).toContain('Etc/Custom');
  });
});

describe('store form', () => {
  it('maps settings to a form with empty strings for nulls', () => {
    const form = storeFormFromSettings(SETTINGS);
    expect('logoUrl' in form).toBe(false);
    expect(form.supportEmail).toBe('');
    expect(form.storefrontUrl).toBe('https://shop.example.com');
  });

  it('builds the input with trimmed values and null for blank optional fields', () => {
    const form: StoreForm = {
      ...storeFormFromSettings(SETTINGS),
      storeName: '  Littlebox ',
      supportEmail: ' help@example.com ',
    };
    const input = buildStoreSettingsInput(form);
    expect(input.storeName).toBe('Littlebox');
    expect('logo' in input).toBe(false);
    expect('logoUrl' in input).toBe(false);
    expect(input.supportEmail).toBe('help@example.com');
    expect('markets' in input).toBe(false);
    expect('shippingCountries' in input).toBe(false);
  });

  it('carries the customer accounts mode and validates it', () => {
    const form = storeFormFromSettings({ ...SETTINGS, customerAccountsMode: 'BOTH' });
    const input = buildStoreSettingsInput(form);
    expect(input.customerAccountsMode).toBe('BOTH');
    expect('accountPaths' in input).toBe(false);
    expect(validateStoreForm(form)).toEqual([]);
    expect(validateStoreForm({ ...form, storefrontUrl: '' })).toEqual([
      { path: 'customerAccountsMode', code: 'storefront_url_required' },
    ]);
  });

  it('carries the currency (EUR for older payloads) and validates it', () => {
    expect(storeFormFromSettings(SETTINGS).currency).toBe('EUR');
    const form = storeFormFromSettings({ ...SETTINGS, currency: 'USD' });
    expect(form.currency).toBe('USD');
    expect(buildStoreSettingsInput(form).currency).toBe('USD');
    expect(validateStoreForm(form)).toEqual([]);
    expect(validateStoreForm({ ...form, currency: 'JPY' })).toEqual([{ path: 'currency', code: 'invalid_currency' }]);
  });

  it('keeps the session lifetime of the loaded settings', () => {
    const loaded: StoreSettings = { ...SETTINGS, checkoutSessionTtlHours: 24 };
    const input = buildStoreSettingsInput(storeFormFromSettings(loaded));
    expect(input.checkoutSessionTtlHours).toBe(24);
  });

  it('never sends the storefront token id (only generate/regenerate set it)', () => {
    const loaded: StoreSettings = { ...SETTINGS, storefrontApiTokenId: 5, checkoutSessionTtlHours: 24 };
    const input = buildStoreSettingsInput(storeFormFromSettings(loaded));
    expect('storefrontApiTokenId' in input).toBe(false);
  });

  it('does not invent the session lifetime when it was not loaded', () => {
    const input = buildStoreSettingsInput(storeFormFromSettings(SETTINGS));
    expect('checkoutSessionTtlHours' in input).toBe(false);
  });

  it('accepts valid settings', () => {
    expect(validateStoreForm(storeFormFromSettings(SETTINGS))).toEqual([]);
  });

  it('reports every invalid field with the server error codes', () => {
    const form: StoreForm = {
      storeName: ' ',
      brandColor: '#fff',
      storefrontUrl: 'ftp://shop',
      supportEmail: 'nope',
      timezone: '',
      customerAccountsMode: 'GUEST_ONLY',
      currency: 'EUR',
    };
    expect(validateStoreForm(form)).toEqual([
      { path: 'storeName', code: 'required' },
      { path: 'brandColor', code: 'invalid_color' },
      { path: 'storefrontUrl', code: 'invalid_url' },
      { path: 'supportEmail', code: 'invalid_email' },
      { path: 'timezone', code: 'invalid_timezone' },
    ]);
  });
});

describe('extractErrorCode', () => {
  it('reads details.code from a Strapi error envelope', () => {
    const err = { response: { data: { error: { details: { code: 'ENCRYPTION_KEY_MISSING' } } } } };
    expect(extractErrorCode(err)).toBe('ENCRYPTION_KEY_MISSING');
  });

  it('returns null when there is no code', () => {
    expect(extractErrorCode(new Error('boom'))).toBeNull();
    expect(extractErrorCode({ response: { data: { error: { details: {} } } } })).toBeNull();
  });
});

describe('currency', () => {
  it('currencyOptions names every store currency in the locale, sorted by name', () => {
    const options = currencyOptions('en');
    expect(options).toHaveLength(24);
    expect(options.find((o) => o.code === 'EUR')).toEqual({ code: 'EUR', name: 'Euro' });
    expect(options.find((o) => o.code === 'USD')?.name).toBe('US Dollar');
    const names = options.map((o) => o.name);
    expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b, 'en')));
    expect(currencyOptions('pt').find((o) => o.code === 'EUR')?.name).toBe('Euro');
  });

  it('currencyLocks reads what blocks a change: kind and count, in server order', () => {
    expect(
      currencyLocks([
        { path: 'shippingCountries.PT', code: 'COUNTRY_IN_USE', detail: 'Mail' },
        { path: 'currency', code: 'CURRENCY_LOCKED_ORDERS', detail: '3' },
        { path: 'currency', code: 'CURRENCY_LOCKED_STORE_CREDITS', detail: '1' },
      ])
    ).toEqual([
      { code: 'CURRENCY_LOCKED_ORDERS', count: 3 },
      { code: 'CURRENCY_LOCKED_STORE_CREDITS', count: 1 },
    ]);
    expect(currencyLocks([{ path: 'currency', code: 'invalid_currency' }])).toEqual([]);
  });
});
