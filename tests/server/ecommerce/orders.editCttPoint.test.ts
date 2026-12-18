import { readFileSync } from 'fs';
import { join } from 'path';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { setupCommerce, UIDS } from './helpers/commerceSetup';
import EcommerceShipmentService from '../../../server/src/services/modules/ecommerce/shipments';
import EcommerceShippingService from '../../../server/src/services/modules/ecommerce/shipping';
import EcommerceCttDocumentService from '../../../server/src/services/modules/ecommerce/cttDocuments';
import EcommerceCttHandoverService from '../../../server/src/services/modules/ecommerce/cttHandovers';
import { __resetEventHandlersForTests } from '../../../server/src/services/modules/ecommerce/events';
import { EcommerceValidationError } from '../../../server/src/services/modules/ecommerce/errors';
import {
  isCttPoint,
  isPickupMethod,
  nextPickupPoint,
  samePickupKind,
} from '../../../server/src/services/modules/ecommerce/domain/pickupPoints';

/** The customer's own address (Porto). */
const customerAddress = {
  firstName: 'Ana',
  lastName: 'Silva',
  line1: 'Rua do Cliente 5',
  postalCode: '4000-100',
  city: 'Porto',
  country: 'PT',
  phone: '+351910000000',
};

const DPD_POINT = {
  id: 'PT12345',
  name: 'Papelaria Central',
  address: 'Rua do Ponto 10',
  address2: 'Loja B',
  postalCode: '4000-200',
  city: 'Porto',
  country: 'PT' as const,
  openingHours: [{ day: 1, from: '09:00', to: '19:00' }],
};

const CTT_POINT = {
  id: '8810363',
  name: 'Loja CTT Lousã',
  address: 'Rua Dr. João Santos 1',
  address2: null,
  postalCode: '3200-999',
  city: 'Lousã',
  country: 'PT',
};

const CTT_OTHER = { ...CTT_POINT, id: '9905410', name: 'Ponto CTT Serpins', postalCode: '3200-998', city: 'Serpins' };

const pointAddress = (p: { name: string; address: string; address2?: string | null; postalCode: string; city: string }) => ({
  firstName: 'Ana',
  lastName: 'Silva',
  phone: '+351910000000',
  company: p.name,
  line1: p.address,
  ...(p.address2 ? { line2: p.address2 } : {}),
  postalCode: p.postalCode,
  city: p.city,
  country: 'PT',
});

const DPD = { providerId: 'dpd-portugal', serviceId: 'PICKUP' };
const CTT_PONTO = { providerId: 'ctt-expresso', serviceId: 'PARA_AMANHA_PONTO' };
const CTT_PONTO_2D = { providerId: 'ctt-expresso', serviceId: 'EM_2_DIAS_PONTO' };
const CTT_HOME = { providerId: 'ctt-expresso', serviceId: 'PARA_AMANHA' };
const STORE = { providerId: 'store-pickup', serviceId: 'STORE' };
const STANDARD = { providerId: 'manual', serviceId: '1' };

