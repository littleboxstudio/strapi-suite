import { describe, expect, it } from 'vitest';
import { filterMarketsByName } from '../../../admin/src/ecommerce/utils/markets';

describe('filterMarketsByName', () => {
  const names: Record<string, string> = { PT: 'Portugal', ES: 'Espanha', AT: 'Áustria' };
  const nameOf = (code: string) => names[code];

  it('keeps the markets whose name contains the text, ignoring case and accents', () => {
    expect(filterMarketsByName(['PT', 'ES', 'AT'], nameOf, 'ESP')).toEqual(['ES']);
    expect(filterMarketsByName(['PT', 'ES', 'AT'], nameOf, 'austria')).toEqual(['AT']);
    expect(filterMarketsByName(['PT', 'ES', 'AT'], nameOf, 'a')).toEqual(['PT', 'ES', 'AT']);
    expect(filterMarketsByName(['PT', 'ES'], nameOf, 'x')).toEqual([]);
  });

  it('returns every market for a blank search', () => {
    const codes = ['PT', 'ES'];
    expect(filterMarketsByName(codes, nameOf, '  ')).toBe(codes);
  });
});
