/**
 * Pure order domain rules (no Strapi imports). Money is always integer cents.
 */

export const ORDER_STATUSES = ['OPEN', 'ARCHIVED', 'CANCELLED'] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const PAYMENT_STATUSES = [
  'PENDING',
  'PARTIALLY_PAID',
  'PAID',
  'PARTIALLY_REFUNDED',
  'REFUNDED',
  'REFUND_DUE',
] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

export const FULFILLMENT_STATUSES = ['UNFULFILLED', 'PARTIALLY_FULFILLED', 'FULFILLED'] as const;
export type FulfillmentStatus = (typeof FULFILLMENT_STATUSES)[number];

/** Upper bound for any money amount an admin enters (10 million in major units, in cents). */
export const MAX_MONEY_CENTS = 1_000_000_000;

export const PAYMENT_RECORD_STATUSES = ['PENDING', 'COMPLETED', 'CANCELLED', 'FAILED'] as const;
export type PaymentRecordStatus = (typeof PAYMENT_RECORD_STATUSES)[number];

export type Address = {
  firstName: string;
  lastName: string;
  company?: string;
  nif?: string;
  line1: string;
  line2?: string;
  postalCode: string;
  city: string;
  country: string;
  phone?: string;
};

// ---------------------------------------------------------------------------
// Totals
// ---------------------------------------------------------------------------

export type LineAmounts = {
  unitPrice: number;
  unitDiscount: number;
  quantity: number;
  returnedQuantity: number;
};

export type OrderTotals = {
  itemsOriginal: number;
  productDiscount: number;
  subtotal: number;
  orderDiscount: number;
  shippingTotal: number;
  /**
   * What the INVOICED refunds take off the total (plan 15), as applied: never more than the total
   * before it, so the total is never below 0.
   */
  creditAdjustment: number;
  total: number;
};

/**
 * The INVOICED refunds' adjustment as applied to a total of `beforeAdjustment` (plan 15): the
 * requested cents, rounded, never below 0 nor above the total before it. One rule for
 * `computeTotals` and for reading it back from the stored totals.
 */
export const appliedCreditAdjustment = (beforeAdjustment: number, requested: unknown): number =>
  Math.max(0, Math.min(Math.max(0, beforeAdjustment), Math.round(Number(requested) || 0)));

export const computeTotals = (
  lines: LineAmounts[],
  order: {
    orderDiscount: number;
    shippingOriginal: number;
    shippingDiscount: number;
    /** Σ of the order's counted INVOICED refunds (`invoicedRefundAdjustment`); subtracted last. */
    creditAdjustment?: number;
  }
): OrderTotals => {
  let itemsOriginal = 0;
  let productDiscount = 0;
  for (const l of lines) {
    const effectiveQty = l.quantity - l.returnedQuantity;
    itemsOriginal += l.unitPrice * effectiveQty;
    productDiscount += l.unitDiscount * effectiveQty;
  }
  const subtotal = itemsOriginal - productDiscount;
  // The stored order discount keeps its euro value; it is only clamped to the
  // subtotal. Returns reduce the stored value by their share of it (see returnShares).
  const orderDiscount = Math.max(0, Math.min(order.orderDiscount, subtotal));
  const shippingTotal = order.shippingOriginal - order.shippingDiscount;
  const beforeAdjustment = subtotal - orderDiscount + shippingTotal;
  const creditAdjustment = appliedCreditAdjustment(beforeAdjustment, order.creditAdjustment);
  const total = beforeAdjustment - creditAdjustment;
  return {
    itemsOriginal,
    productDiscount,
    subtotal,
    orderDiscount,
    shippingTotal,
    creditAdjustment,
    total,
  };
};

// ---------------------------------------------------------------------------
// Financial summary & payment status
// ---------------------------------------------------------------------------

export type PaymentLike = { status: PaymentRecordStatus; amount: number };
export type RefundLike = {
  status: 'COMPLETED' | string;
  amount: number;
  kind: 'MONEY' | 'STORE_CREDIT';
  /** Completed by Stripe after being held FAILED (its amount may have been refunded again). */
  promoted?: boolean;
};

