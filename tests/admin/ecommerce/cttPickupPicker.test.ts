import { describe, it, expect } from 'vitest';
import {
  isCttPointMethod,
  orderPointKept,
  pickupSearchErrorCode,
  pickupSearchErrorId,
  pickupSearchPath,
  pickupTextId,
} from '../../../admin/src/ecommerce/utils/pickupPoints';
import en from '../../../admin/src/core/translations/en.json';
import pt from '../../../admin/src/core/translations/pt.json';

const CTT_PONTO = { providerId: 'ctt-expresso', serviceId: 'PARA_AMANHA_PONTO' };
const CTT_PONTO_2D = { providerId: 'ctt-expresso', serviceId: 'EM_2_DIAS_PONTO' };
const CTT_HOME = { providerId: 'ctt-expresso', serviceId: 'PARA_AMANHA' };
const DPD = { providerId: 'dpd-portugal', serviceId: 'PICKUP' };
const STORE = { providerId: 'store-pickup', serviceId: 'STORE' };

const key = (id: string) => `littlebox-strapi-suite.${id}`;

describe('admin pickup picker with CTT points (Ruling 11)', () => {
  it('isCttPointMethod: the two CTT point services only', () => {
    expect(isCttPointMethod(CTT_PONTO)).toBe(true);
    expect(isCttPointMethod(CTT_PONTO_2D)).toBe(true);
    expect(isCttPointMethod(CTT_HOME)).toBe(false);
    expect(isCttPointMethod(DPD)).toBe(false);
    expect(isCttPointMethod(null)).toBe(false);
  });

  it('the search path: CTT points from the CTT endpoint, DPD (and no provider) from the DPD one', () => {
    expect(pickupSearchPath('ctt-expresso')).toBe('ctt/pickup-points');
    expect(pickupSearchPath('dpd-portugal')).toBe('pickup-points');
    expect(pickupSearchPath(undefined)).toBe('pickup-points');
  });

  it('a CTT point is its own kind: kept between CTT point services, never from DPD or a store', () => {
    expect(orderPointKept(CTT_PONTO, true, CTT_PONTO_2D)).toBe(true);
    expect(orderPointKept(DPD, true, CTT_PONTO)).toBe(false);
    expect(orderPointKept(CTT_PONTO, true, DPD)).toBe(false);
    expect(orderPointKept(STORE, true, CTT_PONTO)).toBe(false);
    expect(orderPointKept(CTT_PONTO, false, CTT_PONTO)).toBe(false);
    // DPD stays as it was.
    expect(orderPointKept(DPD, true, DPD)).toBe(true);
  });

  it('PICKUP_POINTS_UNAVAILABLE is a search code', () => {
    const failure = { response: { data: { error: { details: { code: 'PICKUP_POINTS_UNAVAILABLE' } } } } };
    expect(pickupSearchErrorCode(failure)).toBe('PICKUP_POINTS_UNAVAILABLE');
  });

  it('CTT texts: own hint, empty list and search errors; DPD keeps its own', () => {
    expect(pickupTextId('postalCodeHint', 'ctt-expresso')).toBe('ecommerce.orders.pickup.ctt.postalCodeHint');
    expect(pickupTextId('none', 'ctt-expresso')).toBe('ecommerce.orders.pickup.ctt.none');
    expect(pickupTextId('search', 'ctt-expresso')).toBe('ecommerce.orders.pickup.search');
    expect(pickupTextId('postalCodeHint', 'dpd-portugal')).toBe('ecommerce.orders.pickup.postalCodeHint');
    expect(pickupTextId('current', 'ctt-expresso')).toBe('ecommerce.orders.pickup.ctt.current');
    expect(pickupTextId('keep', 'ctt-expresso')).toBe('ecommerce.orders.pickup.ctt.keep');
    expect(pickupTextId('current', 'dpd-portugal')).toBe('ecommerce.orders.pickup.current');
    expect(pickupTextId('title', null)).toBe('ecommerce.orders.pickup.title');
    expect(pickupSearchErrorId('PICKUP_NOT_AVAILABLE', 'ctt-expresso')).toBe(
      'ecommerce.orders.pickup.ctt.errors.PICKUP_NOT_AVAILABLE'
    );
    expect(pickupSearchErrorId('INVALID_POSTAL_CODE', 'ctt-expresso')).toBe('ecommerce.orders.errors.INVALID_POSTAL_CODE');
    expect(pickupSearchErrorId('PICKUP_NOT_AVAILABLE', 'dpd-portugal')).toBe('ecommerce.orders.errors.PICKUP_NOT_AVAILABLE');
  });

  it('every CTT text exists in en and pt', () => {
    const ids = [
      ...['postalCodeHint', 'none', 'title', 'current', 'keep', 'change'].map((k) => pickupTextId(k, 'ctt-expresso')),
      ...['PICKUP_NOT_AVAILABLE', 'PICKUP_POINTS_UNAVAILABLE', 'PICKUP_SEARCH_FAILED'].map((c) =>
        pickupSearchErrorId(c, 'ctt-expresso')
      ),
    ];
    for (const id of ids) {
      expect((en as Record<string, string>)[key(id)], id).toBeTruthy();
      expect((pt as Record<string, string>)[key(id)], id).toBeTruthy();
    }
    expect((pt as Record<string, string>)[key('ecommerce.orders.pickup.ctt.none')]).toMatch(/pontos CTT/);
    expect((pt as Record<string, string>)[key('ecommerce.orders.pickup.ctt.current')]).toBe('Ponto CTT: {name} ({id})');
    expect((en as Record<string, string>)[key('ecommerce.orders.pickup.ctt.title')]).toBe('CTT Point');
  });
});
