import { describe, it, expect, vi, beforeEach } from 'vitest';
import EcommerceShipmentService from '../../../server/src/services/modules/ecommerce/shipments';
import { __resetEventHandlersForTests } from '../../../server/src/services/modules/ecommerce/events';
import {
  DELIVERY_STATES,
  NOTIFIED_DELIVERY_STATES,
  latestDeliveryState,
} from '../../../server/src/services/modules/ecommerce/domain/deliveryStates';
import { setupCommerce, UIDS, type Commerce } from './helpers/commerceSetup';

const RUNTIME = { config: {}, secrets: { apiKey: 'k' } };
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
  const adapter: any = {
    createShipment: vi.fn(async (req: any) => ({
      externalId: `EXT-${req.ourReference}`,
      trackingCode: 'TRK1',
      trackingUrl: 'https://track.example/TRK1',
      cost: null,
      labelAvailable: false,
    })),
    track: vi.fn(async () => []),
  };
  c.services.EcommerceShippingService.carrierFor = vi.fn(async () => ({ adapter, runtime: RUNTIME }));
  c.services.EcommerceShipmentService = EcommerceShipmentService({ strapi: c.strapi });
  return { c, ships: c.services.EcommerceShipmentService, adapter };
}

const carrierShipment = async (c: Commerce, ships: any) => {
  c.tables[UIDS.variant].find((v) => v.id === 10).stock = 50;
  const order = await c.orders.create(
    {
      customer: { firstName: 'Ana', lastName: 'Silva', email: 'ana@example.pt' },
      shippingAddress: address,
      billingAddress: address,
      locale: 'en',
      lines: [{ variantId: 10, quantity: 1 }],
      shipping: { providerId: 'ctt-test', serviceId: 'express' },
    },
    { actor: 'user:1', source: 'admin' }
  );
  await c.payments.addManualPayment(order.id, { amount: 2500, idempotencyKey: `pay-${order.id}` }, 'user:1');
  const lineId = c.tables[UIDS.orderLine].find((l) => l.order === order.id).id as number;
  const s = await ships.create(
    order.id,
    { lines: [{ orderLineId: lineId, quantity: 1 }], method: { mode: 'CARRIER' }, notifyCustomer: true, idempotencyKey: 'c1' },
    'user:1'
  );
  // Shipped two hours ago, so the events below are not clamped together.
  const row = c.tables[UIDS.shipment].find((r) => r.id === s.id);
  row.shippedAt = new Date(Date.now() - 2 * 3600_000).toISOString();
  return { orderId: order.id, shipmentId: s.id as number, row };
};

/** `min` minutes ago. */
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
const ev = (code: string, status: string | undefined, min: number, extra: Record<string, unknown> = {}) => ({
  code,
  description: code,
  occurredAt: ago(min),
  delivered: code === 'EMI',
  ...(status ? { status } : {}),
  ...extra,
});

const changed = (c: Commerce) => c.events.filter((e) => e.type === 'SHIPMENT_STATUS_CHANGED');
const delivered = (c: Commerce) => c.events.filter((e) => e.type === 'SHIPMENT_DELIVERED');
const evRows = (c: Commerce, type?: string) =>
  c.tables[UIDS.shipmentEvent].filter((e) => !type || e.type === type);

beforeEach(() => __resetEventHandlersForTests());

describe('domain/deliveryStates', () => {
  it('lists the generic states and the notified ones', () => {
    expect(DELIVERY_STATES).toEqual([
      'PRE_ADVISED',
      'IN_TRANSIT',
      'ON_HOLD',
      'OUT_FOR_DELIVERY',
      'AVAILABLE_FOR_PICKUP',
      'FAILED_ATTEMPT',
      'DELIVERED',
      'RETURNED',
    ]);
    expect([...NOTIFIED_DELIVERY_STATES].sort()).toEqual(
      ['IN_TRANSIT', 'OUT_FOR_DELIVERY', 'AVAILABLE_FOR_PICKUP', 'FAILED_ATTEMPT', 'ON_HOLD', 'RETURNED'].sort()
    );
  });

  it('latestDeliveryState: the latest event with a status by occurredAt (ties: the later one)', () => {
    const t = '2024-05-09T10:00:00.000Z';
    expect(
      latestDeliveryState([
        { status: 'IN_TRANSIT', occurredAt: '2024-05-09T09:00:00.000Z' },
        { occurredAt: '2024-05-09T11:00:00.000Z' },
        { status: 'OUT_FOR_DELIVERY', occurredAt: t },
        { status: 'FAILED_ATTEMPT', occurredAt: t },
      ])
    ).toMatchObject({ status: 'FAILED_ATTEMPT' });
    expect(latestDeliveryState([{ occurredAt: t }, { status: 'NOPE' as any, occurredAt: t }])).toBeNull();
  });
});

