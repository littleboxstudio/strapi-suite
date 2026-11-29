import { createContext, useContext } from 'react';

/**
 * The zones configured per shipping country (Settings → Shipping → Shipping zones), for the rate
 * editors of the shipping methods. Empty outside the Shipping tab.
 */
const ShippingZonesContext = createContext<Record<string, string[]>>({});

export const ShippingZonesProvider = ShippingZonesContext.Provider;

export const useShippingZones = (): Record<string, string[]> => useContext(ShippingZonesContext);