export type FinancialSummary = {
  /** The order's actual total. */
  orderTotal: number;
  /** Effective total used for due/excess (0 when the order is cancelled). */
  total: number;
  paid: number;
  pendingPayments: number;
  refunded: number;
  net: number;
  due: number;
  excess: number;
  /**
   * Refunded beyond what was received over the total, because a refund held FAILED was later
   * completed by Stripe after its amount had been refunded again. Never turned into `due`.
   */
  overRefunded: number;
};

export const financialSummary = (
  total: number,
  payments: PaymentLike[],
  refunds: RefundLike[],
  opts: { orderCancelled?: boolean } = {}
): FinancialSummary => {
  let paid = 0;
  let pendingPayments = 0;
  for (const p of payments) {
    if (p.status === 'COMPLETED') paid += p.amount;
    else if (p.status === 'PENDING') pendingPayments += p.amount;
  }
  let refunded = 0;
  let promoted = 0;
  for (const r of refunds) {
    if (r.status !== 'COMPLETED') continue;
    refunded += r.amount;
    if (r.promoted) promoted += r.amount;
  }
  const net = paid - refunded;
  const effectiveTotal = opts.orderCancelled ? 0 : total;
  // Only a promoted refund can over-refund: any other refund was capped by the excess when it
  // was made (a later total increase is a real amount due).
  const overRefunded = Math.max(
    0,
    Math.min(promoted, refunded - Math.max(0, paid - effectiveTotal))
  );
  return {
    orderTotal: total,
    total: effectiveTotal,
    paid,
    pendingPayments,
    refunded,
    net,
    due: Math.max(0, effectiveTotal - (net + overRefunded)),
    excess: Math.max(0, net - effectiveTotal),
    overRefunded,
  };
};

/** Rules 4/5 compare against the real `orderTotal` (not the effective total),
 * so a cancelled, partially paid order stays PARTIALLY_PAID. */
export const derivePaymentStatus = (
  summary: Pick<FinancialSummary, 'paid' | 'refunded' | 'net' | 'orderTotal' | 'excess' | 'due'>
): PaymentStatus => {
  const { paid, refunded, net, excess, due, orderTotal: total } = summary;
  // After a refund the order costs more again (e.g. products added): the customer owes money,
  // so it is a payment state, not a refund one.
  if (refunded > 0 && due > 0) return net > 0 ? 'PARTIALLY_PAID' : 'PENDING';
  if (refunded > 0 && net <= 0) return 'REFUNDED';
  // Money is still owed back to the customer (overpaid, returned or cancelled): part of it went
  // back already, or none of it yet. A processing refund does not count until it completes.
  if (excess > 0) return refunded > 0 ? 'PARTIALLY_REFUNDED' : 'REFUND_DUE';
  // Only the excess went back (what is kept still covers the order): the order is paid.
  if (refunded > 0 && total > 0 && net >= total) return 'PAID';
  if (refunded > 0) return 'PARTIALLY_REFUNDED';
  // A zero-total order (e.g. fully discounted) has nothing to pay.
  if (total === 0) return 'PAID';
  if (paid === 0) return 'PENDING';
  if (net < total) return 'PARTIALLY_PAID';
  return 'PAID';
};

// ---------------------------------------------------------------------------
// Fulfillment
// ---------------------------------------------------------------------------

export const SHIPMENT_STATUSES = ['PENDING', 'ACTIVE', 'FAILED', 'CANCELLED'] as const;
export type ShipmentStatus = (typeof SHIPMENT_STATUSES)[number];

export type ShipmentLike = {
  status: ShipmentStatus;
  items: { orderLineId: number; quantity: number }[];
  delivered: boolean;
};

export const shippedQuantities = (shipments: ShipmentLike[]): Map<number, number> => {
  const shipped = new Map<number, number>();
  for (const s of shipments) {
    if (s.status !== 'ACTIVE') continue;
    for (const item of s.items) {
      shipped.set(item.orderLineId, (shipped.get(item.orderLineId) ?? 0) + item.quantity);
    }
  }
  return shipped;
};

