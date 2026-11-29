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

import EcommerceOrderService from '../../../server/src/services/modules/ecommerce/orders';
import EcommerceShipmentService from '../../../server/src/services/modules/ecommerce/shipments';
import EcommerceReturnService from '../../../server/src/services/modules/ecommerce/returns';
import EcommerceInvoiceService from '../../../server/src/services/modules/ecommerce/invoices';
import EcommerceStoreCreditService from '../../../server/src/services/modules/ecommerce/storeCredits';
import EcommerceRefundService from '../../../server/src/services/modules/ecommerce/refunds';
import EcommercePaymentService from '../../../server/src/services/modules/ecommerce/payments';
import EcommerceStripePaymentService, {
  subscribeStripeSessionRetirement,
} from '../../../server/src/services/modules/ecommerce/stripePayments';
import EcommerceOrderEditingService from '../../../server/src/services/modules/ecommerce/orderEditing';
import EcommerceOrderHistoryService from '../../../server/src/services/modules/ecommerce/orderHistory';
import EcommerceStockService from '../../../server/src/services/modules/ecommerce/stock';
import EcommerceCustomerService from '../../../server/src/services/modules/ecommerce/customers';
import {
  createEventBus,
  __resetEventHandlersForTests,
} from '../../../server/src/services/modules/ecommerce/events';
import {
  EcommercePaymentError,
  EcommerceValidationError,
} from '../../../server/src/services/modules/ecommerce/errors';
import { createFakeDb, type FakeRelations } from './helpers/fakeDb';
import {
  PROMOTION_UIDS,
  promotionRelations,
  registerPromotionService,
} from './helpers/promotionFakes';
import { toShippingCountries } from './helpers/shippingCountries';

const P = 'plugin::littlebox-strapi-suite.ltb-st-module-ecommerce-';
const UIDS = {
  product: `${P}product`,
  productTranslation: `${P}product-translation`,
  variant: `${P}variant`,
  variantTranslation: `${P}variant-translation`,
  image: `${P}image`,
  customer: `${P}customer`,
  order: `${P}order`,
  orderLine: `${P}order-line`,
  payment: `${P}payment`,
  stockMovement: `${P}stock-movement`,
  orderHistory: `${P}order-history`,
  stripeSession: `${P}stripe-session`,
  refund: `${P}refund`,
  notification: `${P}notification`,
  storeCredit: `${P}store-credit`,
  storeCreditMovement: `${P}store-credit-movement`,
  shipment: `${P}shipment`,
  shipmentEvent: `${P}shipment-event`,
  orderReturn: `${P}order-return`,
  invoice: `${P}invoice`,
  invoiceAllocation: `${P}invoice-allocation`,
  ...PROMOTION_UIDS,
};

const RELATIONS: FakeRelations = {
  [UIDS.product]: {
    translations: [UIDS.productTranslation, 'product'],
    variants: [UIDS.variant, 'product'],
    images: [UIDS.image, 'product'],
  },
  [UIDS.variant]: {
    product: [UIDS.product, 'product', 'manyToOne'],
    translations: [UIDS.variantTranslation, 'variant'],
    images: [UIDS.image, 'variant'],
  },
  [UIDS.customer]: { orders: [UIDS.order, 'customer'] },
  [UIDS.order]: {
    lines: [UIDS.orderLine, 'order'],
    payments: [UIDS.payment, 'order'],
    history: [UIDS.orderHistory, 'order'],
    customer: [UIDS.customer, 'customer', 'manyToOne'],
  },
  [UIDS.payment]: { order: [UIDS.order, 'order', 'manyToOne'] },
  [UIDS.stripeSession]: {
    order: [UIDS.order, 'order', 'manyToOne'],
    payment: [UIDS.payment, 'payment', 'manyToOne'],
  },
  [UIDS.shipment]: { order: [UIDS.order, 'order', 'manyToOne'] },
  [UIDS.orderReturn]: { order: [UIDS.order, 'order', 'manyToOne'] },
  [UIDS.invoice]: {
    order: [UIDS.order, 'order', 'manyToOne'],
    creditedInvoice: [UIDS.invoice, 'creditedInvoice', 'manyToOne'],
  },
  [UIDS.invoiceAllocation]: {
    invoice: [UIDS.invoice, 'invoice', 'manyToOne'],
    payment: [UIDS.payment, 'payment', 'manyToOne'],
    order: [UIDS.order, 'order', 'manyToOne'],
  },
  [UIDS.shipmentEvent]: {
    shipment: [UIDS.shipment, 'shipment', 'manyToOne'],
    order: [UIDS.order, 'order', 'manyToOne'],
  },
  ...promotionRelations({ order: UIDS.order, customer: UIDS.customer }),
};

const HOUR = 3600;
const nowSec = () => Math.floor(Date.now() / 1000);

function setup(
  opts: {
    storefrontUrl?: string | null;
    stripeActive?: boolean;
    stripeConfig?: Record<string, unknown>;
    /** Subscribes the outdated-session retirement to the bus, as `bootstrap` does. */
    retire?: boolean;
  } = {}
) {
  const db = createFakeDb(Object.values(UIDS), RELATIONS, {
    enforceUnique: [UIDS.stockMovement, UIDS.order, UIDS.payment, UIDS.stripeSession],
  });
  const services: Record<string, any> = {};
  const bus = createEventBus(() => undefined);
  const log = { warn: vi.fn(), error: vi.fn(), info: vi.fn() };
  const strapi: any = {
    log,
    db: {
      query: db.query,
      transaction: db.transaction,
      connection: db.connection,
      getConnection: db.connection,
      metadata: db.metadata,
    },
    config: { get: () => ({ uuid: { modules: { ecommerce: UIDS } } }) },
    plugin: (id: string) =>
      id === 'i18n'
        ? {
            service: () => ({
              getDefaultLocale: async () => 'en',
              find: async () => [{ code: 'en' }, { code: 'pt' }],
            }),
          }
        : { service: (name: string) => services[name] },
  };
  services.EcommerceStockService = EcommerceStockService({ strapi });
  // Stock movements re-evaluate the product's automated collections (none here).
  services.EcommerceCollectionService = { syncProducts: vi.fn(async () => undefined) };
  services.EcommerceCustomerService = EcommerceCustomerService({ strapi });
  services.EcommerceCustomerEventService = { record: vi.fn() };
  const realHistory = EcommerceOrderHistoryService({ strapi });
  // Simulates a database failure in the next transaction that records `type`.
  const failHistory = new Set<string>();
  services.EcommerceOrderHistoryService = {
    record: async (entry: any) => {
      if (failHistory.delete(entry.type)) throw new Error('db down');
      return realHistory.record(entry);
    },
  };
  const shippingPrice = { value: 500 };
  services.EcommerceShippingService = {
    findOption: async (_req: any, providerId: string, serviceId: string) => ({
      providerId,
      serviceId,
      name: 'Standard',
      price: shippingPrice.value,
      tax: 23,
    }),
    // The options a shipping charge is added or edited with.
    quote: async () => ({
      options: [{ providerId: 'manual', serviceId: '1', name: 'Standard', price: shippingPrice.value, tax: 23 }],
      failures: [],
    }),
  };
  const stripeState = { active: opts.stripeActive ?? true, runtimeFails: false };
  services.EcommerceSettingsService = {
    getActiveProviders: async () => [],
    getStoreSettings: async () => ({
      shippingCountries: toShippingCountries(['PT']),
      storefrontUrl:
        opts.storefrontUrl === undefined ? 'https://shop.example/' : opts.storefrontUrl,
    }),
    getRuntime: async (id: string) => {
      if (stripeState.runtimeFails) throw new Error('db down');
      return id === 'stripe'
        ? {
            config: opts.stripeConfig ?? {
              paymentSuccessPath: '/checkout/success',
              paymentCancelPath: '/checkout/cancel',
            },
            secrets: { secretKey: 'sk_test_x' },
            active: stripeState.active,
          }
        : null;
    },
  };
  services.EcommerceEventBus = { collector: bus.collector, subscribe: bus.subscribe };
  services.EcommerceOrderService = EcommerceOrderService({ strapi });
  registerPromotionService(strapi, services);
  services.EcommerceShipmentService = EcommerceShipmentService({ strapi });
  services.EcommerceReturnService = EcommerceReturnService({ strapi });
  services.EcommerceInvoiceService = EcommerceInvoiceService({ strapi });
  services.EcommerceStoreCreditService = EcommerceStoreCreditService({ strapi });
  services.EcommerceRefundService = EcommerceRefundService({ strapi });
  services.EcommercePaymentService = EcommercePaymentService({ strapi });
  services.EcommerceStripePaymentService = EcommerceStripePaymentService({ strapi });
  services.EcommerceOrderEditingService = EcommerceOrderEditingService({ strapi });

  const t = db.tables;
  t[UIDS.product].push({ id: 1, active: true });
  t[UIDS.productTranslation].push({ id: 1, product: 1, locale: 'en', name: 'Shirt' });
  t[UIDS.variant].push({
    id: 10,
    product: 1,
    sku: 'SH-M',
    price: 2000,
    tax: 23,
    stock: 5,
    active: true,
  });

  const events: any[] = [];
  bus.subscribe('*', async (e) => {
    events.push(e);
  });
  if (opts.retire) subscribeStripeSessionRetirement(strapi);
  return {
    orders: services.EcommerceOrderService,
    payments: services.EcommercePaymentService,
    stripePayments: services.EcommerceStripePaymentService,
    editing: services.EcommerceOrderEditingService,
    shippingPrice,
    tables: t,
    events,
    log,
    stripeState,
    failNextHistory: (type: string) => failHistory.add(type),
  };
}

