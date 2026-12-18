import { paymentReferenceOf, redactHistoryValue, redactVoucherCodes, storeCreditIdOf } from './paymentMask';
import type { GiftChoices } from './domain/promotions/giftChoices';
import type { Core } from '@strapi/strapi';
import { randomUUID } from 'crypto';
import { galleryCover } from './domain/galleryImages';
import { actorFromString } from './customerEvents';
import { PLUGIN_ID, LtbConfigs } from '../../../config';
import { EcommerceNotFoundError, EcommerceValidationError, type ValidationIssue } from './errors';
import { isTransientTxConflict, isUniqueViolation } from './dbErrors';
import { isValidEmail } from './customers';
import {
  MAX_MONEY_CENTS,
  ORDER_STATUSES,
  PAYMENT_STATUSES,
  FULFILLMENT_STATUSES,
  availableActions,
  canTransition,
  appliedCreditAdjustment,
  computeTotals,
  deriveFulfillmentStatus,
  derivePaymentStatus,
  financialSummary,
  paidUnitsByLine,
  shippedQuantities,
  type Address,
  type FinancialSummary,
  type FulfillmentStatus,
  type OrderActionKey,
  type OrderStatus,
  type PaymentLike,
  type PaymentStatus,
  type RefundLike,
  type ShipmentLike,
} from './domain/orders';
import {
  appliedOf,
  promotionRemovalContextOf,
  toPaymentLike,
  toRefundLike,
} from './orderModificationSupport';
import {
  invoicedRefundableAmount,
  invoicedUnitsOnlyAvailable,
  invoicedRefundAdjustment,
  refundedShippingLineIds,
  offersRefundElements,
  refundableAmount,
  refundReservationDocs,
} from './domain/refunds';
import {
  creditedInvoiceIds,
  entryInvoiceId,
  invoicedManualDiscountIds,
  invoicingPosition,
  netInvoicedUnits,
  refundCreditedUnits,
  paymentNets,
  readInvoiceDoc,
  type InvoiceDoc,
  type InvoicingPosition,
  type PositionOrder,
} from './domain/invoiceSelection';
import { discountBase, invoiceItems, type InvoiceItems } from './domain/invoiceItems';
import { readReturnShares, type ReturnShareRecord } from './domain/returnShares';
import {
  isFinancialReturn,
  orderDeliveryStatus,
  physicallyReturnedUnits,
  reservedQuantities,
  returnedToRefund,
  type DeliveryStatus,
  type OrderDeliveryStatus,
} from './domain/fulfillment';
import { shipmentItemsOf, type ShipmentView } from './shipments';
import type { ReturnView } from './returns';
import type { InvoiceView } from './invoices';
import type { ShippingOption, ShippingQuoteRequest } from './shipping';
import type { StockMoveInput } from './stock';
import type { OrderHistoryEntry } from './orderHistory';
import type { CustomerInput, GuestPassword } from './customers';
import { normalizeEmail } from './domain/email';
import { shippingDestination, type ShippingCountry } from './domain/shippingCountries';
import type { PickupStore } from './domain/storePickup';
import {
  applyPickupPoint,
  findPickupPoint,
  findCttPickupPoint,
  isCttPoint,
  isPickupMethod,
  nextPickupPoint,
  isStorePickup,
  type OrderPickupPoint,
  type PickupPointInput,
} from './domain/pickupPoints';
import type { PickupPoint } from './pickupPoints';
import { normalizeStoreCreditCode } from './storeCredits';
import {
  type AppliedPromotion,
  type EvaluationInput,
  type GiftOption,
  type PromotionCandidate,
  type PromotionEvaluation,
} from './domain/promotions';
import { applyManualDiscounts, createOrderPricing, type OrderManualDiscountInput } from './orderPricing';
import {
  chargedShipping,
  checkoutLine,
  readShippingLines,
  shippingLineViews,
  type ShippingLineView,
} from './domain/shippingLines';
import {
  billingAddressLock,
  orderEditing,
  readReviewFlags,
  type BillingAddressLock,
  type OrderEditing,
  type ReviewFlag,
} from './domain/orderEditing';
import {
  manualDiscountListShapeErrors,
  readManualDiscounts,
  reconcileManualDiscounts,
  type ManualDiscount,
} from './domain/manualDiscounts';
import { MAX_STORE_CREDIT_CODE_LENGTH } from './domain/storefront/limits';
import { storedDiscountPercent } from './domain/lineDiscounts';
import {
  promotionRemovalBlock,
  removePromotion,
  type PromotionRemovalBlock,
} from './domain/promotionRemoval';
import { resolveLocale } from './locales';
import {
  MAX_PROMOTION_CODES,
  isRecord,
  normalizeLines,
  normalizePromotionFields,
  normalizePromotionIds,
  normalizeShippingLines,
  quantitiesByVariant,
  type CatalogVariant,
  type ShippingLineInput,
} from './orderPricingHelpers';
import { orderCurrency, storeCurrencyOf } from './domain/currency';

export type { Address } from './domain/orders';

const PAGE_SIZE = 50;
const MAX_CREATE_ATTEMPTS = 3;
/** Jittered pause before running a failed creation again, so racing requests drift apart. */
const retryPause = () => new Promise((r) => setTimeout(r, 10 + Math.floor(Math.random() * 41)));
const FIRST_REFERENCE = 1001;
export { MAX_PROMOTION_CODES };
export type {
  OrderManualDiscountInput,
  OrderQuote,
  OrderQuoteInput,
  OrderQuoteLine,
  QuoteGiftOption,
  QuoteManualDiscount,
} from './orderPricing';

export type OrderSource = 'admin' | 'storefront';

export type CreateOrderInput = {
  customer: { firstName: string; lastName: string; email: string; phone?: string };
  shippingAddress: Address;
  billingAddress: Address;
  locale: string;
  /** `discountPercent`: manual line discount (spec 4.1), read only for `source: 'admin'`. */
  lines: { variantId: number; quantity: number; discountPercent?: number | null }[];
  /** The delivery method, priced by the carrier (storefront; admin unless `shippingLines`). */
  shipping?: { providerId: string; serviceId: string } | null;
  /**
   * Admin only, exclusive with `shipping`: charges at amounts the admin entered (1 to 10). The
   * first is the delivery method (`shippingMethod`, its pickup point checked as `shipping`'s);
   * all are stored as shipping lines with origin CREATE.
   */
  shippingLines?: ShippingLineInput[];
  /** Admin only: the only automatic promotions to evaluate (codes still apply). Absent: all. */
  promotionIds?: number[];
  notes?: string;
  idempotencyKey?: string;
  /** Codes the customer entered (at most MAX_PROMOTION_CODES). */
  promotionCodes?: string[];
  /** The total the customer was shown (cents): a different computed total → TOTAL_CHANGED. */
  expectedTotal?: number;
  /** Per promotion id, the chosen gift variant. */
  giftChoices?: GiftChoices;
  /** Absent = trusted (admin); `false` = storefront without a verified e-mail. */
  emailVerified?: boolean;
  /**
   * Storefront only (ignored otherwise): the logged-in customer the order goes to, instead of
   * finding or creating one by e-mail. A blocked one is refused (`CUSTOMER_BLOCKED`).
   */
  customerId?: number;
  /**
   * A store credit of the order's e-mail (≤ 64 characters), applied inside the creation
   * transaction: any refusal (`STORE_CREDIT_*`) creates nothing.
   */
  storeCreditCode?: string;
  /**
   * DPD Pickup (spec 5.2): the chosen point, required when the shipping method is a pickup
   * method and ignored otherwise. It is confirmed by a search of `pickupPostalCode` (or, when
   * absent, the shipping address postal code) before anything is written.
   */
  pickupPointId?: string | null;
  pickupPostalCode?: string | null;
  /**
   * Order-level manual discounts (admin only, at most 10; ignored for the storefront), stored as
   * the order's `addManualDiscount` would add them: on top of the promotions, in input order.
   */
  manualDiscounts?: OrderManualDiscountInput[];
};

/** An applied promotion as the order stored it, with the state of its redemption. */
export type OrderPromotionView = AppliedPromotion & {
  redemptionStatus: 'RESERVED' | 'RELEASED' | null;
  /**
   * Removing it from the order (owner approved): why it cannot be removed (its effect is invoiced
   * or shipped), else null; what the order total changes by and the gift units that go.
   */
  removal: { blockedBy: PromotionRemovalBlock | null; difference: number; giftUnits: number };
};

/** A code entered at checkout, as the order stored its evaluation. */
export type OrderPromotionCodeView = { code: string; status: string; promotionId: number | null };

export type CreateOrderContext = {
  actor: string;
  source: OrderSource;
  /** The storefront checkout session the order comes from (`order.checkoutSession`). */
  checkoutSessionId?: number;
};

/** What `create` returns; an idempotent replay (stored order returned) adds `replayed: true`. */
export type CreatedOrder = {
  id: number;
  reference: number;
  publicId: string;
  total: number;
  replayed?: true;
};

export { MAX_STORE_CREDIT_CODE_LENGTH };
/** Derived keys (`<key>:store-credit`, storefront `sf:<sessionId>:<key>`) fit a varchar(255). */
export const MAX_ORDER_IDEMPOTENCY_KEY_LENGTH = 200;

export type OrderLineView = {
  id: number;
  variantId: number;
  productId: number;
  sku: string;
  name: string;
  option: string | null;
  imageUrl: string | null;
  unitPrice: number;
  unitDiscount: number;
  /** The admin's manual discount percent (spec 4.1); null = none. */
  manualDiscountPercent: number | null;
  quantity: number;
  /**
   * Units taken out of the order: by a refund of units not invoiced (refunds design 2026-12-17) or
   * by a return registered before it. They count neither in the totals nor to ship.
   */
  returnedQuantity: number;
  /** Units physically returned (PHYSICAL and legacy returns): they cap what may still be returned. */
  physicallyReturned: number;
  tax: number;
  isGift: boolean;
  /** Promotions that discounted this line (from `promotionRefs.refs`). */
  promotionIds: number[];
  /** ACTIVE shipments. */
  shipped: number;
  /** ACTIVE + PENDING shipments: units that cannot be shipped again. */
  reserved: number;
  /** quantity − reserved − refundCredited (refunded units never ship), at least 0. */
  pending: number;
  /**
   * The pending units that can ship now: all of them once the order owes nothing, else the ones
   * its payments cover (paid units not yet shipped).
   */
  shippable: number;
  /** shipped − physicallyReturned (a refund never limits a return: design 2026-12-17). */
  returnable: number;
  /** Units held by invoices (invoiced − credited by RETURN): never removed from the order. */
  invoiced: number;
  /**
   * Units credited by live REFUND credit notes or reserved by active INVOICED refunds (plan 15):
   * they can never be returned nor shipped.
   */
  refundCredited: number;
};

/** A refund as the order shows it (newest first). No Stripe ids or store credit codes. */
export type OrderRefundView = {
  id: number;
  status: string;
  method: string;
  kind: string;
  amount: number;
  reason: string | null;
  hasStripeRefundId: boolean;
  failureReason: string | null;
  createdAt: string | null;
  completedAt: string | null;
};