/**
 * A line ships quantity − refundCredited units: units an INVOICED refund holds never ship (a fully
 * refunded unshipped line no longer blocks FULFILLED). Lines with nothing to ship are not relevant;
 * with none relevant, the order is FULFILLED once something shipped, else UNFULFILLED.
 */
export const deriveFulfillmentStatus = (
  lines: { id: number; quantity: number; refundCredited?: number; returnedQuantity?: number }[],
  shipped: Map<number, number>
): FulfillmentStatus => {
  // Units taken out of the order (`returnedQuantity`: a refund of units not invoiced, or a return
  // registered before the 2026-12-17 design) never ship either.
  const toShip = (l: { quantity: number; refundCredited?: number; returnedQuantity?: number }) =>
    Math.max(0, l.quantity - Math.max(0, l.returnedQuantity ?? 0) - Math.max(0, l.refundCredited ?? 0));
  const anyShipped = lines.some((l) => l.quantity > 0 && (shipped.get(l.id) ?? 0) > 0);
  const relevant = lines.filter((l) => toShip(l) > 0);
  if (relevant.length === 0) return anyShipped ? 'FULFILLED' : 'UNFULFILLED';
  const allShipped = relevant.every((l) => (shipped.get(l.id) ?? 0) >= toShip(l));
  if (allShipped) return 'FULFILLED';
  return anyShipped ? 'PARTIALLY_FULFILLED' : 'UNFULFILLED';
};

// ---------------------------------------------------------------------------
// Transitions & actions
// ---------------------------------------------------------------------------

export const canTransition = (from: OrderStatus, to: OrderStatus): boolean =>
  from === 'OPEN' && (to === 'CANCELLED' || to === 'ARCHIVED');

export type OrderActionKey =
  | 'SHIP'
  | 'CANCEL'
  | 'REFUND'
  | 'ADD_PAYMENT'
  | 'SEND_PAYMENT_INSTRUCTIONS'
  | 'ARCHIVE'
  | 'REGISTER_RETURN'
  | 'ISSUE_INVOICE';

export type AvailableActionsInput = {
  orderStatus: OrderStatus;
  paymentStatus: PaymentStatus;
  fulfillmentStatus: FulfillmentStatus;
  /** For cancelled orders, pass the summary computed with `orderCancelled: true`. */
  summary: Pick<FinancialSummary, 'due' | 'excess' | 'paid' | 'orderTotal'>;
  hasUnshippedQuantity: boolean;
  /**
   * Some unit not yet shipped is already paid (its line's payment coverage): it ships even while
   * the order still owes money for other units.
   */
  hasPaidUnshippedQuantity?: boolean;
  hasShippedUnreturned: boolean;
  allShipmentsDelivered: boolean;
  hasPendingPayments: boolean;
  hasPendingRefunds: boolean;
  /** Something is left to invoice and a payment is available for it (plan 11 ruling 15). */
  canIssueInvoice: boolean;
  /**
   * Invoiced value an INVOICED refund may still give back (plan 15): with it, an OPEN order
   * offers REFUND even without an excess.
   */
  invoicedRefundable?: number;
  /** Gift units (invoiced elements valued 0) are left: a units-only INVOICED refund is possible. */
  unitsOnlyRefundable?: boolean;
  /**
   * Elements not invoiced a refund may give back (design 2026-12-17: units no invoice holds,
   * shipping not invoiced without billing), with money held.
   */
  elementsRefundable?: boolean;
};

/** Returns actions in a stable order: SHIP, CANCEL, REFUND, ADD_PAYMENT,
 * SEND_PAYMENT_INSTRUCTIONS, ARCHIVE, REGISTER_RETURN, ISSUE_INVOICE. */
