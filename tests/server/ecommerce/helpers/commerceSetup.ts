import type { CartOwner } from '../../../../server/src/services/modules/ecommerce/storefrontCheckout';
import { vi } from 'vitest';

import EcommerceOrderService from '../../../../server/src/services/modules/ecommerce/orders';
import EcommerceOrderEditingService from '../../../../server/src/services/modules/ecommerce/orderEditing';
import EcommercePaymentService from '../../../../server/src/services/modules/ecommerce/payments';
import EcommerceStripePaymentService from '../../../../server/src/services/modules/ecommerce/stripePayments';
import EcommerceStripeWebhookService from '../../../../server/src/services/modules/ecommerce/stripeWebhooks';
import EcommerceOrderHistoryService from '../../../../server/src/services/modules/ecommerce/orderHistory';
import EcommerceStockService from '../../../../server/src/services/modules/ecommerce/stock';
import EcommerceCustomerService from '../../../../server/src/services/modules/ecommerce/customers';
import EcommerceStoreCreditService from '../../../../server/src/services/modules/ecommerce/storeCredits';
import EcommerceRefundService from '../../../../server/src/services/modules/ecommerce/refunds';
import EcommerceNotificationService from '../../../../server/src/services/modules/ecommerce/notifications';
import EcommerceShipmentService from '../../../../server/src/services/modules/ecommerce/shipments';
import EcommerceReturnService from '../../../../server/src/services/modules/ecommerce/returns';
import EcommerceInvoiceService from '../../../../server/src/services/modules/ecommerce/invoices';
import EcommercePaymentMethodSuggestionService from '../../../../server/src/services/modules/ecommerce/paymentMethodSuggestions';
import EcommerceAuditService from '../../../../server/src/services/modules/ecommerce/audit';
import EcommercePromotionService from '../../../../server/src/services/modules/ecommerce/promotions';
import EcommerceStorefrontSessionService from '../../../../server/src/services/modules/ecommerce/storefrontSessions';
import EcommerceStorefrontCatalogService from '../../../../server/src/services/modules/ecommerce/storefrontCatalog';
import EcommerceStorefrontCheckoutService from '../../../../server/src/services/modules/ecommerce/storefrontCheckout';
import EcommerceCollectionService from '../../../../server/src/services/modules/ecommerce/collections';
import { createEventBus } from '../../../../server/src/services/modules/ecommerce/events';
import EcommerceCustomerEventService from '../../../../server/src/services/modules/ecommerce/customerEvents';
import { createFakeDb, type FakeRelations } from './fakeDb';
import { toShippingCountries } from './shippingCountries';

const P = 'plugin::littlebox-strapi-suite.ltb-st-module-ecommerce-';
export const UIDS = {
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
  storeCredit: `${P}store-credit`,
  storeCreditMovement: `${P}store-credit-movement`,
  webhookEvent: `${P}webhook-event`,
  notification: `${P}notification`,
  shipment: `${P}shipment`,
  shipmentEvent: `${P}shipment-event`,
  orderReturn: `${P}order-return`,
  invoice: `${P}invoice`,
  invoiceAllocation: `${P}invoice-allocation`,
  promotion: `${P}promotion`,
  promotionRedemption: `${P}promotion-redemption`,
  promotionCustomerUsage: `${P}promotion-customer-usage`,
  checkoutSession: `${P}checkout-session`,
  auditLog: `${P}audit-log`,
  paymentMethodSuggestion: `${P}payment-method-suggestion`,
  category: `${P}product-category`,
  categoryTranslation: `${P}product-category-translation`,
  tag: `${P}product-tag`,
  tagTranslation: `${P}product-tag-translation`,
  collection: `${P}collection`,
  collectionTranslation: `${P}collection-translation`,
  collectionProduct: `${P}collection-product`,
  customerEvent: `${P}customer-event`,
  cttDocument: `${P}ctt-document`,
  cttHandover: `${P}ctt-handover`,
};

