import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const stripe = vi.hoisted(() => ({
  createCheckoutSession: vi.fn(),
  retrieveCheckoutSession: vi.fn(),
  expireCheckoutSession: vi.fn(),
  createRefund: vi.fn(),
  retrievePaymentIntent: vi.fn(),
  retrieveRefund: vi.fn(),
}));
vi.mock(
  '../../../server/src/services/modules/ecommerce/providers/payments/stripeClient',
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    createStripeClient: () => stripe,
  })
);

import { asGuest, setupCommerce, UIDS } from './helpers/commerceSetup';
import { __resetEventHandlersForTests } from '../../../server/src/services/modules/ecommerce/events';
import { EcommerceValidationError } from '../../../server/src/services/modules/ecommerce/errors';

/** The customer's own address (Porto). */
const customerAddress = {
  firstName: 'Ana',
  lastName: 'Silva',
  nif: '123456789',
  line1: 'Rua do Cliente 5',
  postalCode: '4000-100',
  city: 'Porto',
  country: 'PT',
  phone: '+351910000000',
};

/** A CTT point as `EcommerceCttPickupPointService.findPoint` returns it (the order point shape). */
const CTT_POINT = {
  id: '8810363',
  name: 'Loja CTT Lousã',
  address: 'Rua Dr. João Santos 1',
  address2: null,
  postalCode: '3200-999',
  city: 'Lousã',
  country: 'PT',
};

const CTT_PONTO = { providerId: 'ctt-expresso', serviceId: 'PARA_AMANHA_PONTO' };
const PRICE = 350;
/** 2 × 2000 + 350 shipping. */
const TOTAL = 4350;

const promotion = (id: number) => ({
  id,
  name: `Interno-${id}`,
  description: null,
  code: null,
  method: 'AUTOMATIC',
  active: true,
  startsAt: '2020-01-01T00:00:00.000Z',
  endsAt: null,
  priority: 0,
  displayName: {},
  eligibility: { mode: 'ALL' },
  conditions: { type: 'GROUP', operator: 'AND', children: [] },
  benefits: { items: [{ type: 'ORDER_PERCENT', percent: 10 }] },
  stacking: { exclusive: false, withProduct: true, withOrder: true, withShipping: true },
  usageLimit: 10,
  perCustomerLimit: null,
  perOrderLimit: null,
  redemptions: 0,
  version: 1,
});

beforeEach(() => {
  __resetEventHandlersForTests();
  for (const fn of Object.values(stripe)) fn.mockReset();
});

afterEach(() => {
  vi.restoreAllMocks();
});

const setup = () => {
  const c = setupCommerce();
  const findCttPoint = vi.fn(async (id: string, _opts?: { offered?: boolean }) =>
    id === CTT_POINT.id ? { ...CTT_POINT } : null
  );
  c.services.EcommerceCttPickupPointService = { findPoint: findCttPoint, search: vi.fn() };
  // DPD's search must never be used for a CTT point.
  const findDpdPoint = vi.fn(async () => null);
  c.services.EcommercePickupPointService = { findPoint: findDpdPoint, search: vi.fn() };
  const findOption = vi.fn(async (_req: any, providerId: string, serviceId: string) =>
    providerId === 'ctt-expresso'
      ? { providerId, serviceId, name: 'Para Amanhã – Ponto CTT', price: PRICE, tax: 23, requiresPickupPoint: true }
      : { providerId, serviceId, name: 'Standard', price: 500, tax: 23 }
  );
  c.services.EcommerceShippingService.findOption = findOption;
  c.services.EcommerceShippingService.quote = vi.fn(async () => ({
    options: [
      { providerId: 'manual', serviceId: '1', name: 'Standard', price: 500, tax: 23 },
      { ...CTT_PONTO, name: 'Para Amanhã – Ponto CTT', price: PRICE, tax: 23, requiresPickupPoint: true },
    ],
    failures: [],
  }));
  const sessions = c.services.EcommerceStorefrontSessionService;
  const checkout = c.services.EcommerceStorefrontCheckoutService;
  const open = async () => {
    const { token } = await sessions.open(null);
    return sessions.resolve(token as string);
  };
  const orderInput = (over: Record<string, unknown> = {}) => ({
    customer: { firstName: 'Ana', lastName: 'Silva', email: 'ana@example.pt' },
    shippingAddress: customerAddress,
    billingAddress: null,
    locale: 'en',
    lines: [{ variantId: 10, quantity: 2 }],
    shippingMethod: CTT_PONTO,
    expectedTotal: TOTAL,
    pickupPointId: CTT_POINT.id,
    ...over,
  });
  const expectNothingConsumed = () => {
    expect(c.tables[UIDS.order]).toHaveLength(0);
    expect(c.tables[UIDS.orderLine]).toHaveLength(0);
    expect(c.tables[UIDS.stockMovement]).toHaveLength(0);
    expect(c.tables[UIDS.promotionRedemption]).toHaveLength(0);
    expect(c.tables[UIDS.promotionCustomerUsage]).toHaveLength(0);
    expect(c.tables[UIDS.promotion][0].redemptions).toBe(0);
    expect(c.tables[UIDS.variant][0].stock).toBe(5);
  };
  return { c, findCttPoint, findDpdPoint, findOption, checkout, open, orderInput, expectNothingConsumed };
};

