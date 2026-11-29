import { describe, it, expect } from 'vitest';
import {
  currencySymbol,
  formatCents,
  parseMoneyToCents,
  STORE_CURRENCIES,
} from '../../../admin/src/ecommerce/utils/money';
import { SUPPORTED_CURRENCIES } from '../../../server/src/services/modules/ecommerce/domain/currency';

describe('money', () => {
  it('formats cents (non-breaking space before the euro sign)', () => {
    expect(formatCents(2990, 'pt-PT')).toBe('29,90 €');
  });
  it('formats in the given currency (EUR by default)', () => {
    expect(formatCents(2990, 'en', 'USD')).toBe('$29.90');
    expect(formatCents(2990, 'en', 'GBP')).toBe('£29.90');
    expect(formatCents(2990, 'en')).toBe('€29.90');
    // A bad code never breaks a page: EUR.
    expect(formatCents(2990, 'en', 'nope')).toBe('€29.90');
  });
  it('currencySymbol is the narrow symbol shown next to amount inputs', () => {
    expect(currencySymbol('EUR', 'pt-PT')).toBe('€');
    expect(currencySymbol('USD', 'en')).toBe('$');
    expect(currencySymbol('GBP', 'pt-PT')).toBe('£');
    expect(currencySymbol('CHF', 'en')).toBe('CHF');
    expect(currencySymbol('nope', 'en')).toBe('€');
  });
  it('the currencies offered mirror the server list (EUR first, 2 decimals each)', () => {
    expect(STORE_CURRENCIES[0]).toBe('EUR');
    expect([...STORE_CURRENCIES]).toEqual([...SUPPORTED_CURRENCIES]);
    for (const c of STORE_CURRENCIES) {
      expect(new Intl.NumberFormat('en', { style: 'currency', currency: c }).resolvedOptions().maximumFractionDigits).toBe(2);
    }
  });
  it('parses input typed with any currency sign', () => {
    expect(parseMoneyToCents('$29.90')).toBe(2990);
    expect(parseMoneyToCents('29,90 £')).toBe(2990);
    expect(parseMoneyToCents('29,90 €')).toBe(2990);
  });
  it('parses user input to cents', () => {
    expect(parseMoneyToCents('29,90')).toBe(2990);
    expect(parseMoneyToCents('29.9')).toBe(2990);
    expect(parseMoneyToCents('1 299,00')).toBe(129900);
    expect(parseMoneyToCents('1,299.50')).toBe(129950);
    expect(parseMoneyToCents('5')).toBe(500);
  });
  it('rejects invalid input', () => {
    expect(parseMoneyToCents('abc')).toBeNull();
    expect(parseMoneyToCents('-1')).toBeNull();
    expect(parseMoneyToCents('')).toBeNull();
    expect(parseMoneyToCents('1,234')).toBeNull();
  });
});
