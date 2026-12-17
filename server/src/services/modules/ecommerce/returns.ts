import type { Core } from '@strapi/strapi';
import { PLUGIN_ID, LtbConfigs } from '../../../config';
import { EcommerceValidationError, type ValidationIssue } from './errors';
import { isUniqueViolation } from './dbErrors';
import { computeTotals, type OrderActionKey } from './domain/orders';
import { returnableQuantities, validateReturnRequest } from './domain/fulfillment';
import { computeReturnShares } from './domain/returnShares';
import {
  invoicedRefundAdjustment,
  refundLinesOf,
  refundableAmount,
  refundReservationDocs,
  type RefundLine,
} from './domain/refunds';
import type { OrderState } from './orders';
import type { OrderHistoryEntry } from './orderHistory';
import type { StockMoveInput } from './stock';

const MAX_REASON = 200;
const MAX_NOTES = 500;
const MAX_KEY = 255;

export type ReturnInput = {
  lines: { orderLineId: number; quantity: number; restock: boolean }[];
  /** 1–200 characters. */
  reason: string;
  notes?: string;
  idempotencyKey: string;
};

export type ReturnItemView = {
  orderLineId: number;
  sku: string;
  name: string;
  option: string | null;
  quantity: number;
  restock: boolean;
  value: number;
};

export type ReturnView = {
  id: number;
  /** PHYSICAL (goods only, 2026-12-17) or null for a return registered before (it lowered the total). */
  kind: 'PHYSICAL' | null;
  items: ReturnItemView[];
  grossValue: number;
  discountShare: number;
  refundableValue: number;
  reason: string | null;
  notes: string | null;
  actor: string | null;
  createdAt: string | null;
};

type Collector = { emit(e: any): void; flush(): Promise<void> };

const clean = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const idOf = (v: any): number | null => (v && typeof v === 'object' ? (v.id ?? null) : (v ?? null));

const invalid = (path: string, code: string) =>
  new EcommerceValidationError('Invalid return', [{ path, code }]);

/** The stored `items` JSON (`{ lines: [...] }`), malformed entries dropped. */
const returnItemsOf = (row: any): ReturnItemView[] => {
  const lines = row?.items?.lines;
  if (!Array.isArray(lines)) return [];
  return lines
    .filter((i: any) => i && typeof i === 'object' && Number.isInteger(Number(i.orderLineId)))
    .map((i: any) => ({
      orderLineId: Number(i.orderLineId),
      sku: typeof i.sku === 'string' ? i.sku : '',
      name: typeof i.name === 'string' ? i.name : '',
      option: typeof i.option === 'string' ? i.option : null,
      quantity: num(i.quantity),
      restock: i.restock === true,
      value: num(i.value),
    }));
};

const toView = (row: any): ReturnView => ({
  id: row.id,
  kind: row.kind === 'PHYSICAL' ? 'PHYSICAL' : null,
  items: returnItemsOf(row),
  grossValue: num(row.grossValue),
  discountShare: num(row.discountShare),
  refundableValue: num(row.refundableValue),
  reason: row.reason ?? null,
  notes: row.notes ?? null,
  actor: row.actor ?? null,
  createdAt: row.createdAt ?? null,
});

const normalizeInput = (input: ReturnInput) => {
  const raw = (input && typeof input === 'object' ? input : {}) as Partial<ReturnInput>;
  const errors: ValidationIssue[] = [];
  const idempotencyKey = clean(raw.idempotencyKey);
  if (!idempotencyKey) errors.push({ path: 'idempotencyKey', code: 'required' });
  else if (idempotencyKey.length > MAX_KEY)
    errors.push({ path: 'idempotencyKey', code: 'too_long' });
  const reason = clean(raw.reason);
  if (!reason) errors.push({ path: 'reason', code: 'required' });
  else if (reason.length > MAX_REASON) errors.push({ path: 'reason', code: 'too_long' });
  if (raw.notes !== undefined && raw.notes !== null && typeof raw.notes !== 'string')
    errors.push({ path: 'notes', code: 'invalid' });
  const notes = clean(raw.notes) || null;
  if (notes && notes.length > MAX_NOTES) errors.push({ path: 'notes', code: 'too_long' });
  if (errors.length) throw new EcommerceValidationError('Invalid return', errors);
  return {
    lines: (Array.isArray(raw.lines) ? raw.lines : []) as ReturnInput['lines'],
    reason,
    notes,
    idempotencyKey,
  };
};