export type OrderView = {
  id: number;
  reference: number;
  publicId: string;
  locale: string;
  source: OrderSource | null;
  orderStatus: OrderStatus;
  paymentStatus: PaymentStatus;
  fulfillmentStatus: FulfillmentStatus;
  createdAt: string;
  cancelledAt: string | null;
  archivedAt: string | null;
  customer: { id: number | null } & Record<string, unknown>;
  shippingAddress: Address | null;
  billingAddress: Address | null;
  shippingMethod: Record<string, unknown> | null;
  /** The DPD pickup point with the customer's own address (admin view only). */
  pickupPoint: OrderPickupPoint | null;
  /**
   * The point the next shipment goes to (the current method is a pickup one): `pickupPoint` until
   * the first shipment, then the one charged with the current method. Null otherwise.
   */
  nextPickupPoint: OrderPickupPoint | null;
  notes: string | null;
  /** ISO 4217 code the order was made in: every amount of it (payments, refunds…) is in it. */
  currency: string;
  totals: {
    itemsOriginal: number;
    productDiscount: number;
    subtotal: number;
    orderDiscount: number;
    shippingOriginal: number;
    shippingDiscount: number;
    shippingTotal: number;
    /** What the INVOICED refunds take off the total (plan 15); `total` already reflects it. */
    creditAdjustment: number;
    total: number;
  };
  lines: OrderLineView[];
  payments: Record<string, unknown>[];
  refunds: OrderRefundView[];
  notificationsSummary: { sent: number; failed: number; skipped: number };
  invoices: InvoiceView[];
  /** `hasUninvoicedPayments`: some payment is available to invoice (plan 11 ruling 15). */
  invoicing: {
    hasUninvoicedPayments: boolean;
    /** Shipping invoiced above what the order now charges: a SHIPPING credit note credits it. */
    shippingToCredit: number;
  };
  billing: { active: boolean; providerId: string | null };
  shipments: ShipmentView[];
  returns: ReturnView[];
  /**
   * Units of returns (registered from 2026-12-17) that no refund covers yet: the "return to refund"
   * notice shows while it is above 0.
   */
  returnsToRefund: number;
  shipping: { deliveryStatus: OrderDeliveryStatus };
  promotions: OrderPromotionView[];
  /** Codes entered at checkout with their status (applied or not). Admin view only. */
  promotionCodes: OrderPromotionCodeView[];
  summary: FinancialSummary;
  availableActions: OrderActionKey[];
  history: Record<string, unknown>[];
  editing: OrderEditing;
  /** Why the billing address cannot change, or null while it can. */
  billingAddressLock: BillingAddressLock | null;
  shippingLines: ShippingLineView[];
  /**
   * What a new manual discount applies to: the products not yet invoiced and the order discounts
   * not yet invoiced that come off them too.
   */
  discountBase: { products: number; pendingDiscounts: number };
  /**
   * The stored manual discounts (a legacy order reads its LEGACY item). `invoiced`: an invoice
   * already reflects it, so it can never be removed.
   */
  manualDiscounts: (ManualDiscount & { invoiced: boolean })[];
  reviewFlags: ReviewFlag[];
};

export type OrderState = {
  /** The stored order row, populated with lines, payments and history. */
  order: any;
  lines: OrderLineView[];
  /** Payment rows sorted by id. */
  payments: any[];
  /** Refund rows sorted by id. */
  refunds: any[];
  /** Every shipment of the order (any status), sorted by id. */
  shipments: LoadedShipment[];
  /** The same shipments as stored rows (for the views). */
  shipmentRows: any[];
  /** Sum of the PENDING / PROCESSING refunds. */
  inFlightRefunds: number;
  hasPendingRefunds: boolean;
  /**
   * Invoiced value an INVOICED refund may still give back (plan 15; 0 unless the order is OPEN).
   */
  invoicedRefundable: number;
  summary: FinancialSummary;
  actions: OrderActionKey[];
  invoicing: OrderInvoicing;
  /** Which edits the order offers (plan 10). */
  editing: OrderEditing;
  /** Why the billing address cannot change, or null while it can. */
  billingAddressLock: BillingAddressLock | null;
  /** The shipping charges table, with paid / invoiced / spent per line. */
  shippingLines: ShippingLineView[];
};

/**
 * The context of the shipping line views (ruling 16). Invoiced lines come from the invoicing
 * position. Covered shipping is net of the shipping discount, while lines carry gross amounts:
 * the discount is added back before lines consume it, but only once the order received payment
 * (covered shipping, or else any completed payment; a fully discounted shipping is never
 * covered), so an unpaid order never shows a line as PAID. A line added after the last payment
 * is never PAID (coverage left over by earlier payments does not reach it).
 */
export const shippingLineContext = (
  invoicing: Pick<OrderInvoicing, 'position' | 'coveredShipping' | 'completedPayments'>,
  hasActiveShipment: boolean,
  shippingDiscount: unknown,
  /** What the order still owes (summary.due): at 0 after a payment, every charge is paid. */
  due: number = Number.POSITIVE_INFINITY
): Parameters<typeof shippingLineViews>[1] => {
  const covered = invoicing.coveredShipping;
  const paid =
    covered > 0 || invoicing.completedPayments.some((p) => (Number(p?.amount) || 0) > 0);
  const times = invoicing.completedPayments
    .map((p) => new Date((p?.completedAt ?? p?.createdAt) as string).getTime())
    .filter((t) => Number.isFinite(t));
  return {
    coveredShipping: covered + (paid ? Math.max(0, Number(shippingDiscount) || 0) : 0),
    lastPaymentAt: times.length ? Math.max(...times) : null,
    settled: due <= 0 && invoicing.completedPayments.some((p) => (Number(p?.amount) || 0) > 0),
    invoicedLineIds: invoicing.position.shipping
      .filter((s) => s.invoiced)
      .map((s) => s.shippingLineId),
    hasActiveShipment,
  };
};

/** The order's invoicing position (design 4.4; plan 11), part of `OrderState`. */
export type OrderInvoicing = {
  /** The order as the invoicing position reads it. */
  positionOrder: PositionOrder;
  /** Live (ISSUED, PENDING, UNCERTAIN) invoices and credit notes, by id. */
  docs: InvoiceDoc[];
  position: InvoicingPosition;
  /** What can still be invoiced, as whole items: lines, shipping lines and discounts (plan 14). */
  items: InvoiceItems;
  /** Per COMPLETED payment: its amount net of the held refunds attributed to it (ruling 8). */
  paymentNets: Map<number, number>;
  /** COMPLETED payments without an active allocation and with net > 0, in settlement order. */
  availablePaymentIds: number[];
  /** Excess that must be refunded before invoicing (ruling 10). */
  blockingExcess: number;
  /** Settlement shipping coverage of the COMPLETED payments, capped at the shipping total. */
  coveredShipping: number;
  /** Whether an invoice can be issued now (ruling 15). */
  canIssue: boolean;
  /** COMPLETED payments in settlement order (`completedAt`, then id). */
  completedPayments: any[];
  /** Active allocations (`uniqueKey` not null), sorted by id. */
  allocations: { id: number; invoiceId: number | null; paymentId: number; amount: number; coverage: unknown }[];
  /** Invoice and credit-note rows ISSUED, PENDING or UNCERTAIN, sorted by id. */
  invoices: any[];
  /** The discount shares the order's returns recorded (C1), oldest first. */
  returnShares: ReturnShareRecord[];
  /** The order's `order_return` rows (any kind), sorted by id. */
  returnRows: any[];
};

const IN_FLIGHT_REFUND = ['PENDING', 'PROCESSING'];
const ACTIVE_INVOICE = ['ISSUED', 'PENDING', 'UNCERTAIN'];

/** `payment.coverage.shipping.value` (plan 3 settlement coverage) in cents; 0 when malformed. */
const coverageShippingOf = (coverage: unknown): number => {
  const value =
    isRecord(coverage) && isRecord(coverage.shipping) ? Number(coverage.shipping.value) : 0;
  return Number.isFinite(value) ? Math.max(0, Math.round(value)) : 0;
};

const idOf = (v: any): number | null =>
  v && typeof v === 'object' ? (v.id ?? null) : v == null ? null : Number(v);

/** A stored shipment as the order rules need it. */
export type LoadedShipment = ShipmentLike & {
  id: number;
  deliveryStatus: DeliveryStatus | null;
};

export type OrderListParams = {
  page?: number;
  search?: string;
  orderStatus?: string;
  paymentStatus?: string;
  fulfillmentStatus?: string;
};

const ADDRESS_REQUIRED = [
  'firstName',
  'lastName',
  'line1',
  'postalCode',
  'city',
  'country',
] as const;
const ADDRESS_OPTIONAL = ['company', 'nif', 'line2', 'phone'] as const;

const clean = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
/**
 * The INVOICED refunds' adjustment as `computeTotals` applied it to the stored totals: never
 * above the total before it (plan 15).
 */
const storedCreditAdjustment = (
  order: { subtotal?: unknown; orderDiscount?: unknown; shippingTotal?: unknown },
  refunds: { scope?: string | null; status: string; amount: unknown }[]
): number => {
  const subtotal = num(order.subtotal);
  const orderDiscount = Math.max(0, Math.min(num(order.orderDiscount), subtotal));
  const before = subtotal - orderDiscount + num(order.shippingTotal);
  return appliedCreditAdjustment(before, invoicedRefundAdjustment(refunds));
};
const toPage = (page: unknown): number => {
  const n = Math.floor(Number(page));
  return Number.isFinite(n) && n >= 1 ? n : 1;
};
const byPosition = (a: any, b: any) =>
  (a.position ?? 0) - (b.position ?? 0) || (a.id ?? 0) - (b.id ?? 0);

/** The stored code statuses (`promotions.codes`); malformed entries and a legacy `[]` read as none. */
const promotionCodesOf = (order: any): OrderPromotionCodeView[] => {
  const list = isRecord(order?.promotions) && Array.isArray(order.promotions.codes) ? order.promotions.codes : [];
  return list
    .filter((c: unknown) => isRecord(c) && typeof c.code === 'string' && typeof c.status === 'string')
    .map((c: any) => ({
      code: c.code,
      status: c.status,
      promotionId: Number.isSafeInteger(c.promotionId) ? c.promotionId : null,
    }));
};

/** Distinct promotion ids of a line's `promotionRefs` (`{ refs }`; a legacy `[]` reads as none). */
const promotionIdsOf = (refs: unknown): number[] => {
  const list = isRecord(refs) && Array.isArray(refs.refs) ? refs.refs : [];
  const ids: number[] = [];
  for (const r of list) {
    const id = Number(r?.promotionId);
    if (Number.isSafeInteger(id) && !ids.includes(id)) ids.push(id);
  }
  return ids;
};

/** `Promotions applied: Summer (VERAO20), Free shipping`. */
const describePromotions = (verb: string, list: { name: string; code: string | null }[]) =>
  `Promotions ${verb}: ${list.map((p) => (p.code ? `${p.name} (${p.code})` : p.name)).join(', ')}`;

/** Optional; blank = none. Normalized (trimmed, upper case) as store credits store it. */
function normalizeStoreCreditCodeInput(raw: unknown, errors: ValidationIssue[]): string | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'string') {
    errors.push({ path: 'storeCreditCode', code: 'invalid' });
    return null;
  }
  const code = normalizeStoreCreditCode(raw);
  if (code.length > MAX_STORE_CREDIT_CODE_LENGTH) {
    errors.push({ path: 'storeCreditCode', code: 'too_long' });
    return null;
  }
  return code || null;
}

function normalizeExpectedTotal(raw: unknown, errors: ValidationIssue[]): number | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'number' || !Number.isSafeInteger(raw) || raw < 0) {
    errors.push({ path: 'expectedTotal', code: 'invalid' });
    return null;
  }
  return raw;
}

export function normalizeAddress(
  raw: unknown,
  path: string,
  errors: ValidationIssue[],
  allowedCountries?: string[]
): Address {
  const a = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const out: Record<string, string> = {};
  for (const f of ADDRESS_REQUIRED) {
    out[f] = clean(a[f]);
    if (!out[f]) errors.push({ path: `${path}.${f}`, code: 'required' });
  }
  out.country = out.country.toUpperCase();
  if (out.country && !/^[A-Z]{2}$/.test(out.country)) {
    errors.push({ path: `${path}.country`, code: 'invalid_country' });
  } else if (out.country && allowedCountries && !allowedCountries.includes(out.country)) {
    errors.push({ path: `${path}.country`, code: 'invalid_country' });
  }
  for (const f of ADDRESS_OPTIONAL) {
    const v = clean(a[f]);
    if (v) out[f] = v;
  }
  return out as unknown as Address;
}

