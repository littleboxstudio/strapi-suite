/** Upper bound for any money amount an admin enters, in cents (mirrors the server). */
export const MAX_MONEY_CENTS = 1_000_000_000;

/** Mirror of the server's SUPPORTED_CURRENCIES (ISO 4217, 2 decimals): what the store can sell in. */
export const STORE_CURRENCIES = [
  'EUR', 'USD', 'GBP', 'CHF', 'CAD', 'AUD', 'NZD', 'BRL', 'MXN', 'DKK', 'SEK', 'NOK', 'PLN',
  'CZK', 'RON', 'AED', 'SGD', 'HKD', 'ZAR', 'INR', 'ILS', 'TRY', 'AOA', 'MZN',
] as const;

export const DEFAULT_CURRENCY = 'EUR';

const validCode = (currency: string | null | undefined): string =>
  typeof currency === 'string' && /^[A-Z]{3}$/.test(currency) ? currency : DEFAULT_CURRENCY;

/** Cents as money in `currency` (EUR when missing or invalid). */
export function formatCents(cents: number, locale: string, currency: string = DEFAULT_CURRENCY): string {
  return new Intl.NumberFormat(locale, { style: 'currency', currency: validCode(currency) }).format(cents / 100);
}

/** The currency's narrow sign ("€", "$", "£"; or its code, "CHF"), shown next to amount inputs. */
export function currencySymbol(currency: string, locale: string): string {
  const parts = new Intl.NumberFormat(locale, {
    style: 'currency',
    currency: validCode(currency),
    currencyDisplay: 'narrowSymbol',
  }).formatToParts(0);
  return parts.find((p) => p.type === 'currency')?.value ?? validCode(currency);
}

export function parseMoneyToCents(input: string): number | null {
  // Spaces (also non-breaking) and any currency sign the admin may type ("€", "$", "£"…).
  const s = input.replace(/[\s\p{Sc}]/gu, '');
  if (!/^\d+([.,]\d+)*$/.test(s)) return null;
  const lastSep = Math.max(s.lastIndexOf(','), s.lastIndexOf('.'));
  let intPart = s;
  let decPart = '';
  if (lastSep !== -1) {
    intPart = s.slice(0, lastSep);
    decPart = s.slice(lastSep + 1);
  }
  intPart = intPart.replace(/[.,]/g, '');
  if (decPart.length > 2) return null;
  const cents = Number(intPart) * 100 + Number(decPart.padEnd(2, '0') || 0);
  return Number.isSafeInteger(cents) ? cents : null;
}

/** Decimal amount in the admin's locale, without currency or grouping (e.g. "17,50"): form defaults. */
export function formatAmountInput(cents: number, locale: string): string {
  return new Intl.NumberFormat(locale, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
    useGrouping: false,
  }).format(Math.max(0, cents) / 100);
}