beforeEach(() => {
  __resetEventHandlersForTests();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const setup = () => {
  const c = setupCommerce();
  const findDpdPoint = vi.fn(async (_postalCode: string, id: string) => (id === DPD_POINT.id ? DPD_POINT : null));
  c.services.EcommercePickupPointService = { findPoint: findDpdPoint, search: vi.fn() };
  const cttPoints = [CTT_POINT, CTT_OTHER];
  const findCttPoint = vi.fn(async (id: string, _opts?: { offered?: boolean }) => {
    const p = cttPoints.find((x) => x.id === id);
    return p ? { ...p } : null;
  });
  c.services.EcommerceCttPickupPointService = { findPoint: findCttPoint, search: vi.fn() };
  const option = (providerId: string, serviceId: string) =>
    providerId === 'dpd-portugal' || (providerId === 'ctt-expresso' && serviceId.endsWith('_PONTO'))
      ? { providerId, serviceId, name: `${providerId} ${serviceId}`, price: 400, tax: 23, requiresPickupPoint: true }
      : { providerId, serviceId, name: 'Standard', price: 500, tax: 23 };
  c.services.EcommerceShippingService.findOption = vi.fn(async (_req: any, p: string, s: string) => option(p, s));
  c.services.EcommerceShippingService.quote = vi.fn(async () => ({
    options: [
      option('manual', '1'),
      option('dpd-portugal', 'PICKUP'),
      option('ctt-expresso', 'PARA_AMANHA_PONTO'),
      option('ctt-expresso', 'EM_2_DIAS_PONTO'),
      option('ctt-expresso', 'PARA_AMANHA'),
    ],
    failures: [],
  }));
  c.services.EcommerceShippingService.servedCountries = vi.fn(async () => ['PT']);
  c.services.EcommerceShippingService.servesDestination = vi.fn(async (_p: string, _s: string, country: string) => country === 'PT');
  const create = (over: Record<string, unknown> = {}) =>
    c.orders.create(
      {
        customer: { firstName: 'Ana', lastName: 'Silva', email: 'ana@example.pt' },
        shippingAddress: customerAddress,
        billingAddress: customerAddress,
        locale: 'en',
        lines: [{ variantId: 10, quantity: 2 }],
        shipping: STANDARD,
        ...over,
      },
      { actor: 'user:1', source: 'admin' }
    );
  const row = (id: number) => c.tables[UIDS.order].find((o: any) => o.id === id);
  const history = (id: number, type: string) =>
    c.tables[UIDS.orderHistory].filter((h: any) => h.order === id && h.type === type);
  return { c, findDpdPoint, findCttPoint, create, row, history };
};

const issuesOf = async (p: Promise<unknown>) => {
  const err: any = await p.catch((e) => e);
  expect(err).toBeInstanceOf(EcommerceValidationError);
  return err.errors;
};

describe('pickup kinds with CTT points (Ruling 11)', () => {
  it('isCttPoint: ctt-expresso with EM_2_DIAS_PONTO or PARA_AMANHA_PONTO only', () => {
    expect(isCttPoint('ctt-expresso', 'EM_2_DIAS_PONTO')).toBe(true);
    expect(isCttPoint('ctt-expresso', 'PARA_AMANHA_PONTO')).toBe(true);
    expect(isCttPoint('ctt-expresso', 'PARA_AMANHA')).toBe(false);
    expect(isCttPoint('ctt-expresso', 'EMS_ECONOMY')).toBe(false);
    expect(isCttPoint('dpd-portugal', 'PARA_AMANHA_PONTO')).toBe(false);
    expect(isCttPoint(undefined, undefined)).toBe(false);
  });

  it('isPickupMethod includes the CTT point services', () => {
    expect(isPickupMethod('ctt-expresso', 'PARA_AMANHA_PONTO')).toBe(true);
    expect(isPickupMethod('ctt-expresso', 'EM_2_DIAS')).toBe(false);
    expect(isPickupMethod('dpd-portugal', 'PICKUP')).toBe(true);
    expect(isPickupMethod('store-pickup', 'STORE')).toBe(true);
  });

  it('a CTT point is its own kind: both CTT point services share it, DPD and stores do not', () => {
    expect(samePickupKind(CTT_PONTO, CTT_PONTO_2D)).toBe(true);
    expect(samePickupKind(DPD, CTT_PONTO)).toBe(false);
    expect(samePickupKind(CTT_PONTO, DPD)).toBe(false);
    expect(samePickupKind(STORE, CTT_PONTO)).toBe(false);
    expect(samePickupKind(CTT_HOME, CTT_PONTO)).toBe(false);
    expect(samePickupKind(DPD, DPD)).toBe(true);
  });

  describe('nextPickupPoint', () => {
    const order = (method: Record<string, unknown>, own: unknown) => ({
      createdAt: '2026-01-01T00:00:00Z',
      shippingOriginal: 400,
      shippingTax: 23,
      shippingMethod: { ...method, name: 'x', tax: 23 },
      shippingAddress: customerAddress,
      pickupPoint: own,
    });
    const own = (p: Record<string, unknown>) => ({ ...p, customerAddress });

    it('a CTT method takes only a CTT point of the order', () => {
      expect(nextPickupPoint(order(CTT_PONTO, own({ ...CTT_POINT, kind: 'CTT' })))).toMatchObject({ id: CTT_POINT.id });
      // A stored DPD point (no kind, as every point stored before CTT) is never a CTT point.
      expect(nextPickupPoint(order(CTT_PONTO, own(DPD_POINT)))).toBeNull();
      expect(nextPickupPoint(order(CTT_PONTO, own({ ...CTT_POINT, id: 'st_lisboa0001' })))).toBeNull();
    });

    it('a DPD or store method never takes a CTT point; stored DPD points stay readable', () => {
      expect(nextPickupPoint(order(DPD, own({ ...CTT_POINT, kind: 'CTT' })))).toBeNull();
      expect(nextPickupPoint(order(STORE, own({ ...CTT_POINT, id: 'st_lisboa0001', kind: 'CTT' })))).toBeNull();
      expect(nextPickupPoint(order(DPD, own(DPD_POINT)))).toMatchObject({ id: DPD_POINT.id });
    });
  });
});

describe('admin manual order with a CTT point service', () => {
  it('no pickupPointId → PICKUP_POINT_REQUIRED; nothing is consumed', async () => {
    const t = setup();
    const errors = await issuesOf(t.create({ shipping: CTT_PONTO }));
    expect(errors).toEqual([{ path: 'pickupPointId', code: 'PICKUP_POINT_REQUIRED' }]);
    expect(t.c.tables[UIDS.order]).toHaveLength(0);
    expect(t.c.tables[UIDS.stockMovement]).toHaveLength(0);
  });

  it('a DPD point id is not a CTT point → PICKUP_POINT_INVALID', async () => {
    const t = setup();
    const errors = await issuesOf(t.create({ shipping: CTT_PONTO, pickupPointId: DPD_POINT.id }));
    expect(errors).toEqual([{ path: 'pickupPointId', code: 'PICKUP_POINT_INVALID' }]);
    expect(t.findDpdPoint).not.toHaveBeenCalled();
  });

  it('with a point: the delivery address is the point, the customer address kept on it', async () => {
    const t = setup();
    const created = await t.create({ shipping: CTT_PONTO, pickupPointId: CTT_POINT.id });
    expect(t.findCttPoint).toHaveBeenCalledWith(CTT_POINT.id, { offered: true });
    const order = t.row(created.id);
    expect(order.shippingAddress).toEqual(pointAddress(CTT_POINT));
    expect(order.pickupPoint).toMatchObject({ id: CTT_POINT.id, kind: 'CTT', customerAddress });
  });

  it('several charges: the first one (the delivery method) carries the CTT point', async () => {
    const t = setup();
    const errors = await issuesOf(
      t.create({
        shipping: undefined,
        shippingLines: [{ ...CTT_PONTO, amount: 400, pickupPointId: '0000000' }],
      })
    );
    expect(errors).toEqual([{ path: 'shippingLines.0.pickupPointId', code: 'PICKUP_POINT_INVALID' }]);
  });
});

describe('order editing: changing to a CTT point service', () => {
  it('from DPD Pickup to a CTT point method requires a new point (different kind)', async () => {
    const t = setup();
    const { id } = await t.create({ shipping: DPD, pickupPointId: DPD_POINT.id });
    const before = JSON.stringify(t.row(id));
    expect(
      await issuesOf(t.c.editing.addShippingLine(id, { ...CTT_PONTO, amount: 400 }, 'user:1', 'op-ctt-0001'))
    ).toEqual([{ path: 'pickupPointId', code: 'PICKUP_POINT_REQUIRED' }]);
    expect(JSON.stringify(t.row(id))).toBe(before);
    // The DPD point's id is no CTT point.
    expect(
      await issuesOf(
        t.c.editing.addShippingLine(id, { ...CTT_PONTO, amount: 400, pickupPointId: DPD_POINT.id } as any, 'user:1', 'op-ctt-0002')
      )
    ).toEqual([{ path: 'pickupPointId', code: 'PICKUP_POINT_INVALID' }]);

    await t.c.editing.addShippingLine(
      id,
      { ...CTT_PONTO, amount: 400, pickupPointId: CTT_POINT.id } as any,
      'user:1',
      'op-ctt-0003'
    );
    expect(t.findCttPoint).toHaveBeenLastCalledWith(CTT_POINT.id, { offered: true });
    const order = t.row(id);
    expect(order.shippingMethod).toMatchObject(CTT_PONTO);
    expect(order.shippingAddress).toEqual(pointAddress(CTT_POINT));
    // The customer's own address is kept, not the DPD point's.
    expect(order.pickupPoint).toMatchObject({ id: CTT_POINT.id, kind: 'CTT', customerAddress });

    // And back: CTT point → DPD Pickup needs a DPD point again.
    expect(
      await issuesOf(t.c.editing.addShippingLine(id, { ...DPD, amount: 400 }, 'user:1', 'op-ctt-0004'))
    ).toEqual([{ path: 'pickupPointId', code: 'PICKUP_POINT_REQUIRED' }]);
  });

  it('from home delivery: without a point → PICKUP_POINT_REQUIRED; with one, the address is the point', async () => {
    const t = setup();
    const { id } = await t.create();
    expect(
      await issuesOf(t.c.editing.editShippingLine(id, 1, { ...CTT_PONTO, amount: 400 }, 'user:1', 'op-ctt-0010'))
    ).toEqual([{ path: 'pickupPointId', code: 'PICKUP_POINT_REQUIRED' }]);
    await t.c.editing.editShippingLine(
      id,
      1,
      { ...CTT_PONTO, amount: 400, pickupPointId: CTT_POINT.id } as any,
      'user:1',
      'op-ctt-0011'
    );
    expect(t.row(id).shippingAddress).toEqual(pointAddress(CTT_POINT));
    const [h] = t.history(id, 'ADDRESS_CHANGED');
    expect(h.newValue).toMatchObject({ pickupPoint: { id: CTT_POINT.id } });
  });

  it('the other CTT point service keeps the point without a new id', async () => {
    const t = setup();
    const { id } = await t.create({ shipping: CTT_PONTO, pickupPointId: CTT_POINT.id });
    await t.c.editing.addShippingLine(id, { ...CTT_PONTO_2D, amount: 300 }, 'user:1', 'op-ctt-0020');
    expect(t.row(id).pickupPoint).toMatchObject({ id: CTT_POINT.id, kind: 'CTT', customerAddress });
    expect(t.history(id, 'ADDRESS_CHANGED')).toHaveLength(0);
  });

  it('CTT home delivery leaves the point and restores the customer address', async () => {
    const t = setup();
    const { id } = await t.create({ shipping: CTT_PONTO, pickupPointId: CTT_POINT.id });
    await t.c.editing.editShippingLine(id, 1, { ...CTT_HOME, amount: 500 }, 'user:1', 'op-ctt-0030');
    expect(t.row(id).shippingAddress).toEqual(customerAddress);
    expect(t.row(id).pickupPoint).toBeNull();
  });

  it('choosing another CTT point on a CTT order: the copy confirms it; a DPD id is refused', async () => {
    const t = setup();
    const { id } = await t.create({ shipping: CTT_PONTO, pickupPointId: CTT_POINT.id });
    expect(
      await issuesOf(
        t.c.editing.updateShippingAddress(id, { pickupPointId: DPD_POINT.id } as any, 'user:1', 'op-ctt-0040')
      )
    ).toEqual([{ path: 'pickupPointId', code: 'PICKUP_POINT_INVALID' }]);
    expect(t.findDpdPoint).not.toHaveBeenCalled();
    await t.c.editing.updateShippingAddress(id, { pickupPointId: CTT_OTHER.id } as any, 'user:1', 'op-ctt-0041');
    expect(t.findCttPoint).toHaveBeenLastCalledWith(CTT_OTHER.id, { offered: true });
    expect(t.row(id).shippingAddress).toEqual(pointAddress(CTT_OTHER));
    expect(t.row(id).pickupPoint).toMatchObject({ id: CTT_OTHER.id, kind: 'CTT', customerAddress });
  });
});

describe('after a shipment: a DPD Pickup order moved to a CTT point service', () => {
  const CREATED = readFileSync(
    join(__dirname, 'providers', 'fixtures', 'ctt', 'create-para-amanha.response.xml'),
    'utf8'
  );
  const cttRuntime = {
    active: true,
    config: {
      baseUrl: 'https://ctt.test/Pool/',
      clientId: '0000000001',
      contractId: '0000000002',
      distributionChannel: 99,
      senderName: 'Loja Teste',
      senderContact: 'Rita',
      senderAddress: 'Rua do Remetente 1',
      senderPostalCode: '4000-123',
      senderCity: 'Porto',
      senderPhone: '220000000',
      senderEmail: 'loja@example.com',
      exportType: 'Permanent',
      upuCode: 'Goods',
      nonDeliveryCase: 'GiveBack',
      services: Object.fromEntries(
        ['EM_2_DIAS', 'PARA_AMANHA', 'EM_2_DIAS_PONTO', 'PARA_AMANHA_PONTO', 'EMS_ECONOMY', 'EMS_INTERNACIONAL'].map(
          (id) => [id, { active: id === 'PARA_AMANHA_PONTO', rates: {} }]
        )
      ),
    },
    secrets: { authenticationId: 'auth-guid-x', userId: 'user-guid-y' },
  };

  const shipSetup = () => {
    const t = setup();
    const { c } = t;
    c.tables[UIDS.variant].find((v: any) => v.id === 10).weight = 0.25;
    const baseRuntime = c.services.EcommerceSettingsService.getRuntime;
    c.services.EcommerceSettingsService.getRuntime = async (id: string) =>
      id === 'ctt-expresso' ? cttRuntime : baseRuntime(id);
    const real = EcommerceShippingService({ strapi: c.strapi } as any);
    c.services.EcommerceShippingService.carrierFor = vi.fn(real.carrierFor);
    c.services.EcommerceShippingService.adapterFor = real.adapterFor;
    c.services.EcommerceCttDocumentService = EcommerceCttDocumentService({ strapi: c.strapi });
    c.services.EcommerceCttHandoverService = EcommerceCttHandoverService({ strapi: c.strapi });
    c.services.EcommerceShipmentService = EcommerceShipmentService({ strapi: c.strapi });
    const bodies: string[] = [];
    const fetch = vi.fn(async (url: string, init: any) => {
      if (!String(url).startsWith('https://ctt.test/Pool/')) throw new Error(`unexpected fetch ${url}`);
      bodies.push(String(init.body));
      return { status: 200, ok: true, text: async () => CREATED } as unknown as Response;
    });
    vi.stubGlobal('fetch', fetch);
    return { ...t, ships: c.services.EcommerceShipmentService, bodies };
  };

  /** An ACTIVE manual shipment of one unit of the order's line. */
  const shipOne = (t: ReturnType<typeof setup>, orderId: number) => {
    const line = t.c.tables[UIDS.orderLine].find((l: any) => l.order === orderId);
    t.c.tables[UIDS.shipment].push({
      // Far from the ids the fake database gives new rows.
      id: 900 + t.c.tables[UIDS.shipment].length,
      order: orderId,
      providerId: 'manual',
      carrierName: 'Manual',
      status: 'ACTIVE',
      deliveryStatus: 'IN_TRANSIT',
      items: { lines: [{ orderLineId: line.id, sku: line.sku, name: line.name, option: null, quantity: 1 }] },
      idempotencyKey: `ship-${orderId}-${t.c.tables[UIDS.shipment].length + 1}`,
    });
    t.row(orderId).fulfillmentStatus = 'PARTIALLY_FULFILLED';
    return line.id as number;
  };

  it('the CTT point goes to the line, the next shipment sends it to CTT; back to DPD needs a new point', async () => {
    const t = shipSetup();
    const { id } = await t.create({ shipping: DPD, pickupPointId: DPD_POINT.id });
    const lineId = shipOne(t, id);
    const dpdDelivery = JSON.stringify({ a: t.row(id).shippingAddress, p: t.row(id).pickupPoint });

    await t.c.editing.addShippingLine(
      id,
      { ...CTT_PONTO, amount: 400, pickupPointId: CTT_POINT.id } as any,
      'user:1',
      'op-ctt-sh-01'
    );
    expect(t.findCttPoint).toHaveBeenLastCalledWith(CTT_POINT.id, { offered: true });
    // The order keeps its address and DPD point (it has shipments); the CTT point is the next one.
    expect(JSON.stringify({ a: t.row(id).shippingAddress, p: t.row(id).pickupPoint })).toBe(dpdDelivery);
    const view = await t.c.orders.get(id);
    expect(view.nextPickupPoint).toMatchObject({ id: CTT_POINT.id, kind: 'CTT', customerAddress });

    // The next shipment goes to that CTT point, never the order's DPD point.
    const order = t.row(id);
    await t.c.payments.addManualPayment(id, { amount: Number(order.total), idempotencyKey: `pay-${id}` }, 'user:1');
    const s = await t.ships.create(
      id,
      {
        lines: [{ orderLineId: lineId, quantity: 1 }],
        method: { mode: 'CARRIER' },
        notifyCustomer: true,
        idempotencyKey: 'ctt-sh-k1',
      },
      'user:1'
    );
    expect(s.status).toBe('ACTIVE');
    expect(t.bodies).toHaveLength(1);
    expect(t.bodies[0]).toContain(`<ctt2:Code>${CTT_POINT.id}</ctt2:Code>`);
    expect(t.bodies[0]).toContain('<ctt1:PTZipCode4>3200</ctt1:PTZipCode4>');
    expect(t.bodies[0]).not.toContain(DPD_POINT.id);
    const rows = t.c.tables[UIDS.shipment];
    expect(rows[rows.length - 1].metadata.pickupPoint).toMatchObject({
      id: CTT_POINT.id,
    });

    // Back to DPD Pickup: the CTT point is no DPD point, so a new one is required.
    expect(
      await issuesOf(t.c.editing.addShippingLine(id, { ...DPD, amount: 400 }, 'user:1', 'op-ctt-sh-02'))
    ).toEqual([{ path: 'pickupPointId', code: 'PICKUP_POINT_REQUIRED' }]);
  });
});
