/**
 * Test helper: the shipping countries for a list written like the old store markets. `PT-ISL`
 * gives Portugal the Mainland, Madeira and Azores zones (as the shipping zones migration does).
 */
export function toShippingCountries(markets: readonly string[]): { country: string; active: boolean; zones: string[] }[] {
  const out: { country: string; active: boolean; zones: string[] }[] = [];
  for (const m of markets) {
    const country = m === 'PT-ISL' ? 'PT' : m;
    let entry = out.find((c) => c.country === country);
    if (!entry) {
      entry = { country, active: true, zones: [] };
      out.push(entry);
    }
    if (m === 'PT-ISL') entry.zones = ['PT-CONTINENTAL', 'PT-MADEIRA', 'PT-AZORES'];
  }
  return out;
}
