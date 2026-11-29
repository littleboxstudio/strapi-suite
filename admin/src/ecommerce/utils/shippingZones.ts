import type { SettingsFieldError, ShippingCountry } from '../settingsTypes';
import { ZONE_CATALOG } from './zoneCatalog';
import { foldText } from './markets';

export { ZONE_CATALOG };

/** A catalog zone's name in `locale` (pt for Portuguese, en otherwise); the id when unknown. */
export function zoneName(id: string, locale: string): string {
  for (const zones of Object.values(ZONE_CATALOG)) {
    const zone = zones.find((z) => z.id === id);
    if (zone) return locale === 'pt' || locale.startsWith('pt-') ? zone.names.pt : zone.names.en;
  }
  return id;
}

/** Adds a country (active, whole territory) at the end; a blank or listed code changes nothing. */
export function addCountry(list: ShippingCountry[], code: string): ShippingCountry[] {
  if (!code || list.some((c) => c.country === code)) return list;
  return [...list, { country: code, active: true, zones: [] }];
}

export function removeCountry(list: ShippingCountry[], code: string): ShippingCountry[] {
  return list.filter((c) => c.country !== code);
}

export function setCountryActive(list: ShippingCountry[], code: string, active: boolean): ShippingCountry[] {
  return list.map((c) => (c.country === code ? { ...c, active } : c));
}

/** Sets a listed country's zones: catalog zones of that country only, once, in catalog order. */
export function setZones(list: ShippingCountry[], code: string, zones: string[]): ShippingCountry[] {
  if (!list.some((c) => c.country === code)) return list;
  const ids = (ZONE_CATALOG[code] ?? []).map((z) => z.id).filter((id) => zones.includes(id));
  return list.map((c) => (c.country === code ? { ...c, zones: ids } : c));
}

/** Every catalog zone of a country, named in `locale`; none for a country without zones. */
export function catalogZones(code: string, locale: string): { id: string; name: string }[] {
  return (ZONE_CATALOG[code] ?? []).map((z) => ({ id: z.id, name: zoneName(z.id, locale) }));
}

/** The listed countries whose name contains `query` (accents and case ignored); all when blank. */
export function filterCountries(
  list: ShippingCountry[],
  nameOf: (code: string) => string,
  query: string
): ShippingCountry[] {
  const q = foldText(query.trim());
  return q ? list.filter((c) => foldText(nameOf(c.country)).includes(q)) : list;
}

/** Country → its configured zones (the rates editors offer these). */
export function zonesOf(list: ShippingCountry[]): Record<string, string[]> {
  return Object.fromEntries(list.map((c) => [c.country, [...c.zones]]));
}

/**
 * The methods named by `COUNTRY_IN_USE` (key `PT`) and `ZONE_IN_USE` (key `PT.PT-AZORES`): what
 * still uses a country or zone the save tried to remove.
 */
export function inUseNames(errors: SettingsFieldError[]): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  errors.forEach((e) => {
    if ((e.code !== 'COUNTRY_IN_USE' && e.code !== 'ZONE_IN_USE') || typeof e.detail !== 'string') return;
    const key = e.path.replace(/^shippingCountries\./, '');
    (out[key] ??= []).push(e.detail);
  });
  return out;
}

/**
 * What blocked a save, ready to show: each removed country (`Espanha`) or zone (`Portugal · Açores`)
 * still used, with the methods using it. The removed rows are gone from the list, so this is shown
 * on its own.
 */
export function blockedRemovals(
  inUse: Record<string, string[]>,
  countryName: (code: string) => string,
  locale: string
): { label: string; names: string[] }[] {
  return Object.entries(inUse).map(([key, names]) => {
    const [country, zone] = key.split('.');
    return { label: zone ? `${countryName(country)} · ${zoneName(zone, locale)}` : countryName(country), names };
  });
}
