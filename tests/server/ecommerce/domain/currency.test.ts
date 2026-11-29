import { describe, expect, it } from 'vitest';
import {
  DEFAULT_CURRENCY,
  SUPPORTED_CURRENCIES,
  formatMoney,
  isSupportedCurrency,
  orderCurrency,
  storeCurrencyOf,
} from '../../../../server/src/services/modules/ecommerce/domain/currency';

describe('store currency', () => {
  it('defaults to EUR, which is supported', () => {
    expect(DEFAULT_CURRENCY).toBe('EUR');
    expect(isSupportedCurrency('EUR')).toBe(true);
  });

  it('only lists currencies with exactly 2 decimals (the amounts are stored in cents)', () => {
    expect(SUPPORTED_CURRENCIES.length).toBeGreaterThan(10);
    for (const code of SUPPORTED_CURRENCIES) {
      const digits = new Intl.NumberFormat('en', { style: 'currency', currency: code }).resolvedOptions()
        .maximumFractionDigits;
      expect([code, digits]).toEqual([code, 2]);
    }
  });

  it('rejects zero/three-decimal currencies, unknown codes, lowercase and non-strings', () => {
    for (const v of ['JPY', 'KWD', 'HUF', 'XXX', 'eur', '', null, 12]) {
      expect(isSupportedCurrency(v)).toBe(false);
    }
    expect(isSupportedCurrency('USD')).toBe(true);
    expect(isSupportedCurrency('GBP')).toBe(true);
    expect(isSupportedCurrency('BRL')).toBe(true);
  });

  it('formatMoney formats cents in the given currency and locale', () => {
    expect(formatMoney(1250, 'pt-PT', 'EUR').replace(/\s/g, ' ')).toBe('12,50 €');
    expect(formatMoney(1250, 'en', 'USD')).toBe('$12.50');
    expect(formatMoney(1250, 'en', 'GBP')).toBe('£12.50');
  });

  it('formatMoney falls back to EUR for a missing or invalid currency, and to en for a bad locale', () => {
    expect(formatMoney(100, 'en', null)).toBe('€1.00');
    expect(formatMoney(100, 'en', 'nope')).toBe('€1.00');
    expect(formatMoney(100, 'xx-invalid-!!', 'USD')).toBe('$1.00');
  });

  it('orderCurrency reads the row currency, EUR for rows written before it existed', () => {
    expect(orderCurrency({ currency: 'USD' })).toBe('USD');
    expect(orderCurrency({ currency: null })).toBe('EUR');
    expect(orderCurrency(null)).toBe('EUR');
  });

  it('storeCurrencyOf reads the settings, EUR when unset or unsupported', () => {
    expect(storeCurrencyOf({ currency: 'GBP' })).toBe('GBP');
    expect(storeCurrencyOf({ currency: 'JPY' })).toBe('EUR');
    expect(storeCurrencyOf({})).toBe('EUR');
    expect(storeCurrencyOf(null)).toBe('EUR');
  });
});