export const availableActions = (input: AvailableActionsInput): OrderActionKey[] => {
  const open = input.orderStatus === 'OPEN';
  const { due, excess } = input.summary;
  const actions: OrderActionKey[] = [];
  // Shipping is gated on the settled balance, not on the PAID label (which a
  // partial refund or a zero-total order would never reach).
  const settled = due === 0 && (input.summary.paid > 0 || input.summary.orderTotal === 0);
  if (open && (settled ? input.hasUnshippedQuantity : !!input.hasPaidUnshippedQuantity)) actions.push('SHIP');
  if (open) actions.push('CANCEL');
  if (
    excess > 0 ||
    (open && ((input.invoicedRefundable ?? 0) > 0 || !!input.unitsOnlyRefundable || !!input.elementsRefundable))
  ) {
    actions.push('REFUND');
  }
  if (open && due > 0) actions.push('ADD_PAYMENT', 'SEND_PAYMENT_INSTRUCTIONS');
  if (
    open &&
    input.fulfillmentStatus === 'FULFILLED' &&
    input.allShipmentsDelivered &&
    due === 0 &&
    excess === 0 &&
    !input.hasPendingPayments &&
    !input.hasPendingRefunds
  ) {
    actions.push('ARCHIVE');
  }
  if (input.hasShippedUnreturned && input.orderStatus !== 'ARCHIVED')
    actions.push('REGISTER_RETURN');
  if (open && input.canIssueInvoice) actions.push('ISSUE_INVOICE');
  return actions;
};

// ---------------------------------------------------------------------------
// Payment coverage (design 4.4)
// ---------------------------------------------------------------------------

export type CoverageLine = {
  orderLineId: number;
  /** Cents of this line this payment covers. */
  value: number;
  unitPrice: number;
  unitDiscount: number;
  tax: number;
};

export type PaymentCoverage = {
  /** Lines with a non-zero covered value, in line order. */
  lines: CoverageLine[];
  /** Always present; `value` is 0 when the payment covers no shipping. */
  shipping: { value: number; tax: number };
  /** The amount the payment actually paid. */
  amount: number;
  /** min(amount, outstanding value): the uncovered excess stays uncovered. */
  coveredValue: number;
};

export type CoverageOrderState = {
  /** In display (position) order; the order breaks allocation ties. */
  lines: (LineAmounts & { id: number; tax: number })[];
  orderDiscount: number;
  shippingTotal: number;
  shippingTax: number;
};

const finiteOr0 = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

/**
 * Splits the integer `total` across non-negative integer `weights` proportionally, with the
 * largest-remainder method; ties go to the lower index. Σ result === total when Σ weights > 0.
 * The products `total × weight` can pass 2^53 near MAX_MONEY_CENTS, so they are computed in BigInt.
 * Any input that is not a non-negative safe integer yields all zeros (corrupt data never throws).
 */
export const allocateProportionally = (total: number, weights: number[]): number[] => {
  const valid = (n: number) => Number.isSafeInteger(n) && n >= 0;
  const sum = weights.reduce((s, w) => s + w, 0);
  if (!valid(total) || !weights.every(valid) || !valid(sum)) return weights.map(() => 0);
  if (sum <= 0 || total <= 0) return weights.map(() => 0);
  const bigSum = BigInt(sum);
  const bigTotal = BigInt(total);
  const parts = weights.map((w, index) => {
    const product = bigTotal * BigInt(w);
    return { index, base: Number(product / bigSum), rest: product % bigSum };
  });
  let left = total - parts.reduce((s, p) => s + p.base, 0);
  const byRest = [...parts].sort((a, b) =>
    a.rest === b.rest ? a.index - b.index : a.rest < b.rest ? 1 : -1
  );
  for (const p of byRest) {
    if (left <= 0) break;
    p.base += 1;
    left -= 1;
  }
  return parts.map((p) => p.base);
};

/**
 * What each line is worth for coverage: its net amount minus its share of the (clamped) order
 * discount, in line order; and the shipping due. Σ lineDue + shippingDue === order total.
 */
