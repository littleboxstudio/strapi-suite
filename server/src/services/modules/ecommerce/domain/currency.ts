/**
 * The store currency. Every amount is stored in cents with no currency of its own, so the store has
 * one currency at a time (store setting `currency`); orders, payments, refunds and store credits
 * record the currency they were made in. Only currencies with 2 decimals are offered: the cents
 * arithmetic (÷100) is the same for all of them, and Stripe charges them all.
 */
export const DEFAULT_CURRENCY = 'EUR';

/** ISO 4217 codes with 2 decimals that Stripe charges. */
export const SUPPORTED_CURRENCIES = [
  'EUR', 'USD', 'GBP', 'CHF', 'CAD', 'AUD', 'NZD', 'BRL', 'MXN', 'DKK', 'SEK', 'NOK', 'PLN',
  'CZK', 'RON', 'AED', 'SGD', 'HKD', 'ZAR', 'INR', 'ILS', 'TRY', 'AOA', 'MZN',
] as const;

export type CurrencyCode = (typeof SUPPORTED_CURRENCIES)[number];

const SUPPORTED = new Set<string>(SUPPORTED_CURRENCIES);

export const isSupportedCurrency = (value: unknown): value is CurrencyCode =>
  typeof value === 'string' && SUPPORTED.has(value);

/** The currency a stored row (order, payment, refund, store credit) was made in. */
export const orderCurrency = (row: { currency?: string | null } | null | undefined): string =>
  typeof row?.currency === 'string' && row.currency ? row.currency : DEFAULT_CURRENCY;

/** The currency of the store settings (EUR when unset or no longer supported). */
export const storeCurrencyOf = (store: { currency?: unknown } | null | undefined): CurrencyCode =>
  isSupportedCurrency(store?.currency) ? store!.currency as CurrencyCode : DEFAULT_CURRENCY;

const numberFormat = (locale: string, currency: string): Intl.NumberFormat => {
  const code = typeof currency === 'string' && /^[A-Z]{3}$/.test(currency) ? currency : DEFAULT_CURRENCY;
  try {
    return new Intl.NumberFormat(locale, { style: 'currency', currency: code });
  } catch {
    return new Intl.NumberFormat('en', { style: 'currency', currency: code });
  }
};

/** Cents as money in `currency` (EUR when missing), in `locale` (en when invalid). */
export const formatMoney = (cents: number, locale: string, currency: string | null | undefined): string => {
  const n = typeof cents === 'number' && Number.isFinite(cents) ? cents : 0;
  return numberFormat(locale, currency ?? DEFAULT_CURRENCY).format(n / 100);
};
