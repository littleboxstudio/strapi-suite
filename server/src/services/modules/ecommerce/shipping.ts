import type { Core } from '@strapi/strapi';
import { PLUGIN_ID } from '../../../config';
import type { ProviderRuntime } from './providers/registry';
import { MAX_MONEY_CENTS } from './domain/orders';
import { EcommerceCarrierError } from './errors';
import { builtInCarrierAdapters } from './providers/carriers';
import type { CarrierAdapter, CarrierCallOptions } from './providers/carriers/types';
import type { ManualMethod, StoreSettings } from './settings';
import {
  hasAnyRate,
  orderWeightGrams,
  readShippingRates,
  selectRate,
  type RateChoice,
  type ShippingRates,
} from './domain/shippingRates';
import {
  shippingDestination,
  storefrontCountries,
  type ShippingCountry,
  type ShippingDestination,
} from './domain/shippingCountries';
import { storeCurrencyOf } from './domain/currency';
import { DPD_SERVICE_IDS, dpdServedCountries, readDpdServices } from './domain/dpdServices';
import type { DpdServiceId } from './domain/dpdServices';
import {
  CTT_EXPRESSO_ID,
  CTT_SERVICE_IDS,
  cttServedCountries,
  hasCttCredentials,
  isCttServiceId,
  readCttServices,
} from './domain/cttServices';
import { DPD_PORTUGAL_ID } from './providers/definitions/dpd-portugal';
import { hasDpdCredentials } from './providers/carriers/dpd/client';
import { STORE_PICKUP_ID, readStorePickup, storePickupRates, storePickupServedCountries } from './domain/storePickup';
import type { PickupStore } from './domain/storePickup';

export type ShippingQuoteRequest = {
  country: string;
  postalCode?: string;
  items: { variantId: number; quantity: number; weight: number; width: number; height: number; depth: number }[];
  subtotal: number;
  locale: string;
  /** Filled by `quote` before calling adapters: the fallback locale for option names. */
  defaultLocale?: string;
  /** Filled by `quote` before calling adapters: the address seen by shipping (country, effective zone). */
  destination?: ShippingDestination;
  /** Filled by `quote` before calling adapters: the store's shipping countries. */
  countries?: ShippingCountry[];
};

/**
 * Why some method was left out for the address: its price depends on the zone and the postal code
 * is missing or invalid. The checkout asks for the address field (never for a zone).
 */
export type ShippingHint = 'POSTAL_CODE_REQUIRED' | 'POSTAL_CODE_INVALID' | null;

export type ShippingOption = {
  providerId: string;
  serviceId: string;
  name: string;
  price: number;
  tax: number;
  estimatedDays?: number;
  /** The storefront/admin must ask for a pickup point (DPD Pickup). Only ever `true`. */
  requiresPickupPoint?: boolean;
  /** The stores to pick from: only on `store-pickup` options (public fields only). */
  pickupPoints?: PickupStore[];
  /** Which rate priced it: 'BASE' (the country's) or the zone id (locally priced methods only). */
  zoneRate?: string;
};

export type CarrierQuoter = (
  req: ShippingQuoteRequest,
  runtime: ProviderRuntime,
  opts?: CarrierCallOptions
) => Promise<ShippingOption[]>;

export const QUOTE_TIMEOUT_MS = 8000;

const adapters = new Map<string, CarrierAdapter>(builtInCarrierAdapters());

/** Merges `adapter` into the one already registered for `providerId`. */
export function registerCarrierAdapter(providerId: string, adapter: CarrierAdapter): void {
  adapters.set(providerId, { ...adapters.get(providerId), ...adapter });
}

export function registerCarrierQuoter(providerId: string, quoter: CarrierQuoter): void {
  registerCarrierAdapter(providerId, { quote: quoter });
}

export function getCarrierAdapter(providerId: string): CarrierAdapter | undefined {
  return adapters.get(providerId);
}

/** Test helper: restores the built-in adapters only. */
export function __resetCarrierQuotersForTests(): void {
  adapters.clear();
  for (const [id, adapter] of builtInCarrierAdapters()) adapters.set(id, adapter);
}

const MAX_PICKUP_POINTS = 100;
const POINT_STRING_FIELDS = ['id', 'name', 'address', 'postalCode', 'city', 'country'] as const;

