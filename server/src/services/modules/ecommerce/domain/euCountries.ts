/**
 * The 27 EU member states (ISO 3166-1 alpha-2; Greece is `GR`), Portugal included. Decides whether
 * a CTT shipment abroad is intra- or extra-EU (spec 6.1, Ruling 5): extra-EU needs customs data.
 * Portugal is the domestic market: `isIntraEu` and `isExtraEu` check `DOMESTIC_COUNTRY` first, so
 * it is neither.
 */
export const EU_COUNTRIES: readonly string[] = [
  'AT', 'BE', 'BG', 'CY', 'CZ', 'DE', 'DK', 'EE', 'ES', 'FI', 'FR', 'GR', 'HR', 'HU',
  'IE', 'IT', 'LT', 'LU', 'LV', 'MT', 'NL', 'PL', 'PT', 'RO', 'SE', 'SI', 'SK',
];

export const DOMESTIC_COUNTRY = 'PT';

const norm = (country: string) => country.trim().toUpperCase();

/** Abroad, inside the EU (no customs data). */
export const isIntraEu = (country: string): boolean =>
  norm(country) !== DOMESTIC_COUNTRY && EU_COUNTRIES.includes(norm(country));

/** Abroad, outside the EU (customs data required). */
export const isExtraEu = (country: string): boolean =>
  norm(country) !== DOMESTIC_COUNTRY && !EU_COUNTRIES.includes(norm(country));