const address = {
  firstName: 'Ana',
  lastName: 'Silva',
  line1: 'Rua A 1',
  postalCode: '1000-001',
  city: 'Lisboa',
  country: 'PT',
};

/** Total 4500: 2 × 2000 + 500 shipping. */
/** The orders' shipping method (manual Standard). */
const SHIP = { providerId: 'manual', serviceId: '1' };

const createOrder = async (orders: any) =>
  orders.create(
    {
      customer: { firstName: 'Ana', lastName: 'Silva', email: 'ana@example.pt' },
      shippingAddress: address,
      billingAddress: address,
      locale: 'en',
      lines: [{ variantId: 10, quantity: 2 }],
      shipping: { providerId: 'manual', serviceId: '1' },
    },
    { actor: 'user:1', source: 'admin' }
  );

let sessionSeq = 0;
beforeEach(() => {
  __resetEventHandlersForTests();
  sessionSeq = 0;
  stripe.createCheckoutSession.mockReset();
  stripe.retrieveCheckoutSession.mockReset();
  stripe.expireCheckoutSession.mockReset();
  stripe.retrievePaymentIntent.mockReset();
  // Same Idempotency-Key -> same session, like Stripe.
  const byKey = new Map<string, any>();
  stripe.createCheckoutSession.mockImplementation(async (p: any) => {
    if (byKey.has(p.idempotencyKey)) return byKey.get(p.idempotencyKey);
    sessionSeq += 1;
    const s = {
      id: `cs_${sessionSeq}`,
      url: `https://checkout.stripe.com/c/pay/cs_${sessionSeq}`,
      status: 'open',
      expiresAt: p.expiresAt,
      paymentIntentId: null,
    };
    byKey.set(p.idempotencyKey, s);
    return s;
  });
  stripe.expireCheckoutSession.mockResolvedValue('expired');
});

const actor = 'user:1';

