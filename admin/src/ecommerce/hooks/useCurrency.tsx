import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { DEFAULT_CURRENCY, formatCents } from '../utils/money';
import FetchStoreCurrency from '../usecases/settings/fetchStoreCurrency';

/**
 * Money is shown in a currency taken from context: the store currency everywhere (catalog,
 * promotions, a new order), and an order's own currency inside its page (`CurrencyProvider`),
 * so an order made before a currency change keeps its currency.
 */
const CurrencyContext = createContext<string>(DEFAULT_CURRENCY);

type StoreCurrency = { currency: string; setCurrency: (currency: string) => void };
const StoreCurrencyContext = createContext<StoreCurrency>({
  currency: DEFAULT_CURRENCY,
  setCurrency: () => undefined,
});

/** Loads the store currency once for the whole module; Settings updates it after a save. */
export const StoreCurrencyProvider = ({ children }: { children: ReactNode }) => {
  const [currency, setCurrency] = useState(DEFAULT_CURRENCY);
  useEffect(() => {
    let cancelled = false;
    new FetchStoreCurrency()
      .execute()
      .then((c) => {
        if (!cancelled && c) setCurrency(c);
      })
      // Unreachable server: EUR, as stores without the setting.
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);
  const store = useMemo(() => ({ currency, setCurrency }), [currency]);
  return (
    <StoreCurrencyContext.Provider value={store}>
      <CurrencyContext.Provider value={currency}>{children}</CurrencyContext.Provider>
    </StoreCurrencyContext.Provider>
  );
};

/** Shows the money below in `currency` (an order's own). */
export const CurrencyProvider = ({ currency, children }: { currency?: string | null; children: ReactNode }) => {
  const store = useContext(StoreCurrencyContext).currency;
  return <CurrencyContext.Provider value={currency || store}>{children}</CurrencyContext.Provider>;
};

/** The currency money is shown in here. */
export const useCurrency = (): string => useContext(CurrencyContext);

/** The store currency and its setter (Settings → General). */
export const useStoreCurrency = (): StoreCurrency => useContext(StoreCurrencyContext);

/** `formatCents` bound to the currency of the context: `(cents, locale) => "€12.50"`. */
export const useFormatCents = (): ((cents: number, locale: string) => string) => {
  const currency = useCurrency();
  return useCallback((cents: number, locale: string) => formatCents(cents, locale, currency), [currency]);
};