export const coverageDues = (
  order: CoverageOrderState
): { lineDue: number[]; shippingDue: number } => {
  const nets = order.lines.map((l) =>
    Math.max(0, (l.quantity - l.returnedQuantity) * (l.unitPrice - l.unitDiscount))
  );
  const subtotal = nets.reduce((s, n) => s + n, 0);
  const discount = Math.max(0, Math.min(finiteOr0(order.orderDiscount), subtotal));
  const shares = allocateProportionally(discount, nets);
  return {
    lineDue: nets.map((n, i) => n - shares[i]),
    shippingDue: Math.max(0, finiteOr0(order.shippingTotal)),
  };
};

/**
 * The units of each line its payments cover (by value, design 4.4): the line's covered value over
 * what each of its units is worth, whole units only. A line worth nothing counts as paid.
 * `payments`: the COMPLETED ones; malformed coverages count as nothing.
 */
export const paidUnitsByLine = (
  order: CoverageOrderState,
  payments: { coverage?: unknown }[]
): Map<number, number> => {
  const { lineDue } = coverageDues(order);
  const covered = new Map<number, number>();
  for (const p of payments) {
    const c = p?.coverage as Partial<PaymentCoverage> | null | undefined;
    if (!c || typeof c !== 'object' || !Array.isArray(c.lines)) continue;
    for (const l of c.lines) {
      const id = Number(l?.orderLineId);
      if (Number.isFinite(id)) covered.set(id, (covered.get(id) ?? 0) + finiteOr0(l?.value));
    }
  }
  const out = new Map<number, number>();
  order.lines.forEach((l, i) => {
    const units = Math.max(0, l.quantity - l.returnedQuantity);
    const due = lineDue[i];
    const value = covered.get(l.id) ?? 0;
    out.set(l.id, due <= 0 || value >= due ? units : Math.floor((value * units) / due));
  });
  return out;
};

/**
 * What a new payment covers, by value (design 4.4). Each line is worth its net amount minus
 * its share of the (clamped) order discount, so Σ lines + shipping === order total. The payment
 * covers min(amount, outstanding) spread over the outstanding items in proportion; shipping is
 * one item, last in the tie-break. Malformed previous coverages are ignored.
 */
export const computeCoverage = (
  order: CoverageOrderState,
  previousPayments: { coverage?: unknown }[],
  amount: number
): PaymentCoverage => {
  const { lineDue, shippingDue } = coverageDues(order);

  const coveredLine = new Map<number, number>();
  let coveredShipping = 0;
  for (const p of previousPayments) {
    const c = p?.coverage as Partial<PaymentCoverage> | null | undefined;
    if (!c || typeof c !== 'object') continue;
    if (Array.isArray(c.lines)) {
      for (const l of c.lines) {
        const id = Number(l?.orderLineId);
        if (!Number.isFinite(id)) continue;
        coveredLine.set(id, (coveredLine.get(id) ?? 0) + finiteOr0(l?.value));
      }
    }
    if (c.shipping && typeof c.shipping === 'object')
      coveredShipping += finiteOr0(c.shipping.value);
  }

  const outstanding = [
    ...order.lines.map((l, i) => Math.max(0, lineDue[i] - (coveredLine.get(l.id) ?? 0))),
    Math.max(0, shippingDue - coveredShipping),
  ];
  const totalOutstanding = outstanding.reduce((s, o) => s + o, 0);
  const coveredValue = Math.max(0, Math.min(Math.floor(finiteOr0(amount)), totalOutstanding));
  const alloc = allocateProportionally(coveredValue, outstanding);

  const lines: CoverageLine[] = [];
  order.lines.forEach((l, i) => {
    if (alloc[i] > 0) {
      lines.push({
        orderLineId: l.id,
        value: alloc[i],
        unitPrice: l.unitPrice,
        unitDiscount: l.unitDiscount,
        tax: l.tax,
      });
    }
  });
  return {
    lines,
    shipping: { value: alloc[order.lines.length], tax: order.shippingTax },
    amount,
    coveredValue,
  };
};