describe('refreshTracking delivery states', () => {
  it('sets deliveryState/At from the latest event with a status and emits SHIPMENT_STATUS_CHANGED', async () => {
    const { c, ships, adapter } = setup();
    const { orderId, shipmentId } = await carrierShipment(c, ships);
    const events = [ev('EMO', 'PRE_ADVISED', 90), ev('EMB', 'IN_TRANSIT', 60), ev('EMX', undefined, 30)];
    adapter.track.mockResolvedValue(events);
    const view = await ships.refreshTracking(shipmentId, 'user:1');
    expect(view).toMatchObject({ deliveryState: 'IN_TRANSIT', deliveryStatus: 'IN_TRANSIT' });
    expect(view.deliveryStateAt).toBe(events[1].occurredAt);
    expect(changed(c)).toHaveLength(1);
    expect(changed(c)[0]).toMatchObject({
      orderId,
      payload: { shipmentId, status: 'IN_TRANSIT', reason: null },
    });
    const marker = evRows(c, 'STATE_CHANGED');
    expect(marker).toHaveLength(1);
    expect(marker[0]).toMatchObject({ code: 'IN_TRANSIT', uniqueKey: `shp:${shipmentId}:state:IN_TRANSIT`, source: 'CARRIER' });
  });

  it('PRE_ADVISED and DELIVERED never emit SHIPMENT_STATUS_CHANGED', async () => {
    const { c, ships, adapter } = setup();
    const { shipmentId } = await carrierShipment(c, ships);
    adapter.track.mockResolvedValue([ev('EMO', 'PRE_ADVISED', 90)]);
    expect((await ships.refreshTracking(shipmentId, 'u')).deliveryState).toBe('PRE_ADVISED');
    adapter.track.mockResolvedValue([ev('EMO', 'PRE_ADVISED', 90), ev('EMI', 'DELIVERED', 10)]);
    const v = await ships.refreshTracking(shipmentId, 'u');
    expect(v).toMatchObject({ deliveryState: 'DELIVERED', deliveryStatus: 'DELIVERED' });
    expect(changed(c)).toHaveLength(0);
    expect(delivered(c)).toHaveLength(1);
  });

  it('EMZ twice → one SHIPMENT_STATUS_CHANGED (Review Focus 5)', async () => {
    const { c, ships, adapter } = setup();
    const { shipmentId } = await carrierShipment(c, ships);
    adapter.track.mockResolvedValue([ev('EMZ', 'OUT_FOR_DELIVERY', 60), ev('EMZ', 'OUT_FOR_DELIVERY', 30)]);
    await ships.refreshTracking(shipmentId, 'u');
    await ships.refreshTracking(shipmentId, 'u');
    expect(changed(c).map((e) => e.payload.status)).toEqual(['OUT_FOR_DELIVERY']);
    // A failed attempt, then out for delivery again: no second OUT_FOR_DELIVERY, no second IN_TRANSIT.
    adapter.track.mockResolvedValue([
      ev('EMZ', 'OUT_FOR_DELIVERY', 60),
      ev('EMZ', 'OUT_FOR_DELIVERY', 30),
      ev('EMH', 'FAILED_ATTEMPT', 20, { reason: 'Ausente', reasonCode: '11', situationCode: 'B', location: 'C.O. LOURES' }),
    ]);
    await ships.refreshTracking(shipmentId, 'u');
    adapter.track.mockResolvedValue([
      ev('EMZ', 'OUT_FOR_DELIVERY', 60),
      ev('EMZ', 'OUT_FOR_DELIVERY', 30),
      ev('EMH', 'FAILED_ATTEMPT', 20, { reason: 'Ausente', reasonCode: '11', situationCode: 'B' }),
      ev('EMZ', 'OUT_FOR_DELIVERY', 5),
    ]);
    const v = await ships.refreshTracking(shipmentId, 'u');
    expect(v.deliveryState).toBe('OUT_FOR_DELIVERY');
    expect(changed(c).map((e) => e.payload.status)).toEqual(['OUT_FOR_DELIVERY', 'FAILED_ATTEMPT']);
  });

  it('EMH with reason 11 → FAILED_ATTEMPT with the reason "Ausente"; the codes are stored on the event', async () => {
    const { c, ships, adapter } = setup();
    const { shipmentId } = await carrierShipment(c, ships);
    adapter.track.mockResolvedValue([
      ev('EMH', 'FAILED_ATTEMPT', 20, {
        description: 'Entrega não conseguida — Ausente',
        reason: 'Ausente',
        reasonCode: '11',
        situationCode: 'B',
        location: 'C.O. LOURES - MARL',
      }),
    ]);
    const v = await ships.refreshTracking(shipmentId, 'u');
    expect(v.deliveryState).toBe('FAILED_ATTEMPT');
    expect(changed(c)[0].payload).toEqual({ shipmentId, status: 'FAILED_ATTEMPT', reason: 'Ausente' });
    expect(evRows(c, 'TRACKING')[0]).toMatchObject({
      code: 'EMH',
      description: 'Entrega não conseguida — Ausente',
      reasonCode: '11',
      situationCode: 'B',
      location: 'C.O. LOURES - MARL',
    });
  });

  it('EMM after EMI keeps DELIVERED and sets RETURNED without un-delivering (Review Focus 5)', async () => {
    const { c, ships, adapter } = setup();
    const { shipmentId } = await carrierShipment(c, ships);
    adapter.track.mockResolvedValue([ev('EMZ', 'OUT_FOR_DELIVERY', 60), ev('EMI', 'DELIVERED', 40)]);
    await ships.refreshTracking(shipmentId, 'u');
    adapter.track.mockResolvedValue([
      ev('EMZ', 'OUT_FOR_DELIVERY', 60),
      ev('EMI', 'DELIVERED', 40),
      ev('EMM', 'RETURNED', 10),
    ]);
    const v = await ships.refreshTracking(shipmentId, 'u');
    expect(v).toMatchObject({ deliveryStatus: 'DELIVERED', deliveryState: 'RETURNED' });
    expect(delivered(c)).toHaveLength(1);
    // The first answer's latest state was DELIVERED (its own e-mail): only the return is announced.
    expect(changed(c).map((e) => e.payload.status)).toEqual(['RETURNED']);
  });

  it('a shipment already delivered by hand does not announce later carrier states (except a return)', async () => {
    const { c, ships, adapter } = setup();
    const { shipmentId } = await carrierShipment(c, ships);
    await ships.confirmDelivery(shipmentId, { deliveredAt: ago(50), notifyCustomer: false }, 'user:1');
    adapter.track.mockResolvedValue([ev('EMZ', 'OUT_FOR_DELIVERY', 30)]);
    const v = await ships.refreshTracking(shipmentId, 'u');
    expect(v).toMatchObject({ deliveryStatus: 'DELIVERED', deliveryState: 'OUT_FOR_DELIVERY' });
    expect(changed(c)).toHaveLength(0);
  });

  it('RETURNED never marks delivered', async () => {
    const { c, ships, adapter } = setup();
    const { shipmentId } = await carrierShipment(c, ships);
    adapter.track.mockResolvedValue([ev('EMB', 'IN_TRANSIT', 60), ev('EMM', 'RETURNED', 10)]);
    const v = await ships.refreshTracking(shipmentId, 'u');
    expect(v).toMatchObject({ deliveryStatus: 'IN_TRANSIT', deliveryState: 'RETURNED', deliveredAt: null });
    expect(delivered(c)).toHaveLength(0);
    expect(changed(c).map((e) => e.payload.status)).toEqual(['RETURNED']);
  });

  it('an older answer never moves the state back', async () => {
    const { c, ships, adapter } = setup();
    const { shipmentId } = await carrierShipment(c, ships);
    adapter.track.mockResolvedValue([ev('EMZ', 'OUT_FOR_DELIVERY', 10)]);
    await ships.refreshTracking(shipmentId, 'u');
    adapter.track.mockResolvedValue([ev('EMB', 'IN_TRANSIT', 60)]);
    const v = await ships.refreshTracking(shipmentId, 'u');
    expect(v.deliveryState).toBe('OUT_FOR_DELIVERY');
    expect(changed(c).map((e) => e.payload.status)).toEqual(['OUT_FOR_DELIVERY']);
  });

  it('orders by the carrier\'s own time, not the clamped one (a skewed future event stays the latest)', async () => {
    const { c, ships, adapter } = setup();
    const { shipmentId, row } = await carrierShipment(c, ships);
    const future = new Date(Date.now() + 30 * 60_000).toISOString();
    adapter.track.mockResolvedValue([ev('EMZ', 'OUT_FOR_DELIVERY', 0, { occurredAt: future })]);
    const first = await ships.refreshTracking(shipmentId, 'u');
    expect(row.deliveryStateAt).toBe(future);
    // What is displayed is clamped to now.
    expect(new Date(first.deliveryStateAt).getTime()).toBeLessThanOrEqual(Date.now());
    await new Promise((r) => setTimeout(r, 5));
    // Older than the stored one by the carrier's clock, though after "now" when clamped.
    const older = new Date(Date.now() + 10 * 60_000).toISOString();
    adapter.track.mockResolvedValue([ev('EMB', 'IN_TRANSIT', 0, { occurredAt: older })]);
    const v = await ships.refreshTracking(shipmentId, 'u');
    expect(v.deliveryState).toBe('OUT_FOR_DELIVERY');
    expect(row.deliveryStateAt).toBe(future);
  });

  it('the same state again later only moves deliveryStateAt', async () => {
    const { c, ships, adapter } = setup();
    const { shipmentId } = await carrierShipment(c, ships);
    const a = ev('EMZ', 'OUT_FOR_DELIVERY', 60);
    adapter.track.mockResolvedValue([a]);
    expect((await ships.refreshTracking(shipmentId, 'u')).deliveryStateAt).toBe(a.occurredAt);
    const b = ev('EMZ', 'OUT_FOR_DELIVERY', 30);
    adapter.track.mockResolvedValue([a, b]);
    const v = await ships.refreshTracking(shipmentId, 'u');
    expect(v).toMatchObject({ deliveryState: 'OUT_FOR_DELIVERY', deliveryStateAt: b.occurredAt });
    expect(changed(c)).toHaveLength(1);
  });

  it('an unknown status from an adapter is ignored', async () => {
    const { c, ships, adapter } = setup();
    const { shipmentId } = await carrierShipment(c, ships);
    adapter.track.mockResolvedValue([ev('X', 'SOMEWHERE', 10)]);
    const v = await ships.refreshTracking(shipmentId, 'u');
    expect(v.deliveryState).toBeNull();
    expect(evRows(c, 'TRACKING')).toHaveLength(1);
    expect(changed(c)).toHaveLength(0);
  });
});

