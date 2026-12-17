import { describe, it, expect, beforeEach } from 'vitest';
import { __resetEventHandlersForTests } from '../../../server/src/services/modules/ecommerce/events';
import { EcommerceValidationError } from '../../../server/src/services/modules/ecommerce/errors';
import { setupCommerce, UIDS, type Commerce } from './helpers/commerceSetup';

const address = {
  firstName: 'Ana',
  lastName: 'Silva',
  line1: 'Rua A 1',
  postalCode: '1000-001',
  city: 'Lisboa',
  country: 'PT',
};

function setup() {
  const c = setupCommerce();
  return {
    c,
    ships: c.services.EcommerceShipmentService,
    returns: c.services.EcommerceReturnService,
  };
}

const orderRow = (c: Commerce, id: number) => c.tables[UIDS.order].find((o) => o.id === id);
const stockOf = (c: Commerce) => c.tables[UIDS.variant].find((v) => v.id === 10).stock as number;
const movements = (c: Commerce, type?: string) =>
  c.tables[UIDS.stockMovement].filter((m) => !type || m.type === type);

/** 3 × 2000 + 500 shipping, optionally with an order discount, paid in full. Stock 50 → 47. */
const paidOrder = async (
  c: Commerce,
  opts: {
    quantity?: number;
    orderDiscount?: number;
    lines?: { variantId: number; quantity: number }[];
  } = {}
) => {
  const quantity = opts.quantity ?? 3;
  c.tables[UIDS.variant].find((v) => v.id === 10).stock = 50;
  const order = await c.orders.create(
    {
      customer: { firstName: 'Ana', lastName: 'Silva', email: 'ana@example.pt' },
      shippingAddress: address,
      billingAddress: address,
      locale: 'en',
      lines: opts.lines ?? [{ variantId: 10, quantity }],
      shipping: { providerId: 'manual', serviceId: 'express' },
    },
    { actor: 'user:1', source: 'admin' }
  );
  const row = orderRow(c, order.id);
  if (opts.orderDiscount) {
    row.orderDiscount = opts.orderDiscount;
    row.total -= opts.orderDiscount;
  }
  await c.payments.addManualPayment(
    order.id,
    { amount: row.total, idempotencyKey: `pay-${order.id}` },
    'user:1'
  );
  const lineId = c.tables[UIDS.orderLine].find((l) => l.order === order.id).id as number;
  return { id: order.id as number, lineId };
};

const ship = (c: Commerce, id: number, lineId: number, quantity: number, key = 's1') =>
  c.services.EcommerceShipmentService.create(
    id,
    {
      lines: [{ orderLineId: lineId, quantity }],
      method: { mode: 'MANUAL', carrierName: 'CTT' },
      notifyCustomer: false,
      idempotencyKey: key,
    },
    'user:1'
  );

const ret = (
  lineId: number,
  quantity: number,
  restock: boolean,
  extra: Record<string, unknown> = {}
) => ({
  lines: [{ orderLineId: lineId, quantity, restock }],
  reason: 'Damaged',
  idempotencyKey: 'r1',
  ...extra,
});

const codesOf = async (p: Promise<unknown>): Promise<string[]> => {
  const err: any = await p.then(
    () => {
      throw new Error('expected a rejection');
    },
    (e) => e
  );
  if (err instanceof EcommerceValidationError) return err.errors.map((e: any) => e.code);
  throw err;
};

beforeEach(() => __resetEventHandlersForTests());

