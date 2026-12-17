/**
 * Pure shipment, delivery and return domain rules (no Strapi imports). Money is integer cents.
 */
import type { FulfillmentStatus, ShipmentLike, ShipmentStatus } from './orders';

export type { ShipmentStatus };

export const DELIVERY_STATUSES = ['IN_TRANSIT', 'DELIVERED', 'EXCEPTION'] as const;
export type DeliveryStatus = (typeof DELIVERY_STATUSES)[number];

export type OrderDeliveryStatus = 'NONE' | 'IN_TRANSIT' | 'PARTIALLY_DELIVERED' | 'DELIVERED';

export type ValidationIssue = { path: string; code: string };

/** Delivery date tolerance against clock skew. */
const FUTURE_TOLERANCE_MS = 5 * 60 * 1000;

// ---------------------------------------------------------------------------
// Shipments
// ---------------------------------------------------------------------------

/** Units already shipped (ACTIVE) or being shipped (PENDING) per order line. */
export const reservedQuantities = (shipments: ShipmentLike[]): Map<number, number> => {
  const reserved = new Map<number, number>();
  for (const s of shipments) {
    if (s.status !== 'ACTIVE' && s.status !== 'PENDING') continue;
    for (const item of s.items) {
      reserved.set(item.orderLineId, (reserved.get(item.orderLineId) ?? 0) + item.quantity);
    }
  }
  return reserved;
};

const validateLineRequest = (
  request: { orderLineId: number; quantity: number }[],
  limitOf: (orderLineId: number) => number | undefined,
  exceededCode: string,
): ValidationIssue[] => {
  if (!Array.isArray(request) || request.length === 0) return [{ path: 'lines', code: 'required' }];
  const issues: ValidationIssue[] = [];
  const seen = new Set<number>();
  request.forEach((r, i) => {
    if (r === null || typeof r !== 'object') {
      issues.push({ path: `lines.${i}`, code: 'invalid_line' });
      return;
    }
    if (seen.has(r.orderLineId)) {
      issues.push({ path: `lines.${i}.orderLineId`, code: 'duplicate_line' });
      return;
    }
    seen.add(r.orderLineId);
    const limit = Number.isInteger(r.orderLineId) ? limitOf(r.orderLineId) : undefined;
    if (limit === undefined) {
      issues.push({ path: `lines.${i}.orderLineId`, code: 'unknown_line' });
      return;
    }
    if (!Number.isInteger(r.quantity) || r.quantity < 1) {
      issues.push({ path: `lines.${i}.quantity`, code: 'invalid_quantity' });
      return;
    }
    if (r.quantity > limit) issues.push({ path: `lines.${i}.quantity`, code: exceededCode });
  });
  return issues;
};

export const validateShipmentRequest = (
  lines: { id: number; quantity: number }[],
  reserved: Map<number, number>,
  request: { orderLineId: number; quantity: number }[],
): ValidationIssue[] => {
  const byId = new Map(lines.map((l) => [l.id, l.quantity]));
  return validateLineRequest(
    request,
    (id) => {
      const q = byId.get(id);
      return q === undefined ? undefined : Math.max(0, q - (reserved.get(id) ?? 0));
    },
    'QUANTITY_EXCEEDS_PENDING',
  );
};

// ---------------------------------------------------------------------------
// Deliveries
// ---------------------------------------------------------------------------

export const orderDeliveryStatus = (
  fulfillment: FulfillmentStatus,
  shipments: { status: ShipmentStatus; deliveryStatus?: DeliveryStatus | null }[],
): OrderDeliveryStatus => {
  const active = shipments.filter((s) => s.status === 'ACTIVE');
  if (active.length === 0) return 'NONE';
  const delivered = active.filter((s) => s.deliveryStatus === 'DELIVERED').length;
  if (delivered === 0) return 'IN_TRANSIT';
  if (delivered === active.length && fulfillment === 'FULFILLED') return 'DELIVERED';
  return 'PARTIALLY_DELIVERED';
};

export const validateDeliveryDate = (deliveredAt: unknown, shippedAt: string, now: Date): ValidationIssue[] => {
  const path = 'deliveredAt';
  if (typeof deliveredAt !== 'string' && !(deliveredAt instanceof Date)) return [{ path, code: 'invalid_date' }];
  const at = new Date(deliveredAt).getTime();
  if (Number.isNaN(at)) return [{ path, code: 'invalid_date' }];
  const shipped = new Date(shippedAt).getTime();
  if (Number.isNaN(shipped)) return [{ path: 'shippedAt', code: 'invalid_shipped_at' }];
  // Up to FUTURE_TOLERANCE_MS before the shipment is clock skew (`normalizeDeliveryDate` clamps it).
  if (at < shipped - FUTURE_TOLERANCE_MS) return [{ path, code: 'before_shipment' }];
  if (at > now.getTime() + FUTURE_TOLERANCE_MS) return [{ path, code: 'in_future' }];
  return [];
};

/** A delivery date that passed `validateDeliveryDate`, as stored: never before the shipment. */
export const normalizeDeliveryDate = (deliveredAt: string | Date, shippedAt: string): string => {
  const at = new Date(deliveredAt).getTime();
  const shipped = new Date(shippedAt).getTime();
  return new Date(Number.isNaN(shipped) ? at : Math.max(at, shipped)).toISOString();
};

// ---------------------------------------------------------------------------
// Returns
// ---------------------------------------------------------------------------