describe('getOrCreatePaymentLink', () => {
  it('returns to the paths set on the Stripe integration, falling back to the defaults', async () => {
    const custom = setup({
      stripeConfig: { paymentSuccessPath: '/obrigado', paymentCancelPath: '/carrinho' },
    });
    const a = await createOrder(custom.orders);
    await custom.stripePayments.getOrCreatePaymentLink(a.id, { purpose: 'CHECKOUT', actor });
    expect(stripe.createCheckoutSession.mock.calls.at(-1)![0]).toMatchObject({
      successUrl: `https://shop.example/obrigado?order=${a.publicId}`,
      cancelUrl: `https://shop.example/carrinho?order=${a.publicId}`,
    });

    const bare = setup({ stripeConfig: {} });
    const b = await createOrder(bare.orders);
    await bare.stripePayments.getOrCreatePaymentLink(b.id, { purpose: 'CHECKOUT', actor });
    expect(stripe.createCheckoutSession.mock.calls.at(-1)![0]).toMatchObject({
      successUrl: `https://shop.example/checkout/success?order=${b.publicId}`,
      cancelUrl: `https://shop.example/checkout/cancel?order=${b.publicId}`,
    });
  });

  it('creates a Stripe session, a PENDING payment and history', async () => {
    const { orders, stripePayments, tables } = setup();
    const order = await createOrder(orders);

    const link = await stripePayments.getOrCreatePaymentLink(order.id, {
      purpose: 'CHECKOUT',
      actor,
    });

    expect(link).toMatchObject({
      url: 'https://checkout.stripe.com/c/pay/cs_1',
      sessionId: 'cs_1',
      amount: 4500,
      reused: false,
    });
    expect(typeof link.expiresAt).toBe('string');

    const params = stripe.createCheckoutSession.mock.calls[0][0];
    const payment = tables[UIDS.payment][0];
    expect(params).toMatchObject({
      amount: 4500,
      currency: 'EUR',
      description: `Order #${order.reference}`,
      customerEmail: 'ana@example.pt',
      successUrl: `https://shop.example/checkout/success?order=${order.publicId}`,
      cancelUrl: `https://shop.example/checkout/cancel?order=${order.publicId}`,
      metadata: { orderId: String(order.id), paymentId: String(payment.id), purpose: 'CHECKOUT' },
      idempotencyKey: `session:${order.id}:4500:0`,
    });
    // 23h55m from now (below Stripe's 24 h maximum).
    expect(Math.abs(params.expiresAt - (nowSec() + 23 * HOUR + 55 * 60))).toBeLessThanOrEqual(5);

    expect(payment).toMatchObject({
      method: 'STRIPE',
      status: 'PENDING',
      amount: 4500,
      externalId: 'cs_1',
    });
    expect(tables[UIDS.stripeSession]).toHaveLength(1);
    expect(tables[UIDS.stripeSession][0]).toMatchObject({
      order: order.id,
      payment: payment.id,
      sessionId: 'cs_1',
      url: 'https://checkout.stripe.com/c/pay/cs_1',
      amount: 4500,
      status: 'OPEN',
      purpose: 'CHECKOUT',
    });
    const h = tables[UIDS.orderHistory].filter((r) => r.type === 'PAYMENT_CREATED');
    expect(h).toHaveLength(1);
    expect(h[0].description).toBe('Stripe payment link created');
    // Creating a link never settles anything.
    expect((await orders.get(order.id)).summary.paid).toBe(0);
  });

  it('Review Focus 3: same due reuses the session; a changed due expires it', async () => {
    const { orders, payments, stripePayments, tables } = setup();
    const order = await createOrder(orders);

    const first = await stripePayments.getOrCreatePaymentLink(order.id, {
      purpose: 'CHECKOUT',
      actor,
    });
    stripe.retrieveCheckoutSession.mockResolvedValueOnce({
      id: first.sessionId,
      status: 'open',
      paymentStatus: 'unpaid',
      paymentIntentId: null,
      amountTotal: 4500,
      metadata: {},
    });
    const second = await stripePayments.getOrCreatePaymentLink(order.id, {
      purpose: 'CHECKOUT',
      actor,
    });
    expect(second).toMatchObject({
      sessionId: first.sessionId,
      url: first.url,
      reused: true,
      amount: 4500,
    });
    expect(stripe.createCheckoutSession).toHaveBeenCalledTimes(1);
    expect(tables[UIDS.payment]).toHaveLength(1);

    // The due changes: 4500 -> 3500.
    await payments.addManualPayment(order.id, { amount: 1000, idempotencyKey: 'm-1' }, actor);
    const third = await stripePayments.getOrCreatePaymentLink(order.id, {
      purpose: 'SUPPLEMENTARY',
      actor,
    });

    expect(stripe.expireCheckoutSession).toHaveBeenCalledWith('cs_1');
    expect(third).toMatchObject({ sessionId: 'cs_2', amount: 3500, reused: false });
    expect(stripe.createCheckoutSession.mock.calls[1][0].idempotencyKey).toBe(
      `session:${order.id}:3500:1`
    );
    const sessions = tables[UIDS.stripeSession];
    expect(sessions.find((s) => s.sessionId === 'cs_1').status).toBe('EXPIRED');
    expect(sessions.find((s) => s.sessionId === 'cs_2')).toMatchObject({
      status: 'OPEN',
      amount: 3500,
      purpose: 'SUPPLEMENTARY',
    });
    const stripePaymentsRows = tables[UIDS.payment].filter((p) => p.method === 'STRIPE');
    expect(stripePaymentsRows.map((p) => [p.externalId, p.status, p.amount])).toEqual([
      ['cs_1', 'CANCELLED', 4500],
      ['cs_2', 'PENDING', 3500],
    ]);
  });

  it('a session of another Stripe account (keys changed) is retired locally and replaced', async () => {
    const { orders, stripePayments, tables } = setup();
    const order = await createOrder(orders);
    await stripePayments.getOrCreatePaymentLink(order.id, { purpose: 'CHECKOUT', actor });
    // The new account does not know the old session: Stripe answers 404.
    stripe.retrieveCheckoutSession.mockRejectedValueOnce(
      new EcommercePaymentError('STRIPE_REQUEST_FAILED', 'x', 'invalid_request_error', 404)
    );

    const next = await stripePayments.getOrCreatePaymentLink(order.id, {
      purpose: 'CHECKOUT',
      actor,
    });

    expect(next).toMatchObject({ sessionId: 'cs_2', reused: false, amount: 4500 });
    expect(stripe.expireCheckoutSession).not.toHaveBeenCalled();
    const sessions = tables[UIDS.stripeSession];
    expect(sessions.find((s) => s.sessionId === 'cs_1').status).toBe('EXPIRED');
    const rows = tables[UIDS.payment].filter((p) => p.method === 'STRIPE');
    expect(rows.map((p) => [p.externalId, p.status])).toEqual([
      ['cs_1', 'CANCELLED'],
      ['cs_2', 'PENDING'],
    ]);
  });

  it('a stale session unknown to the current account is retired locally when the due changes', async () => {
    const { orders, payments, stripePayments, tables } = setup();
    const order = await createOrder(orders);
    await stripePayments.getOrCreatePaymentLink(order.id, { purpose: 'CHECKOUT', actor });
    await payments.addManualPayment(order.id, { amount: 1000, idempotencyKey: 'm-x' }, actor);
    stripe.expireCheckoutSession.mockRejectedValueOnce(
      new EcommercePaymentError('STRIPE_REQUEST_FAILED', 'x', 'invalid_request_error', 404)
    );

    const next = await stripePayments.getOrCreatePaymentLink(order.id, {
      purpose: 'SUPPLEMENTARY',
      actor,
    });

    expect(next).toMatchObject({ sessionId: 'cs_2', reused: false, amount: 3500 });
    expect(tables[UIDS.stripeSession].find((s) => s.sessionId === 'cs_1').status).toBe('EXPIRED');
  });

  it('a reusable session already expired at Stripe is replaced', async () => {
    const { orders, stripePayments, tables } = setup();
    const order = await createOrder(orders);
    await stripePayments.getOrCreatePaymentLink(order.id, { purpose: 'CHECKOUT', actor });
    stripe.retrieveCheckoutSession.mockResolvedValueOnce({
      id: 'cs_1',
      status: 'expired',
      paymentStatus: 'unpaid',
      paymentIntentId: null,
      amountTotal: 4500,
      metadata: {},
    });

    const next = await stripePayments.getOrCreatePaymentLink(order.id, {
      purpose: 'CHECKOUT',
      actor,
    });

    expect(next).toMatchObject({ sessionId: 'cs_2', reused: false });
    expect(tables[UIDS.stripeSession].find((s) => s.sessionId === 'cs_1').status).toBe('EXPIRED');
  });

  it('replaces a session that expires within the hour', async () => {
    const { orders, stripePayments, tables } = setup();
    const order = await createOrder(orders);
    await stripePayments.getOrCreatePaymentLink(order.id, { purpose: 'CHECKOUT', actor });
    tables[UIDS.stripeSession][0].expiresAt = new Date(Date.now() + 30 * 60 * 1000).toISOString();

    const next = await stripePayments.getOrCreatePaymentLink(order.id, {
      purpose: 'CHECKOUT',
      actor,
    });
    expect(next).toMatchObject({ sessionId: 'cs_2', reused: false, amount: 4500 });
    expect(tables[UIDS.stripeSession][0].status).toBe('EXPIRED');
  });

  it('without storefrontUrl -> STOREFRONT_URL_MISSING', async () => {
    const { orders, stripePayments, tables } = setup({ storefrontUrl: null });
    const order = await createOrder(orders);
    const err: any = await stripePayments
      .getOrCreatePaymentLink(order.id, { purpose: 'CHECKOUT', actor })
      .catch((e: any) => e);
    expect(err).toBeInstanceOf(EcommercePaymentError);
    expect(err.code).toBe('STOREFRONT_URL_MISSING');
    expect(stripe.createCheckoutSession).not.toHaveBeenCalled();
    expect(tables[UIDS.payment]).toHaveLength(0);
  });

  it('Stripe inactive -> STRIPE_NOT_CONFIGURED', async () => {
    const { orders, stripePayments } = setup({ stripeActive: false });
    const order = await createOrder(orders);
    await expect(
      stripePayments.getOrCreatePaymentLink(order.id, { purpose: 'CHECKOUT', actor })
    ).rejects.toMatchObject({ code: 'STRIPE_NOT_CONFIGURED' });
    expect(stripe.createCheckoutSession).not.toHaveBeenCalled();
  });

  it('nothing due -> NOTHING_DUE', async () => {
    const { orders, payments, stripePayments } = setup();
    const order = await createOrder(orders);
    await payments.addManualPayment(order.id, { amount: 4500, idempotencyKey: 'm-1' }, actor);
    await expect(
      stripePayments.getOrCreatePaymentLink(order.id, { purpose: 'CHECKOUT', actor })
    ).rejects.toMatchObject({ code: 'NOTHING_DUE' });
  });

  it('cancelled order -> ACTION_NOT_AVAILABLE', async () => {
    const { orders, stripePayments } = setup();
    const order = await createOrder(orders);
    await orders.cancel(order.id, actor);
    const err: any = await stripePayments
      .getOrCreatePaymentLink(order.id, { purpose: 'CHECKOUT', actor })
      .catch((e: any) => e);
    expect(err).toBeInstanceOf(EcommerceValidationError);
    expect(err.errors).toEqual([{ path: 'action', code: 'ACTION_NOT_AVAILABLE' }]);
  });

  it('a Stripe failure leaves a pending payment that the retry reuses with the same key', async () => {
    const { orders, stripePayments, tables } = setup();
    const order = await createOrder(orders);
    stripe.createCheckoutSession.mockRejectedValueOnce(
      new EcommercePaymentError('STRIPE_UNREACHABLE', 'Could not reach Stripe.')
    );
    await expect(
      stripePayments.getOrCreatePaymentLink(order.id, { purpose: 'CHECKOUT', actor })
    ).rejects.toMatchObject({ code: 'STRIPE_UNREACHABLE' });

    const link = await stripePayments.getOrCreatePaymentLink(order.id, {
      purpose: 'CHECKOUT',
      actor,
    });
    expect(link).toMatchObject({ sessionId: 'cs_1', amount: 4500 });
    const [a, b] = stripe.createCheckoutSession.mock.calls.map((c) => c[0]);
    expect(b.idempotencyKey).toBe(a.idempotencyKey);
    expect(b.expiresAt).toBe(a.expiresAt);
    expect(b.metadata).toEqual(a.metadata);
    expect(tables[UIDS.payment]).toHaveLength(1);
    expect(tables[UIDS.payment][0]).toMatchObject({ status: 'PENDING', externalId: 'cs_1' });
  });

  it('an old session that was actually paid is completed instead of replaced', async () => {
    const { orders, payments, stripePayments, tables, events } = setup();
    const order = await createOrder(orders);
    await stripePayments.getOrCreatePaymentLink(order.id, { purpose: 'CHECKOUT', actor });
    // The due changes, but the customer had already paid the old 4500 session.
    await payments.addManualPayment(order.id, { amount: 1000, idempotencyKey: 'm-1' }, actor);
    stripe.expireCheckoutSession.mockResolvedValueOnce('complete');
    stripe.retrieveCheckoutSession.mockResolvedValueOnce({
      id: 'cs_1',
      status: 'complete',
      paymentStatus: 'paid',
      paymentIntentId: 'pi_1',
      amountTotal: 4500,
      metadata: {},
    });

    await expect(
      stripePayments.getOrCreatePaymentLink(order.id, { purpose: 'SUPPLEMENTARY', actor })
    ).rejects.toMatchObject({ code: 'NOTHING_DUE' });

    expect(stripe.createCheckoutSession).toHaveBeenCalledTimes(1);
    const stripeRow = tables[UIDS.payment].find((p) => p.method === 'STRIPE');
    expect(stripeRow).toMatchObject({ status: 'COMPLETED', externalId: 'pi_1', amount: 4500 });
    expect(stripeRow.completedAt).toBeTruthy();
    expect(stripeRow.coverage).toBeTruthy();
    expect(tables[UIDS.stripeSession][0]).toMatchObject({
      status: 'COMPLETE',
      paymentIntentId: 'pi_1',
    });
    const view = await orders.get(order.id);
    expect(view.summary.paid).toBe(5500);
    expect(view.paymentStatus).toBe('REFUND_DUE');
    const completedHistory = tables[UIDS.orderHistory].filter(
      (h) => h.type === 'PAYMENT_COMPLETED' && h.actor === 'system'
    );
    expect(completedHistory).toHaveLength(1);
    expect(
      events.filter((e) => e.type === 'PAYMENT_COMPLETED' && e.payload.method === 'STRIPE')
    ).toHaveLength(1);
  });

  it('a paid old session with remaining due completes it and creates a new session', async () => {
    const { orders, stripePayments, tables } = setup();
    const order = await createOrder(orders);
    await stripePayments.getOrCreatePaymentLink(order.id, { purpose: 'CHECKOUT', actor });
    // The order grows (modification) — simulated by raising the stored total.
    tables[UIDS.order][0].total = 6000;
    stripe.expireCheckoutSession.mockResolvedValueOnce('complete');
    stripe.retrieveCheckoutSession.mockResolvedValueOnce({
      id: 'cs_1',
      status: 'complete',
      paymentStatus: 'paid',
      paymentIntentId: 'pi_1',
      amountTotal: 4500,
      metadata: {},
    });

    const link = await stripePayments.getOrCreatePaymentLink(order.id, {
      purpose: 'SUPPLEMENTARY',
      actor,
    });
    expect(link).toMatchObject({ sessionId: 'cs_2', amount: 1500, reused: false });
    expect(
      tables[UIDS.payment].filter((p) => p.method === 'STRIPE').map((p) => [p.status, p.amount])
    ).toEqual([
      ['COMPLETED', 4500],
      ['PENDING', 1500],
    ]);
  });
});

