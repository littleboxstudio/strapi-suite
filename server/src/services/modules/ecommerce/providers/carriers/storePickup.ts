import {
  STORE_PICKUP_ID,
  STORE_PICKUP_SERVICE_ID,
  readStorePickup,
  servedStores,
  storePickupRates,
} from '../../domain/storePickup';
import { orderWeightGrams, selectRate } from '../../domain/shippingRates';
import { shippingDestination } from '../../domain/shippingCountries';
import type { CarrierAdapter } from './types';

const FALLBACK_NAME = 'Store pickup';

/**
 * Store pickup (store pickup spec 2). Quotes are local: one STORE option priced from the country's
 * (or zone's) rate, carrying the stores of the address's effective zone as `pickupPoints`. There is no carrier to ship with, so
 * the adapter has no `createShipment`.
 */
export const storePickupAdapter: CarrierAdapter = {
  async quote(req, rt) {
    const config = readStorePickup(rt.config.storePickup);
    // Called alone (no destination from the shipping service): the request country, whole territory.
    const countries = req.countries ?? [{ country: req.country, active: true, zones: [] }];
    const dest = req.destination ?? shippingDestination(countries, req.country, req.postalCode);
    const stores = servedStores(config, dest, countries);
    if (!stores.length) return [];
    const choice = selectRate(storePickupRates(config, countries), dest, orderWeightGrams(req.items));
    if (!choice.ok) return [];
    const price = choice.price;
    const name =
      config.name[req.locale] || (req.defaultLocale ? config.name[req.defaultLocale] : undefined) || FALLBACK_NAME;
    return [
      {
        providerId: STORE_PICKUP_ID,
        serviceId: STORE_PICKUP_SERVICE_ID,
        name,
        price,
        tax: config.tax,
        zoneRate: choice.zoneRate,
        requiresPickupPoint: true,
        pickupPoints: stores,
      },
    ];
  },
};
