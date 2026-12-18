import { describe, it, expect } from 'vitest';
import { cttExpressoAdapter } from '../../../../server/src/services/modules/ecommerce/providers/carriers/cttExpresso';

describe('cttExpressoAdapter', () => {
  it('has no cancel API (cancel on the CTT portal); tracking is supported (ctt.tracking.test.ts)', () => {
    const a: any = cttExpressoAdapter;
    expect(a.cancelShipment).toBeUndefined();
    expect(typeof a.track).toBe('function');
    expect(typeof a.trackMany).toBe('function');
  });
});