/** A unit not invoiced a refund may take out of the order (refunds design 2026-12-17). */
export type RemovableLine = {
  orderLineId: number;
  sku: string;
  name: string;
  option: string | null;
  /** Units the order still keeps that no invoice holds. */
  available: number;
};

export type RemovalQuote = {
  /** The value of the units, as a return of them was valued (`computeReturnShares`). */
  value: number;
  lines: RefundLine[];
};

const ADJUSTING = ['PENDING', 'PROCESSING', 'COMPLETED'];

/**
 * Returns (refunds design 2026-12-17): a return is the goods coming back (PHYSICAL row): units,
 * restock and reason. It changes neither the total, the discount nor the payment status; the admin
 * refunds through `EcommerceRefundService`, choosing the elements.
 *
 * The financial removal a return used to do (units out of the order, their share of the order
 * discount back) is now done for a refund of units not invoiced: a REMOVAL row linked to the
 * refund (`applyRemoval`), undone when that refund stops holding (`syncRemoval`). The discount share
 * (C1, `computeReturnShares`) is unchanged.
 */
const EcommerceReturnService = ({ strapi }: { strapi: Core.Strapi }) => {
  const uids = () => {
    const config: LtbConfigs = strapi.config.get(`plugin::${PLUGIN_ID}`);
    return config.uuid.modules.ecommerce;
  };
  const service = (name: string): any => strapi.plugin(PLUGIN_ID).service(name);
  const orders = (): {
    lockOrder(orderId: number): Promise<void>;
    computeOrderState(orderId: number): Promise<OrderState>;
    assertAction(state: OrderState, action: OrderActionKey, allowed?: boolean): void;
    recalculate(orderId: number, opts?: { actor?: string; operationId?: string }): Promise<unknown>;
  } => service('EcommerceOrderService');
  const stock = (): { move(input: StockMoveInput): Promise<{ applied: boolean }> } =>
    service('EcommerceStockService');
  const history = (): { record(entry: OrderHistoryEntry): Promise<void> } =>
    service('EcommerceOrderHistoryService');
  const events = (): { collector(): Collector } => service('EcommerceEventBus');

  /** The return registered with `key`, refusing a key already used on another order. */
  const findByKey = async (orderId: number, key: string) => {
    const row = await strapi.db.query(uids().orderReturn).findOne({
      where: { idempotencyKey: key },
      populate: { order: { select: ['id'] } },
    });
    if (row && idOf(row.order) !== orderId)
      throw invalid('idempotencyKey', 'IDEMPOTENCY_KEY_CONFLICT');
    return row;
  };

  /** The order's returns as the admin lists them: goods only (REMOVAL rows belong to refunds). */
  const listForOrder = async (orderId: number): Promise<ReturnView[]> => {
    const rows: any[] = await strapi.db.query(uids().orderReturn).findMany({
      where: { order: { id: Number(orderId) } },
      orderBy: { id: 'asc' },
    });
    return rows.filter((r) => r.kind !== 'REMOVAL').map(toView);
  };

  /** What is left to refund once in-flight refunds are counted, for the UI to offer. */
  const refundableNow = async (orderId: number): Promise<number> => {
    const state = await orders().computeOrderState(orderId);
    return refundableAmount(state.summary, state.inFlightRefunds);
  };

  /** The shares of taking `lines` out of the order as it is now (`computeReturnShares`). */
  const sharesFor = (state: any, lines: { orderLineId: number; quantity: number }[]) =>
    computeReturnShares({
      lines: state.lines.map((l: any) => ({
        id: l.id,
        unitPrice: l.unitPrice,
        unitDiscount: l.unitDiscount,
        quantity: l.quantity,
        returnedQuantity: l.returnedQuantity,
      })),
      request: lines,
      // The elements of INVOICED refunds without a credit note are taken too (plan 15).
      docs: [...state.invoicing.docs, ...refundReservationDocs(state.refunds, state.invoicing.docs)],
      annulledInvoiceIds: state.invoicing.position.annulledInvoiceIds,
      orderDiscount: num(state.order.orderDiscount),
      discounts: state.invoicing.items.discounts,
      previous: state.invoicing.returnShares,
    });

  /** Physical units of `lines` that may come back: shipped and not returned yet. */
  const validateLines = (state: OrderState, lines: ReturnInput['lines']) => {
    const issues = validateReturnRequest(
      returnableQuantities(
        state.lines.map((l: any) => ({ id: l.id, physicallyReturned: l.physicallyReturned ?? 0 })),
        new Map(state.lines.map((l: any) => [l.id, l.shipped]))
      ),
      lines
    );
    if (issues.length) throw new EcommerceValidationError('Invalid return', issues);
  };

  /** A line's units valued at their price (information only: a return moves no money). */
  const lineValue = (l: any, quantity: number) => Math.max(0, num(l.unitPrice) - num(l.unitDiscount)) * quantity;

  /** What registering a return of `lines` would record, without writing anything. */
  const preview = async (
    rawOrderId: number | string,
    lines: ReturnInput['lines']
  ): Promise<{ refundableValue: number; discountShare: number; items: { orderLineId: number; quantity: number; value: number }[] }> => {
    const state = await orders().computeOrderState(Number(rawOrderId));
    orders().assertAction(state, 'REGISTER_RETURN');
    validateLines(state, lines);
    const byId = new Map(state.lines.map((l: any) => [l.id, l]));
    return {
      refundableValue: 0,
      discountShare: 0,
      items: lines.map((r) => ({
        orderLineId: r.orderLineId,
        quantity: r.quantity,
        value: lineValue(byId.get(r.orderLineId), r.quantity),
      })),
    };
  };

  const register = async (
    rawOrderId: number | string,
    input: ReturnInput,
    actor: string
  ): Promise<{ return: ReturnView; refundable: number }> => {
    const orderId = Number(rawOrderId);
    const n = normalizeInput(input);
    const u = uids();

    const answer = async (row: any) => ({
      return: toView(row),
      refundable: await refundableNow(orderId),
    });

    const existing = await findByKey(orderId, n.idempotencyKey);
    if (existing) return answer(existing);

    const collector = events().collector();
    let row: any;
    try {
      row = await strapi.db.transaction(async () => {
        await orders().lockOrder(orderId);
        // A request with the same key that held the lock first already answered.
        const winner = await findByKey(orderId, n.idempotencyKey);
        if (winner) return { ...winner, replay: true };

        const state = await orders().computeOrderState(orderId);
        orders().assertAction(state, 'REGISTER_RETURN');
        validateLines(state, n.lines);

        const order = state.order;
        // A cancelled order already put every held unit back: restocking again would count
        // the unit twice.
        const cancelled = order.orderStatus === 'CANCELLED';
        const lineById = new Map(state.lines.map((l) => [l.id, l]));
        const merged = new Map<number, { quantity: number; restock: boolean }>();
        for (const r of n.lines) {
          const prev = merged.get(r.orderLineId);
          merged.set(r.orderLineId, {
            quantity: (prev?.quantity ?? 0) + r.quantity,
            restock: (prev?.restock ?? false) || r.restock === true,
          });
        }
        const items: ReturnItemView[] = [...merged].map(([orderLineId, r]) => {
          const l = lineById.get(orderLineId)!;
          return {
            orderLineId: l.id,
            sku: l.sku,
            name: l.name,
            option: l.option ?? null,
            quantity: r.quantity,
            restock: !cancelled && r.restock,
            value: lineValue(l, r.quantity),
          };
        });
        const grossValue = items.reduce((sum, i) => sum + i.value, 0);

        const created = await strapi.db.query(u.orderReturn).create({
          data: {
            order: orderId,
            kind: 'PHYSICAL',
            items: { lines: items },
            grossValue,
            discountShare: 0,
            refundableValue: 0,
            reason: n.reason,
            notes: n.notes,
            idempotencyKey: n.idempotencyKey,
            actor,
          },
        });

        for (const item of items) {
          const l = lineById.get(item.orderLineId)!;
          await stock().move({
            variantId: l.variantId,
            quantity: item.quantity,
            type: item.restock ? 'RETURN_RESTOCK' : 'RETURN_NO_RESTOCK',
            operationKey: `return:${created.id}:${l.id}`,
            orderId,
            reason: `Return #${created.id} of order #${order.reference}`,
            actor,
          });
        }

        await history().record({
          orderId,
          type: 'RETURN_REGISTERED',
          description: `Return #${created.id} registered: ${items.reduce((sum, i) => sum + i.quantity, 0)} unit(s)`,
          previousValue: null,
          newValue: {
            returnId: created.id,
            lines: items.map((i) => ({ orderLineId: i.orderLineId, quantity: i.quantity, restock: i.restock })),
          },
          actor,
        });

        collector.emit({
          type: 'RETURN_REGISTERED',
          orderId,
          payload: { returnId: created.id, refundableValue: 0 },
        });
        return created;
      });
    } catch (err) {
      // A concurrent request with the same key committed first: its return is the answer.
      if (isUniqueViolation(err)) {
        const winner = await findByKey(orderId, n.idempotencyKey);
        if (winner) return answer(winner);
      }
      throw err;
    }
    if (!row.replay) await collector.flush();
    return answer(row);
  };

  // -------------------------------------------------------------------------
  // Units a refund takes out of the order (REMOVAL)
  // -------------------------------------------------------------------------

  /**
   * The order lines a refund may take units of without an invoice: no invoice holds any of the
   * line's units (a partly invoiced line is invoiced first), the line has a value (gifts are given
   * back with their invoice) and it keeps units. Units of an OPEN order only.
   */
  const removableLines = (state: OrderState): RemovableLine[] =>
    state.order.orderStatus !== 'OPEN'
      ? []
      : state.lines
          .filter((l) => l.invoiced === 0 && l.unitPrice - l.unitDiscount > 0)
          .map((l) => ({
            orderLineId: l.id,
            sku: l.sku,
            name: l.name,
            option: l.option ?? null,
            available: Math.max(0, l.quantity - l.returnedQuantity),
          }))
          .filter((l) => l.available > 0);

  const linesInvalid = (path: string) =>
    new EcommerceValidationError('Invalid refund', [{ path, code: 'REFUND_LINES_INVALID' }]);

  /** The requested lines, merged and checked against `removableLines`. */
  const normalizeRemoval = (state: OrderState, raw: unknown): { orderLineId: number; quantity: number }[] => {
    if (!Array.isArray(raw)) throw linesInvalid('lines');
    const offered = new Map(removableLines(state).map((l) => [l.orderLineId, l.available]));
    const merged = new Map<number, number>();
    raw.forEach((entry, i) => {
      const e: Record<string, unknown> = entry && typeof entry === 'object' ? (entry as any) : {};
      const id = Number(e.orderLineId);
      const quantity = Number(e.quantity);
      if (!offered.has(id) || !Number.isInteger(quantity) || quantity < 1) throw linesInvalid(`lines.${i}`);
      merged.set(id, (merged.get(id) ?? 0) + quantity);
    });
    for (const [id, quantity] of merged) if (quantity > offered.get(id)!) throw linesInvalid('lines');
    return [...merged].map(([orderLineId, quantity]) => ({ orderLineId, quantity }));
  };

  /** The value of taking `raw` lines out of the order now, for the refund modal and the refund. */
  const quoteRemoval = (state: OrderState, raw: unknown): RemovalQuote => {
    const lines = normalizeRemoval(state, raw);
    if (!lines.length) return { value: 0, lines: [] };
    const computed = sharesFor(state, lines);
    const out = computed.items.map((i) => ({
      orderLineId: i.orderLineId,
      quantity: i.quantity,
      value: i.value - i.share,
    }));
    return { value: out.reduce((s, l) => s + l.value, 0), lines: out };
  };

  /** Stored totals of the order as its lines and discount are now (after a REMOVAL change). */
  const storeTotals = async (orderId: number, order: any, orderDiscount: number) => {
    const u = uids();
    const storedLines: any[] = await strapi.db.query(u.orderLine).findMany({ where: { order: orderId } });
    const refunds: any[] = await strapi.db.query(u.refund).findMany({ where: { order: { id: orderId } } });
    const totals = computeTotals(
      storedLines.map((l) => ({
        unitPrice: num(l.unitPrice),
        unitDiscount: num(l.unitDiscount),
        quantity: num(l.quantity),
        returnedQuantity: num(l.returnedQuantity),
      })),
      {
        orderDiscount,
        shippingOriginal: num(order.shippingOriginal),
        shippingDiscount: num(order.shippingDiscount),
        creditAdjustment: invoicedRefundAdjustment(refunds),
      }
    );
    await strapi.db.query(u.order).updateMany({
      where: { id: orderId, orderStatus: { $ne: 'ARCHIVED' } },
      data: {
        itemsOriginal: totals.itemsOriginal,
        productDiscount: totals.productDiscount,
        subtotal: totals.subtotal,
        orderDiscount: totals.orderDiscount,
        shippingTotal: totals.shippingTotal,
        total: totals.total,
      },
    });
  };

  /** The live REMOVAL row of a refund, if any. */
  const liveRemoval = async (refundId: number) =>
    strapi.db.query(uids().orderReturn).findOne({
      where: { kind: 'REMOVAL', refundId, cancelledAt: { $null: true } },
    });

  /**
   * Takes `lines` (already quoted) out of the order for refund `refundId`, under the caller's
   * transaction and order lock: a REMOVAL row with the discount shares, `returnedQuantity` up and
   * the stored totals. Throws `REFUND_LINES_INVALID` when the units are no longer available.
   */
  const applyRemoval = async (
    orderId: number,
    refundId: number,
    lines: { orderLineId: number; quantity: number }[],
    actor: string
  ): Promise<void> => {
    if (!lines.length || (await liveRemoval(refundId))) return;
    const u = uids();
    const state = await orders().computeOrderState(orderId);
    const request = normalizeRemoval(state, lines);
    const computed = sharesFor(state, request);
    const lineById = new Map(state.lines.map((l) => [l.id, l]));
    const items = computed.items.map((i) => {
      const l = lineById.get(i.orderLineId)!;
      return {
        orderLineId: l.id,
        sku: l.sku,
        name: l.name,
        option: l.option ?? null,
        quantity: i.quantity,
        restock: false,
        value: i.value - i.share,
      };
    });
    const previousRows: any[] = await strapi.db.query(u.orderReturn).findMany({
      where: { kind: 'REMOVAL', refundId },
    });
    await strapi.db.query(u.orderReturn).create({
      data: {
        order: orderId,
        kind: 'REMOVAL',
        refundId,
        items: { lines: items, ...computed.record },
        grossValue: computed.grossValue,
        discountShare: computed.discountShare,
        refundableValue: computed.refundableValue,
        reason: 'REFUND',
        notes: null,
        // A refund removes again after it was undone (Stripe completed it late): a new key.
        idempotencyKey: `refund-removal:${refundId}:${previousRows.length + 1}`,
        actor,
      },
    });
    for (const item of items) {
      const l = lineById.get(item.orderLineId)!;
      await strapi.db.query(u.orderLine).update({
        where: { id: l.id },
        data: { returnedQuantity: l.returnedQuantity + item.quantity },
      });
    }
    await storeTotals(orderId, state.order, num(state.order.orderDiscount) - computed.discountShare);
  };

  /** Gives the units of a refund's live REMOVAL back to the order (its refund stopped holding). */
  const revertRemoval = async (orderId: number, refundId: number): Promise<boolean> => {
    const row = await liveRemoval(refundId);
    if (!row) return false;
    const u = uids();
    await strapi.db.query(u.orderReturn).update({
      where: { id: row.id },
      data: { cancelledAt: new Date().toISOString() },
    });
    const order = await strapi.db.query(u.order).findOne({ where: { id: orderId } });
    for (const item of returnItemsOf(row)) {
      const line = await strapi.db.query(u.orderLine).findOne({ where: { id: item.orderLineId } });
      if (!line) continue;
      await strapi.db.query(u.orderLine).update({
        where: { id: line.id },
        data: { returnedQuantity: Math.max(0, num(line.returnedQuantity) - item.quantity) },
      });
    }
    await storeTotals(orderId, order, num(order?.orderDiscount) + num(row.discountShare));
    return true;
  };

  /**
   * Keeps a refund's units in step with its status, under the caller's transaction and order lock:
   * a holding refund (PENDING, PROCESSING, COMPLETED, not removed) with `metadata.lines` has them
   * out of the order; any other has them back. Returns `conflict` when a holding refund's units are
   * no longer available (e.g. Stripe completed it late and they were refunded again meanwhile).
   */
  const syncRemoval = async (
    orderId: number,
    refund: any,
    actor: string
  ): Promise<'applied' | 'reverted' | 'unchanged' | 'conflict'> => {
    const lines = refundLinesOf(refund);
    if (!lines.length) return 'unchanged';
    const holds = refund.scope === 'INVOICED' && ADJUSTING.includes(refund.status) && refund.metadata?.removed !== true;
    if (!holds) return (await revertRemoval(orderId, refund.id)) ? 'reverted' : 'unchanged';
    if (await liveRemoval(refund.id)) return 'unchanged';
    try {
      await applyRemoval(orderId, refund.id, lines, actor);
      return 'applied';
    } catch (err) {
      if (err instanceof EcommerceValidationError) return 'conflict';
      throw err;
    }
  };

  return {
    register,
    preview,
    listForOrder,
    removableLines,
    quoteRemoval,
    applyRemoval,
    revertRemoval,
    syncRemoval,
  };
};

export default EcommerceReturnService;