describe('after an order edit', () => {
  it('a shipping charge that raises the due: the link asks for the new summary.due (spec 6.2)', async () => {
    const { orders, editing, stripePayments } = setup();
    const order = await createOrder(orders);
    const res = await editing.addShippingLine(order.id, { ...SHIP, amount: 150 }, actor, 'op-ship-stripe-1');
    expect(res).toMatchObject({ outcome: 'DUE', difference: 150 });
    expect(res.order.summary.due).toBe(4650);
    const link = await stripePayments.getOrCreatePaymentLink(order.id, { actor });
    expect(link).toMatchObject({ amount: 4650, reused: false });
    expect(stripe.createCheckoutSession.mock.calls[0][0].idempotencyKey).toMatch(
      new RegExp(`^session:${order.id}:4650:`)
    );
  });
});

describe('completeFromSession', () => {
  it('is idempotent', async () => {
    const { orders, stripePayments, tables, events } = setup();
    const order = await createOrder(orders);
    await stripePayments.getOrCreatePaymentLink(order.id, { purpose: 'CHECKOUT', actor });
    const row = tables[UIDS.stripeSession][0];
    const retrieved = {
      id: 'cs_1',
      status: 'complete',
      paymentStatus: 'paid',
      paymentIntentId: 'pi_1',
      amountTotal: 4500,
      metadata: {},
    };
    await stripePayments.completeFromSession(row, retrieved, 'webhook:stripe');
    await stripePayments.completeFromSession(row, retrieved, 'webhook:stripe');

    expect(tables[UIDS.payment][0].status).toBe('COMPLETED');
    expect(tables[UIDS.orderHistory].filter((h) => h.type === 'PAYMENT_COMPLETED')).toHaveLength(1);
    expect(events.filter((e) => e.type === 'PAYMENT_COMPLETED')).toHaveLength(1);
    expect((await orders.get(order.id)).summary.paid).toBe(4500);
  });

  it('an unpaid complete session (async method) keeps the payment PENDING', async () => {
    const { orders, stripePayments, tables } = setup();
    const order = await createOrder(orders);
    await stripePayments.getOrCreatePaymentLink(order.id, { purpose: 'CHECKOUT', actor });
    const row = tables[UIDS.stripeSession][0];
    await stripePayments.completeFromSession(
      row,
      {
        id: 'cs_1',
        status: 'complete',
        paymentStatus: 'unpaid',
        paymentIntentId: 'pi_1',
        amountTotal: 4500,
        metadata: {},
      },
      'webhook:stripe'
    );
    expect(tables[UIDS.payment][0].status).toBe('PENDING');
    expect(tables[UIDS.stripeSession][0]).toMatchObject({
      status: 'COMPLETE',
      paymentIntentId: 'pi_1',
    });

    // While that payment awaits confirmation, no second link is created.
    stripe.retrievePaymentIntent.mockResolvedValueOnce({ id: 'pi_1', status: 'processing' });
    stripe.retrieveCheckoutSession.mockResolvedValueOnce({
      id: 'cs_1',
      status: 'complete',
      paymentStatus: 'unpaid',
      paymentIntentId: 'pi_1',
      amountTotal: 4500,
      metadata: {},
    });
    await expect(
      stripePayments.getOrCreatePaymentLink(order.id, { purpose: 'CHECKOUT', actor })
    ).rejects.toMatchObject({ code: 'PAYMENT_PENDING' });
    expect(stripe.createCheckoutSession).toHaveBeenCalledTimes(1);
    expect(stripe.retrievePaymentIntent).toHaveBeenCalledWith('pi_1');
  });

  /** An order whose Stripe session completed unpaid (async method), payment still PENDING. */
  const awaitingOrder = async (s: ReturnType<typeof setup>) => {
    const order = await createOrder(s.orders);
    await s.stripePayments.getOrCreatePaymentLink(order.id, { purpose: 'CHECKOUT', actor });
    const unpaid = {
      id: 'cs_1',
      status: 'complete',
      paymentStatus: 'unpaid',
      paymentIntentId: 'pi_1',
      amountTotal: 4500,
      metadata: {},
    };
    await s.stripePayments.completeFromSession(s.tables[UIDS.stripeSession][0], unpaid, 'webhook:stripe');
    stripe.retrieveCheckoutSession.mockResolvedValueOnce(unpaid);
    return order;
  };

  it.each(['canceled', 'requires_payment_method'])(
    'F3: a lost async_payment_failed (PaymentIntent %s) fails the payment and a new link is created',
    async (piStatus) => {
      const s = setup();
      const order = await awaitingOrder(s);
      stripe.retrievePaymentIntent.mockResolvedValueOnce({ id: 'pi_1', status: piStatus });

      const link = await s.stripePayments.getOrCreatePaymentLink(order.id, { purpose: 'CHECKOUT', actor });

      expect(link).toMatchObject({ sessionId: 'cs_2', amount: 4500, reused: false });
      expect(s.tables[UIDS.payment][0].status).toBe('FAILED');
      expect(s.tables[UIDS.stripeSession][0].status).toBe('EXPIRED');
      expect(s.tables[UIDS.payment][1]).toMatchObject({ status: 'PENDING', amount: 4500 });
      const failed = s.tables[UIDS.orderHistory].filter((h) => h.type === 'PAYMENT_FAILED');
      expect(failed).toHaveLength(1);
      expect(failed[0].newValue).toMatchObject({ status: 'FAILED', sessionId: 'cs_1' });
    }
  );

  it('F3: a PaymentIntent that succeeded completes the payment as the webhook would', async () => {
    const s = setup();
    const order = await awaitingOrder(s);
    stripe.retrievePaymentIntent.mockResolvedValueOnce({ id: 'pi_1', status: 'succeeded' });
    await expect(
      s.stripePayments.getOrCreatePaymentLink(order.id, { purpose: 'CHECKOUT', actor })
    ).rejects.toMatchObject({ code: 'NOTHING_DUE' });
    expect(s.tables[UIDS.payment][0]).toMatchObject({ status: 'COMPLETED', externalId: 'pi_1' });
    expect(s.events.filter((e) => e.type === 'PAYMENT_COMPLETED')).toHaveLength(1);
    expect(stripe.createCheckoutSession).toHaveBeenCalledTimes(1);
  });
});

