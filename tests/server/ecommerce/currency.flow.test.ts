import { describe, it, expect, vi, beforeEach } from 'vitest';

const stripe = vi.hoisted(() => ({
  createCheckoutSession: vi.fn(),
  retrieveCheckoutSession: vi.fn(),
  expireCheckoutSession: vi.fn(),
  createRefund: vi.fn(),
  retrievePaymentIntent: vi.fn(),
  retrieveRefund: vi.fn(),
}));
vi.mock('../../../server/src/services/modules/ecommerce/providers/payments/stripeClient', () => ({
  createStripeClient: () => stripe,
}));

import { __resetEventHandlersForTests } from '../../../server/src/services/modules/ecommerce/events';
import { EcommerceValidationError } from '../../../server/src/services/modules/ecommerce/errors';
import { UIDS, setupCommerce, createOrder, customerIdOf } from './helpers/commerceSetup';

const actor = 'user:1';

beforeEach(() => {
  __resetEventHandlersForTests();
  stripe.createCheckoutSession.mockReset();
  stripe.createCheckoutSession.mockImplementation(async (p: any) => ({
    id: 'cs_1',
    url: 'https://checkout.stripe.com/c/pay/cs_1',
    status: 'open',
    expiresAt: p.expiresAt,
    paymentIntentId: null,
  }));
});

const codesOf = async (p: Promise<unknown>): Promise<string[]> => {
  const e: any = await p.catch((x) => x);
  expect(e).toBeInstanceOf(EcommerceValidationError);
  return e.errors.map((x: any) => x.code);
};

describe('an order keeps the currency it was made in', () => {
  it('manual payments and money refunds are recorded in the order currency', async () => {
    const c = setupCommerce({ currency: 'USD' });
    const orderId = await createOrder(c); // 4500
    await c.payments.addManualPayment(orderId, { amount: 6000, idempotencyKey: 'p1' }, actor);
    expect(c.tables[UIDS.payment].map((p) => p.currency)).toEqual(['USD']);

    const [r] = await c.refunds.create(
      orderId,
      { method: 'MANUAL_TRANSFER', amount: 1500, reason: 'OTHER', idempotencyKey: 'r1' },
      actor
    );
    expect(c.tables[UIDS.refund].find((x) => x.id === r.id).currency).toBe('USD');
    const view = await c.orders.get(orderId);
    expect(view.currency).toBe('USD');
    expect(view.payments.map((p: any) => p.currency)).toEqual(['USD']);
  });

  it('an order made in EUR stays in EUR after the store currency changes', async () => {
    const c = setupCommerce({ currency: 'EUR' });
    const orderId = await createOrder(c);
    const settings = c.services.EcommerceSettingsService;
    const original = settings.getStoreSettings;
    settings.getStoreSettings = async () => ({ ...(await original()), currency: 'GBP' });

    await c.payments.addManualPayment(orderId, { amount: 4500, idempotencyKey: 'p1' }, actor);
    expect(c.tables[UIDS.payment][0].currency).toBe('EUR');
    expect((await c.orders.get(orderId)).currency).toBe('EUR');
  });

  it('a Stripe session charges the order currency', async () => {
    const c = setupCommerce({ currency: 'USD' });
    const orderId = await createOrder(c);
    await c.services.EcommerceStripePaymentService.getOrCreatePaymentLink(orderId, { purpose: 'CHECKOUT', actor });
    expect(stripe.createCheckoutSession.mock.calls.at(-1)![0]).toMatchObject({ amount: 4500, currency: 'USD' });
    expect(c.tables[UIDS.payment].find((p) => p.method === 'STRIPE').currency).toBe('USD');
  });

  it('store credit is issued in the store currency and only pays orders in that currency', async () => {
    const c = setupCommerce({ currency: 'USD' });
    const orderId = await createOrder(c);
    const issued = await c.storeCredits.issue({
      customerId: customerIdOf(c, orderId),
      amount: 1000,
      actor,
      operationKey: 'k1',
    });
    expect(c.tables[UIDS.storeCredit].find((x) => x.id === issued.id).currency).toBe('USD');
    expect(issued.currency).toBe('USD');

    const payment = await c.payments.addStoreCreditPayment(orderId, { code: issued.code, idempotencyKey: 'p' }, actor);
    expect(payment).toMatchObject({ amount: 1000 });
    expect(c.tables[UIDS.payment].find((p) => p.id === payment.id).currency).toBe('USD');
  });

  it('a credit in another currency is refused (STORE_CREDIT_CURRENCY_MISMATCH) and keeps its balance', async () => {
    const c = setupCommerce({ currency: 'USD' });
    const orderId = await createOrder(c);
    const issued = await c.storeCredits.issue({
      customerId: customerIdOf(c, orderId),
      amount: 1000,
      actor,
      operationKey: 'k1',
    });
    c.tables[UIDS.storeCredit].find((x) => x.id === issued.id).currency = 'EUR';
    expect(
      await codesOf(c.payments.addStoreCreditPayment(orderId, { code: issued.code, idempotencyKey: 'p' }, actor))
    ).toEqual(['STORE_CREDIT_CURRENCY_MISMATCH']);
    expect(c.tables[UIDS.storeCredit].find((x) => x.id === issued.id).balance).toBe(1000);
    expect(c.tables[UIDS.payment]).toEqual([]);
  });

  it('a refund to store credit issues the credit in the order currency', async () => {
    const c = setupCommerce({ currency: 'USD' });
    const orderId = await createOrder(c);
    await c.payments.addManualPayment(orderId, { amount: 6000, idempotencyKey: 'p1' }, actor);
    await c.refunds.create(
      orderId,
      { method: 'STORE_CREDIT', amount: 1500, reason: 'OTHER', idempotencyKey: 'r1' },
      actor
    );
    expect(c.tables[UIDS.storeCredit].map((x) => x.currency)).toEqual(['USD']);
    expect(c.tables[UIDS.refund].map((x) => x.currency)).toEqual(['USD']);
  });
});