/**
 * Returnable per line = shipped (ACTIVE) minus the units already physically returned, floored at 0
 * (refunds design 2026-12-17: a refund never limits a return).
 */
export const returnableQuantities = (
  lines: { id: number; physicallyReturned: number }[],
  shipped: Map<number, number>,
): Map<number, number> => {
  const out = new Map<number, number>();
  for (const l of lines) out.set(l.id, Math.max(0, (shipped.get(l.id) ?? 0) - l.physicallyReturned));
  return out;
};

/**
 * The kinds of `order_return` rows (refunds design 2026-12-17):
 * - `PHYSICAL`: goods that came back; no effect on money or totals.
 * - `REMOVAL`: units not invoiced that a refund took out of the order (`returnedQuantity` and the
 *   discount share, as returns did before); `refundId` names the refund, `cancelledAt` is set when
 *   that refund failed or was removed and the units came back.
 * - none (legacy, before 2026-12-17): both at once.
 */
export type ReturnRowLike = { kind?: string | null; cancelledAt?: unknown; items?: unknown };

const rowLines = (row: ReturnRowLike): { orderLineId: number; quantity: number }[] => {
  const lines = (row?.items as any)?.lines;
  if (!Array.isArray(lines)) return [];
  return lines
    .filter((i: any) => i && Number.isInteger(Number(i.orderLineId)) && Number(i.quantity) > 0)
    .map((i: any) => ({ orderLineId: Number(i.orderLineId), quantity: Number(i.quantity) }));
};

/** Rows whose units came back physically: PHYSICAL and legacy ones. */
export const isPhysicalReturn = (row: ReturnRowLike): boolean => row?.kind !== 'REMOVAL';

/** Rows that carry a financial effect (discount shares, units out of the order): live REMOVAL and legacy. */
export const isFinancialReturn = (row: ReturnRowLike): boolean =>
  row?.kind !== 'PHYSICAL' && !(row?.kind === 'REMOVAL' && row?.cancelledAt);

/** Units of each order line physically returned. */
export const physicallyReturnedUnits = (rows: ReturnRowLike[]): Map<number, number> => {
  const out = new Map<number, number>();
  for (const row of rows) {
    if (!isPhysicalReturn(row)) continue;
    for (const l of rowLines(row)) out.set(l.orderLineId, (out.get(l.orderLineId) ?? 0) + l.quantity);
  }
  return out;
};

/**
 * Units of each order line returned by PHYSICAL returns (legacy ones were already taken out of the
 * order) that no refund covers yet: what the "return to refund" notice counts. `refunded` are the
 * units refunds hold per line (invoiced elements and REMOVAL units).
 */
export const unrefundedReturnedUnits = (
  rows: ReturnRowLike[],
  refunded: Map<number, number>,
): Map<number, number> => {
  const physical = new Map<number, number>();
  for (const row of rows) {
    if (row?.kind !== 'PHYSICAL') continue;
    for (const l of rowLines(row)) physical.set(l.orderLineId, (physical.get(l.orderLineId) ?? 0) + l.quantity);
  }
  const out = new Map<number, number>();
  for (const [lineId, units] of physical) {
    const left = units - (refunded.get(lineId) ?? 0);
    if (left > 0) out.set(lineId, left);
  }
  return out;
};

export const validateReturnRequest = (
  returnable: Map<number, number>,
  request: { orderLineId: number; quantity: number; restock: boolean }[],
): ValidationIssue[] => {
  const issues = validateLineRequest(request, (id) => returnable.get(id), 'QUANTITY_EXCEEDS_RETURNABLE');
  if (Array.isArray(request)) {
    request.forEach((r, i) => {
      if (r !== null && typeof r === 'object' && typeof r.restock !== 'boolean') issues.push({ path: `lines.${i}.restock`, code: 'invalid_restock' });
    });
  }
  return issues;
};

/**
 * Units a REFUND credit note credited can never be returned (plan 15): per requested line, at most
 * quantity − returned − refund-credited units. Run after `validateReturnRequest` passed.
 */
export const validateRefundCreditedReturn = (
  lines: { id: number; quantity: number; returnedQuantity: number; refundCredited: number }[],
  request: { orderLineId: number; quantity: number }[],
): ValidationIssue[] => {
  const byId = new Map(lines.map((l) => [l.id, l]));
  const issues: ValidationIssue[] = [];
  request.forEach((r, i) => {
    const l = byId.get(r.orderLineId);
    if (!l || !(l.refundCredited > 0)) return;
    const left = Math.max(0, l.quantity - l.returnedQuantity - l.refundCredited);
    if (r.quantity > left) issues.push({ path: `lines.${i}.quantity`, code: 'UNITS_REFUND_CREDITED' });
  });
  return issues;
};

/**
 * Units of returns no refund covers yet, per order line (`unrefundedReturnedUnits`): refunds hold
 * a line's invoiced elements (`refundCredited`) and the units live REMOVAL rows took out.
 */
export const returnedToRefund = (
  rows: (ReturnRowLike & { kind?: string | null })[],
  lines: { id: number; refundCredited: number }[],
): Map<number, number> => {
  const refunded = new Map<number, number>(lines.map((l) => [l.id, l.refundCredited]));
  for (const row of rows) {
    if (row?.kind !== 'REMOVAL' || row?.cancelledAt) continue;
    for (const l of rowLines(row)) refunded.set(l.orderLineId, (refunded.get(l.orderLineId) ?? 0) + l.quantity);
  }
  return unrefundedReturnedUnits(rows, refunded);
};
