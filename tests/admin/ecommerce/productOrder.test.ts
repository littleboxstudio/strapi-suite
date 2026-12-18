import { describe, it, expect } from 'vitest';
import { dropPosition, moveItem, parseMovePosition } from '../../../admin/src/ecommerce/utils/productOrder';
import en from '../../../admin/src/core/translations/en.json';
import pt from '../../../admin/src/core/translations/pt.json';

const item = (id: number) => ({ id });
const ids = (list: { id: number }[]) => list.map((i) => i.id);

describe('product order utils', () => {
  it('moves an item to an index, the others keep their order', () => {
    const list = [item(1), item(2), item(3), item(4)];
    expect(ids(moveItem(list, 3, 0))).toEqual([4, 1, 2, 3]);
    expect(ids(moveItem(list, 0, 3))).toEqual([2, 3, 4, 1]);
    expect(ids(moveItem(list, 0, 2))).toEqual([2, 3, 1, 4]);
    expect(ids(moveItem(list, 2, 1))).toEqual([1, 3, 2, 4]);
    expect(ids(moveItem(list, 1, 99))).toEqual([1, 3, 4, 2]);
    expect(moveItem(list, 7, 0)).toBe(list);
    expect(moveItem(list, 2, 2)).toBe(list);
    expect(ids(list)).toEqual([1, 2, 3, 4]);
  });

  it('a dropped row goes to the catalog position of the row it lands on', () => {
    // Page 2 of 50: positions 51..54.
    const rows = [51, 52, 53, 54].map((position) => ({ position }));
    expect(dropPosition(rows, 3, 0)).toBe(51);
    expect(dropPosition(rows, 0, 2)).toBe(53);
    expect(dropPosition(rows, 1, 1)).toBeNull();
    expect(dropPosition(rows, 0, 9)).toBeNull();
  });

  it('accepts a "Move to position" value from 1 to the total only', () => {
    expect(parseMovePosition('1', 10)).toBe(1);
    expect(parseMovePosition(' 10 ', 10)).toBe(10);
    for (const bad of ['0', '11', '-1', '1.5', '2a', '', ' ', '1e1']) expect(parseMovePosition(bad, 10)).toBeNull();
  });

  it('has the ordering texts in English and Portuguese', () => {
    for (const k of [
      'products.table.drag',
      'products.table.position',
      'products.order.handle',
      'products.order.searchDisabled',
      'products.order.saved',
      'products.order.saveError',
      'products.order.moveAction',
      'products.order.moveTitle',
      'products.order.positionLabel',
      'products.order.ofTotal',
      'products.order.invalidPosition',
      'products.order.cancel',
      'products.order.move',
    ]) {
      expect((en as any)[`littlebox-strapi-suite.ecommerce.${k}`]).toBeTruthy();
      expect((pt as any)[`littlebox-strapi-suite.ecommerce.${k}`]).toBeTruthy();
    }
    expect((en as any)['littlebox-strapi-suite.ecommerce.products.order.saved']).toBe('Position saved');
    expect((pt as any)['littlebox-strapi-suite.ecommerce.products.order.saved']).toBe('Posição guardada');
    // The modal's texts are gone.
    expect((en as any)['littlebox-strapi-suite.ecommerce.products.order.open']).toBeUndefined();
    expect((pt as any)['littlebox-strapi-suite.ecommerce.products.order.open']).toBeUndefined();
  });
});