describe('sendPaymentInstructions', () => {
  it('MANUAL emits the event without a link and settles nothing', async () => {
    const { orders, payments, tables, events } = setup();
    const order = await createOrder(orders);

    const out = await payments.sendPaymentInstructions(
      order.id,
      { mode: 'MANUAL', instructions: 'IBAN PT50 0000' },
      actor
    );

    expect(out).toEqual({});
    expect(stripe.createCheckoutSession).not.toHaveBeenCalled();
    const e = events.filter((x) => x.type === 'PAYMENT_INSTRUCTIONS_SENT');
    expect(e).toHaveLength(1);
    expect(e[0].orderId).toBe(order.id);
    expect(e[0].payload).toEqual({
      mode: 'MANUAL',
      instructions: 'IBAN PT50 0000',
      amountDue: 4500,
      supplementary: false,
    });
    expect(
      tables[UIDS.orderHistory].filter((h) => h.type === 'PAYMENT_INSTRUCTIONS_SENT')
    ).toHaveLength(1);
    expect(tables[UIDS.payment]).toHaveLength(0);
    expect((await orders.get(order.id)).paymentStatus).toBe('PENDING');
  });

  it('MANUAL validates 1..5000 characters', async () => {
    const { orders, payments } = setup();
    const order = await createOrder(orders);
    for (const instructions of ['', '   ', 'x'.repeat(5001), undefined]) {
      const err: any = await payments
        .sendPaymentInstructions(order.id, { mode: 'MANUAL', instructions }, actor)
        .catch((x: any) => x);
      expect(err).toBeInstanceOf(EcommerceValidationError);
      expect(err.errors[0].path).toBe('instructions');
    }
    await expect(
      payments.sendPaymentInstructions(
        order.id,
        { mode: 'MANUAL', instructions: 'x'.repeat(5000) },
        actor
      )
    ).resolves.toEqual({});
  });

  it('getOrCreatePaymentLink derives the purpose when the caller gives none', async () => {
    const { orders, payments, stripePayments, tables } = setup();
    const order = await createOrder(orders);
    await stripePayments.getOrCreatePaymentLink(order.id, { actor });
    expect(tables[UIDS.stripeSession][0].purpose).toBe('CHECKOUT');
    await payments.addManualPayment(order.id, { amount: 1000, idempotencyKey: 'm-d' }, actor);
    await stripePayments.getOrCreatePaymentLink(order.id, { actor });
    expect(tables[UIDS.stripeSession][1].purpose).toBe('SUPPLEMENTARY');
  });

  it('STRIPE creates a CHECKOUT link before any payment, SUPPLEMENTARY after one', async () => {
    const { orders, payments, tables, events } = setup();
    const order = await createOrder(orders);

    const out = await payments.sendPaymentInstructions(order.id, { mode: 'STRIPE' }, actor);
    expect(out.url).toBe('https://checkout.stripe.com/c/pay/cs_1');
    expect(typeof out.expiresAt).toBe('string');
    expect(tables[UIDS.stripeSession][0].purpose).toBe('CHECKOUT');
    const first = events.filter((x) => x.type === 'PAYMENT_INSTRUCTIONS_SENT')[0];
    expect(first.payload).toEqual({
      mode: 'STRIPE',
      url: out.url,
      expiresAt: out.expiresAt,
      amountDue: 4500,
      supplementary: false,
    });

    await payments.addManualPayment(order.id, { amount: 1000, idempotencyKey: 'm-1' }, actor);
    await payments.sendPaymentInstructions(order.id, { mode: 'STRIPE' }, actor);
    expect(tables[UIDS.stripeSession][1].purpose).toBe('SUPPLEMENTARY');
    const second = events.filter((x) => x.type === 'PAYMENT_INSTRUCTIONS_SENT')[1];
    expect(second.payload).toMatchObject({ mode: 'STRIPE', amountDue: 3500, supplementary: true });
  });

  it('requires SEND_PAYMENT_INSTRUCTIONS', async () => {
    const { orders, payments, events } = setup();
    const order = await createOrder(orders);
    await payments.addManualPayment(order.id, { amount: 4500, idempotencyKey: 'm-1' }, actor);
    const err: any = await payments
      .sendPaymentInstructions(order.id, { mode: 'MANUAL', instructions: 'x' }, actor)
      .catch((x: any) => x);
    expect(err.errors).toEqual([{ path: 'action', code: 'ACTION_NOT_AVAILABLE' }]);
    expect(events.filter((x) => x.type === 'PAYMENT_INSTRUCTIONS_SENT')).toHaveLength(0);
  });

  it('rejects an unknown mode', async () => {
    const { orders, payments } = setup();
    const order = await createOrder(orders);
    const err: any = await payments
      .sendPaymentInstructions(order.id, { mode: 'CASH' } as any, actor)
      .catch((x: any) => x);
    expect(err).toBeInstanceOf(EcommerceValidationError);
    expect(err.errors[0]).toEqual({ path: 'mode', code: 'invalid' });
  });
});