const RELATIONS: FakeRelations = {
  [UIDS.product]: {
    translations: [UIDS.productTranslation, 'product'],
    variants: [UIDS.variant, 'product'],
    images: [UIDS.image, 'product'],
    category: [UIDS.category, 'category', 'manyToOne'],
    tags: [UIDS.tag, 'product_tags', 'manyToMany'],
    collectionMembers: [UIDS.collectionProduct, 'product'],
  },
  [UIDS.category]: {
    parent: [UIDS.category, 'parent', 'manyToOne'],
    translations: [UIDS.categoryTranslation, 'category'],
  },
  [UIDS.tag]: {
    translations: [UIDS.tagTranslation, 'tag'],
    products: [UIDS.product, 'product_tags', 'manyToMany'],
  },
  [UIDS.collection]: {
    translations: [UIDS.collectionTranslation, 'collection'],
    members: [UIDS.collectionProduct, 'collection'],
  },
  [UIDS.collectionProduct]: {
    collection: [UIDS.collection, 'collection', 'manyToOne'],
    product: [UIDS.product, 'product', 'manyToOne'],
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
    checkoutSession: [UIDS.checkoutSession, 'checkoutSession', 'manyToOne'],
  },
  [UIDS.payment]: { order: [UIDS.order, 'order', 'manyToOne'] },
  [UIDS.stripeSession]: {
    order: [UIDS.order, 'order', 'manyToOne'],
    payment: [UIDS.payment, 'payment', 'manyToOne'],
  },
  [UIDS.refund]: {
    order: [UIDS.order, 'order', 'manyToOne'],
    payment: [UIDS.payment, 'payment', 'manyToOne'],
    storeCredit: [UIDS.storeCredit, 'storeCredit', 'manyToOne'],
  },
  [UIDS.storeCredit]: {
    customer: [UIDS.customer, 'customer', 'manyToOne'],
    sourceOrder: [UIDS.order, 'sourceOrder', 'manyToOne'],
    sourceRefund: [UIDS.refund, 'sourceRefund', 'manyToOne'],
  },
  [UIDS.shipment]: { order: [UIDS.order, 'order', 'manyToOne'] },
  [UIDS.shipmentEvent]: {
    shipment: [UIDS.shipment, 'shipment', 'manyToOne'],
    order: [UIDS.order, 'order', 'manyToOne'],
  },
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
  [UIDS.promotionRedemption]: {
    promotion: [UIDS.promotion, 'promotion', 'manyToOne'],
    order: [UIDS.order, 'order', 'manyToOne'],
    customer: [UIDS.customer, 'customer', 'manyToOne'],
  },
  [UIDS.promotionCustomerUsage]: { promotion: [UIDS.promotion, 'promotion', 'manyToOne'] },
  [UIDS.notification]: { order: [UIDS.order, 'order', 'manyToOne'] },
  [UIDS.storeCreditMovement]: {
    storeCredit: [UIDS.storeCredit, 'storeCredit', 'manyToOne'],
    order: [UIDS.order, 'order', 'manyToOne'],
    payment: [UIDS.payment, 'payment', 'manyToOne'],
    refund: [UIDS.refund, 'refund', 'manyToOne'],
  },
};

