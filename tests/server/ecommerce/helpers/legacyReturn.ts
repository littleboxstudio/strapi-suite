import { computeTotals } from '../../../../server/src/services/modules/ecommerce/domain/orders';
import { invoicedRefundAdjustment, refundReservationDocs } from '../../../../server/src/services/modules/ecommerce/domain/refunds';
import { computeReturnShares } from '../../../../server/src/services/modules/ecommerce/domain/returnShares';
import { UIDS, type Commerce } from './commerceSetup';

/**
 * Writes a return as registered before the refunds design of 2026-12-17 (a row without `kind`):
 * the goods came back AND the units left the order (`returnedQuantity`, discount share, totals).
 * Such rows still exist in stores, and the RETURN credit note is built from them: this reproduces
 * them for the tests of that path, with the rule the old `register` used.
 */
export async function registerLegacyReturn(
  c: Commerce,
  orderId: number,
  lines: { orderLineId: number; quantity: number; restock?: boolean }[],
  key: string
): Promise<{ return: { id: number; grossValue: number; discountShare: number; refundableValue: number }; refundable: number }> {
  const orders = c.services.EcommerceOrderService;
  const state = await orders.computeOrderState(orderId);
  const computed = computeReturnShares({
    lines: state.lines.map((l: any) => ({
      id: l.id,
      unitPrice: l.unitPrice,
      unitDiscount: l.unitDiscount,
      quantity: l.quantity,
      returnedQuantity: l.returnedQuantity,
    })),
    request: lines,
    docs: [...state.invoicing.docs, ...refundReservationDocs(state.refunds, state.invoicing.docs)],
    annulledInvoiceIds: state.invoicing.position.annulledInvoiceIds,
    orderDiscount: Number(state.order.orderDiscount) || 0,
    discounts: state.invoicing.items.discounts,
    previous: state.invoicing.returnShares,
  });
  const byId = new Map(state.lines.map((l: any) => [l.id, l]));
  const items = computed.items.map((i) => {
    const l: any = byId.get(i.orderLineId);
    return { orderLineId: l.id, sku: l.sku, name: l.name, option: l.option ?? null, quantity: i.quantity, restock: false, value: i.value - i.share };
  });
  const created = await c.strapi.db.query(UIDS.orderReturn).create({
    data: {
      order: orderId,
      items: { lines: items, ...computed.record },
      grossValue: computed.grossValue,
      discountShare: computed.discountShare,
      refundableValue: computed.refundableValue,
      reason: 'Legacy',
      notes: null,
      idempotencyKey: key,
      actor: 'user:1',
    },
  });
  for (const item of items) {
    const l: any = byId.get(item.orderLineId);
    await c.strapi.db.query(UIDS.orderLine).update({
      where: { id: l.id },
      data: { returnedQuantity: l.returnedQuantity + item.quantity },
    });
  }
  const stored: any[] = await c.strapi.db.query(UIDS.orderLine).findMany({ where: { order: orderId } });
  const order = state.order;
  const totals = computeTotals(
    stored.map((l) => ({
      unitPrice: Number(l.unitPrice),
      unitDiscount: Number(l.unitDiscount),
      quantity: Number(l.quantity),
      returnedQuantity: Number(l.returnedQuantity),
    })),
    {
      orderDiscount: (Number(order.orderDiscount) || 0) - computed.discountShare,
      shippingOriginal: Number(order.shippingOriginal) || 0,
      shippingDiscount: Number(order.shippingDiscount) || 0,
      creditAdjustment: invoicedRefundAdjustment(state.refunds),
    }
  );
  await c.strapi.db.query(UIDS.order).update({
    where: { id: orderId },
    data: {
      itemsOriginal: totals.itemsOriginal,
      productDiscount: totals.productDiscount,
      subtotal: totals.subtotal,
      orderDiscount: totals.orderDiscount,
      shippingTotal: totals.shippingTotal,
      total: totals.total,
    },
  });
  await orders.recalculate(orderId, { actor: 'user:1' });
  const after = await orders.computeOrderState(orderId);
  return {
    return: {
      id: created.id,
      grossValue: computed.grossValue,
      discountShare: computed.discountShare,
      refundableValue: computed.refundableValue,
    },
    refundable: Math.max(0, after.summary.excess - after.inFlightRefunds),
  };
}