describe('fix round 1', () => {
  const paidSession = (id: string, amountTotal: number) => ({
    id,
    status: 'complete',
    paymentStatus: 'paid',
    paymentIntentId: `pi_${id}`,
    amountTotal,
    metadata: {},
  });

  it('due changes while Stripe creates the session: that session is retired, the link is for the new due', async () => {
    const { orders, payments, stripePayments, tables } = setup();
    const order = await createOrder(orders);
    const impl = stripe.createCheckoutSession.getMockImplementation()!;
    stripe.createCheckoutSession.mockImplementationOnce(async (p: any) => {
      await payments.addManualPayment(order.id, { amount: 1000, idempotencyKey: 'm-race' }, actor);
      return impl(p);
    });

    const link = await stripePayments.getOrCreatePaymentLink(order.id, {
      purpose: 'CHECKOUT',
      actor,
    });

    expect(link).toMatchObject({ sessionId: 'cs_2', amount: 3500, reused: false });
    expect(stripe.expireCheckoutSession).toHaveBeenCalledWith('cs_1');
    const sessions = tables[UIDS.stripeSession];
    expect(sessions.map((s) => [s.sessionId, s.status, s.amount])).toEqual([
      ['cs_1', 'EXPIRED', 4500],
      ['cs_2', 'OPEN', 3500],
    ]);
    expect(
      tables[UIDS.payment].filter((p) => p.method === 'STRIPE').map((p) => [p.status, p.amount])
    ).toEqual([
      ['CANCELLED', 4500],
      ['PENDING', 3500],
    ]);
  });

  it('reusing a session retires every other OPEN session of the order', async () => {
    const { orders, stripePayments, tables } = setup();
    const order = await createOrder(orders);
    await stripePayments.getOrCreatePaymentLink(order.id, { purpose: 'CHECKOUT', actor });
    // A second OPEN row with another amount (left behind by a race).
    tables[UIDS.payment].push({
      id: 99,
      order: order.id,
      method: 'STRIPE',
      status: 'PENDING',
      amount: 1234,
      externalId: 'cs_x',
      metadata: {},
    });
    tables[UIDS.stripeSession].push({
      id: 99,
      order: order.id,
      payment: 99,
      sessionId: 'cs_x',
      url: 'https://checkout.stripe.com/c/pay/cs_x',
      amount: 1234,
      status: 'OPEN',
      expiresAt: new Date(Date.now() + 20 * 3600 * 1000).toISOString(),
      purpose: 'CHECKOUT',
    });
    stripe.retrieveCheckoutSession.mockResolvedValueOnce({
      id: 'cs_1',
      status: 'open',
      paymentStatus: 'unpaid',
      paymentIntentId: null,
      amountTotal: 4500,
      metadata: {},
    });

    const link = await stripePayments.getOrCreatePaymentLink(order.id, {
      purpose: 'CHECKOUT',
      actor,
    });

    expect(link).toMatchObject({ sessionId: 'cs_1', reused: true });
    expect(stripe.expireCheckoutSession).toHaveBeenCalledWith('cs_x');
    expect(stripe.expireCheckoutSession).not.toHaveBeenCalledWith('cs_1');
    expect(
      tables[UIDS.stripeSession].filter((s) => s.status === 'OPEN').map((s) => s.sessionId)
    ).toEqual(['cs_1']);
    expect(tables[UIDS.payment].find((p) => p.id === 99).status).toBe('CANCELLED');
  });

  it('Stripe succeeded but the store transaction failed: the retry returns the same session', async () => {
    const { orders, stripePayments, tables, failNextHistory } = setup();
    const order = await createOrder(orders);
    failNextHistory('PAYMENT_CREATED');
    await expect(
      stripePayments.getOrCreatePaymentLink(order.id, { purpose: 'CHECKOUT', actor })
    ).rejects.toThrow('db down');
    expect(tables[UIDS.stripeSession]).toHaveLength(0);

    const link = await stripePayments.getOrCreatePaymentLink(order.id, {
      purpose: 'CHECKOUT',
      actor,
    });
    expect(link).toMatchObject({ sessionId: 'cs_1', amount: 4500 });
    expect(sessionSeq).toBe(1); // Stripe replayed the same session
    expect(tables[UIDS.stripeSession]).toHaveLength(1);
    expect(tables[UIDS.payment]).toHaveLength(1);
    expect(tables[UIDS.orderHistory].filter((h) => h.type === 'PAYMENT_CREATED')).toHaveLength(1);
  });

  it('a concurrent replay of the same orphan finds the stored row (existing-row branch)', async () => {
    const { orders, stripePayments, tables } = setup();
    const order = await createOrder(orders);
    const impl = stripe.createCheckoutSession.getMockImplementation()!;
    let inner: any;
    // While the first call waits on Stripe, a second call reuses the same reserved payment
    // and key, gets the same session and stores it first.
    stripe.createCheckoutSession.mockImplementationOnce(async (p: any) => {
      inner = await stripePayments.getOrCreatePaymentLink(order.id, { purpose: 'CHECKOUT', actor });
      return impl(p);
    });

    const outer = await stripePayments.getOrCreatePaymentLink(order.id, {
      purpose: 'CHECKOUT',
      actor,
    });

    expect(inner.sessionId).toBe('cs_1');
    expect(outer).toMatchObject({ sessionId: 'cs_1', amount: 4500 });
    expect(sessionSeq).toBe(1);
    expect(tables[UIDS.stripeSession]).toHaveLength(1);
    expect(tables[UIDS.payment]).toHaveLength(1);
    expect(tables[UIDS.orderHistory].filter((h) => h.type === 'PAYMENT_CREATED')).toHaveLength(1);
  });

  it('a retry reuses the stored create params, even if settings changed', async () => {
    const { orders, stripePayments, tables } = setup();
    const order = await createOrder(orders);
    stripe.createCheckoutSession.mockRejectedValueOnce(
      new EcommercePaymentError('STRIPE_UNREACHABLE', 'x')
    );
    await stripePayments
      .getOrCreatePaymentLink(order.id, { purpose: 'CHECKOUT', actor })
      .catch(() => null);
    tables[UIDS.order][0].customerSnapshot = {
      ...tables[UIDS.order][0].customerSnapshot,
      email: 'new@example.pt',
    };
    await stripePayments.getOrCreatePaymentLink(order.id, { purpose: 'CHECKOUT', actor });
    const [a, b] = stripe.createCheckoutSession.mock.calls.map((c) => c[0]);
    expect(b).toEqual(a);
    expect(a.customerEmail).toBe('ana@example.pt');
  });

  it('an idempotency mismatch cancels the orphan and uses a fresh key', async () => {
    const { orders, stripePayments, tables } = setup();
    const order = await createOrder(orders);
    stripe.createCheckoutSession.mockRejectedValueOnce(
      new EcommercePaymentError('STRIPE_REQUEST_FAILED', 'x', 'idempotency_error')
    );
    const link = await stripePayments.getOrCreatePaymentLink(order.id, {
      purpose: 'CHECKOUT',
      actor,
    });
    expect(link.amount).toBe(4500);
    const keys = stripe.createCheckoutSession.mock.calls.map((c) => c[0].idempotencyKey);
    expect(keys).toEqual([`session:${order.id}:4500:0`, `session:${order.id}:4500:1`]);
    expect(tables[UIDS.payment].map((p) => p.status)).toEqual(['CANCELLED', 'PENDING']);
  });

  it('completeFromSession refuses a session whose id or amount does not match', async () => {
    const { orders, stripePayments, tables, log } = setup();
    const order = await createOrder(orders);
    await stripePayments.getOrCreatePaymentLink(order.id, { purpose: 'CHECKOUT', actor });
    const row = tables[UIDS.stripeSession][0];
    for (const bad of [paidSession('cs_other', 4500), paidSession('cs_1', 100)]) {
      await expect(
        stripePayments.completeFromSession(row, bad, 'webhook:stripe')
      ).rejects.toMatchObject({ code: 'STRIPE_SESSION_MISMATCH' });
    }
    expect(tables[UIDS.payment][0].status).toBe('PENDING');
    expect(tables[UIDS.stripeSession][0].status).toBe('OPEN');
    expect(log.warn).toHaveBeenCalledTimes(2);
  });

  it('an awaiting session that is now paid is completed instead of blocking', async () => {
    const { orders, stripePayments, tables } = setup();
    const order = await createOrder(orders);
    await stripePayments.getOrCreatePaymentLink(order.id, { purpose: 'CHECKOUT', actor });
    const row = tables[UIDS.stripeSession][0];
    await stripePayments.completeFromSession(
      row,
      { ...paidSession('cs_1', 4500), paymentStatus: 'unpaid' },
      'webhook:stripe'
    );
    stripe.retrieveCheckoutSession.mockResolvedValueOnce(paidSession('cs_1', 4500));
    await expect(
      stripePayments.getOrCreatePaymentLink(order.id, { purpose: 'CHECKOUT', actor })
    ).rejects.toMatchObject({ code: 'NOTHING_DUE' });
    expect(tables[UIDS.payment][0].status).toBe('COMPLETED');
  });

  it('STRIPE instructions report the link amount as amountDue', async () => {
    const { orders, payments, events } = setup();
    const order = await createOrder(orders);
    await payments.sendPaymentInstructions(order.id, { mode: 'STRIPE' }, actor);
    const e = events.find((x) => x.type === 'PAYMENT_INSTRUCTIONS_SENT');
    expect(e.payload.amountDue).toBe(4500);
  });
});