const issuesOf = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (err) {
    if (err instanceof EcommerceValidationError) return err.errors;
    throw err;
  }
  throw new Error('expected a validation error');
};

describe('storefront checkout with a CTT point service (Ruling 11)', () => {
  it('PARA_AMANHA_PONTO without pickupPointId → PICKUP_POINT_REQUIRED; no order, stock or promotion is consumed', async () => {
    const t = setup();
    t.c.tables[UIDS.promotion].push(promotion(1));
    const s = await t.open();
    const errors = await issuesOf(
      t.checkout.placeOrder(asGuest(s), t.orderInput({ pickupPointId: undefined }), 'key-ctt-001')
    );
    expect(errors).toEqual([{ path: 'pickupPointId', code: 'PICKUP_POINT_REQUIRED' }]);
    expect(t.findCttPoint).not.toHaveBeenCalled();
    t.expectNothingConsumed();
  });

  it('an unknown id → PICKUP_POINT_INVALID, checked as an offered point; nothing is consumed', async () => {
    const t = setup();
    t.c.tables[UIDS.promotion].push(promotion(1));
    const s = await t.open();
    const errors = await issuesOf(
      t.checkout.placeOrder(asGuest(s), t.orderInput({ pickupPointId: '9999999' }), 'key-ctt-002')
    );
    expect(errors).toEqual([{ path: 'pickupPointId', code: 'PICKUP_POINT_INVALID' }]);
    expect(t.findCttPoint).toHaveBeenCalledWith('9999999', { offered: true });
    expect(t.findDpdPoint).not.toHaveBeenCalled();
    t.expectNothingConsumed();
  });

  it('a valid id: the point is the delivery address, billing is the customer address, pickupPoint stored', async () => {
    const t = setup();
    const s = await t.open();
    const placed = await t.checkout.placeOrder(asGuest(s), t.orderInput(), 'key-ctt-003');
    expect(placed.total).toBe(TOTAL);
    const order = t.c.tables[UIDS.order][0];
    expect(order.shippingAddress).toEqual({
      firstName: 'Ana',
      lastName: 'Silva',
      phone: '+351910000000',
      company: 'Loja CTT Lousã',
      line1: 'Rua Dr. João Santos 1',
      postalCode: '3200-999',
      city: 'Lousã',
      country: 'PT',
    });
    expect(order.billingAddress).toMatchObject({ line1: 'Rua do Cliente 5', postalCode: '4000-100', nif: '123456789' });
    expect(order.pickupPoint).toEqual({
      ...CTT_POINT,
      kind: 'CTT',
      customerAddress: expect.objectContaining({ line1: 'Rua do Cliente 5', postalCode: '4000-100' }),
    });
    expect(order.shippingMethod).toMatchObject(CTT_PONTO);
    expect(t.findCttPoint).toHaveBeenCalledWith(CTT_POINT.id, { offered: true });
    expect(t.findDpdPoint).not.toHaveBeenCalled();
    // The shipping price is taken at the point's address.
    for (const [req] of t.findOption.mock.calls) {
      expect(req).toMatchObject({ country: 'PT', postalCode: '3200-999' });
    }
    // The admin view names it as the next shipment's point.
    const view = await t.c.orders.get(order.id);
    expect(view.nextPickupPoint).toMatchObject({ id: CTT_POINT.id, kind: 'CTT' });
  });

  it('pickupPostalCode plays no part (CTT points are found by id in the local copy)', async () => {
    const t = setup();
    const s = await t.open();
    await t.checkout.placeOrder(asGuest(s), t.orderInput({ pickupPostalCode: '12' }), 'key-ctt-004');
    expect(t.c.tables[UIDS.order]).toHaveLength(1);
    expect(t.findCttPoint).toHaveBeenCalledWith(CTT_POINT.id, { offered: true });
  });

  it('the other CTT services (home) ignore pickupPointId', async () => {
    const t = setup();
    const s = await t.open();
    await t.checkout.placeOrder(
      asGuest(s),
      t.orderInput({ shippingMethod: { providerId: 'ctt-expresso', serviceId: 'PARA_AMANHA' } }),
      'key-ctt-005'
    );
    const order = t.c.tables[UIDS.order][0];
    expect(t.findCttPoint).not.toHaveBeenCalled();
    expect(order.pickupPoint ?? null).toBeNull();
    expect(order.shippingAddress).toMatchObject({ line1: 'Rua do Cliente 5' });
  });

  it('the storefront status never shows the customer address kept on the point', async () => {
    const t = setup();
    const s = await t.open();
    const placed = await t.checkout.placeOrder(asGuest(s), t.orderInput(), 'key-ctt-006');
    const raw = JSON.stringify(await t.checkout.orderStatus(asGuest(s), placed.publicId));
    expect(raw).not.toContain('Rua do Cliente 5');
    expect(raw).not.toContain('customerAddress');
  });
});