describe('applyTrackingEvents (the tracking job entry point)', () => {
  it('applies already-fetched events without calling the carrier', async () => {
    const { c, ships, adapter } = setup();
    const { shipmentId, row } = await carrierShipment(c, ships);
    await ships.applyTrackingEvents(shipmentId, [ev('EMB', 'IN_TRANSIT', 60), ev('EMW', 'AVAILABLE_FOR_PICKUP', 30)]);
    expect(adapter.track).not.toHaveBeenCalled();
    expect(row).toMatchObject({ deliveryState: 'AVAILABLE_FOR_PICKUP' });
    expect(changed(c).map((e) => e.payload.status)).toEqual(['AVAILABLE_FOR_PICKUP']);
    // Applying the same answer again changes nothing.
    await ships.applyTrackingEvents(shipmentId, [ev('EMB', 'IN_TRANSIT', 60), ev('EMW', 'AVAILABLE_FOR_PICKUP', 30)]);
    expect(changed(c)).toHaveLength(1);
  });

  it('refuses a shipment that is no longer ACTIVE', async () => {
    const { c, ships } = setup();
    const { shipmentId, row } = await carrierShipment(c, ships);
    row.status = 'CANCELLED';
    const err: any = await ships.applyTrackingEvents(shipmentId, [ev('EMB', 'IN_TRANSIT', 60)]).catch((e: unknown) => e);
    expect(err?.errors?.[0]?.code).toBe('SHIPMENT_STATE_CHANGED');
    expect(row.deliveryState ?? null).toBeNull();
  });
});