describe('verification fixes (plan 4, task 10)', () => {
  const rejected401 = () =>
    new EcommercePaymentError(
      'STRIPE_REQUEST_FAILED',
      'Stripe rejected the request (HTTP 401).',
      'invalid_request_error',
      401
    );

  /** A transient failure leaves a PENDING STRIPE payment with no session (an orphan). */
  const withOrphan = async () => {
    const ctx = setup();
    const order = await createOrder(ctx.orders);
    stripe.createCheckoutSession.mockRejectedValueOnce(
      new EcommercePaymentError('STRIPE_UNREACHABLE', 'Could not reach Stripe.')
    );
    await expect(
      ctx.stripePayments.getOrCreatePaymentLink(order.id, { purpose: 'CHECKOUT', actor })
    ).rejects.toMatchObject({ code: 'STRIPE_UNREACHABLE' });
    expect(ctx.tables[UIDS.payment]).toHaveLength(1);
    expect(ctx.tables[UIDS.payment][0]).toMatchObject({
      method: 'STRIPE',
      status: 'PENDING',
      externalId: null,
    });
    return { ...ctx, order };
  };

  it('a definitive Stripe rejection (401) cancels the reserved payment and rethrows', async () => {
    const { orders, stripePayments, tables } = setup();
    const order = await createOrder(orders);
    stripe.createCheckoutSession.mockRejectedValueOnce(rejected401());
    await expect(
      stripePayments.getOrCreatePaymentLink(order.id, { purpose: 'CHECKOUT', actor })
    ).rejects.toMatchObject({ code: 'STRIPE_REQUEST_FAILED', httpStatus: 401 });
    expect(tables[UIDS.payment]).toHaveLength(1);
    expect(tables[UIDS.payment][0]).toMatchObject({ method: 'STRIPE', status: 'CANCELLED' });
    expect(tables[UIDS.stripeSession]).toHaveLength(0);
    const view = await orders.get(order.id);
    expect(view.summary.pendingPayments).toBe(0);
  });

  it.each([409, 429, 500])('HTTP %i keeps the orphan PENDING for a retry', async (status) => {
    const { orders, stripePayments, tables } = setup();
    const order = await createOrder(orders);
    stripe.createCheckoutSession.mockRejectedValueOnce(
      new EcommercePaymentError('STRIPE_REQUEST_FAILED', 'x', 'api_error', status)
    );
    await expect(
      stripePayments.getOrCreatePaymentLink(order.id, { purpose: 'CHECKOUT', actor })
    ).rejects.toMatchObject({ code: 'STRIPE_REQUEST_FAILED' });
    expect(tables[UIDS.payment][0]).toMatchObject({ status: 'PENDING', externalId: null });
  });

  it('an order paid in full by another method cancels the STRIPE orphan', async () => {
    const { orders, payments, tables, order } = await withOrphan();
    await payments.addManualPayment(order.id, { amount: 4500, idempotencyKey: 'm-full' }, actor);
    const stripeRow = tables[UIDS.payment].find((p) => p.method === 'STRIPE');
    expect(stripeRow.status).toBe('CANCELLED');
    const view = await orders.get(order.id);
    expect(view.summary).toMatchObject({ due: 0, pendingPayments: 0 });
  });

  it('a partial payment keeps the orphan (debt remains)', async () => {
    const { payments, tables, order } = await withOrphan();
    await payments.addManualPayment(order.id, { amount: 1000, idempotencyKey: 'm-part' }, actor);
    expect(tables[UIDS.payment].find((p) => p.method === 'STRIPE').status).toBe('PENDING');
  });

  it('cancelling the order cancels the STRIPE orphan', async () => {
    const { orders, tables, order } = await withOrphan();
    const view = await orders.cancel(order.id, actor);
    expect(tables[UIDS.payment][0].status).toBe('CANCELLED');
    expect(view.summary.pendingPayments).toBe(0);
  });

  it('a PENDING STRIPE payment with a session is not treated as an orphan', async () => {
    const { orders, payments, stripePayments, tables } = setup();
    const order = await createOrder(orders);
    await stripePayments.getOrCreatePaymentLink(order.id, { purpose: 'CHECKOUT', actor });
    // A session row without externalId on its payment (defensive: never cancelled here).
    tables[UIDS.payment][0].externalId = null;
    await payments.addManualPayment(order.id, { amount: 4500, idempotencyKey: 'm-full' }, actor);
    expect(tables[UIDS.payment][0].status).toBe('PENDING');
  });
});