/** Full e-commerce service graph over the fake DB. Stripe is whatever the test file mocks. */
export function setupCommerce(
  opts: {
    stripeActive?: boolean;
    resendActive?: boolean;
    checkoutSessionTtlHours?: number;
    /** The store currency (EUR when absent, like the real settings). */
    currency?: string;
  } = {}
) {
  const db = createFakeDb(Object.values(UIDS), RELATIONS, {
    enforceUnique: [
      UIDS.stockMovement,
      UIDS.order,
      UIDS.payment,
      UIDS.stripeSession,
      UIDS.refund,
      UIDS.storeCredit,
      UIDS.storeCreditMovement,
      UIDS.webhookEvent,
      UIDS.notification,
      UIDS.shipment,
      UIDS.shipmentEvent,
      UIDS.orderReturn,
      UIDS.invoice,
      UIDS.invoiceAllocation,
      UIDS.promotion,
      UIDS.promotionRedemption,
      UIDS.promotionCustomerUsage,
      UIDS.checkoutSession,
      UIDS.paymentMethodSuggestion,
    ],
  });
  const services: Record<string, any> = {};
  const bus = createEventBus(() => undefined);
  const log = { warn: vi.fn(), error: vi.fn(), info: vi.fn() };
  const strapi: any = {
    log,
    db: {
      query: db.query,
      transaction: db.transaction,
      inTransaction: db.inTransaction,
      connection: (table: string) => db.connection(table),
      getConnection: (table: string) => db.connection(table),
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
  services.EcommerceCollectionService = EcommerceCollectionService({ strapi });
  services.EcommerceCustomerService = EcommerceCustomerService({ strapi });
  services.EcommerceCustomerEventService = EcommerceCustomerEventService({ strapi });
  services.EcommerceOrderHistoryService = EcommerceOrderHistoryService({ strapi });
  services.EcommerceShippingService = {
    /** No registered adapter: carrier shipments keep the default capabilities. */
    adapterFor: () => null,
    findOption: async (_req: any, providerId: string, serviceId: string) => ({
      providerId,
      serviceId,
      name: 'Standard',
      price: 500,
      tax: 23,
    }),
    /** Carrier quote for a destination (storefront `quoteForLines`); one failing carrier. */
    quote: vi.fn(async () => ({
      options: [
        { providerId: 'manual', serviceId: '1', name: 'Standard', price: 500, tax: 23, estimatedDays: 2 },
        { providerId: 'manual', serviceId: '2', name: 'Express', price: 900, tax: 23 },
      ],
      failures: [{ providerId: 'ctt', code: 'CARRIER_UNREACHABLE' }],
    })),
  };
  services.EcommerceSettingsService = {
    getStoreSettings: async () => ({
      shippingCountries: toShippingCountries(['PT']),
      timezone: 'Europe/Lisbon',
      storefrontUrl: 'https://shop.example/',
      checkoutSessionTtlHours: opts.checkoutSessionTtlHours ?? 168,
      currency: opts.currency ?? 'EUR',
    }),
    getActiveProviders: async () => [],
    getRuntime: async (id: string) =>
      id === 'stripe'
        ? {
            config: { paymentSuccessPath: '/checkout/success', paymentCancelPath: '/checkout/cancel' },
            secrets: { secretKey: 'sk_test_x', webhookSecret: 'whsec_test_123' },
            active: opts.stripeActive ?? true,
          }
        : id === 'resend' && opts.resendActive !== undefined
          ? {
              config: { fromEmail: 'shop@example.pt', fromName: 'Shop' },
              secrets: { apiKey: 're_test_x' },
              active: opts.resendActive,
            }
          : null,
  };
  services.EcommerceEventBus = { collector: bus.collector, subscribe: bus.subscribe };
  services.EcommerceOrderService = EcommerceOrderService({ strapi });
  services.EcommerceOrderEditingService = EcommerceOrderEditingService({ strapi });
  services.EcommercePaymentService = EcommercePaymentService({ strapi });
  services.EcommercePaymentMethodSuggestionService = EcommercePaymentMethodSuggestionService({
    strapi,
  });
  services.EcommerceStripePaymentService = EcommerceStripePaymentService({ strapi });
  services.EcommerceStripeWebhookService = EcommerceStripeWebhookService({ strapi });
  services.EcommerceStoreCreditService = EcommerceStoreCreditService({ strapi });
  services.EcommerceRefundService = EcommerceRefundService({ strapi });
  services.EcommerceShipmentService = EcommerceShipmentService({ strapi });
  services.EcommerceReturnService = EcommerceReturnService({ strapi });
  services.EcommerceInvoiceService = EcommerceInvoiceService({ strapi });
  services.EcommerceEmailTemplateService = {
    render: vi.fn(async (type: string, locale: string, data: Record<string, unknown>) => ({
      subject: `${type}:${locale}`,
      html: JSON.stringify(data),
    })),
  };
  services.EcommerceNotificationService = EcommerceNotificationService({ strapi });
  services.EcommerceAuditService = EcommerceAuditService({ strapi });
  services.EcommercePromotionService = EcommercePromotionService({ strapi });
  services.EcommerceStorefrontSessionService = EcommerceStorefrontSessionService({ strapi });
  services.EcommerceStorefrontCatalogService = EcommerceStorefrontCatalogService({ strapi });
  services.EcommerceStorefrontCheckoutService = EcommerceStorefrontCheckoutService({ strapi });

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
  return {
    strapi,
    db,
    services,
    orders: services.EcommerceOrderService,
    editing: services.EcommerceOrderEditingService,
    payments: services.EcommercePaymentService,
    storeCredits: services.EcommerceStoreCreditService,
    refunds: services.EcommerceRefundService,
    webhooks: services.EcommerceStripeWebhookService,
    notifications: services.EcommerceNotificationService,
    bus,
    tables: t,
    events,
    log,
  };
}

export type Commerce = ReturnType<typeof setupCommerce>;

const address = {
  firstName: 'Ana',
  lastName: 'Silva',
  line1: 'Rua A 1',
  postalCode: '1000-001',
  city: 'Lisboa',
  country: 'PT',
};

/** Lets the fire-and-forget customer event writes land (microtasks only: fake timers safe). */
export const drainEvents = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

/** Total 4500: 2 × 2000 + 500 shipping. Customer `ana@example.pt`. */
export const createOrder = async (c: Commerce, email = 'Ana@Example.pt') => {
  const order = await c.orders.create(
    {
      customer: { firstName: 'Ana', lastName: 'Silva', email },
      shippingAddress: address,
      billingAddress: address,
      locale: 'en',
      lines: [{ variantId: 10, quantity: 2 }],
      shipping: { providerId: 'manual', serviceId: '1' },
    },
    { actor: 'user:1', source: 'admin' }
  );
  await drainEvents();
  return order.id ?? order.order?.id;
};

export const customerIdOf = (c: Commerce, orderId: number): number =>
  c.tables[UIDS.order].find((o) => o.id === orderId).customer;

/**
 * Issues one invoice for every whole item the order has left to invoice (`selection`): its lines,
 * shipping lines and discounts, paid by every available payment.
 */
export const testIssueAll = async (c: Commerce, orderId: number, key: string, actor = 'user:1') => {
  const inv = c.services.EcommerceInvoiceService;
  const s = await inv.selection(orderId);
  const expectedTotal =
    s.lines.reduce((sum: number, l: any) => sum + l.value, 0) +
    s.shipping.reduce((sum: number, l: any) => sum + l.value, 0) -
    s.discounts.reduce((sum: number, d: any) => sum + d.amount, 0);
  return inv.issue(
    orderId,
    {
      orderLineIds: s.lines.map((l: any) => l.orderLineId),
      shippingLineIds: s.shipping.map((l: any) => l.shippingLineId),
      discountIds: s.discounts.map((d: any) => d.id),
      paymentIds: s.payments.map((p: any) => p.paymentId),
      expectedTotal,
      idempotencyKey: key,
    },
    actor
  );
};

/** The storefront checkout's owner for an anonymous checkout session. */
export const asGuest = (session: any): CartOwner => ({ kind: 'guest', session });