/** A valid pickup point reduced to its public fields, or null. */
const pickPoint = (p: unknown): PickupStore | null => {
  if (!p || typeof p !== 'object') return null;
  const x = p as Record<string, unknown>;
  if (!POINT_STRING_FIELDS.every((k) => typeof x[k] === 'string')) return null;
  if (x.address2 !== null && typeof x.address2 !== 'string') return null;
  return {
    id: x.id as string,
    name: x.name as string,
    address: x.address as string,
    address2: x.address2 as string | null,
    postalCode: x.postalCode as string,
    city: x.city as string,
    country: x.country as string,
  };
};

const pickOption = (o: unknown, providerId: string): ShippingOption | null => {
  const x = o as Partial<ShippingOption> | null;
  if (!x || typeof x !== 'object') return null;
  const { price, tax, name, serviceId, estimatedDays, requiresPickupPoint, pickupPoints, zoneRate } = x;
  const valid =
    typeof price === 'number' &&
    Number.isInteger(price) &&
    price >= 0 &&
    price <= MAX_MONEY_CENTS &&
    typeof tax === 'number' &&
    Number.isFinite(tax) &&
    tax >= 0 &&
    tax <= 100 &&
    typeof name === 'string' &&
    name.trim() !== '' &&
    typeof serviceId === 'string' &&
    serviceId.trim() !== '' &&
    (estimatedDays === undefined ||
      (typeof estimatedDays === 'number' && Number.isInteger(estimatedDays) && estimatedDays >= 0));
  if (!valid) return null;
  const option: ShippingOption = { providerId, serviceId, name, price, tax };
  if (estimatedDays !== undefined) option.estimatedDays = estimatedDays;
  if (requiresPickupPoint === true) option.requiresPickupPoint = true;
  if (typeof zoneRate === 'string' && /^[A-Z0-9-]{2,40}$/.test(zoneRate)) option.zoneRate = zoneRate;
  if (providerId === STORE_PICKUP_ID) {
    // A store option without a store to pick is useless: dropped.
    const points = Array.isArray(pickupPoints)
      ? pickupPoints
          .map(pickPoint)
          .filter((p): p is PickupStore => p !== null)
          .slice(0, MAX_PICKUP_POINTS)
      : [];
    if (!points.length) return null;
    option.pickupPoints = points;
  }
  return option;
};

const failureCode = (error: unknown): string => {
  const raw = (error as { code?: unknown } | null)?.code;
  if (raw === 'CARRIER_NOT_CONFIGURED') return 'NOT_CONFIGURED';
  return typeof raw === 'string' && /^[A-Z_]{1,40}$/.test(raw) ? raw : 'QUOTE_FAILED';
};

/** The countries a carrier quotes for: its rates (DPD, active services; store pickup) or `config.countries`. */
const carrierCountries = (providerId: string, rt: ProviderRuntime, countries: readonly ShippingCountry[]): string[] => {
  if (providerId === DPD_PORTUGAL_ID) return dpdServedCountries(readDpdServices(rt.config.services), countries);
  if (providerId === CTT_EXPRESSO_ID) return cttServedCountries(readCttServices(rt.config.services), countries);
  if (providerId === STORE_PICKUP_ID) {
    return storePickupServedCountries(readStorePickup(rt.config.storePickup), countries);
  }
  const served = rt.config.countries;
  const active = new Set(countries.filter((c) => c.active).map((c) => c.country));
  return Array.isArray(served) ? served.filter((c): c is string => typeof c === 'string' && active.has(c)) : [];
};

/** The rate tables a carrier prices with locally (zone-dependent: may need the postal code). */
const carrierRates = (providerId: string, rt: ProviderRuntime, countries: readonly ShippingCountry[]): ShippingRates[] => {
  if (providerId === DPD_PORTUGAL_ID) {
    const services = readDpdServices(rt.config.services);
    return DPD_SERVICE_IDS.filter((id) => services[id].active).map((id) => services[id].rates);
  }
  if (providerId === CTT_EXPRESSO_ID) {
    const services = readCttServices(rt.config.services);
    return CTT_SERVICE_IDS.filter((id) => services[id].active).map((id) => services[id].rates);
  }
  if (providerId === STORE_PICKUP_ID) return [storePickupRates(readStorePickup(rt.config.storePickup), countries)];
  return [];
};