const EcommerceOrderService = ({ strapi }: { strapi: Core.Strapi }) => {
  const uids = () => {
    const config: LtbConfigs = strapi.config.get(`plugin::${PLUGIN_ID}`);
    return config.uuid.modules.ecommerce;
  };
  const service = (name: string): any => strapi.plugin(PLUGIN_ID).service(name);
  const stock = (): {
    move(input: StockMoveInput): Promise<{ applied: boolean }>;
    netDeductedForOrder(orderId: number): Promise<Map<number, number>>;
    available(ids: number[]): Promise<Map<number, number>>;
  } => service('EcommerceStockService');
  const customers = (): {
    findOrCreate(
      input: CustomerInput,
      opts?: { locale?: unknown; guestPassword?: GuestPassword | null; emailVerified?: boolean }
    ): Promise<{ id: number; created: boolean }>;
    accountForOrder(id: number): Promise<{ id: number; created: false }>;
  } => service('EcommerceCustomerService');

  /**
   * The hash of a random password for the customer the order may create, computed before the
   * order transaction (an Argon2id hash must not hold it open). Skipped when the e-mail already
   * has a customer or the password service is unavailable; a failure never fails the order
   * (the customer is created without one and the background fill adds it later).
   */
  const guestPasswordFor = async (email: string): Promise<GuestPassword | null> => {
    try {
      const passwords = service('EcommercePasswordService');
      if (!passwords || !passwords.available()) return null;
      const [existing] = await strapi.db.query(uids().customer).findMany({
        where: { emailNormalized: normalizeEmail(email) },
        select: ['id'],
        limit: 1,
      });
      if (existing) return null;
      return await passwords.randomGuestHash();
    } catch (err) {
      const code = (err as { code?: unknown })?.code;
      strapi.log?.warn?.(`[ecommerce:orders] GUEST_HASH_SKIPPED ${typeof code === 'string' ? code : 'ERROR'}`);
      return null;
    }
  };
  const shipping = (): {
    findOption(
      req: ShippingQuoteRequest,
      providerId: string,
      serviceId: string
    ): Promise<ShippingOption | null>;
    quote(
      req: ShippingQuoteRequest
    ): Promise<{ options: ShippingOption[]; failures: { providerId: string; code: string }[] }>;
  } => service('EcommerceShippingService');
  const pickupPoints = (): {
    findPoint(postalCode: string, id: string): Promise<PickupPoint | null>;
  } => service('EcommercePickupPointService');
  /** The CTT module's own point copy (Ruling 11): checkout validates offered points only. */
  const cttPickupPoints = (): {
    findPoint(id: string, opts?: { offered?: boolean }): Promise<PickupPointInput | null>;
  } => service('EcommerceCttPickupPointService');
  const settings = (): {
    findStore(country: string, id: string): Promise<PickupStore | null>;
  } => service('EcommerceSettingsService');
  const refundService = (): {
    releaseStoreCreditOnCancel(
      orderId: number,
      actor: string,
      opts: { collector: { emit(e: any): void }; operationId?: string }
    ): Promise<unknown>;
  } => service('EcommerceRefundService');
  const history = (): { record(entry: OrderHistoryEntry): Promise<void> } =>
    service('EcommerceOrderHistoryService');
  const events = (): {
    collector(): { emit(e: any): void; flush(): Promise<void> };
  } => service('EcommerceEventBus');
  /** The only way the order service reaches promotions (create, cancel, get, quote). */
  const promotions = (): {
    evaluate(input: Omit<EvaluationInput, 'searchLimit' | 'onConditionError'>): PromotionEvaluation;
    loadCandidates(p: { codes: string[]; email: string | null; emailVerified?: boolean }): Promise<PromotionCandidate[]>;
    giftOptions(
      candidates: PromotionCandidate[],
      cartQuantities: Map<number, number>
    ): Promise<Map<number, GiftOption>>;
    searchLimit(): number;
    reserve(
      applied: AppliedPromotion[],
      ctx: { orderId: number; customerId: number; email: string; actor: string; operationId?: string }
    ): Promise<void>;
    releaseForOrder(
      orderId: number,
      actor: string,
      opts: { operationId?: string }
    ): Promise<{ promotionId: number; promotionCode: string | null }[]>;
    redemptionStatuses(orderId: number): Promise<Map<number, 'RESERVED' | 'RELEASED'>>;
  } => service('EcommercePromotionService');
  const paymentService = (): {
    applyStoreCredit(p: {
      orderId: number;
      code: string;
      idempotencyKey: string;
      actor: string;
      operationId: string;
      collector: { emit(e: any): void };
    }): Promise<unknown>;
  } => service('EcommercePaymentService');
  const getDefaultLocale = async (): Promise<string> =>
    strapi.plugin('i18n').service('locales').getDefaultLocale();

  const findByIdempotencyKey = async (key: string): Promise<CreatedOrder | null> => {
    const o = await strapi.db.query(uids().order).findOne({
      where: { idempotencyKey: key },
      select: ['id', 'reference', 'publicId', 'total'],
    });
    return o
      ? {
          id: o.id as number,
          reference: o.reference as number,
          publicId: o.publicId as string,
          total: num(o.total),
        }
      : null;
  };

  /**
   * The requested variants with texts in `locale` (falling back to the default locale) and
   * `active` = variant and product both active. Inactive ones are included so callers can tell
   * "unavailable" from "unknown" and still read their stock.
   */
  const loadCatalog = async (
    variantIds: number[],
    locale: string
  ): Promise<Map<number, CatalogVariant>> => {
    const u = uids();
    const defaultLocale = await getDefaultLocale();
    const products: any[] = await strapi.db.query(u.product).findMany({
      where: { variants: { id: { $in: variantIds } } },
      populate: {
        translations: true,
        images: true,
        variants: { populate: { translations: true, images: true } },
      },
    });
    const pick = (rows: any[] = [], field: string): string | null =>
      rows.find((t) => t.locale === locale)?.[field] ??
      rows.find((t) => t.locale === defaultLocale)?.[field] ??
      null;

    const out = new Map<number, CatalogVariant>();
    for (const p of products) {
      const productImage = galleryCover<any>(p.images);
      for (const v of p.variants ?? []) {
        if (!variantIds.includes(v.id)) continue;
        // The variant's own cover is the most precise; otherwise the product's cover.
        const image = galleryCover<any>(v.images) ?? productImage;
        out.set(v.id, {
          variantId: v.id,
          productId: p.id,
          sku: v.sku,
          price: num(v.price),
          tax: num(v.tax),
          weight: num(v.weight),
          width: num(v.width),
          height: num(v.height),
          depth: num(v.depth),
          name: pick(p.translations, 'name') ?? '',
          option: pick(v.translations, 'option'),
          imageUrl: image?.url ?? null,
          stock: num(v.stock),
          active: !!p.active && !!v.active,
        });
      }
    }
    return out;
  };

  const pricing = createOrderPricing({
    strapi,
    loadCatalog,
    promotions,
    shipping,
    stock,
    getStoreSettings: () => service('EcommerceSettingsService').getStoreSettings(),
    service,
    getDefaultLocale,
    clean,
    num,
  });
  const { priceCart, quote, applicablePromotions, assertLinesAvailable, assertPricedStock, assertCodesUsable } =
    pricing;

  const validateInput = async (input: CreateOrderInput, source: OrderSource) => {
    const errors: ValidationIssue[] = [];
    const store = await service('EcommerceSettingsService').getStoreSettings();
    // An address country is allowed when the store ships there (an active shipping country).
    const countries: string[] = ((store?.shippingCountries ?? []) as ShippingCountry[])
      .filter((c) => c.active)
      .map((c) => c.country);

    const c = (input?.customer ?? {}) as Record<string, unknown>;
    const customer = {
      firstName: clean(c.firstName),
      lastName: clean(c.lastName),
      email: clean(c.email),
      phone: clean(c.phone) || null,
    };
    if (!customer.firstName) errors.push({ path: 'customer.firstName', code: 'required' });
    if (!customer.lastName) errors.push({ path: 'customer.lastName', code: 'required' });
    if (!customer.email) errors.push({ path: 'customer.email', code: 'required' });
    else if (!isValidEmail(customer.email))
      errors.push({ path: 'customer.email', code: 'invalid_email' });

    const shippingAddress = normalizeAddress(
      input?.shippingAddress,
      'shippingAddress',
      errors,
      countries
    );
    const billingAddress = normalizeAddress(input?.billingAddress, 'billingAddress', errors);

    const locale = clean(input?.locale);
    if (!locale) errors.push({ path: 'locale', code: 'required' });

    // Admin only: several charges at entered amounts, instead of the single carrier-priced one.
    let shippingLines: ShippingLineInput[] | null = null;
    let providerId = '';
    let serviceId = '';
    const hasLines =
      source === 'admin' && input?.shippingLines !== undefined && input?.shippingLines !== null;
    if (hasLines && input?.shipping !== undefined && input?.shipping !== null) {
      errors.push({ path: 'shippingLines', code: 'exclusive' });
    } else if (hasLines) {
      shippingLines = normalizeShippingLines(input.shippingLines, errors, MAX_MONEY_CENTS);
      providerId = shippingLines[0]?.providerId ?? '';
      serviceId = shippingLines[0]?.serviceId ?? '';
    } else {
      providerId = clean(input?.shipping?.providerId);
      serviceId = clean(input?.shipping?.serviceId);
      if (!providerId || !serviceId) errors.push({ path: 'shipping', code: 'required' });
    }
    const promotionIds =
      source === 'admin' ? normalizePromotionIds(input?.promotionIds, errors) : undefined;

    // The storefront never sets a manual line discount (spec 4.1): the field is ignored.
    const lines = normalizeLines(input?.lines, errors, { discounts: source === 'admin' });
    const promotionFields = normalizePromotionFields(input, errors);
    const expectedTotal = normalizeExpectedTotal(input?.expectedTotal, errors);
    const storeCreditCode = normalizeStoreCreditCodeInput(input?.storeCreditCode, errors);
    // The storefront never gives an order-level manual discount: the field is ignored.
    const manualDiscounts = source === 'admin' ? input?.manualDiscounts : undefined;
    errors.push(...manualDiscountListShapeErrors(manualDiscounts));

    if (errors.length) throw new EcommerceValidationError('Invalid order', errors);

    const notes = clean(input?.notes) || null;
    const idempotencyKey = clean(input?.idempotencyKey) || null;
    if (idempotencyKey && idempotencyKey.length > MAX_ORDER_IDEMPOTENCY_KEY_LENGTH) {
      throw new EcommerceValidationError('Invalid order', [
        { path: 'idempotencyKey', code: 'too_long' },
      ]);
    }
    const emailVerified = typeof input?.emailVerified === 'boolean' ? input.emailVerified : undefined;
    const customerId =
      source === 'storefront' && Number.isSafeInteger(input?.customerId) && (input.customerId as number) >= 1
        ? (input.customerId as number)
        : undefined;
    return {
      currency: storeCurrencyOf(store),
      customer,
      customerId,
      shippingAddress,
      billingAddress,
      locale,
      providerId,
      serviceId,
      lines,
      notes,
      idempotencyKey,
      ...promotionFields,
      expectedTotal,
      emailVerified,
      storeCreditCode,
      manualDiscounts,
      shippingLines,
      promotionIds,
    };
  };

  const nextReference = async (): Promise<number> => {
    const [top] = await strapi.db.query(uids().order).findMany({
      select: ['reference'],
      orderBy: { reference: 'desc' },
      limit: 1,
    });
    return Math.max(num(top?.reference) + 1, FIRST_REFERENCE);
  };

  const loadOrder = async (id: number) => {
    const order = await strapi.db.query(uids().order).findOne({
      where: { id },
      populate: { lines: true, payments: true, history: true, customer: { select: ['id', 'accountType', 'blocked'] } },
    });
    if (!order) throw new EcommerceNotFoundError('Order not found');
    return order;
  };

  /** Every shipment row of the order (any status), sorted by id. */
  const loadShipmentRows = async (orderId: number): Promise<any[]> =>
    strapi.db.query(uids().shipment).findMany({
      where: { order: { id: orderId } },
      orderBy: { id: 'asc' },
    });

  const toLoadedShipments = (rows: any[]): LoadedShipment[] =>
    rows.map((r) => ({
      id: r.id,
      status: r.status,
      items: shipmentItemsOf(r).map((i) => ({ orderLineId: i.orderLineId, quantity: i.quantity })),
      deliveryStatus: r.deliveryStatus ?? null,
      delivered: r.deliveryStatus === 'DELIVERED',
    }));

  /** Every shipment of the order (any status), sorted by id. */
  const loadShipments = async (orderId: number): Promise<LoadedShipment[]> =>
    toLoadedShipments(await loadShipmentRows(orderId));

  /**
   * A carrier shipment being created (or of uncertain outcome) reserves units the order must
   * keep: cancelling the order waits until it is settled (editing checks it in `orderEditing`).
   */
  const assertNoPendingShipment = (shipments: LoadedShipment[]): void => {
    if (shipments.some((s) => s.status === 'PENDING')) {
      throw new EcommerceValidationError('Order has a pending shipment', [
        { path: 'shipments', code: 'SHIPMENT_PENDING' },
      ]);
    }
  };

  /** Every refund of the order (any status), sorted by id. */
  const loadRefunds = async (orderId: number): Promise<any[]> => {
    const rows: any[] = await strapi.db.query(uids().refund).findMany({
      where: { order: { id: orderId } },
      populate: { payment: { select: ['id'] }, storeCredit: { select: ['id', 'code'] } },
      orderBy: { id: 'asc' },
    });
    return rows;
  };

  const summaryOf = (order: any, payments: PaymentLike[], refunds: RefundLike[]): FinancialSummary =>
    financialSummary(num(order.total), payments, refunds, {
      orderCancelled: order.orderStatus === 'CANCELLED',
    });


  /**
   * Spec 5.2: with a pickup method the point must be chosen and confirmed by a search (or the
   * pickup cache) before the order transaction, so a refusal consumes no stock, promotion or
   * store credit. Returns the delivery address to store (the point's) and the point, or null
   * for any other method (a `pickupPointId` is then ignored).
   * Store pickup (store pickup spec 5): the store is one of the current config's stores of the
   * customer address's market; `pickupPostalCode` is ignored.
   */
  const resolvePickup = async (
    input: CreateOrderInput,
    v: { providerId: string; serviceId: string; shippingAddress: Address }
  ): Promise<{ shippingAddress: Address; pickupPoint: OrderPickupPoint } | null> => {
    if (!isPickupMethod(v.providerId, v.serviceId)) return null;
    if (isStorePickup(v.providerId, v.serviceId)) {
      // A store of the address's country, in the address's effective zone (as quoted).
      const countries: ShippingCountry[] =
        (await service('EcommerceSettingsService').getStoreSettings())?.shippingCountries ?? [];
      const zoneOf = (country: string, postalCode: string | null | undefined) =>
        shippingDestination(countries, country, postalCode).effectiveZone;
      const country = v.shippingAddress.country;
      const own = zoneOf(country, v.shippingAddress.postalCode);
      const store = await findPickupPoint(
        async (_postalCode, id) => {
          const found = await settings().findStore(country, id);
          return found && zoneOf(found.country, found.postalCode) === own ? found : null;
        },
        { pickupPointId: input?.pickupPointId },
        '',
        'shippingAddress.postalCode'
      );
      return applyPickupPoint(v.shippingAddress, store);
    }
    if (isCttPoint(v.providerId, v.serviceId)) {
      // A CTT point of the module's local copy, as offered (spec 5.3): no call to CTT.
      return applyPickupPoint(v.shippingAddress, await findCttPickupPoint(cttPickupPoints(), input));
    }
    const point = await findPickupPoint(
      (postalCode, id) => pickupPoints().findPoint(postalCode, id),
      input,
      v.shippingAddress.postalCode,
      'shippingAddress.postalCode'
    );
    return applyPickupPoint(v.shippingAddress, point);
  };

  const create = async (input: CreateOrderInput, ctx: CreateOrderContext): Promise<CreatedOrder> => {
    // A replay returns the stored order before any validation, catalog or shipping work,
    // so it succeeds even if settings or the catalog changed since.
    const replayKey = clean(input?.idempotencyKey);
    if (replayKey) {
      const existing = await findByIdempotencyKey(replayKey);
      if (existing) return { ...existing, replayed: true };
    }

    const checked = await validateInput(input, ctx.source);
    // The order (and the customer it creates) never keeps a locale the backend does not have:
    // an unknown one becomes the default locale. E-mails, catalog texts and prices read this one.
    const validated = { ...checked, locale: await resolveLocale(strapi, checked.locale) };
    // With a pickup method the point's address is the delivery address: it is stored and it prices
    // the shipping (its country and zone), while the customer's stays on `pickupPoint`.
    // With several charges the first one is the delivery method and carries the point.
    const firstLine = validated.shippingLines?.[0];
    const pickup = firstLine
      ? await resolvePickup(
          { ...input, pickupPointId: firstLine.pickupPointId, pickupPostalCode: firstLine.pickupPostalCode },
          validated
        ).catch((err: unknown) => {
          if (!(err instanceof EcommerceValidationError)) throw err;
          throw new EcommerceValidationError(
            err.message,
            err.errors.map((e) =>
              e.path === 'pickupPointId' || e.path === 'pickupPostalCode'
                ? { ...e, path: `shippingLines.0.${e.path}` }
                : e
            )
          );
        })
      : await resolvePickup(input, validated);
    const v = pickup ? { ...validated, shippingAddress: pickup.shippingAddress } : validated;
    const pickupPoint = pickup?.pickupPoint ?? null;

    // Catalog, availability, promotions and the shipping quote are read before the transaction:
    // carrier quotes may be remote calls and must not hold a database transaction open.
    const cartCatalog = await loadCatalog(
      v.lines.map((l) => l.variantId),
      v.locale
    );
    await assertLinesAvailable(v.lines, cartCatalog);

    const priced = await priceCart({
      lines: v.lines,
      catalog: cartCatalog,
      locale: v.locale,
      email: v.customer.email,
      codes: v.promotionCodes,
      giftChoices: v.giftChoices,
      destination: {
        country: v.shippingAddress.country,
        postalCode: v.shippingAddress.postalCode,
        providerId: v.providerId,
        serviceId: v.serviceId,
      },
      emailVerified: v.emailVerified,
      ...(v.promotionIds !== undefined ? { promotionIds: v.promotionIds } : {}),
      ...(v.shippingLines ? { shippingLines: v.shippingLines } : {}),
      manualDiscount: Array.isArray(v.manualDiscounts) && v.manualDiscounts.length > 0,
    });
    const evaluation = priced.evaluation;
    const option = priced.option as ShippingOption;
    const catalog = priced.catalog;
    assertCodesUsable(v.promotionCodes, evaluation);
    await assertPricedStock(v.lines, evaluation.lines);

    const createdAt = new Date().toISOString();
    // The stored charges: one CHECKOUT line at the carrier's price, or the admin's CREATE lines.
    const storedShippingLines = priced.shippingLines
      ? priced.shippingLines.map(({ option: o, amount }, i) => ({
          id: i + 1,
          origin: 'CREATE' as const,
          amount,
          tax: num(o.tax),
          providerId: o.providerId,
          serviceId: o.serviceId,
          name: o.name,
          createdAt,
          actor: ctx.actor,
          // Only the first line is the delivery method; the others are charges.
          ...(i > 0 ? { extra: true as const } : {}),
        }))
      : [
          checkoutLine({
            createdAt,
            shippingOriginal: num(option.price),
            shippingTax: num(option.tax),
            shippingMethod: {
              providerId: option.providerId,
              serviceId: option.serviceId,
              name: option.name,
            },
          }),
        ];
    // The sum of the charges (the order reads its shipping gross from its lines).
    const shippingOriginal = chargedShipping(storedShippingLines);
    // Order-level manual discounts, on top of the promotions (none: the evaluation's totals).
    const manual = applyManualDiscounts(evaluation, shippingOriginal, v.manualDiscounts, {
      at: new Date().toISOString(),
      actor: ctx.actor,
      message: 'Invalid order',
    });
    const totals = {
      itemsOriginal: evaluation.itemsOriginal,
      productDiscount: evaluation.productDiscount,
      subtotal: evaluation.subtotal,
      orderDiscount: manual.orderDiscount,
      shippingOriginal,
      shippingDiscount: evaluation.shippingDiscount,
      shippingTotal: shippingOriginal - evaluation.shippingDiscount,
      total: manual.total,
    };
    if (v.expectedTotal !== null && v.expectedTotal !== totals.total) {
      throw new EcommerceValidationError('Order total changed', [
        { path: 'expectedTotal', code: 'TOTAL_CHANGED', detail: String(totals.total) },
      ]);
    }
    const applied = evaluation.applied;
    const storedPromotions = {
      applied,
      codes: evaluation.codes,
      exhaustive: evaluation.exhaustive,
      evaluatedAt: priced.evaluatedAt.toISOString(),
    };
    const paymentStatus = derivePaymentStatus(financialSummary(totals.total, [], []));
    const units = v.lines.reduce((s, l) => s + l.quantity, 0);
    const deductions = quantitiesByVariant(evaluation.lines);

    const guestPassword = v.customerId === undefined ? await guestPasswordFor(v.customer.email) : null;

    // The destination the delivery method was priced for (order snapshot, shipping zones design).
    const shippingCountries: ShippingCountry[] =
      (await service('EcommerceSettingsService').getStoreSettings())?.shippingCountries ?? [];
    const shippedTo = shippingDestination(shippingCountries, v.shippingAddress.country, v.shippingAddress.postalCode);
    const shippingSnapshot = {
      country: shippedTo.country,
      regionId: shippedTo.resolution.regionId,
      zoneRate: option.zoneRate ?? 'BASE',
    };

    /** The customer the committed order belongs to (customer event log). */
    let placedFor: number | null = null;
    const attempt = async (): Promise<CreatedOrder> => {
      const collector = events().collector();
      const operationId = randomUUID();
      const result = await strapi.db.transaction(async () => {
        const u = uids();
        // A new customer gets the order's (resolved) language; an existing one is never changed.
        const customer =
          v.customerId !== undefined
            ? await customers().accountForOrder(v.customerId)
            : await customers().findOrCreate(v.customer, {
                locale: v.locale,
                guestPassword,
                // A storefront guest without a proven e-mail never lands on a registered account.
                emailVerified: ctx.source === 'storefront' ? v.emailVerified : undefined,
              });
        placedFor = customer.id;
        const reference = await nextReference();
        const publicId = randomUUID();

        const order = await strapi.db.query(u.order).create({
          data: {
            reference,
            publicId,
            customer: customer.id,
            locale: v.locale,
            orderStatus: 'OPEN',
            paymentStatus,
            fulfillmentStatus: 'UNFULFILLED',
            customerSnapshot: { ...v.customer },
            shippingAddress: v.shippingAddress,
            billingAddress: v.billingAddress,
            currency: v.currency,
            itemsOriginal: totals.itemsOriginal,
            productDiscount: totals.productDiscount,
            subtotal: totals.subtotal,
            orderDiscount: totals.orderDiscount,
            shippingOriginal,
            shippingDiscount: totals.shippingDiscount,
            shippingTotal: totals.shippingTotal,
            total: totals.total,
            shippingTax: num(option.tax),
            pickupPoint,
            shippingMethod: {
              providerId: option.providerId,
              serviceId: option.serviceId,
              name: option.name,
              price: num(option.price),
              tax: num(option.tax),
              ...(option.estimatedDays !== undefined
                ? { estimatedDays: option.estimatedDays }
                : {}),
              // Where it was priced: never recomputed when the settings change later.
              ...shippingSnapshot,
            },
            promotions: storedPromotions,
            shippingLines: { lines: storedShippingLines },
            // As the order editing persists them: never above the order-level discount.
            manualDiscounts: {
              items: reconcileManualDiscounts(manual.items, {
                orderDiscount: totals.orderDiscount,
                promotions: storedPromotions,
              }),
            },
            reviewFlags: { flags: [] },
            source: ctx.source,
            notes: v.notes,
            idempotencyKey: v.idempotencyKey,
            cancelledAt: null,
            archivedAt: null,
            ...(ctx.checkoutSessionId !== undefined
              ? { checkoutSession: ctx.checkoutSessionId }
              : {}),
          },
        });
        const orderId = order.id as number;

        // Capacity first: a refusal (PROMOTION_UNAVAILABLE) or a unique violation rolls the
        // whole creation back before any line or stock movement.
        if (applied.length) {
          await promotions().reserve(applied, {
            orderId,
            customerId: customer.id,
            email: normalizeEmail(v.customer.email),
            actor: ctx.actor,
          });
        }

        for (const [position, l] of evaluation.lines.entries()) {
          const c = catalog.get(l.variantId)!;
          await strapi.db.query(u.orderLine).create({
            data: {
              order: orderId,
              variant: l.variantId,
              variantId: l.variantId,
              productId: c.productId,
              sku: c.sku,
              name: c.name,
              option: c.option,
              imageUrl: c.imageUrl,
              unitPrice: l.unitPrice,
              unitDiscount: l.unitDiscount,
              manualDiscountPercent: l.manualDiscountPercent ?? null,
              quantity: l.quantity,
              returnedQuantity: 0,
              tax: c.tax,
              isGift: l.isGift,
              promotionRefs: { refs: l.refs },
              position,
            },
          });
        }

        // One movement per variant (customer lines and gifts summed): the key is per variant. A
        // variant sold out since the pricing (a concurrent order) refuses the whole order, on the
        // line that asked for it (a gift-only variant: on the lines).
        for (const [variantId, quantity] of deductions) {
          try {
            await stock().move({
              variantId,
              quantity: -quantity,
              type: 'ORDER_DEDUCT',
              operationKey: `order:${orderId}:create:${variantId}`,
              orderId,
              reason: `Order #${reference} created`,
              actor: ctx.actor,
              requireStock: true,
            });
          } catch (err) {
            if (err instanceof EcommerceValidationError && err.errors.some((e) => e.code === 'INSUFFICIENT_STOCK')) {
              const index = v.lines.findIndex((l: { variantId: number }) => l.variantId === variantId);
              throw new EcommerceValidationError('Invalid order', [
                { path: index >= 0 ? `lines.${index}.quantity` : 'lines', code: 'INSUFFICIENT_STOCK' },
              ]);
            }
            throw err;
          }
        }

        await history().record({
          orderId,
          type: 'ORDER_CREATED',
          description: `Order created with ${units} ${units === 1 ? 'item' : 'items'}`,
          previousValue: null,
          newValue: {
            reference,
            source: ctx.source,
            total: totals.total,
            lines: v.lines.map((l) => ({
              variantId: l.variantId,
              quantity: l.quantity,
              ...(l.discountPercent !== undefined ? { discountPercent: l.discountPercent } : {}),
            })),
          },
          actor: ctx.actor,
          operationId,
        });
        if (applied.length) {
          await history().record({
            orderId,
            type: 'PROMOTIONS_APPLIED',
            description: describePromotions('applied', applied),
            previousValue: null,
            newValue: {
              promotions: applied.map((a) => ({
                promotionId: a.promotionId,
                promotionCode: a.code,
                amount: a.amount,
              })),
            },
            actor: ctx.actor,
            operationId,
          });
        }
        // The entries `addManualDiscount` writes, one per discount.
        for (const discount of manual.items) {
          await history().record({
            orderId,
            type: 'MANUAL_DISCOUNT_ADDED',
            description: `Manual discount added: ${discount.amount} cents`,
            previousValue: null,
            newValue: {
              id: discount.id,
              kind: discount.kind,
              percent: discount.percent,
              amount: discount.amount,
              reason: discount.reason,
            },
            actor: ctx.actor,
            operationId,
          });
        }

        collector.emit({
          type: 'ORDER_CREATED',
          orderId,
          payload: { reference, publicId, source: ctx.source, total: totals.total },
        });

        // Last, so history and e-mails read ORDER_CREATED then PAYMENT_COMPLETED. Any refusal
        // (STORE_CREDIT_*) rolls the whole creation back: no order, stock or reservation.
        // Nothing is due on a zero total: the code is ignored.
        if (v.storeCreditCode && totals.total > 0) {
          await paymentService().applyStoreCredit({
            orderId,
            code: v.storeCreditCode,
            idempotencyKey: `${v.idempotencyKey ?? randomUUID()}:store-credit`,
            actor: ctx.actor,
            operationId,
            collector,
          });
        }
        return { id: orderId, reference, publicId, total: totals.total };
      });
      await collector.flush();
      if (placedFor !== null) {
        try {
          strapi.plugin(PLUGIN_ID).service('EcommerceCustomerEventService').record(placedFor, 'ORDER_PLACED', {
            // A storefront order without a login is a guest checkout: nobody proved who it was.
            actor:
              ctx.actor === 'storefront' && v.customerId === undefined
                ? { type: 'ANONYMOUS' }
                : actorFromString(ctx.actor),
            details: { orderId: result.id, reference: result.reference },
          });
        } catch (err) {
          strapi.log?.error?.(`[ecommerce:orders] EVENT_FAILED ${err instanceof Error ? err.name : typeof err}`);
        }
      }
      return result;
    };

    let lastError: unknown;
    for (let i = 0; i < MAX_CREATE_ATTEMPTS; i++) {
      try {
        return await attempt();
      } catch (err) {
        // A unique violation (reference/publicId/idempotencyKey taken) or a transient conflict
        // (MariaDB ER_CHECKREAD, deadlock, serialization failure): the transaction is gone, so
        // only the whole creation is retried.
        if (!isUniqueViolation(err) && !isTransientTxConflict(err)) throw err;
        lastError = err;
        // A concurrent request with the same key committed first: that order is the answer.
        if (v.idempotencyKey) {
          const existing = await findByIdempotencyKey(v.idempotencyKey);
          if (existing) return { ...existing, replayed: true };
        }
        if (i + 1 < MAX_CREATE_ATTEMPTS) await retryPause();
      }
    }
    throw lastError;
  };

  const list = async (params: OrderListParams = {}) => {
    const u = uids();
    const q = strapi.db.query(u.order);
    const page = toPage(params.page);
    const pagination = (total: number) => ({
      page,
      pageSize: PAGE_SIZE,
      total,
      pageCount: Math.ceil(total / PAGE_SIZE),
    });

    const where: Record<string, unknown> = {};
    if (ORDER_STATUSES.includes(params.orderStatus as OrderStatus))
      where.orderStatus = params.orderStatus;
    if (PAYMENT_STATUSES.includes(params.paymentStatus as PaymentStatus))
      where.paymentStatus = params.paymentStatus;
    if (FULFILLMENT_STATUSES.includes(params.fulfillmentStatus as FulfillmentStatus)) {
      where.fulfillmentStatus = params.fulfillmentStatus;
    }

    const term = clean(params.search);
    if (term) {
      const ref = term.replace(/^#/, '');
      // JSON columns are not portably searchable: match the customer's normalized e-mail,
      // which is the snapshot e-mail at creation time.
      const byEmail = { customer: { emailNormalized: { $containsi: term.toLowerCase() } } };
      if (/^\d+$/.test(ref) && Number.isSafeInteger(Number(ref))) {
        where.$or = [{ reference: Number(ref) }, byEmail];
      } else {
        Object.assign(where, byEmail);
      }
    }

    const [total, rows] = await Promise.all([
      q.count({ where }),
      q.findMany({
        where,
        orderBy: { reference: 'desc' },
        offset: (page - 1) * PAGE_SIZE,
        limit: PAGE_SIZE,
      }),
    ]);
    return {
      results: rows.map((o: any) => ({
        id: o.id,
        reference: o.reference,
        orderStatus: o.orderStatus,
        paymentStatus: o.paymentStatus,
        fulfillmentStatus: o.fulfillmentStatus,
        total: o.total,
        currency: orderCurrency(o),
        createdAt: o.createdAt,
        customerName: [o.customerSnapshot?.firstName, o.customerSnapshot?.lastName]
          .filter(Boolean)
          .join(' '),
      })),
      pagination: pagination(total),
    };
  };

  const toLineView = (
    l: any,
    shipped: Map<number, number>,
    reserved: Map<number, number>
  ): OrderLineView => {
    const quantity = num(l.quantity);
    const s = shipped.get(l.id) ?? 0;
    const r = reserved.get(l.id) ?? 0;
    return {
      id: l.id,
      variantId: l.variantId,
      productId: l.productId,
      sku: l.sku,
      name: l.name,
      option: l.option ?? null,
      imageUrl: l.imageUrl ?? null,
      unitPrice: num(l.unitPrice),
      unitDiscount: num(l.unitDiscount),
      manualDiscountPercent: storedDiscountPercent(l.manualDiscountPercent),
      quantity,
      returnedQuantity: num(l.returnedQuantity),
      physicallyReturned: 0,
      tax: num(l.tax),
      isGift: !!l.isGift,
      promotionIds: promotionIdsOf(l.promotionRefs),
      shipped: s,
      reserved: r,
      pending: Math.max(0, quantity - num(l.returnedQuantity) - r),
      shippable: Math.max(0, quantity - num(l.returnedQuantity) - r),
      returnable: s,
      invoiced: 0,
      refundCredited: 0,
    };
  };

  /**
   * The order's active invoice allocations, its live invoices and credit notes (rows), and these
   * as documents (each with the payments its allocations name).
   */
  const loadInvoiceDocs = async (orderId: number) => {
    const u = uids();
    const [allocationRows, invoices] = await Promise.all([
      strapi.db.query(u.invoiceAllocation).findMany({
        where: { order: { id: orderId }, uniqueKey: { $null: false } },
        populate: { invoice: { select: ['id'] }, payment: { select: ['id'] } },
        orderBy: { id: 'asc' },
      }) as Promise<any[]>,
      strapi.db.query(u.invoice).findMany({
        where: { order: { id: orderId }, status: { $in: ACTIVE_INVOICE } },
        populate: { creditedInvoice: { select: ['id'] } },
        orderBy: { id: 'asc' },
      }) as Promise<any[]>,
    ]);
    const allocations = (allocationRows ?? [])
      .map((a) => ({
        id: a.id as number,
        invoiceId: idOf(a.invoice),
        paymentId: idOf(a.payment) as number,
        amount: num(a.amount),
        coverage: a.coverage,
      }))
      .filter((a) => a.paymentId !== null);
    const paymentIdsOf = (invoiceId: number) =>
      allocations.filter((a) => a.invoiceId === invoiceId).map((a) => a.paymentId);
    const docs = (invoices ?? []).map((row) => readInvoiceDoc(row, paymentIdsOf(row.id)));
    return { allocations, invoices: invoices ?? [], docs };
  };

  /**
   * Units of each order line refunds hold (plan 15): through their REFUND credit note, or else the
   * elements an active INVOICED refund reserved (each refund counted once). They are never returned
   * and never shipped.
   */
  /**
   * Shipping lines not invoiced a refund may give back whole (design 2026-12-17): only while billing
   * is not active (`billingProviderId` null), never one an active refund holds.
   */
  const uninvoicedShippingOffers = (
    invoicing: Pick<OrderInvoicing, 'items'>,
    refunds: any[],
    billingProviderId: string | null
  ): { shippingLineId: number; value: number }[] => {
    if (billingProviderId) return [];
    const held = refundedShippingLineIds(refunds);
    return invoicing.items.shipping
      .filter((s) => !s.invoiced && s.value > 0 && !held.has(s.shippingLineId))
      .map((s) => ({ shippingLineId: s.shippingLineId, value: s.value }));
  };

  const refundCreditedOf = (docs: InvoiceDoc[], refunds: any[]): Map<number, number> =>
    refundCreditedUnits([...docs, ...refundReservationDocs(refunds, docs)]);

  /**
   * The invoicing position (plan 11): active allocations, live invoices and credit notes, what
   * each order line and shipping line has left to invoice, and the payments available to pay a
   * new invoice (net of held refunds).
   */
  const loadInvoicing = async (
    order: any,
    lines: OrderLineView[],
    payments: any[],
    refunds: any[],
    blockingExcess: number
  ): Promise<OrderInvoicing> => {
    const [{ allocations, invoices, docs }, returnRows] = await Promise.all([
      loadInvoiceDocs(order.id),
      strapi.db.query(uids().orderReturn).findMany({
        where: { order: { id: order.id } },
        orderBy: { id: 'asc' },
      }) as Promise<any[]>,
    ]);
    // Only rows that took units out of the order carry discount shares (PHYSICAL rows never do).
    const returnShares = (returnRows ?? []).filter(isFinancialReturn).map((r) => readReturnShares(r?.items));
    const time = (v: unknown) => {
      const t = v ? new Date(v as string).getTime() : NaN;
      return Number.isFinite(t) ? t : Number.MAX_SAFE_INTEGER;
    };
    const completedPayments = payments
      .filter((p) => p.status === 'COMPLETED')
      .sort((a, b) => time(a.completedAt) - time(b.completedAt) || a.id - b.id);
    const amounts = completedPayments.map((p) => ({
      id: p.id,
      amount: num(p.amount),
      at: time(p.completedAt ?? p.createdAt),
    }));

    const positionOrder: PositionOrder = {
      lines: lines.map((l) => ({
        id: l.id,
        unitPrice: l.unitPrice,
        unitDiscount: l.unitDiscount,
        quantity: l.quantity,
        returnedQuantity: l.returnedQuantity,
        tax: l.tax,
      })),
      orderDiscount: num(order.orderDiscount),
      shippingTotal: num(order.shippingTotal),
      shippingTax: num(order.shippingTax),
      shippingLines: readShippingLines(order),
    };
    const position = invoicingPosition(positionOrder, docs);
    const items = invoiceItems(
      {
        ...positionOrder,
        shippingDiscount: num(order.shippingDiscount),
        manualDiscounts: readManualDiscounts(order),
        applied: appliedOf(order),
        returnShares,
      },
      docs
    );
    const allocated = new Set(allocations.map((a) => a.paymentId));
    // What an invoice's payments still back: its allocations, less what its live partial credit
    // notes (RETURN, SHIPPING, REFUND) took off, latest allocation first. A refund of that value
    // then comes off those payments, not off payments invoiced later (CORRECTION releases them
    // whole). A credit note of several invoices (plan 15) takes each entry off its own invoice.
    const creditedOf = new Map<number, number>();
    const credit = (invoiceId: number, value: number) =>
      creditedOf.set(invoiceId, (creditedOf.get(invoiceId) ?? 0) + value);
    for (const d of docs) {
      if (d.kind !== 'CREDIT_NOTE' || d.status !== 'ISSUED' || d.creditType === 'CORRECTION') continue;
      const invoiceIds = creditedInvoiceIds(d);
      if (invoiceIds.length === 1) {
        credit(invoiceIds[0], d.lines.reduce((s, l) => s + num(l.total), 0));
      } else {
        for (const e of d.creditedLines) {
          const invoiceId = entryInvoiceId(d, e);
          if (invoiceId !== null) credit(invoiceId, e.value);
        }
      }
    }
    const allocatedAmounts = new Map<number, number>();
    const byInvoice = new Map<number, typeof allocations>();
    allocations.forEach((a) => {
      if (a.invoiceId === null) return;
      byInvoice.set(a.invoiceId, [...(byInvoice.get(a.invoiceId) ?? []), a]);
    });
    allocations.forEach((a) => {
      let amount = a.amount;
      const credited = a.invoiceId === null ? 0 : (creditedOf.get(a.invoiceId) ?? 0);
      if (credited > 0) {
        const later = (byInvoice.get(a.invoiceId!) ?? []).filter((b) => b.id > a.id);
        const takenByLater = later.reduce((s, b) => s + b.amount, 0);
        amount = Math.max(0, amount - Math.max(0, credited - takenByLater));
      }
      allocatedAmounts.set(a.paymentId, (allocatedAmounts.get(a.paymentId) ?? 0) + amount);
    });
    const nets = paymentNets(
      amounts,
      refunds.map((r) => ({
        status: r.status,
        amount: num(r.amount),
        paymentId: idOf(r.payment),
        at: time(r.createdAt),
      })),
      allocatedAmounts
    );
    const availablePaymentIds = completedPayments
      .filter((p) => !allocated.has(p.id) && (nets.get(p.id) ?? 0) > 0)
      .map((p) => p.id as number);
    const coveredShipping = Math.min(
      Math.max(0, num(order.shippingTotal)),
      completedPayments.reduce((sum, p) => sum + coverageShippingOf(p.coverage), 0)
    );
    // A positive item to invoice (a discount alone never makes an invoice).
    const canIssue =
      order.orderStatus === 'OPEN' &&
      (items.lines.some((l) => !l.invoiced && l.value > 0) ||
        items.shipping.some((s) => !s.invoiced && s.value > 0)) &&
      availablePaymentIds.length > 0;

    return {
      positionOrder,
      docs,
      position,
      items,
      paymentNets: nets,
      availablePaymentIds,
      blockingExcess,
      coveredShipping,
      canIssue,
      completedPayments,
      allocations,
      invoices,
      returnShares,
      returnRows: returnRows ?? [],
    };
  };

  /**
   * Internal: the order with its lines, payments, financial summary and available actions.
   * The single source of truth for `get()` and for every action precondition.
   * Joins the caller's transaction when there is one.
   */
  const computeOrderState = async (orderId: number): Promise<OrderState> => {
    const order = await loadOrder(orderId);
    const shipmentRows = await loadShipmentRows(orderId);
    const shipments = toLoadedShipments(shipmentRows);
    const hasPendingShipment = shipments.some((s) => s.status === 'PENDING');
    const shipped = shippedQuantities(shipments);
    const reserved = reservedQuantities(shipments);
    const lines = [...(order.lines ?? [])]
      .sort(byPosition)
      .map((l: any) => toLineView(l, shipped, reserved));
    const payments: any[] = [...(order.payments ?? [])].sort((a, b) => a.id - b.id);
    const refunds = await loadRefunds(orderId);
    const summary = summaryOf(order, payments.map(toPaymentLike), refunds.map(toRefundLike));
    // While the order owes money, only the units its payments cover ship (the rest wait).
    const settled = summary.due === 0 && (summary.paid > 0 || summary.orderTotal === 0);
    if (!settled) {
      const paid = paidUnitsByLine(
        {
          lines: lines.map((l) => ({
            id: l.id,
            tax: l.tax,
            unitPrice: l.unitPrice,
            unitDiscount: l.unitDiscount,
            quantity: l.quantity,
            returnedQuantity: l.returnedQuantity,
          })),
          orderDiscount: num(order.orderDiscount),
          shippingTotal: num(order.shippingTotal),
          shippingTax: num(order.shippingTax),
        },
        payments.filter((p) => p.status === 'COMPLETED')
      );
      for (const l of lines) {
        // Paid units already in a shipment (units taken out of the order were paid back).
        const used = Math.max(0, l.reserved - l.returnedQuantity);
        l.shippable = Math.max(0, Math.min(l.pending, (paid.get(l.id) ?? 0) - used));
      }
    }
    const inFlight = refunds.filter((r) => IN_FLIGHT_REFUND.includes(r.status));
    const inFlightRefunds = inFlight.reduce((s, r) => s + num(r.amount), 0);
    const hasPendingRefunds = inFlight.length > 0;
    // In-flight refunds already claim part of the excess.
    const blockingExcess = refundableAmount(summary, inFlightRefunds);
    const invoicing = await loadInvoicing(order, lines, payments, refunds, blockingExcess);
    // The same invoices the refund's elements come from (`refundElements`).
    const billingProviderId =
      order.orderStatus === 'OPEN'
        ? ((await service('EcommerceInvoiceService').billingStatus())?.providerId ?? null)
        : null;
    const offered = {
      docs: invoicing.docs,
      order: invoicing.positionOrder,
      position: invoicing.position,
      refunds,
      invoiceIds: invoicing.invoices
        .filter((r) => offersRefundElements(r, billingProviderId))
        .map((r) => r.id as number),
    };
    const invoicedRefundable =
      order.orderStatus === 'OPEN'
        ? invoicedRefundableAmount({ ...offered, held: Math.max(0, summary.net - inFlightRefunds) })
        : 0;
    // Gift units (elements valued 0) left: a units-only INVOICED refund is possible.
    const unitsOnlyRefundable = order.orderStatus === 'OPEN' && invoicedUnitsOnlyAvailable(offered);
    const invoicedUnits = netInvoicedUnits(invoicing.position);
    // Units of REFUND credit notes and of the elements active INVOICED refunds without one hold
    // (each refund counted once).
    const refundCredited = refundCreditedOf(invoicing.docs, refunds);
    const physical = physicallyReturnedUnits(invoicing.returnRows);
    for (const l of lines) {
      l.invoiced = invoicedUnits.get(l.id) ?? 0;
      l.refundCredited = refundCredited.get(l.id) ?? 0;
      l.physicallyReturned = physical.get(l.id) ?? 0;
      // Shipped units not back yet (design 2026-12-17: a refund never limits a return).
      l.returnable = Math.max(0, l.shipped - l.physicallyReturned);
      // Refunded units never ship: they come off the unshipped units first.
      l.pending = Math.max(0, l.quantity - l.returnedQuantity - l.reserved - l.refundCredited);
      l.shippable = Math.min(l.shippable, l.pending);
    }
    // Elements not invoiced a refund may give back (design 2026-12-17): units no invoice holds, and
    // shipping lines not invoiced while billing is not active. Only on an order paid in full (the
    // money held covers the total): a partly paid or over-refunded order gives no money back.
    const held = Math.max(0, summary.net - inFlightRefunds);
    const elementsRefundable =
      order.orderStatus === 'OPEN' &&
      held > 0 &&
      held >= summary.total &&
      (service('EcommerceReturnService').removableLines({ order, lines } as OrderState).length > 0 ||
        uninvoicedShippingOffers(invoicing, refunds, billingProviderId).length > 0);
    const hasActiveShipment = shipments.some((s) => s.status === 'ACTIVE');
    const editing = orderEditing({
      orderStatus: order.orderStatus,
      hasPendingShipment,
      hasActiveShipment,
    });
    const billingLock = billingAddressLock({
      orderStatus: order.orderStatus,
      hasInvoice: invoicing.docs.some((d) => d.kind === 'INVOICE'),
    });
    const shippingLines = shippingLineViews(
      readShippingLines(order),
      shippingLineContext(invoicing, hasActiveShipment, order.shippingDiscount, summary.due)
    );
    const actions = availableActions({
      orderStatus: order.orderStatus,
      paymentStatus: order.paymentStatus,
      fulfillmentStatus: order.fulfillmentStatus,
      summary,
      hasUnshippedQuantity: lines.some((l) => l.pending > 0),
      hasPaidUnshippedQuantity: lines.some((l) => l.shippable > 0),
      hasShippedUnreturned: lines.some((l) => l.shipped > l.physicallyReturned),
      allShipmentsDelivered: shipments
        .filter((s) => s.status === 'ACTIVE')
        .every((s) => s.delivered),
      hasPendingPayments: payments.some((p) => p.status === 'PENDING'),
      hasPendingRefunds,
      canIssueInvoice: invoicing.canIssue,
      invoicedRefundable,
      unitsOnlyRefundable,
      elementsRefundable,
    }).filter(
      (a) => a !== 'REFUND' || blockingExcess > 0 || invoicedRefundable > 0 || unitsOnlyRefundable || elementsRefundable
    );
    return {
      order,
      lines,
      payments,
      refunds,
      shipments,
      shipmentRows,
      inFlightRefunds,
      hasPendingRefunds,
      invoicedRefundable,
      summary,
      actions,
      invoicing,
      editing,
      billingAddressLock: billingLock,
      shippingLines,
    };
  };

  const get = async (id: number): Promise<OrderView> => {
    const {
      order,
      lines,
      payments: paymentRows,
      refunds: refundRows,
      shipments,
      shipmentRows,
      summary,
      actions,
      invoicing,
      editing,
      billingAddressLock: billingLock,
      shippingLines,
    } = await computeOrderState(id);
    const shipmentViews: ShipmentView[] = await service('EcommerceShipmentService').listForOrder(
      id,
      shipmentRows
    );
    const returns: ReturnView[] = await service('EcommerceReturnService').listForOrder(id);
    const returnsToRefund = [...returnedToRefund(invoicing.returnRows, lines).values()].reduce(
      (sum, units) => sum + units,
      0
    );
    const invoiceService = service('EcommerceInvoiceService');
    const [invoices, billing]: [InvoiceView[], OrderView['billing']] = await Promise.all([
      invoiceService.listForOrder(id),
      invoiceService.billingStatus(),
    ]);
    const countNotifications = (status: string) =>
      strapi.db.query(uids().notification).count({ where: { order: { id }, status } });
    const [sent, failed, skipped] = await Promise.all([
      countNotifications('SENT'),
      countNotifications('FAILED'),
      countNotifications('SKIPPED'),
    ]);

    const historyRows: any[] = [...(order.history ?? [])].sort((a, b) => b.id - a.id);

    // Orders without promotions never read the redemptions.
    const applied = appliedOf(order);
    const redemptions = applied.length
      ? await promotions().redemptionStatuses(id)
      : new Map<number, 'RESERVED' | 'RELEASED'>();
    const removalContext = applied.length
      ? promotionRemovalContextOf({
          order,
          lines,
          invoicing,
          shippingLines,
          payments: paymentRows,
          refunds: refundRows,
        })
      : null;
    const removalOf = (promotionId: number): OrderPromotionView['removal'] => {
      const blockedBy = promotionRemovalBlock(removalContext!, promotionId);
      if (blockedBy) return { blockedBy, difference: 0, giftUnits: 0 };
      const r = removePromotion(removalContext!, promotionId);
      return { blockedBy: null, difference: r.difference, giftUnits: r.giftUnits };
    };
    const promotionViews: OrderPromotionView[] = applied.map((a) => ({
      ...a,
      redemptionStatus: redemptions.get(a.promotionId) ?? null,
      removal: removalOf(a.promotionId),
    }));

    return {
      id: order.id,
      reference: order.reference,
      publicId: order.publicId,
      locale: order.locale,
      source: order.source ?? null,
      orderStatus: order.orderStatus,
      paymentStatus: order.paymentStatus,
      fulfillmentStatus: order.fulfillmentStatus,
      createdAt: order.createdAt,
      cancelledAt: order.cancelledAt ?? null,
      archivedAt: order.archivedAt ?? null,
      customer: {
        id: order.customer?.id ?? null,
        ...(order.customerSnapshot ?? {}),
        // The record's type today (not a snapshot): a guest who registered later shows as registered.
        accountType: order.customer?.accountType === 'REGISTERED' ? 'REGISTERED' : 'GUEST',
        // Today's state of the record, like the account type.
        blocked: order.customer?.blocked === true,
      },
      shippingAddress: order.shippingAddress ?? null,
      billingAddress: order.billingAddress ?? null,
      shippingMethod: order.shippingMethod ?? null,
      pickupPoint: isRecord(order.pickupPoint) ? (order.pickupPoint as OrderPickupPoint) : null,
      nextPickupPoint: nextPickupPoint(order),
      notes: order.notes ?? null,
      currency: orderCurrency(order),
      totals: {
        itemsOriginal: num(order.itemsOriginal),
        productDiscount: num(order.productDiscount),
        subtotal: num(order.subtotal),
        orderDiscount: num(order.orderDiscount),
        shippingOriginal: num(order.shippingOriginal),
        shippingDiscount: num(order.shippingDiscount),
        shippingTotal: num(order.shippingTotal),
        creditAdjustment: storedCreditAdjustment(order, refundRows),
        total: num(order.total),
      },
      lines,
      payments: paymentRows.map((p) => ({
        id: p.id,
        method: p.method,
        status: p.status,
        amount: num(p.amount),
        currency: orderCurrency(p),
        reference: paymentReferenceOf(p),
        storeCreditId: storeCreditIdOf(p),
        externalId: p.externalId ?? null,
        coverage: p.coverage ?? null,
        methodLabel: p.metadata?.methodLabel ?? null,
        completedAt: p.completedAt ?? null,
        actor: p.actor ?? null,
        createdAt: p.createdAt,
      })),
      // A removed INVOICED refund (CANCELLED, `metadata.removed`) leaves the list.
      refunds: refundRows
        .filter((r) => r.metadata?.removed !== true)
        .sort((a, b) => b.id - a.id)
        .map((r) => ({
          id: r.id,
          status: r.status,
          method: r.method,
          kind: r.kind,
          amount: num(r.amount),
          reason: r.reason ?? null,
          hasStripeRefundId: !!r.externalId,
          failureReason: r.status === 'FAILED' ? (r.metadata?.failureReason ?? null) : null,
          createdAt: r.createdAt ?? null,
          completedAt: r.completedAt ?? null,
        })),
      notificationsSummary: { sent, failed, skipped },
      invoices,
      invoicing: {
        hasUninvoicedPayments: invoicing.availablePaymentIds.length > 0,
        shippingToCredit: invoicing.position.overInvoiced.shipping,
      },
      billing,
      shipments: shipmentViews,
      returns,
      returnsToRefund,
      shipping: {
        deliveryStatus: orderDeliveryStatus(order.fulfillmentStatus, shipments),
      },
      promotions: promotionViews,
      promotionCodes: promotionCodesOf(order),
      summary,
      availableActions: actions,
      history: historyRows.map((h) => ({
        id: h.id,
        type: h.type,
        // Voucher codes never leave through the history (rows written before masking included).
        description: typeof h.description === 'string' ? redactVoucherCodes(h.description) : h.description,
        previousValue: redactHistoryValue(h.previousValue),
        newValue: redactHistoryValue(h.newValue),
        actor: h.actor ?? null,
        operationId: h.operationId ?? null,
        createdAt: h.createdAt,
      })),
      editing,
      billingAddressLock: billingLock,
      shippingLines,
      discountBase: discountBase(invoicing.items),
      manualDiscounts: (() => {
        const items = readManualDiscounts(order);
        const invoiced = new Set(
          invoicedManualDiscountIds(items, invoicing.docs, invoicing.position.annulledInvoiceIds)
        );
        return items.map((m) => ({ ...m, invoiced: invoiced.has(m.id) }));
      })(),
      reviewFlags: readReviewFlags(order.reviewFlags),
    };
  };

  /**
   * Cancels the order's STRIPE payments that never got a session (PENDING, no `externalId`, no
   * stripe-session row): left by a create that failed transiently, they are only kept for a
   * retry while there is a debt. Called by `recalculate` once the order is CANCELLED or nothing
   * is due, so it runs under the caller's order lock and transaction.
   */
  const cancelStripeOrphans = async (payments: any[]): Promise<void> => {
    const u = uids();
    for (const p of payments) {
      if (p.method !== 'STRIPE' || p.status !== 'PENDING' || p.externalId) continue;
      const sessions = await strapi.db
        .query(u.stripeSession)
        .count({ where: { payment: { id: p.id } } });
      if (sessions > 0) continue;
      await strapi.db.query(u.payment).updateMany({
        where: { id: p.id, status: 'PENDING', externalId: null },
        data: { status: 'CANCELLED' },
      });
    }
  };

  /**
   * Internal: re-derives paymentStatus and fulfillmentStatus from the stored data and records a
   * `*_STATUS_CHANGED` history entry for each one that changed. Joins the caller's transaction.
   * An order with INVOICED refunds (plan 15) first gets its stored total re-derived with their
   * credit adjustment, so creating, completing, failing or removing one moves the total at once.
   */
  const recalculate = async (
    orderId: number,
    opts: { actor?: string; operationId?: string } = {}
  ): Promise<{ paymentStatus: PaymentStatus; fulfillmentStatus: FulfillmentStatus }> =>
    strapi.db.transaction(async () => {
      const order = await loadOrder(orderId);
      const payments: PaymentLike[] = (order.payments ?? []).map(toPaymentLike);
      const refundRows = await loadRefunds(orderId);
      if (refundRows.some((r) => r.scope === 'INVOICED')) {
        const { total } = computeTotals(
          (order.lines ?? []).map((l: any) => ({
            unitPrice: num(l.unitPrice),
            unitDiscount: num(l.unitDiscount),
            quantity: num(l.quantity),
            returnedQuantity: num(l.returnedQuantity),
          })),
          {
            orderDiscount: num(order.orderDiscount),
            shippingOriginal: num(order.shippingOriginal),
            shippingDiscount: num(order.shippingDiscount),
            creditAdjustment: invoicedRefundAdjustment(refundRows),
          }
        );
        if (total !== num(order.total)) {
          await strapi.db.query(uids().order).update({ where: { id: orderId }, data: { total } });
          order.total = total;
        }
      }
      const refunds: RefundLike[] = refundRows.map(toRefundLike);
      const summary = summaryOf(order, payments, refunds);
      const paymentStatus = derivePaymentStatus(summary);
      if (order.orderStatus === 'CANCELLED' || summary.due <= 0) {
        await cancelStripeOrphans(order.payments ?? []);
      }
      const shipped = shippedQuantities(await loadShipments(orderId));
      // Units refunds hold never ship (the same units `computeOrderState` leaves out).
      const refundCredited = refundCreditedOf((await loadInvoiceDocs(orderId)).docs, refundRows);
      const fulfillmentStatus = deriveFulfillmentStatus(
        (order.lines ?? []).map((l: any) => ({
          id: l.id,
          quantity: num(l.quantity),
          returnedQuantity: num(l.returnedQuantity),
          refundCredited: refundCredited.get(l.id) ?? 0,
        })),
        shipped
      );

      const actor = opts.actor ?? 'system';
      const changes: Record<string, unknown> = {};
      if (paymentStatus !== order.paymentStatus) {
        changes.paymentStatus = paymentStatus;
        await history().record({
          orderId,
          type: 'PAYMENT_STATUS_CHANGED',
          description: `Payment status changed from ${order.paymentStatus} to ${paymentStatus}`,
          previousValue: { paymentStatus: order.paymentStatus },
          newValue: { paymentStatus },
          actor,
          operationId: opts.operationId,
        });
      }
      if (fulfillmentStatus !== order.fulfillmentStatus) {
        changes.fulfillmentStatus = fulfillmentStatus;
        await history().record({
          orderId,
          type: 'FULFILLMENT_STATUS_CHANGED',
          description: `Fulfillment status changed from ${order.fulfillmentStatus} to ${fulfillmentStatus}`,
          previousValue: { fulfillmentStatus: order.fulfillmentStatus },
          newValue: { fulfillmentStatus },
          actor,
          operationId: opts.operationId,
        });
      }
      if (Object.keys(changes).length) {
        await strapi.db.query(uids().order).update({ where: { id: orderId }, data: changes });
      }
      return { paymentStatus, fulfillmentStatus };
    });

  /**
   * Serializes order-level writers: a no-op update takes the order row's write lock for the
   * rest of the caller's transaction, so concurrent payments, modifications, cancels and
   * archives on the same order run one after the other (portable across SQLite, Postgres and
   * MySQL/MariaDB, unlike `SELECT ... FOR UPDATE`). Call it first inside the transaction.
   */
  const lockOrder = async (orderId: number): Promise<void> => {
    await strapi.db
      .query(uids().order)
      .updateMany({ where: { id: orderId }, data: { updatedAt: new Date() } });
  };

  /** Throws `ACTION_NOT_AVAILABLE` unless `action` is in the order's available actions. */
  const assertAction = (state: OrderState, action: OrderActionKey, allowed = true): void => {
    if (!allowed || !state.actions.includes(action)) {
      throw new EcommerceValidationError('Action not available', [
        { path: 'action', code: 'ACTION_NOT_AVAILABLE' },
      ]);
    }
  };

  /**
   * Moves an OPEN order to `to` after checking `action`; one transaction, events after commit.
   * A transient conflict (MariaDB ER_CHECKREAD on a hot promotion or variant row, deadlock,
   * serialization failure) rolls the transaction back and the whole transition runs again,
   * as `create` does: nothing leaves the transaction before the commit.
   */
  const transition = async (
    orderId: number,
    actor: string,
    action: 'CANCEL' | 'ARCHIVE',
    to: 'CANCELLED' | 'ARCHIVED'
  ): Promise<OrderView> => {
    const operationId = randomUUID();
    let collector: ReturnType<ReturnType<typeof events>['collector']> | undefined;
    let lastError: unknown;
    for (let i = 0; i < MAX_CREATE_ATTEMPTS && !collector; i++) {
      try {
        collector = await transitionAttempt(orderId, actor, action, to, operationId);
      } catch (err) {
        if (!isTransientTxConflict(err)) throw err;
        lastError = err;
        if (i + 1 < MAX_CREATE_ATTEMPTS) await retryPause();
      }
    }
    if (!collector) throw lastError;
    // After the commit only: never retried.
    await collector.flush();
    if (to === 'CANCELLED') await expireOpenStripeSessions(orderId);
    return get(orderId);
  };

  /** One transaction of `transition`; returns the events to deliver after the commit. */
  const transitionAttempt = async (
    orderId: number,
    actor: string,
    action: 'CANCEL' | 'ARCHIVE',
    to: 'CANCELLED' | 'ARCHIVED',
    operationId: string
  ) => {
    // One collector per attempt: a rolled-back attempt's events are dropped with it.
    const collector = events().collector();
    await strapi.db.transaction(async () => {
      await lockOrder(orderId);
      const state = await computeOrderState(orderId);
      const from: OrderStatus = state.order.orderStatus;
      assertAction(state, action, canTransition(from, to));
      if (to === 'CANCELLED') assertNoPendingShipment(state.shipments);

      const now = new Date().toISOString();
      const reference = state.order.reference;
      const u = uids();
      // Conditional on OPEN: a concurrent transition that committed first leaves 0 rows here,
      // and throwing rolls this one back before any history, stock move or event.
      const { count } = await strapi.db.query(u.order).updateMany({
        where: { id: orderId, orderStatus: 'OPEN' },
        data:
          to === 'CANCELLED'
            ? { orderStatus: to, cancelledAt: now }
            : { orderStatus: to, archivedAt: now },
      });
      assertAction(state, action, count > 0);

      if (to === 'CANCELLED') {
        // Restock only what the order still holds (net of earlier restocks and returns).
        // The deterministic key makes a concurrent second cancel a no-op.
        const held = await stock().netDeductedForOrder(orderId);
        const restocked: { variantId: number; quantity: number }[] = [];
        for (const [variantId, units] of held) {
          if (units <= 0) continue;
          const { applied } = await stock().move({
            variantId,
            quantity: units,
            type: 'CANCEL_RESTOCK',
            operationKey: `cancel:${orderId}:${variantId}`,
            orderId,
            reason: `Order #${reference} cancelled`,
            actor,
          });
          if (applied) restocked.push({ variantId, quantity: units });
        }
        // Store credit spent on the order goes back to its vouchers (design 4.14), as
        // COMPLETED STORE_CREDIT refunds, in this same transaction.
        await refundService().releaseStoreCreditOnCancel(orderId, actor, { collector, operationId });
        // Promotion capacity goes back once: the redemptions flip RESERVED → RELEASED
        // conditionally, so a concurrent or repeated cancel releases nothing.
        const released = await promotions().releaseForOrder(orderId, actor, { operationId });
        if (released.length) {
          const byId = new Map(appliedOf(state.order).map((a) => [a.promotionId, a]));
          await history().record({
            orderId,
            type: 'PROMOTIONS_RELEASED',
            description: describePromotions(
              'released',
              released.map((r) => ({
                name: byId.get(r.promotionId)?.name ?? `#${r.promotionId}`,
                code: r.promotionCode,
              }))
            ),
            previousValue: null,
            newValue: {
              promotions: released.map((r) => ({
                promotionId: r.promotionId,
                promotionCode: r.promotionCode,
                amount: num(byId.get(r.promotionId)?.amount),
              })),
            },
            actor,
            operationId,
          });
        }
        await history().record({
          orderId,
          type: 'ORDER_CANCELLED',
          description: `Order cancelled`,
          previousValue: null,
          newValue: { cancelledAt: now, restocked },
          actor,
          operationId,
        });
      } else {
        await history().record({
          orderId,
          type: 'ORDER_ARCHIVED',
          description: `Order archived`,
          previousValue: null,
          newValue: { archivedAt: now },
          actor,
          operationId,
        });
      }
      await history().record({
        orderId,
        type: 'ORDER_STATUS_CHANGED',
        description: `Order status changed from ${from} to ${to}`,
        previousValue: { orderStatus: from },
        newValue: { orderStatus: to },
        actor,
        operationId,
      });
      await recalculate(orderId, { actor, operationId });

      if (to === 'CANCELLED') {
        // Cancelling does not change what was paid.
        collector.emit({
          type: 'ORDER_CANCELLED',
          orderId,
          payload: { reference, amountPaid: state.summary.paid },
        });
      } else {
        collector.emit({ type: 'ORDER_ARCHIVED', orderId, payload: { reference } });
      }
    });
    return collector;
  };

  /**
   * After a cancel commits: expires the order's OPEN Stripe sessions so the customer can no
   * longer pay (a session Stripe reports paid is settled instead: the money is recorded and
   * becomes refundable). Best effort: failures are logged and never undo the cancel.
   */
  const expireOpenStripeSessions = async (orderId: number): Promise<void> => {
    try {
      const stripePayments: { expireOpenSessions(orderId: number): Promise<void> } | undefined =
        service('EcommerceStripePaymentService');
      await stripePayments?.expireOpenSessions(orderId);
    } catch (err) {
      const name = err instanceof Error ? err.name : typeof err;
      const code = (err as { code?: unknown })?.code;
      strapi.log?.error(
        `[ecommerce] could not expire the Stripe sessions of cancelled order ${orderId}: ${name}${typeof code === 'string' ? `:${code}` : ''}`
      );
    }
  };

  const cancel = (orderId: number, actor: string) =>
    transition(orderId, actor, 'CANCEL', 'CANCELLED');

  const archive = (orderId: number, actor: string) =>
    transition(orderId, actor, 'ARCHIVE', 'ARCHIVED');

  /**
   * Shipping options for a draft order. The caller sends only variant ids and quantities;
   * weight and dimensions come from the catalog.
   *
   * With `fromQuote` (trusted callers only: the admin's Create order and the storefront checkout,
   * which pass their own order quote's), the lines may be the order quote's: a `gift` line weighs
   * but adds nothing to the subtotal, and `subtotal` (cents, the quote's products after
   * promotions) replaces the catalog one, so each option is priced as the order quote (and
   * `create`) prices it. See `shippingInputOfQuote`.
   */
  const quoteForLines = async (
    input: {
      country: string;
      postalCode?: string;
      lines: { variantId: number; quantity: number; gift?: boolean }[];
      locale: string;
      subtotal?: number;
    },
    options: { fromQuote?: boolean } = {}
  ) => {
    const errors: ValidationIssue[] = [];
    const rawLines: any[] = Array.isArray(input?.lines) ? input.lines : [];
    if (!rawLines.length) errors.push({ path: 'lines', code: 'required' });
    const country = clean(input?.country);
    if (!country) errors.push({ path: 'country', code: 'required' });
    const merged = new Map<number, number>();
    /** Units of each variant that count in the subtotal (gifts do not). */
    const paid = new Map<number, number>();
    /** First line index of each variant, for error paths. */
    const firstIndex = new Map<number, number>();
    rawLines.forEach((l, i) => {
      const variantId = Number(l?.variantId);
      const quantity = Number(l?.quantity);
      if (!Number.isInteger(variantId) || variantId < 1) {
        errors.push({ path: `lines.${i}.variantId`, code: 'invalid' });
      } else if (!Number.isInteger(quantity) || quantity < 1) {
        errors.push({ path: `lines.${i}.quantity`, code: 'invalid' });
      } else {
        merged.set(variantId, (merged.get(variantId) ?? 0) + quantity);
        const gift = options.fromQuote && l?.gift === true;
        paid.set(variantId, (paid.get(variantId) ?? 0) + (gift ? 0 : quantity));
        if (!firstIndex.has(variantId)) firstIndex.set(variantId, i);
      }
    });
    const subtotalOverride = options.fromQuote ? input?.subtotal : undefined;
    if (
      subtotalOverride !== undefined &&
      subtotalOverride !== null &&
      !(typeof subtotalOverride === 'number' && Number.isSafeInteger(subtotalOverride) && subtotalOverride >= 0)
    ) {
      errors.push({ path: 'subtotal', code: 'invalid' });
    }
    if (errors.length) throw new EcommerceValidationError('Invalid shipping quote', errors);

    const locale = clean(input?.locale) || (await getDefaultLocale());
    const catalog = await loadCatalog([...merged.keys()], locale);
    const items: ShippingQuoteRequest['items'] = [];
    let subtotal = 0;
    const unavailable: ValidationIssue[] = [];
    for (const [variantId, quantity] of merged) {
      const c = catalog.get(variantId);
      if (!c || !c.active) {
        unavailable.push({
          path: `lines.${firstIndex.get(variantId)}.variantId`,
          code: 'VARIANT_UNAVAILABLE',
        });
        continue;
      }
      items.push({
        variantId,
        quantity,
        weight: c.weight,
        width: c.width,
        height: c.height,
        depth: c.depth,
      });
      subtotal += c.price * (paid.get(variantId) ?? 0);
    }
    if (unavailable.length) {
      throw new EcommerceValidationError('Invalid shipping quote', unavailable);
    }
    const request: ShippingQuoteRequest = {
      country,
      ...(clean(input?.postalCode) ? { postalCode: clean(input.postalCode) } : {}),
      items,
      subtotal: typeof subtotalOverride === 'number' ? subtotalOverride : subtotal,
      locale,
    };
    return service('EcommerceShippingService').quote(request);
  };

  /** Active variants of active products matching `q` by product name or SKU (at most 20). */
  const searchVariants = async (q: string, locale?: string) => {
    const term = clean(q);
    if (!term) return [];
    const loc = clean(locale) || (await getDefaultLocale());
    const termLower = term.toLowerCase();
    const products: any[] = await strapi.db.query(uids().product).findMany({
      where: {
        active: true,
        $or: [
          { translations: { name: { $containsi: term } } },
          { variants: { sku: { $containsi: term } } },
        ],
      },
      populate: { translations: true, variants: true },
      orderBy: { id: 'asc' },
      limit: 20,
    });
    const ids: number[] = [];
    for (const p of products) {
      const nameMatch = (p.translations ?? []).some((t: any) =>
        String(t.name ?? '').toLowerCase().includes(termLower)
      );
      for (const v of p.variants ?? []) {
        if (!v.active) continue;
        if (nameMatch || String(v.sku ?? '').toLowerCase().includes(termLower)) ids.push(v.id);
      }
    }
    if (!ids.length) return [];
    const catalog = await loadCatalog(ids.slice(0, 20), loc);
    return ids
      .slice(0, 20)
      .map((id) => catalog.get(id))
      .filter((c): c is CatalogVariant => !!c && c.active)
      .map((c) => ({
        variantId: c.variantId,
        productId: c.productId,
        name: c.name,
        option: c.option,
        sku: c.sku,
        price: c.price,
        stock: c.stock,
        imageUrl: c.imageUrl,
      }));
  };

  return {
    create,
    quote,
    applicablePromotions,
    list,
    quoteForLines,
    searchVariants,
    get,
    recalculate,
    computeOrderState,
    assertAction,
    cancel,
    archive,
    lockOrder,
    loadCatalog,
    uninvoicedShippingOffers,
  };
};

export default EcommerceOrderService;