describe('EcommerceReturnService.register', () => {
  it('Review Focus 2: a return without restock is not restocked by a later cancel', async () => {
    const { c, returns } = setup();
    const { id, lineId } = await paidOrder(c);
    await ship(c, id, lineId, 3);
    expect(stockOf(c)).toBe(47);

    await returns.register(id, ret(lineId, 1, false), 'user:1');
    expect(stockOf(c)).toBe(47);
    expect(movements(c, 'RETURN_NO_RESTOCK')).toEqual([
      expect.objectContaining({
        quantity: 1,
        operationKey: expect.stringMatching(/^return:\d+:\d+$/),
      }),
    ]);

    await c.orders.cancel(id, 'user:1');
    const cancel = movements(c, 'CANCEL_RESTOCK');
    expect(cancel).toHaveLength(1);
    expect(cancel[0].quantity).toBe(2);
    expect(stockOf(c)).toBe(49);
  });

  it('a return with restock puts stock back and records the goods only: no total, no refundable value', async () => {
    const { c, returns } = setup();
    const { id, lineId } = await paidOrder(c);
    await ship(c, id, lineId, 3);
    const before = orderRow(c, id).total;

    const res = await returns.register(id, ret(lineId, 1, true), 'user:1');
    expect(stockOf(c)).toBe(48);
    const m = movements(c, 'RETURN_RESTOCK');
    expect(m).toHaveLength(1);
    expect(m[0]).toMatchObject({
      quantity: 1,
      operationKey: `return:${res.return.id}:${lineId}`,
      order: id,
    });
    expect(res.return).toMatchObject({
      kind: 'PHYSICAL',
      grossValue: 2000,
      discountShare: 0,
      refundableValue: 0,
      reason: 'Damaged',
      actor: 'user:1',
      items: [
        {
          orderLineId: lineId,
          sku: 'SH-M',
          name: 'Shirt',
          quantity: 1,
          restock: true,
          value: 2000,
        },
      ],
    });
    expect(res.refundable).toBe(0);
    expect(orderRow(c, id).total).toBe(before);
    expect(c.tables[UIDS.orderLine].find((l) => l.id === lineId).returnedQuantity).toBe(0);

    const view = await c.orders.get(id);
    expect(view.summary.excess).toBe(0);
    expect(view.paymentStatus).toBe('PAID');
    // Refunding the returned unit is a separate act: the REFUND action offers it.
    expect(view.availableActions).toContain('REFUND');
    expect(view.returnsToRefund).toBe(1);
    expect(view.lines[0]).toMatchObject({ returnedQuantity: 0, physicallyReturned: 1, returnable: 2 });
    expect(view.returns).toEqual([
      expect.objectContaining({ id: res.return.id, kind: 'PHYSICAL', refundableValue: 0 }),
    ]);
  });

  it('the same idempotency key gives one return and one movement per line', async () => {
    const { c, returns } = setup();
    const { id, lineId } = await paidOrder(c);
    await ship(c, id, lineId, 3);
    const a = await returns.register(id, ret(lineId, 1, true), 'user:1');
    const b = await returns.register(id, ret(lineId, 1, true), 'user:1');
    expect(b.return.id).toBe(a.return.id);
    expect(c.tables[UIDS.orderReturn]).toHaveLength(1);
    expect(movements(c, 'RETURN_RESTOCK')).toHaveLength(1);
    expect((await c.orders.get(id)).lines[0].physicallyReturned).toBe(1);
    expect(c.events.filter((e) => e.type === 'RETURN_REGISTERED')).toHaveLength(1);
  });

  it('refuses more than shipped minus returned with QUANTITY_EXCEEDS_RETURNABLE', async () => {
    const { c, returns } = setup();
    const { id, lineId } = await paidOrder(c);
    await ship(c, id, lineId, 2);
    await returns.register(id, ret(lineId, 1, true), 'user:1');
    expect(
      await codesOf(returns.register(id, ret(lineId, 2, true, { idempotencyKey: 'r2' }), 'user:1'))
    ).toEqual(['QUANTITY_EXCEEDS_RETURNABLE']);
    expect(c.tables[UIDS.orderReturn]).toHaveLength(1);
  });

  it('changes neither the shipments nor the FulfillmentStatus', async () => {
    const { c, returns } = setup();
    const { id, lineId } = await paidOrder(c);
    await ship(c, id, lineId, 3);
    const shipments = JSON.parse(JSON.stringify(c.tables[UIDS.shipment]));
    expect(orderRow(c, id).fulfillmentStatus).toBe('FULFILLED');

    await returns.register(id, ret(lineId, 2, false), 'user:1');
    expect(c.tables[UIDS.shipment]).toEqual(shipments);
    expect(orderRow(c, id).fulfillmentStatus).toBe('FULFILLED');
  });

  it('changes neither the stored order discount nor the totals', async () => {
    const { c, returns } = setup();
    // subtotal 6000, order discount 600, total 5900.
    const { id, lineId } = await paidOrder(c, { orderDiscount: 600 });
    await ship(c, id, lineId, 3);

    const res = await returns.register(id, ret(lineId, 1, true), 'user:1');
    expect(res.return).toMatchObject({ grossValue: 2000, discountShare: 0, refundableValue: 0 });
    expect(orderRow(c, id)).toMatchObject({ subtotal: 6000, orderDiscount: 600, total: 5900 });
    expect(res.refundable).toBe(0);
  });

  it('preview gives the value register will record, and writes nothing', async () => {
    const { c, returns } = setup();
    const { id, lineId } = await paidOrder(c, { orderDiscount: 600 });
    await ship(c, id, lineId, 3);
    const before = JSON.stringify(orderRow(c, id));
    const preview = await returns.preview(id, [{ orderLineId: lineId, quantity: 1, restock: true }]);
    expect(preview).toEqual({
      refundableValue: 0,
      discountShare: 0,
      // Per line, the units' value (information only: a return moves no money).
      items: [{ orderLineId: lineId, quantity: 1, value: 2000 }],
    });
    expect(JSON.stringify(orderRow(c, id))).toBe(before);
    const res = await returns.register(id, ret(lineId, 1, true), 'user:1');
    expect(res.return.refundableValue).toBe(preview.refundableValue);
  });

  it('preview refuses more units than can be returned', async () => {
    const { c, returns } = setup();
    const { id, lineId } = await paidOrder(c);
    await ship(c, id, lineId, 1);
    expect(await codesOf(returns.preview(id, [{ orderLineId: lineId, quantity: 2, restock: true }]))).not.toEqual([]);
  });

  it('on a cancelled order records RETURN_NO_RESTOCK even when restock is asked', async () => {
    const { c, returns } = setup();
    const { id, lineId } = await paidOrder(c);
    await ship(c, id, lineId, 3);
    await c.orders.cancel(id, 'user:1');
    expect(stockOf(c)).toBe(50);

    const res = await returns.register(id, ret(lineId, 1, true), 'user:1');
    expect(stockOf(c)).toBe(50);
    expect(movements(c, 'RETURN_RESTOCK')).toHaveLength(0);
    expect(movements(c, 'RETURN_NO_RESTOCK')).toHaveLength(1);
    expect(res.return.items[0].restock).toBe(false);
  });

  it('refuses an empty reason or one longer than 200 characters', async () => {
    const { c, returns } = setup();
    const { id, lineId } = await paidOrder(c);
    await ship(c, id, lineId, 3);
    expect(
      await codesOf(returns.register(id, ret(lineId, 1, true, { reason: '  ' }), 'user:1'))
    ).toEqual(['required']);
    expect(
      await codesOf(
        returns.register(id, ret(lineId, 1, true, { reason: 'x'.repeat(201) }), 'user:1')
      )
    ).toEqual(['too_long']);
    expect(c.tables[UIDS.orderReturn]).toHaveLength(0);
    await returns.register(id, ret(lineId, 1, true, { reason: 'x'.repeat(200) }), 'user:1');
    expect(c.tables[UIDS.orderReturn]).toHaveLength(1);
  });

  it('refuses an ARCHIVED order with ACTION_NOT_AVAILABLE', async () => {
    const { c, returns } = setup();
    const { id, lineId } = await paidOrder(c);
    await ship(c, id, lineId, 3);
    orderRow(c, id).orderStatus = 'ARCHIVED';
    expect(await codesOf(returns.register(id, ret(lineId, 1, true), 'user:1'))).toEqual([
      'ACTION_NOT_AVAILABLE',
    ]);
    expect(movements(c, 'RETURN_RESTOCK')).toHaveLength(0);
  });

  it('records RETURN_REGISTERED history and emits RETURN_REGISTERED', async () => {
    const { c, returns } = setup();
    const { id, lineId } = await paidOrder(c);
    await ship(c, id, lineId, 3);
    const res = await returns.register(
      id,
      ret(lineId, 2, false, { notes: 'box crushed' }),
      'user:1'
    );

    const h = c.tables[UIDS.orderHistory].filter((r) => r.type === 'RETURN_REGISTERED');
    expect(h).toHaveLength(1);
    expect(h[0].actor).toBe('user:1');
    expect(h[0].newValue).toMatchObject({
      returnId: res.return.id,
      lines: [{ orderLineId: lineId, quantity: 2, restock: false }],
    });
    // A return moves no money: its history carries no value.
    expect(h[0].newValue).not.toHaveProperty('refundableValue');
    const ev = c.events.filter((e) => e.type === 'RETURN_REGISTERED');
    expect(ev).toHaveLength(1);
    expect(ev[0]).toMatchObject({
      orderId: id,
      payload: { returnId: res.return.id, refundableValue: 0 },
    });
    expect(res.return.notes).toBe('box crushed');
    expect(await returns.listForOrder(id)).toEqual([res.return]);
  });

  it('a return with restock followed by a cancel never restocks the returned unit twice', async () => {
    const { c, returns } = setup();
    const { id, lineId } = await paidOrder(c);
    await ship(c, id, lineId, 3);
    await returns.register(id, ret(lineId, 1, true), 'user:1');
    expect(stockOf(c)).toBe(48);

    await c.orders.cancel(id, 'user:1');
    const cancel = movements(c, 'CANCEL_RESTOCK');
    expect(cancel).toHaveLength(1);
    expect(cancel[0].quantity).toBe(2);
    expect(stockOf(c)).toBe(50);
  });

  it('a multi-line return: one movement per line, restock per line, the order untouched', async () => {
    const { c, returns } = setup();
    c.tables[UIDS.variant].push({
      id: 11,
      product: 1,
      sku: 'SH-L',
      price: 1000,
      tax: 23,
      stock: 20,
      active: true,
    });
    // subtotal 3 × 2000 + 2 × 1000 = 8000, order discount 800.
    const { id } = await paidOrder(c, {
      orderDiscount: 800,
      lines: [
        { variantId: 10, quantity: 3 },
        { variantId: 11, quantity: 2 },
      ],
    });
    const lineOf = (variantId: number) =>
      c.tables[UIDS.orderLine].find((l) => l.order === id && l.variantId === variantId).id;
    const a = lineOf(10);
    const b = lineOf(11);
    await c.services.EcommerceShipmentService.create(
      id,
      {
        lines: [
          { orderLineId: a, quantity: 3 },
          { orderLineId: b, quantity: 2 },
        ],
        method: { mode: 'MANUAL', carrierName: 'CTT' },
        notifyCustomer: false,
        idempotencyKey: 's1',
      },
      'user:1'
    );

    const res = await returns.register(
      id,
      {
        lines: [
          { orderLineId: b, quantity: 2, restock: false },
          { orderLineId: a, quantity: 1, restock: true },
        ],
        reason: 'Wrong size',
        idempotencyKey: 'r1',
      },
      'user:1'
    );
    expect(res.return).toMatchObject({
      grossValue: 4000,
      discountShare: 0,
      refundableValue: 0,
      items: [
        { orderLineId: b, quantity: 2, restock: false, value: 2000 },
        { orderLineId: a, quantity: 1, restock: true, value: 2000 },
      ],
    });
    const rid = res.return.id;
    expect(
      movements(c)
        .filter((m) => String(m.operationKey).startsWith('return:'))
        .map((m) => [m.type, m.variantId, m.quantity, m.operationKey])
    ).toEqual([
      ['RETURN_NO_RESTOCK', 11, 2, `return:${rid}:${b}`],
      ['RETURN_RESTOCK', 10, 1, `return:${rid}:${a}`],
    ]);
    expect(stockOf(c)).toBe(48);
    expect(c.tables[UIDS.variant].find((v) => v.id === 11).stock).toBe(18);
    expect(orderRow(c, id)).toMatchObject({ subtotal: 8000, orderDiscount: 800 });
  });

  it('a second return with another key reads the returned quantity under the order lock', async () => {
    const { c, returns } = setup();
    const { id, lineId } = await paidOrder(c);
    await ship(c, id, lineId, 3);
    // The second request passes its pre-checks, then waits for the order lock while the first
    // commits. The real lock serializes them; the fake DB does not, so the interleaving is
    // scripted: the first return runs (and commits) before the second's transaction starts.
    const db = c.strapi.db;
    const transaction = db.transaction;
    db.transaction = async (cb: any) => {
      db.transaction = transaction;
      await returns.register(id, ret(lineId, 2, true, { idempotencyKey: 'r1' }), 'user:1');
      return transaction(cb);
    };
    expect(
      await codesOf(returns.register(id, ret(lineId, 2, true, { idempotencyKey: 'r2' }), 'user:1'))
    ).toEqual(['QUANTITY_EXCEEDS_RETURNABLE']);
    expect(c.tables[UIDS.orderReturn]).toHaveLength(1);
    expect((await c.orders.get(id)).lines[0].physicallyReturned).toBe(2);
    expect(movements(c, 'RETURN_RESTOCK')).toHaveLength(1);
  });

  it('refuses non-string notes with invalid', async () => {
    const { c, returns } = setup();
    const { id, lineId } = await paidOrder(c);
    await ship(c, id, lineId, 3);
    expect(
      await codesOf(returns.register(id, ret(lineId, 1, true, { notes: 42 }), 'user:1'))
    ).toEqual(['invalid']);
    expect(c.tables[UIDS.orderReturn]).toHaveLength(0);
  });
});