const hintOf = (reasons: RateChoice[]): ShippingHint => {
  const failed = reasons.map((r) => ('reason' in r ? r.reason : null));
  if (failed.includes('POSTAL_CODE_REQUIRED')) return 'POSTAL_CODE_REQUIRED';
  if (failed.includes('POSTAL_CODE_INVALID')) return 'POSTAL_CODE_INVALID';
  return null;
};

const withTimeout = <T>(work: Promise<T>, ms: number): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new EcommerceCarrierError('TIMEOUT')), ms);
  });
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
};

type Settings = {
  listManualMethods(): Promise<ManualMethod[]>;
  getStoreSettings(): Promise<StoreSettings>;
  getActiveProviders(category: 'carrier'): Promise<string[]>;
  getRuntime(id: string): Promise<(ProviderRuntime & { active: boolean }) | null>;
};

const EcommerceShippingService = ({ strapi }: { strapi: Core.Strapi }) => {
  const settings = (): Settings => strapi.plugin(PLUGIN_ID).service('EcommerceSettingsService');
  /** The rows of the CTT points copy; null when unknown (the options are then kept). */
  const cttPointCount = async (): Promise<number | null> => {
    try {
      const points: any = strapi.plugin(PLUGIN_ID).service('EcommerceCttPickupPointService');
      return typeof points?.count === 'function' ? Number(await points.count()) : null;
    } catch {
      return null;
    }
  };
  const getDefaultLocale = async (): Promise<string> =>
    strapi.plugin('i18n').service('locales').getDefaultLocale();

  const compare = (a: ShippingOption, b: ShippingOption) =>
    a.price - b.price || a.name.localeCompare(b.name);

  const quote = async (
    req: ShippingQuoteRequest
  ): Promise<{ options: ShippingOption[]; failures: { providerId: string; code: string }[]; hint: ShippingHint }> => {
    const svc = settings();
    const [store, activeCarriers] = await Promise.all([svc.getStoreSettings(), svc.getActiveProviders('carrier')]);
    const options: ShippingOption[] = [];
    const failures: { providerId: string; code: string }[] = [];
    const choices: RateChoice[] = [];

    // The address as shipping sees it: its country's settings and the zone that decides its rates.
    const countries = store.shippingCountries ?? [];
    const destination = shippingDestination(countries, req.country, req.postalCode);
    // A country the store does not ship to (or an inactive one) has no shipping (not a failure).
    if (!destination.active) return { options, failures, hint: null };

    const carriers = activeCarriers.filter((id) => id !== 'manual');
    const defaultLocale =
      activeCarriers.includes('manual') || carriers.length ? await getDefaultLocale() : undefined;

    if (activeCarriers.includes('manual')) {
      const methods = await svc.listManualMethods();
      const grams = orderWeightGrams(req.items);
      for (const m of methods) {
        if (!m.active) continue;
        // Each method resolves its own rate: the zone's, the country's base, or none.
        const choice = selectRate(readShippingRates(m.rates), destination, grams);
        choices.push(choice);
        if (!choice.ok) continue;
        const price = choice.price;
        options.push({
          providerId: 'manual',
          serviceId: String(m.id),
          name: m.name?.[req.locale] || (defaultLocale ? m.name?.[defaultLocale] : undefined) || '',
          price,
          tax: m.tax,
          zoneRate: choice.zoneRate,
        });
      }
    }

    const adapterReq: ShippingQuoteRequest = { ...req, defaultLocale, destination, countries: [...countries] };
    const settled = await Promise.allSettled(
      carriers.map((providerId) =>
        withTimeout(
          (async (): Promise<{ options: ShippingOption[]; invalid: boolean }> => {
            const adapter = adapters.get(providerId);
            if (adapter && !adapter.quote) return { options: [], invalid: false };
            const runtime = await svc.getRuntime(providerId);
            if (!adapter || !runtime || !runtime.active) throw new EcommerceCarrierError('CARRIER_NOT_CONFIGURED');
            // A carrier only quotes for the countries it serves (store pickup: with stores there).
            if (!carrierCountries(providerId, runtime, countries).includes(destination.country)) {
              return { options: [], invalid: false };
            }
            // Zone-dependent local rates (DPD, store pickup) may need the postal code.
            const grams = orderWeightGrams(req.items);
            for (const rates of carrierRates(providerId, runtime, countries)) choices.push(selectRate(rates, destination, grams));
            // Explicit to the adapter (`timedFetch` assumes 10 s); the race below is the backstop.
            const result = await adapter.quote!(
              adapterReq,
              { config: runtime.config, secrets: runtime.secrets },
              { timeoutMs: QUOTE_TIMEOUT_MS }
            );
            if (!Array.isArray(result)) throw new EcommerceCarrierError('INVALID_QUOTE');
            let valid = result
              .map((o) => pickOption(o, providerId))
              .filter((o): o is ShippingOption => o !== null);
            const invalid = valid.length !== result.length;
            // A CTT point service needs the module's copy of the points: with none, the customer
            // could choose it and then find no point. Counted only when a point option is quoted.
            if (providerId === CTT_EXPRESSO_ID && valid.some((o) => o.requiresPickupPoint)) {
              if ((await cttPointCount()) === 0) valid = valid.filter((o) => !o.requiresPickupPoint);
            }
            return { options: valid, invalid };
          })(),
          QUOTE_TIMEOUT_MS
        )
      )
    );
    settled.forEach((r, i) => {
      const providerId = carriers[i];
      if (r.status === 'fulfilled') {
        options.push(...r.value.options);
        if (r.value.invalid) failures.push({ providerId, code: 'INVALID_QUOTE' });
        return;
      }
      const code = failureCode(r.reason);
      failures.push({ providerId, code });
      strapi.log?.warn?.(`[ecommerce] carrier quote failed for ${providerId}: ${code}`);
    });

    options.sort(compare);
    return { options, failures, hint: hintOf(choices) };
  };

  /**
   * The active shipping countries at least one active method may serve: an active manual method with
   * a rate for the country (its base or a specific zone rate), or an active carrier that quotes for
   * it. The address and the cart still decide each quote. In the order of the shipping countries.
   */
  const shippableCountries = async (): Promise<string[]> => {
    const svc = settings();
    const [store, active] = await Promise.all([svc.getStoreSettings(), svc.getActiveProviders('carrier')]);
    const countries = store.shippingCountries ?? [];
    const served = new Set<string>();
    if (active.includes('manual')) {
      for (const m of await svc.listManualMethods()) {
        if (!m.active) continue;
        const rates = readShippingRates(m.rates);
        for (const c of countries) if (hasAnyRate(rates, c.country)) served.add(c.country);
      }
    }
    for (const providerId of active.filter((id) => id !== 'manual')) {
      if (!adapters.get(providerId)?.quote) continue;
      const runtime = await svc.getRuntime(providerId);
      if (!runtime?.active) continue;
      for (const country of carrierCountries(providerId, runtime, countries)) served.add(country);
    }
    return countries.filter((c) => c.active && served.has(c.country)).map((c) => c.country);
  };

  return {
    registerCarrierQuoter,
    registerCarrierAdapter,
    quote,
    shippableCountries,
    /** The storefront's destinations (GET /shipping/countries), named in `locale`, plus the store currency. */
    async storefrontCountries(
      locale: string
    ): Promise<{ countries: { code: string; name: string; shipping: boolean }[]; currency: string }> {
      const store = await settings().getStoreSettings();
      return {
        countries: storefrontCountries(store.shippingCountries ?? [], new Set(await shippableCountries()), locale),
        currency: storeCurrencyOf(store),
      };
    },
    /**
     * The adapter and runtime of an active carrier. With `forShipment` (spec 7) an inactive DPD
     * integration is accepted when its credentials are set, so orders with a service switched off
     * still ship, and so is an inactive store pickup; quotes keep requiring the integration active.
     */
    async carrierFor(
      providerId: string,
      opts: { forShipment?: boolean } = {}
    ): Promise<{ adapter: CarrierAdapter; runtime: ProviderRuntime }> {
      const adapter = adapters.get(providerId);
      const runtime = await settings().getRuntime(providerId);
      const usable =
        !!runtime &&
        (runtime.active || (opts.forShipment === true &&
          ((providerId === DPD_PORTUGAL_ID && hasDpdCredentials(runtime)) ||
          (providerId === CTT_EXPRESSO_ID && hasCttCredentials(runtime)) || providerId === STORE_PICKUP_ID)));
      if (!adapter || !runtime || !usable) throw new EcommerceCarrierError('CARRIER_NOT_CONFIGURED');
      return { adapter, runtime: { config: runtime.config, secrets: runtime.secrets } };
    },
    /** The registered adapter of `providerId` (its capabilities), whatever its configuration. */
    adapterFor(providerId: string): CarrierAdapter | null {
      return adapters.get(providerId) ?? null;
    },
    /**
     * The shipping countries a method may ship to: those it has a rate for (manual, or the DPD
     * service, active or not; store pickup with stores) or lists (other carriers).
     */
    async servedCountries(providerId: string, serviceId: string): Promise<string[]> {
      const svc = settings();
      const countries = (await svc.getStoreSettings()).shippingCountries ?? [];
      const all = countries.map((c) => ({ ...c, active: true }));
      let own: string[] = [];
      if (providerId === 'manual') {
        const method = (await svc.listManualMethods()).find((m) => String(m.id) === serviceId);
        const rates = readShippingRates(method?.rates);
        own = countries.filter((c) => hasAnyRate(rates, c.country)).map((c) => c.country);
      } else if (providerId === DPD_PORTUGAL_ID) {
        const runtime = await svc.getRuntime(providerId);
        const services = readDpdServices(runtime?.config.services);
        own = (DPD_SERVICE_IDS as readonly string[]).includes(serviceId)
          ? countries.filter((c) => hasAnyRate(services[serviceId as DpdServiceId].rates, c.country)).map((c) => c.country)
          : runtime
            ? dpdServedCountries(services, all)
            : [];
      } else if (providerId === CTT_EXPRESSO_ID) {
        const runtime = await svc.getRuntime(providerId);
        const services = readCttServices(runtime?.config.services);
        own = isCttServiceId(serviceId)
          ? countries.filter((c) => hasAnyRate(services[serviceId].rates, c.country)).map((c) => c.country)
          : runtime
            ? cttServedCountries(services, all)
            : [];
      } else if (providerId === STORE_PICKUP_ID) {
        const runtime = await svc.getRuntime(providerId);
        own = runtime ? storePickupServedCountries(readStorePickup(runtime.config.storePickup), all) : [];
      } else {
        const served = (await svc.getRuntime(providerId))?.config.countries;
        own = Array.isArray(served) ? served.filter((c): c is string => typeof c === 'string') : [];
      }
      return countries.map((c) => c.country).filter((c) => own.includes(c));
    },
    /**
     * Whether a method may ship to an address (its zone included), whatever the weight: its rate
     * there (manual, DPD service, store pickup) or its countries (other carriers).
     */
    async servesDestination(providerId: string, serviceId: string, country: string, postalCode?: string | null): Promise<boolean> {
      const svc = settings();
      const countries = (await svc.getStoreSettings()).shippingCountries ?? [];
      const dest = { ...shippingDestination(countries, country, postalCode), active: true };
      if (!dest.known) return false;
      const fits = (rates: ShippingRates) => {
        const choice = selectRate(rates, dest, 0);
        return choice.ok || ('reason' in choice && choice.reason === 'NO_BRACKET');
      };
      if (providerId === 'manual') {
        const method = (await svc.listManualMethods()).find((m) => String(m.id) === serviceId);
        return !!method && fits(readShippingRates(method.rates));
      }
      const runtime = await svc.getRuntime(providerId);
      if (providerId === DPD_PORTUGAL_ID) {
        const services = readDpdServices(runtime?.config.services);
        return (DPD_SERVICE_IDS as readonly string[]).includes(serviceId) && fits(services[serviceId as DpdServiceId].rates);
      }
      if (providerId === CTT_EXPRESSO_ID) {
        const services = readCttServices(runtime?.config.services);
        return isCttServiceId(serviceId) && fits(services[serviceId].rates);
      }
      if (providerId === STORE_PICKUP_ID) return fits(storePickupRates(readStorePickup(runtime?.config.storePickup), countries));
      const served = runtime?.config.countries;
      return Array.isArray(served) && served.includes(dest.country);
    },
    async findOption(
      req: ShippingQuoteRequest,
      providerId: string,
      serviceId: string
    ): Promise<ShippingOption | null> {
      const { options } = await quote(req);
      return options.find((o) => o.providerId === providerId && o.serviceId === serviceId) ?? null;
    },
  };
};

export default EcommerceShippingService;