describe('retiring outdated links when the amount due changes', () => {
  const withLink = async (opts: Parameters<typeof setup>[0] = {}) => {
    const ctx = setup({ retire: true, ...opts });
    const order = await createOrder(ctx.orders);
    await ctx.stripePayments.getOrCreatePaymentLink(order.id, { purpose: 'CHECKOUT', actor });
    expect(ctx.tables[UIDS.stripeSession][0]).toMatchObject({ status: 'OPEN', amount: 4500 });
    return { ...ctx, order };
  };
  const session = (tables: any, id = 'cs_1') =>
    tables[UIDS.stripeSession].find((s: any) => s.sessionId === id);
  const stripePaymentOf = (tables: any, id = 'cs_1') =>
    tables[UIDS.payment].find((p: any) => p.id === session(tables, id).payment);

  it('a manual payment of the full due retires the link', async () => {
    const { orders, payments, tables, order } = await withLink();
    await payments.addManualPayment(order.id, { amount: 4500, idempotencyKey: 'm-full' }, actor);

    expect(stripe.expireCheckoutSession).toHaveBeenCalledWith('cs_1');
    expect(session(tables).status).toBe('EXPIRED');
    expect(stripePaymentOf(tables).status).toBe('CANCELLED');
    const view = await orders.get(order.id);
    expect(view.summary).toMatchObject({ due: 0, pendingPayments: 0, paid: 4500 });
  });

  it('a partial manual payment retires the link for the old amount', async () => {
    const { orders, payments, tables, order } = await withLink();
    await payments.addManualPayment(order.id, { amount: 1000, idempotencyKey: 'm-part' }, actor);

    expect(stripe.expireCheckoutSession).toHaveBeenCalledWith('cs_1');
    expect(session(tables).status).toBe('EXPIRED');
    expect(stripePaymentOf(tables).status).toBe('CANCELLED');
    const view = await orders.get(order.id);
    expect(view.summary).toMatchObject({ due: 3500, pendingPayments: 0 });
  });

  it('an edit that raises the due retires the link', async () => {
    const { editing, tables, order } = await withLink();
    const res = await editing.addShippingLine(order.id, { ...SHIP, amount: 150 }, actor, 'op-ship-up');
    expect(res.order.summary.due).toBe(4650);
    expect(session(tables).status).toBe('EXPIRED');
    expect(stripePaymentOf(tables).status).toBe('CANCELLED');
    expect(res.order.summary.pendingPayments).toBe(0);
  });

  it('an edit that lowers the due retires the link', async () => {
    const { editing, tables, order } = await withLink();
    // The checkout charge (not paid) edited down to 300.
    const res = await editing.editShippingLine(order.id, 1, { ...SHIP, amount: 300 }, actor, 'op-ship-down');
    expect(res.order.summary.due).toBe(4300);
    expect(stripe.expireCheckoutSession).toHaveBeenCalledWith('cs_1');
    expect(session(tables).status).toBe('EXPIRED');
  });

  it('an edit that keeps the due keeps the link', async () => {
    const { editing, tables, order, events } = await withLink();
    const res = await editing.addShippingLine(order.id, { ...SHIP, amount: 0 }, actor, 'op-ship-same');
    expect(res.order.summary.due).toBe(4500);
    expect(events.some((e) => e.type === 'ORDER_MODIFIED')).toBe(true);
    expect(stripe.expireCheckoutSession).not.toHaveBeenCalled();
    expect(session(tables).status).toBe('OPEN');
    expect(stripePaymentOf(tables).status).toBe('PENDING');
  });

  it('a link already paid at Stripe is settled, not cancelled', async () => {
    const { orders, payments, tables, order } = await withLink();
    stripe.expireCheckoutSession.mockResolvedValueOnce('complete');
    stripe.retrieveCheckoutSession.mockResolvedValueOnce({
      id: 'cs_1',
      status: 'complete',
      paymentStatus: 'paid',
      paymentIntentId: 'pi_1',
      amountTotal: 4500,
      metadata: {},
    });
    await payments.addManualPayment(order.id, { amount: 1000, idempotencyKey: 'm-part' }, actor);

    expect(session(tables).status).toBe('COMPLETE');
    expect(stripePaymentOf(tables).status).toBe('COMPLETED');
    const view = await orders.get(order.id);
    expect(view.summary).toMatchObject({ paid: 5500, due: 0, pendingPayments: 0 });
  });

  it('a link unknown to the current Stripe account (404) is closed locally', async () => {
    const { payments, tables, order } = await withLink();
    stripe.expireCheckoutSession.mockRejectedValueOnce(
      new EcommercePaymentError('STRIPE_REQUEST_FAILED', 'x', 'invalid_request_error', 404)
    );
    await payments.addManualPayment(order.id, { amount: 1000, idempotencyKey: 'm-part' }, actor);
    expect(session(tables).status).toBe('EXPIRED');
    expect(stripePaymentOf(tables).status).toBe('CANCELLED');
  });

  it('Stripe not configured: nothing changes and nothing fails', async () => {
    const { payments, tables, order, stripeState, log } = await withLink();
    stripeState.active = false;
    await payments.addManualPayment(order.id, { amount: 1000, idempotencyKey: 'm-part' }, actor);
    expect(stripe.expireCheckoutSession).not.toHaveBeenCalled();
    expect(session(tables).status).toBe('OPEN');
    expect(stripePaymentOf(tables).status).toBe('PENDING');
    expect(log.error).not.toHaveBeenCalled();
  });

  it('Stripe unreachable: the payment still succeeds, the link stays open, only the order id and error name are logged', async () => {
    const { orders, payments, tables, order, log } = await withLink();
    stripe.expireCheckoutSession.mockRejectedValueOnce(
      new EcommercePaymentError('STRIPE_UNREACHABLE', 'Could not reach Stripe.')
    );
    const view = await payments.addManualPayment(
      order.id,
      { amount: 1000, idempotencyKey: 'm-part' },
      actor
    );
    expect(view).toBeTruthy();
    expect(tables[UIDS.payment].find((p: any) => p.method === 'MANUAL').status).toBe('COMPLETED');
    expect(session(tables).status).toBe('OPEN');
    expect((await orders.get(order.id)).summary.paid).toBe(1000);
    expect(log.error).toHaveBeenCalledTimes(1);
    const line = log.error.mock.calls[0][0] as string;
    expect(line).toContain(`order ${order.id}`);
    expect(line).toContain('EcommercePaymentError');
    expect(line).not.toContain('Could not reach');
  });

  it('a failure before any Stripe call is swallowed and the edit still succeeds', async () => {
    const { editing, tables, order, stripeState, log } = await withLink();
    stripeState.runtimeFails = true;
    const res = await editing.addShippingLine(order.id, { ...SHIP, amount: 150 }, actor, 'op-ship-fail');
    expect(res.order.summary.due).toBe(4650);
    expect(session(tables).status).toBe('OPEN');
    expect(log.error).toHaveBeenCalledTimes(1);
    expect(log.error.mock.calls[0][0]).not.toContain('db down');
  });

  it('one failing session does not stop the others', async () => {
    const { payments, tables, order } = await withLink();
    // A second OPEN session for another amount (e.g. left by a concurrent request).
    tables[UIDS.payment].push({
      id: 900,
      order: order.id,
      method: 'STRIPE',
      status: 'PENDING',
      amount: 4000,
      currency: 'EUR',
      externalId: 'cs_x',
    });
    tables[UIDS.stripeSession].push({
      id: 900,
      order: order.id,
      payment: 900,
      sessionId: 'cs_x',
      amount: 4000,
      status: 'OPEN',
      expiresAt: new Date(Date.now() + 20 * HOUR * 1000).toISOString(),
      purpose: 'CHECKOUT',
    });
    stripe.expireCheckoutSession.mockImplementation(async (id: string) => {
      if (id === 'cs_1') throw new EcommercePaymentError('STRIPE_UNREACHABLE', 'x');
      return 'expired';
    });
    await payments.addManualPayment(order.id, { amount: 1000, idempotencyKey: 'm-part' }, actor);
    expect(session(tables, 'cs_1').status).toBe('OPEN');
    expect(session(tables, 'cs_x').status).toBe('EXPIRED');
    expect(tables[UIDS.payment].find((p: any) => p.id === 900).status).toBe('CANCELLED');
  });

  it('keeps an OPEN link whose amount equals the new due', async () => {
    const { stripePayments, tables, order } = await withLink();
    await stripePayments.retireOutdatedSessions(order.id);
    expect(stripe.expireCheckoutSession).not.toHaveBeenCalled();
    expect(session(tables).status).toBe('OPEN');
  });
});