describe('units a REFUND credit note credited (plan 15)', () => {
  /** A whole-order ISSUED invoice (900) of a 1 × 2000 + 500 order, an INVOICED refund of the unit, credited. */
  const creditedUnit = async (noteStatus = 'ISSUED') => {
    const { c, returns } = setup();
    const { id, lineId } = await paidOrder(c, { quantity: 1 });
    await ship(c, id, lineId, 1);
    const shippingLineId = orderRow(c, id).shippingLines.lines[0].id;
    c.tables[UIDS.invoice].push({
      id: 900,
      order: id,
      kind: 'INVOICE',
      status: 'ISSUED',
      creditedInvoice: null,
      number: 'FR 2026/900',
      total: 2500,
      lines: {
        lines: [
          { orderLineId: lineId, kind: 'ITEM', sku: 'SH-M', name: 'Shirt', quantity: 1, total: 2000, tax: 23, partial: false, discountShare: 0 },
          { orderLineId: null, kind: 'SHIPPING', sku: '', name: 'Shipping', quantity: 1, total: 500, tax: 23, partial: false, shippingLineId },
        ],
      },
      metadata: null,
    });
    // The active billing provider (never called here): its invoices hold the refund's elements.
    c.tables[UIDS.invoice].find((i) => i.id === 900).provider = 'moloni';
    c.services.EcommerceSettingsService.getActiveProviders = async (category: string) =>
      category === 'billing' ? ['moloni'] : [];
    const [refund] = await c.refunds.create(
      id,
      {
        method: 'MANUAL_TRANSFER',
        scope: 'INVOICED',
        items: [{ invoiceId: 900, index: 0, quantity: 1 }],
        reason: 'GOODWILL',
        description: 'Lost in transit',
        idempotencyKey: 'ref-1',
      } as any,
      'user:1'
    );
    if (noteStatus === 'NONE') return { c, returns, id, lineId, refund };
    c.tables[UIDS.invoice].push({
      id: 950,
      order: id,
      kind: 'CREDIT_NOTE',
      status: noteStatus,
      creditedInvoice: 900,
      number: 'NC 2026/950',
      total: 2000,
      lines: {
        lines: [{ orderLineId: lineId, kind: 'ITEM', sku: 'SH-M', name: 'Shirt', quantity: 1, total: 2000, tax: 23, partial: false }],
      },
      metadata: {
        creditType: 'REFUND',
        refundId: refund.id,
        creditedLines: [{ invoiceId: 900, index: 0, value: 2000, quantity: 1 }],
      },
    });
    const refundRow = c.tables[UIDS.refund].find((r) => r.id === refund.id);
    refundRow.metadata = { ...(refundRow.metadata ?? {}), creditNoteId: 950 };
    return { c, returns, id, lineId };
  };

  it('a unit refunded and credited can still come back (a return is goods only), with nothing left to refund', async () => {
    const { c, returns, id, lineId } = await creditedUnit();
    const view = await c.orders.get(id);
    expect(view.lines.find((l: any) => l.id === lineId)).toMatchObject({
      shipped: 1,
      returnedQuantity: 0,
      refundCredited: 1,
      returnable: 1,
    });
    await returns.register(id, ret(lineId, 1, true), 'user:1');
    expect(c.tables[UIDS.orderReturn]).toHaveLength(1);
    // The refund already gave the unit back: no "return to refund" notice.
    expect((await c.orders.get(id)).returnsToRefund).toBe(0);
  });

  it('a refund without a credit note covers its units too: a return of them is not to refund', async () => {
    const { c, returns, id, lineId } = await creditedUnit('NONE');
    const view = await c.orders.get(id);
    expect(view.lines.find((l: any) => l.id === lineId)).toMatchObject({ refundCredited: 1, returnable: 1 });
    await returns.register(id, ret(lineId, 1, true), 'user:1');
    expect((await c.orders.get(id)).returnsToRefund).toBe(0);
  });

  it('a refund with its credit note counts its units once', async () => {
    const { c, id, lineId } = await creditedUnit();
    const view = await c.orders.get(id);
    expect(view.lines.find((l: any) => l.id === lineId)).toMatchObject({ refundCredited: 1 });
  });

  it('a FAILED REFUND credit note credits no units: a legacy refund (no items) lets the unit be returned', async () => {
    const { c, returns, id, lineId } = await creditedUnit('FAILED');
    for (const r of c.tables[UIDS.refund]) r.metadata = { ...r.metadata, items: undefined };
    const view = await c.orders.get(id);
    expect(view.lines.find((l: any) => l.id === lineId)).toMatchObject({ refundCredited: 0, returnable: 1 });
    await returns.register(id, ret(lineId, 1, true), 'user:1');
    expect(c.tables[UIDS.orderReturn]).toHaveLength(1);
  });
});
