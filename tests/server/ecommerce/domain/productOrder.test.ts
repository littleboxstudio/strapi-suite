import { describe, it, expect } from 'vitest';
import {
  byCatalogOrder,
  isCatalogPosition,
  moveInCatalog,
  nextCatalogPosition,
  sortCatalog,
} from '../../../../server/src/services/modules/ecommerce/domain/productOrder';

const ids = (rows: { id: number }[]) => rows.map((r) => r.id);

describe('catalog order', () => {
  it('sorts by position ascending, products without a position last, ties by id ascending', () => {
    const rows = [
      { id: 5, position: null },
      { id: 1, position: 2 },
      { id: 4, position: 0 },
      { id: 2, position: 2 },
      { id: 3 },
      { id: 6, position: 1 },
    ];
    expect(ids(sortCatalog(rows))).toEqual([4, 6, 1, 2, 3, 5]);
    // The input is not changed.
    expect(ids(rows)).toEqual([5, 1, 4, 2, 3, 6]);
  });

  it('puts position 0 before a missing position, and compares ids when neither has one', () => {
    expect(byCatalogOrder({ id: 9, position: 0 }, { id: 1, position: null })).toBeLessThan(0);
    expect(byCatalogOrder({ id: 1, position: null }, { id: 9, position: 0 })).toBeGreaterThan(0);
    expect(byCatalogOrder({ id: 1 }, { id: 2 })).toBeLessThan(0);
    expect(sortCatalog(null)).toEqual([]);
  });

  it('places a new product after the last positioned one, or at 0 when there are no products', () => {
    expect(nextCatalogPosition(false, null)).toBe(0);
    expect(nextCatalogPosition(false, undefined)).toBe(0);
    expect(nextCatalogPosition(false, 0)).toBe(1);
    expect(nextCatalogPosition(false, 41)).toBe(42);
  });

  it('leaves a new product without a position when some product has none', () => {
    expect(nextCatalogPosition(true, 41)).toBeNull();
    expect(nextCatalogPosition(true, null)).toBeNull();
  });

  it('accepts only whole positions from 1', () => {
    expect(isCatalogPosition(1)).toBe(true);
    expect(isCatalogPosition(9999)).toBe(true);
    for (const bad of [0, -1, 1.5, '2', null, undefined, NaN, Infinity]) expect(isCatalogPosition(bad)).toBe(false);
  });

  it('moves an entry to a 1-based place, clamping past the end; null for an unknown id', () => {
    const list = [1, 2, 3, 4].map((id) => ({ id }));
    expect(ids(moveInCatalog(list, 3, 1)!)).toEqual([3, 1, 2, 4]);
    expect(ids(moveInCatalog(list, 1, 4)!)).toEqual([2, 3, 4, 1]);
    expect(ids(moveInCatalog(list, 1, 3)!)).toEqual([2, 3, 1, 4]);
    expect(ids(moveInCatalog(list, 4, 2)!)).toEqual([1, 4, 2, 3]);
    expect(ids(moveInCatalog(list, 2, 99)!)).toEqual([1, 3, 4, 2]);
    expect(ids(moveInCatalog(list, 2, 2)!)).toEqual([1, 2, 3, 4]);
    expect(moveInCatalog(list, 9, 1)).toBeNull();
  });
});
