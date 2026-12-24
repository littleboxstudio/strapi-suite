import { readFileSync } from 'fs';
import { join } from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import EcommerceCttHandoverService, { certificateServices } from '../../../server/src/services/modules/ecommerce/cttHandovers';
import EcommerceCttDocumentService from '../../../server/src/services/modules/ecommerce/cttDocuments';
import EcommerceShipmentService from '../../../server/src/services/modules/ecommerce/shipments';
import EcommerceShippingService from '../../../server/src/services/modules/ecommerce/shipping';
import { __resetEventHandlersForTests } from '../../../server/src/services/modules/ecommerce/events';
import {
  EcommerceCarrierError,
  EcommerceNotFoundError,
  EcommerceValidationError,
} from '../../../server/src/services/modules/ecommerce/errors';
import createController from '../../../server/src/controllers/modules/ecommerce/cttHandovers';
import cttRoutes from '../../../server/src/routes/ecommerce/admin-ctt';
import { ECOMMERCE_PERMISSIONS } from '../../../server/src/services/modules/ecommerce/permissions';
import { setupCommerce, UIDS, type Commerce } from './helpers/commerceSetup';

const fixture = (name: string) => readFileSync(join(__dirname, 'providers', 'fixtures', 'ctt', name), 'utf8');
const CLOSED = fixture('close-para-amanha.response.xml');
const PICKED = fixture('pickup-contextualizada.response.xml');
const CREATED = fixture('create-para-amanha.response.xml');
const FAILURE = fixture('create-failure.response.xml').replace(/CreateShipment/g, 'CloseShipment');
const PDF_BASE64 =
  'JVBERi0xLjQKMSAwIG9iajw8L1R5cGUvQ2F0YWxvZy9QYWdlcyAyIDAgUj4+ZW5kb2JqCjIgMCBvYmo8PC9UeXBlL1BhZ2VzL0tpZHNbXS9Db3VudCAwPj5lbmRvYmoKdHJhaWxlcjw8L1Jvb3QgMSAwIFI+PgolJUVPRgo=';

const allServices = (active: string[]) =>
  Object.fromEntries(
    ['EM_2_DIAS', 'PARA_AMANHA', 'EM_2_DIAS_PONTO', 'PARA_AMANHA_PONTO', 'EMS_ECONOMY', 'EMS_INTERNACIONAL'].map(
      (id) => [id, { active: active.includes(id), rates: {} }]
    )
  );

const cttRuntime = (active = true) => ({
  active,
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
    senderMobile: '910000000',
    senderEmail: 'loja@example.com',
    services: allServices(['EM_2_DIAS', 'PARA_AMANHA']),
  },
  secrets: { authenticationId: 'auth-guid-x', userId: 'user-guid-y' },
});

type Ctt = {
  bodies: { action: string; body: string }[];
  fetch: ReturnType<typeof vi.fn>;
  mode: 'ok' | 'timeout' | 'failure';
  /** Replaces the CloseShipment answer. */
  closeBody?: string;
  /** While set, Close/Pickup answers wait for it (a CTT call in flight). */
  hold: Promise<void> | null;
};

/** CTT stand-in: answers by SOAPAction (Create, Close, NewOfferPickUp). */
const stubCtt = (): Ctt => {
  const ctt: Ctt = { bodies: [], fetch: vi.fn(), mode: 'ok', hold: null };
  ctt.fetch.mockImplementation(async (url: string, init: any) => {
    if (!String(url).startsWith('https://ctt.test/Pool/')) throw new Error(`unexpected fetch ${url}`);
    const action = String(init.headers?.SOAPAction ?? '');
    ctt.bodies.push({ action, body: String(init.body) });
    if (action.includes('CreateShipment')) {
      return { status: 200, ok: true, text: async () => CREATED } as unknown as Response;
    }
    if (ctt.hold) await ctt.hold;
    if (ctt.mode === 'timeout') {
      const err = new Error('The operation was aborted');
      err.name = 'AbortError';
      throw err;
    }
    const body = ctt.mode === 'failure' ? FAILURE : action.includes('NewOfferPickUp') ? PICKED : (ctt.closeBody ?? CLOSED);
    return { status: 200, ok: true, text: async () => body } as unknown as Response;
  });
  vi.stubGlobal('fetch', ctt.fetch);
  return ctt;
};

function setup() {
  const c = setupCommerce();
  const variant = c.tables[UIDS.variant].find((v) => v.id === 10);
  Object.assign(variant, { stock: 50, weight: 0.25, width: 20, height: 10, depth: 30 });
  const state = { runtime: cttRuntime() as any };
  const baseRuntime = c.services.EcommerceSettingsService.getRuntime;
  c.services.EcommerceSettingsService.getRuntime = async (id: string) =>
    id === 'ctt-expresso' ? state.runtime : baseRuntime(id);
  const real = EcommerceShippingService({ strapi: c.strapi } as any);
  c.services.EcommerceShippingService.carrierFor = vi.fn(real.carrierFor);
  c.services.EcommerceShippingService.adapterFor = real.adapterFor;
  c.services.EcommerceCttDocumentService = EcommerceCttDocumentService({ strapi: c.strapi });
  c.services.EcommerceCttHandoverService = EcommerceCttHandoverService({ strapi: c.strapi });
  c.services.EcommerceShipmentService = EcommerceShipmentService({ strapi: c.strapi });
  return { c, handovers: c.services.EcommerceCttHandoverService, state, ctt: stubCtt() };
}

let nextId = 100;
/** A shipment row as the shipment service leaves it (an order and one line of variant 10). */
const seedShipment = (
  c: Commerce,
  over: { status?: string; providerId?: string; serviceId?: string; externalId?: string | null; productCode?: string; quantity?: number } = {}
) => {
  const id = ++nextId;
  const code = over.externalId === undefined ? `DA${id}PT` : over.externalId;
  c.tables[UIDS.order].push({
    id,
    reference: `#${id}`,
    customerSnapshot: { firstName: 'Ana', lastName: 'Silva', email: 'ana@example.pt' },
  });
  c.tables[UIDS.orderLine].push({ id, order: id, variantId: 10, productId: 1, name: 'Shirt', quantity: over.quantity ?? 2 });
  c.tables[UIDS.shipment].push({
    id,
    order: id,
    providerId: over.providerId ?? 'ctt-expresso',
    serviceId: over.serviceId ?? 'EM_2_DIAS',
    carrierName: 'CTT Expresso',
    status: over.status ?? 'ACTIVE',
    externalId: code,
    trackingCode: code,
    items: { lines: [{ orderLineId: id, sku: 'SH-M', name: 'Shirt', option: null, quantity: over.quantity ?? 2 }] },
    metadata: code ? { ctt: { firstObject: code, lastObject: code, productCode: over.productCode ?? 'EMSF057.01' } } : {},
    createdAt: '2026-12-18T10:00:00.000Z',
    idempotencyKey: `k-${id}`,
  });
  return id;
};

const failureOf = async (p: Promise<unknown>): Promise<any> =>
  p.then(
    () => {
      throw new Error('expected a rejection');
    },
    (e) => e
  );
const codesOf = async (p: Promise<unknown>): Promise<string[]> => {
  const err = await failureOf(p);
  if (err instanceof EcommerceValidationError) return err.errors.map((e: any) => e.code);
  if (err instanceof EcommerceCarrierError) return [err.code];
  throw err;
};

const handoverRows = (c: Commerce) => c.tables[UIDS.cttHandover];
const docRows = (c: Commerce) => c.tables[UIDS.cttDocument];

const PICKUP = {
  date: '2099-12-21',
  period: 'ALL_DAY' as const,
  contactName: 'Rita',
  phone: '220000000',
  email: 'loja@example.com',
  heightCm: 30,
  lengthCm: 40,
  widthCm: 20,
};

beforeEach(() => __resetEventHandlersForTests());
afterEach(() => vi.unstubAllGlobals());

describe('listPending', () => {
  it('lists ACTIVE CTT shipments with an object code, excluding handed-over, cancelled and other carriers', async () => {
    const { c, handovers } = setup();
    const a = seedShipment(c);
    const b = seedShipment(c, { serviceId: 'PARA_AMANHA', productCode: 'EMSF056.01' });
    seedShipment(c, { status: 'CANCELLED' });
    seedShipment(c, { status: 'FAILED' });
    seedShipment(c, { externalId: null });
    seedShipment(c, { providerId: 'dpd-portugal', serviceId: 'CLASSIC' });
    const handed = seedShipment(c);
    handoverRows(c).push({ id: 1, kind: 'STORE', shipmentIds: [handed], objectCodes: [`DA${handed}PT`] });

    const { shipments, contact } = await handovers.listPending();
    expect(shipments.map((s: any) => s.id)).toEqual([b, a]);
    expect(shipments.find((s: any) => s.id === a)).toMatchObject({
      orderId: a,
      orderReference: `#${a}`,
      customerName: 'Ana Silva',
      serviceId: 'EM_2_DIAS',
      objectCode: `DA${a}PT`,
      createdAt: '2026-12-18T10:00:00.000Z',
      // 2 × 0.25 kg; the variant's own sizes (cm).
      weightGrams: 500,
      heightCm: 10,
      lengthCm: 30,
      widthCm: 20,
    });
    // The pickup form starts from the sender's contact.
    expect(contact).toEqual({ contactName: 'Rita', phone: '220000000', email: 'loja@example.com' });
  });

  it('flags shipments CTT already moved (closed outside this page, e.g. on the portal) as likely handed over', async () => {
    const { c, handovers } = setup();
    const fresh = seedShipment(c);
    const advised = seedShipment(c);
    const moving = seedShipment(c);
    const delivered = seedShipment(c);
    const rows = c.tables[UIDS.shipment];
    rows.find((r) => r.id === advised).deliveryState = 'PRE_ADVISED';
    rows.find((r) => r.id === moving).deliveryState = 'IN_TRANSIT';
    rows.find((r) => r.id === delivered).deliveryState = 'DELIVERED';
    const { shipments } = await handovers.listPending();
    const flag = (id: number) => shipments.find((s: any) => s.id === id).likelyHandedOver;
    expect(flag(fresh)).toBe(false);
    expect(flag(advised)).toBe(false);
    expect(flag(moving)).toBe(true);
    expect(flag(delivered)).toBe(true);
  });

  it('module inactive → CARRIER_NOT_CONFIGURED', async () => {
    const { handovers, state } = setup();
    state.runtime = cttRuntime(false);
    expect(await codesOf(handovers.listPending())).toEqual(['CARRIER_NOT_CONFIGURED']);
    state.runtime = null;
    expect(await codesOf(handovers.listPending())).toEqual(['CARRIER_NOT_CONFIGURED']);
  });
});

describe('closeAtStore', () => {
  it('sends one Shipment2Close per shipment with SubProductCode from metadata and stores one certificate', async () => {
    const { c, handovers, ctt } = setup();
    const a = seedShipment(c, { productCode: 'EMSF057.01' });
    const b = seedShipment(c, { serviceId: 'PARA_AMANHA', productCode: 'EMSF056.01' });

    const view = await handovers.closeAtStore([a, b], 'user:7');

    expect(ctt.bodies).toHaveLength(1);
    const { action, body } = ctt.bodies[0];
    expect(action).toBe('"http://tempuri.org/ICTTShipmentProviderWS/CloseShipment"');
    const closes = body.match(/<ctt:Shipment2Close>.*?<\/ctt:Shipment2Close>/g)!;
    expect(closes).toHaveLength(2);
    // Grouped by product code.
    expect(closes[0]).toBe(
      `<ctt:Shipment2Close><ctt:FirstObjectCode>DA${b}PT</ctt:FirstObjectCode><ctt:LastObjectCode>DA${b}PT</ctt:LastObjectCode><ctt:SubProductCode>EMSF056.01</ctt:SubProductCode></ctt:Shipment2Close>`
    );
    expect(closes[1]).toContain(`<ctt:FirstObjectCode>DA${a}PT</ctt:FirstObjectCode>`);
    expect(closes[1]).toContain('<ctt:SubProductCode>EMSF057.01</ctt:SubProductCode>');

    expect(handoverRows(c)).toHaveLength(1);
    expect(handoverRows(c)[0]).toMatchObject({
      kind: 'STORE',
      shipmentIds: [b, a],
      objectCodes: [`DA${b}PT`, `DA${a}PT`],
      actor: 'user:7',
    });
    // CTT returns the certificate twice: only the first is kept.
    expect(docRows(c)).toHaveLength(1);
    expect(docRows(c)[0]).toMatchObject({ kind: 'CERTIFICATE', handover: handoverRows(c)[0].id, content: PDF_BASE64 });
    expect(handoverRows(c)[0].status).toBe('DONE');
    expect(view).toMatchObject({ id: handoverRows(c)[0].id, kind: 'STORE', status: 'DONE', certificateAvailable: true, skipped: [] });
    expect(view.certificateIds).toEqual([docRows(c)[0].id]);
    expect(view).toMatchObject({ certificatesIssued: 1, certificatesMissing: 0 });

    expect(await handovers.isHandedOver(a)).toBe(true);
    expect((await handovers.listPending()).shipments).toEqual([]);
  });

  it('ids of which none are pending → CTT_NOTHING_TO_HAND_OVER, CTT not called', async () => {
    const { c, handovers, ctt } = setup();
    const cancelled = seedShipment(c, { status: 'CANCELLED' });
    const handed = seedShipment(c);
    handoverRows(c).push({ id: 1, kind: 'STORE', shipmentIds: [handed], objectCodes: [] });
    expect(await codesOf(handovers.closeAtStore([cancelled, handed, 9999], 'user:1'))).toEqual([
      'CTT_NOTHING_TO_HAND_OVER',
    ]);
    expect(await codesOf(handovers.closeAtStore([], 'user:1'))).toEqual(['CTT_NOTHING_TO_HAND_OVER']);
    expect(ctt.fetch).not.toHaveBeenCalled();
    expect(handoverRows(c)).toHaveLength(1);
  });

  it('a mixed selection sends only the pending ones', async () => {
    const { c, handovers, ctt } = setup();
    const pending = seedShipment(c);
    const cancelled = seedShipment(c, { status: 'CANCELLED' });
    const dpd = seedShipment(c, { providerId: 'dpd-portugal' });
    await handovers.closeAtStore([pending, cancelled, dpd], 'user:1');
    const body = ctt.bodies[0].body;
    expect(body.match(/<ctt:Shipment2Close>/g)).toHaveLength(1);
    expect(body).toContain(`DA${pending}PT`);
    expect(body).not.toContain(`DA${cancelled}PT`);
    expect(handoverRows(c)[0].shipmentIds).toEqual([pending]);
  });

  it('returns the selected ids that were left out as skipped', async () => {
    const { c, handovers } = setup();
    const pending = seedShipment(c);
    const cancelled = seedShipment(c, { status: 'CANCELLED' });
    const view = await handovers.closeAtStore([pending, cancelled, pending], 'user:1');
    expect(view.skipped).toEqual([cancelled]);
  });

  it('a DB failure after CTT Success → CARRIER_RETRY_UNSAFE; the reservation is kept for review', async () => {
    const { c, handovers } = setup();
    const a = seedShipment(c);
    const query = c.strapi.db.query;
    c.strapi.db.query = (uid: string) => {
      const q = query(uid);
      return uid === UIDS.cttHandover
        ? {
            ...q,
            update: async () => {
              throw new Error('db down');
            },
          }
        : q;
    };
    expect(await codesOf(handovers.closeAtStore([a], 'user:1'))).toEqual(['CARRIER_RETRY_UNSAFE']);
    c.strapi.db.query = query;
    expect(handoverRows(c)).toHaveLength(1);
    expect(handoverRows(c)[0].status).toBe('IN_PROGRESS');
    // The certificate was kept, and the shipment is still protected.
    expect(docRows(c)).toHaveLength(1);
    expect(await handovers.isHandedOver(a)).toBe(true);
    expect(c.log.error).toHaveBeenCalledWith(expect.stringContaining('succeeded at CTT, row not finalised (Error)'));
    // Once stale it is listed for review.
    handoverRows(c)[0].createdAt = new Date(Date.now() - 11 * 60_000).toISOString();
    expect((await handovers.listUnresolved()).map((h: any) => h.status)).toEqual(['IN_PROGRESS']);
  });

  it('a CTT failure writes no handover and no document', async () => {
    const { c, handovers, ctt } = setup();
    const a = seedShipment(c);
    ctt.mode = 'failure';
    const err = await failureOf(handovers.closeAtStore([a], 'user:1'));
    expect(err).toBeInstanceOf(EcommerceCarrierError);
    expect(err.code).toBe('CTT_REQUEST_FAILED');
    expect(handoverRows(c)).toHaveLength(0);
    expect(docRows(c)).toHaveLength(0);
    expect(await handovers.isHandedOver(a)).toBe(false);
  });

  it('no answer (uncertain) → UNCERTAIN row, CARRIER_RETRY_UNSAFE; the shipment stays out of pending and the guard holds', async () => {
    const { c, handovers, ctt } = setup();
    const a = seedShipment(c);
    ctt.mode = 'timeout';
    expect(await codesOf(handovers.closeAtStore([a], 'user:1'))).toEqual(['CARRIER_RETRY_UNSAFE']);
    expect(handoverRows(c)).toHaveLength(1);
    expect(handoverRows(c)[0]).toMatchObject({ kind: 'STORE', status: 'UNCERTAIN', shipmentIds: [a] });
    expect(await handovers.isHandedOver(a)).toBe(true);
    expect((await handovers.listPending()).shipments).toEqual([]);
    // Listed for review, not in the history.
    expect((await handovers.listUnresolved()).map((h: any) => h.id)).toEqual([handoverRows(c)[0].id]);
    expect((await handovers.list()).results).toEqual([]);
  });

  it('module inactive → CARRIER_NOT_CONFIGURED, CTT not called', async () => {
    const { c, handovers, ctt, state } = setup();
    const a = seedShipment(c);
    state.runtime = cttRuntime(false);
    expect(await codesOf(handovers.closeAtStore([a], 'user:1'))).toEqual(['CARRIER_NOT_CONFIGURED']);
    expect(await codesOf(handovers.requestPickup([a], PICKUP, 'user:1'))).toEqual(['CARRIER_NOT_CONFIGURED']);
    expect(ctt.fetch).not.toHaveBeenCalled();
  });

  it('integration off: the history, certificates and unresolved handovers stay readable and resolvable (no CTT call)', async () => {
    const { c, handovers, ctt, state } = setup();
    const a = seedShipment(c);
    const b = seedShipment(c);
    const d = seedShipment(c);
    const done = await handovers.closeAtStore([a], 'user:1');
    ctt.mode = 'timeout';
    await failureOf(handovers.closeAtStore([b], 'user:1'));
    await failureOf(handovers.closeAtStore([d], 'user:1'));
    ctt.mode = 'ok';
    const calls = ctt.fetch.mock.calls.length;
    const [u1, u2] = handoverRows(c).filter((h) => h.status === 'UNCERTAIN').map((h) => h.id);

    for (const off of [cttRuntime(false), null]) {
      state.runtime = off;
      expect((await handovers.list()).results.map((h: any) => h.id)).toEqual([done.id]);
      expect((await handovers.certificate(done.id)).content.toString('base64')).toBe(PDF_BASE64);
      expect((await handovers.listUnresolved()).map((h: any) => h.id).sort()).toEqual([u1, u2].filter((id) => handoverRows(c).some((h) => h.id === id && h.status === 'UNCERTAIN')).sort());
    }
    expect(await handovers.confirm(u1, 'user:2')).toMatchObject({ id: u1, status: 'DONE' });
    expect(await handovers.release(u2, 'user:2')).toEqual({ id: u2, shipmentIds: [d] });
    expect(await handovers.isHandedOver(d)).toBe(false);
    expect(ctt.fetch.mock.calls.length).toBe(calls);
    // Pending and the CTT writes stay gated.
    expect(await codesOf(handovers.listPending())).toEqual(['CARRIER_NOT_CONFIGURED']);
  });
});

describe('requestPickup', () => {
  it('sends NewOfferPickUp with the objects, no period (all day), and stores the handover and certificate', async () => {
    const { c, handovers, ctt } = setup();
    const a = seedShipment(c);
    const b = seedShipment(c);
    const view = await handovers.requestPickup([a, b], PICKUP, 'user:3');

    expect(ctt.bodies).toHaveLength(1);
    const { action, body } = ctt.bodies[0];
    expect(action).toBe('"http://tempuri.org/IRecolhasWS/NewOfferPickUp"');
    expect(body).not.toContain('PickUpPeriod');
    // The reservation exists before CTT is called: its id is the reference.
    expect(body).toContain(`<ctt3:ClientRef>LB-PCK-${handoverRows(c)[0].id}</ctt3:ClientRef>`);
    expect(body).toContain('<ctt3:Date>2099-12-21</ctt3:Date>');
    expect(body).toContain(`<arr:string>DA${a}PT</arr:string><arr:string>DA${b}PT</arr:string>`);
    expect(body).toContain('<ctt3:CP4>4000</ctt3:CP4>');
    expect(body).toContain('<ctt3:ClientID>0000000001</ctt3:ClientID>');

    expect(handoverRows(c)).toHaveLength(1);
    expect(handoverRows(c)[0]).toMatchObject({
      kind: 'PICKUP',
      shipmentIds: [a, b],
      objectCodes: [`DA${a}PT`, `DA${b}PT`],
      pickupId: '35837/26',
      pickupDate: '2099-12-21',
      pickupPeriod: 'ALL_DAY',
      proposedDate: null,
      actor: 'user:3',
    });
    expect(docRows(c)).toHaveLength(1);
    expect(view).toMatchObject({ kind: 'PICKUP', pickupId: '35837/26', certificateAvailable: true });
    expect(await handovers.isHandedOver(b)).toBe(true);
  });

  it('NewPickUpDate is stored as proposedDate', async () => {
    const { c, handovers, ctt } = setup();
    const a = seedShipment(c);
    ctt.fetch.mockImplementationOnce(async (_url: string, init: any) => {
      ctt.bodies.push({ action: String(init.headers?.SOAPAction), body: String(init.body) });
      const xml = PICKED.replace('<a:NewPickUpDate i:nil="true"/>', '<a:NewPickUpDate>2099-12-22T00:00:00</a:NewPickUpDate>');
      return { status: 200, ok: true, text: async () => xml } as unknown as Response;
    });
    const view = await handovers.requestPickup([a], PICKUP, 'user:1');
    expect(handoverRows(c)[0].proposedDate).toBe('2099-12-22');
    expect(view.proposedDate).toBe('2099-12-22');
  });

  it('a CTT failure writes no handover', async () => {
    const { c, handovers, ctt } = setup();
    const a = seedShipment(c);
    ctt.fetch.mockImplementationOnce(async () => {
      const xml = PICKED.replace('<a:Status>Success</a:Status>', '<a:Status>Failure</a:Status>');
      return { status: 200, ok: true, text: async () => xml } as unknown as Response;
    });
    expect(await codesOf(handovers.requestPickup([a], PICKUP, 'user:1'))).toEqual(['CTT_REQUEST_FAILED']);
    expect(handoverRows(c)).toHaveLength(0);
    expect(docRows(c)).toHaveLength(0);
  });

  it('no answer (uncertain) → CARRIER_RETRY_UNSAFE and an UNCERTAIN row (no second pickup on a retry)', async () => {
    const { c, handovers, ctt } = setup();
    const a = seedShipment(c);
    ctt.mode = 'timeout';
    expect(await codesOf(handovers.requestPickup([a], PICKUP, 'user:1'))).toEqual(['CARRIER_RETRY_UNSAFE']);
    expect(handoverRows(c)).toHaveLength(1);
    expect(handoverRows(c)[0]).toMatchObject({ kind: 'PICKUP', status: 'UNCERTAIN' });
    ctt.mode = 'ok';
    expect(await codesOf(handovers.requestPickup([a], PICKUP, 'user:1'))).toEqual(['CTT_NOTHING_TO_HAND_OVER']);
    expect(ctt.bodies).toHaveLength(1);
  });

  it('a multi-parcel shipment (first ≠ last object) is refused: CTT_MULTI_PARCEL_PICKUP naming it, nothing reserved', async () => {
    const { c, handovers, ctt } = setup();
    const single = seedShipment(c);
    const multi = seedShipment(c);
    c.tables[UIDS.shipment].find((r) => r.id === multi).metadata.ctt.lastObject = `DA${multi}XPT`;
    const err = await failureOf(handovers.requestPickup([single, multi], PICKUP, 'user:1'));
    expect(err).toBeInstanceOf(EcommerceCarrierError);
    expect(err.code).toBe('CTT_MULTI_PARCEL_PICKUP');
    expect(err.details).toEqual([{ shipmentId: multi, objectCode: `DA${multi}PT`, lastObjectCode: `DA${multi}XPT` }]);
    expect(handoverRows(c)).toHaveLength(0);
    expect(ctt.fetch).not.toHaveBeenCalled();
    // A close sends first and last: unaffected.
    await handovers.closeAtStore([multi], 'user:1');
    expect(ctt.bodies[0].body).toContain(`<ctt:LastObjectCode>DA${multi}XPT</ctt:LastObjectCode>`);
  });

  it('none pending → CTT_NOTHING_TO_HAND_OVER; a mixed selection sends only the pending ones', async () => {
    const { c, handovers, ctt } = setup();
    const cancelled = seedShipment(c, { status: 'CANCELLED' });
    expect(await codesOf(handovers.requestPickup([cancelled], PICKUP, 'user:1'))).toEqual(['CTT_NOTHING_TO_HAND_OVER']);
    expect(ctt.fetch).not.toHaveBeenCalled();
    const pending = seedShipment(c);
    await handovers.requestPickup([cancelled, pending], PICKUP, 'user:1');
    expect(ctt.bodies[0].body).toContain(`<arr:string>DA${pending}PT</arr:string></ctt3:ShipmentList>`);
    expect(ctt.bodies[0].body).not.toContain(`DA${cancelled}PT`);
  });

  it('validates the input before CTT is called', async () => {
    const { c, handovers, ctt } = setup();
    const a = seedShipment(c);
    const bad = { ...PICKUP, date: '2020-01-01', period: '07-09', heightCm: 0, contactName: ' ', phone: '' };
    const err = await failureOf(handovers.requestPickup([a], bad as any, 'user:1'));
    expect(err).toBeInstanceOf(EcommerceValidationError);
    expect(err.errors.map((e: any) => e.path).sort()).toEqual(['contactName', 'date', 'heightCm', 'period', 'phone']);
    expect(ctt.fetch).not.toHaveBeenCalled();
  });

  it('a pickup without a period is for the whole day (09:00–19:00)', async () => {
    const { c, handovers, ctt } = setup();
    const a = seedShipment(c);
    const { period: _period, ...noPeriod } = PICKUP;
    await handovers.requestPickup([a], noPeriod as any, 'user:1');
    expect(ctt.bodies[0].body).not.toContain('PickUpPeriod');
    expect(handoverRows(c)[0].pickupPeriod).toBe('ALL_DAY');
  });
});

describe('several certificates (one per product)', () => {
  const pdf = (n: number) => Buffer.from(`%PDF-1.4 certificado produto ${n}`).toString('base64');
  /** CTT sandbox, 2026-12-18: a close of 4 products → 8 Files named CA1, 4 distinct, each twice. */
  const closeOf = (products: number[]) =>
    CLOSED.replace(
      /<a:DocumentsList>[\s\S]*<\/a:DocumentsList>/,
      `<a:DocumentsList>${products
        .flatMap((n) => [n, n])
        .map((n) => `<a:DocumentData><a:File>${pdf(n)}</a:File><a:FileName>CA1</a:FileName></a:DocumentData>`)
        .join('')}</a:DocumentsList>`
    );

  it('a close with 8 Files / 4 distinct stores 4 certificates; each downloads, scoped by handover', async () => {
    const { c, handovers, ctt } = setup();
    const ids = [1, 2, 3, 4].map((i) => seedShipment(c, { productCode: `EMSF00${i}.01` }));
    ctt.closeBody = closeOf([1, 2, 3, 4]);
    const view = await handovers.closeAtStore(ids, 'user:1');
    const hid = handoverRows(c)[0].id;

    expect(docRows(c)).toHaveLength(4);
    expect(docRows(c).map((d) => d.content)).toEqual([1, 2, 3, 4].map(pdf));
    expect(docRows(c).every((d) => d.kind === 'CERTIFICATE' && d.handover === hid)).toBe(true);
    expect(view.certificateAvailable).toBe(true);
    expect(view.certificateIds).toEqual(docRows(c).map((d) => d.id));
    expect((await handovers.list()).results[0].certificateIds).toEqual(view.certificateIds);

    for (const [i, docId] of view.certificateIds.entries()) {
      const doc = await handovers.certificate(hid, docId);
      expect(doc.content.toString('base64')).toBe(pdf(i + 1));
      expect(doc.filename).toBe(`ctt-certificado-${hid}-${i + 1}.pdf`);
    }
    // Without a document: the first one.
    expect((await handovers.certificate(hid)).content.toString('base64')).toBe(pdf(1));

    // Another handover's certificate is not reachable through this one.
    const other = seedShipment(c);
    ctt.closeBody = closeOf([9]);
    const second = await handovers.closeAtStore([other], 'user:1');
    expect(second.certificateIds).toHaveLength(1);
    expect((await handovers.certificate(second.id)).filename).toBe(`ctt-certificado-${second.id}.pdf`);
    await expect(handovers.certificate(hid, second.certificateIds[0])).rejects.toBeInstanceOf(EcommerceNotFoundError);
    await expect(handovers.certificate(second.id, view.certificateIds[0])).rejects.toBeInstanceOf(EcommerceNotFoundError);
  });

  it('each certificate carries the services of its product, in the products\' order (no PDF read)', async () => {
    const { c, handovers, ctt } = setup();
    const ids = [
      seedShipment(c, { serviceId: 'EM_2_DIAS', productCode: 'EMSF057.01' }),
      seedShipment(c, { serviceId: 'PARA_AMANHA', productCode: 'EMSF056.01' }),
      seedShipment(c, { serviceId: 'EM_2_DIAS_PONTO', productCode: 'EMSF057.01' }),
      seedShipment(c, { serviceId: 'PARA_AMANHA', productCode: 'EMSF056.01' }),
    ];
    ctt.closeBody = closeOf([1, 2]);
    const view = await handovers.closeAtStore(ids, 'user:1');
    // The close sends EMSF056.01 before EMSF057.01: CTT answers in that order.
    expect(view.certificates.map((x) => x.serviceIds)).toEqual([['PARA_AMANHA'], ['EM_2_DIAS', 'EM_2_DIAS_PONTO']]);
    expect(view.certificates.map((x) => x.id)).toEqual(view.certificateIds);
    expect(docRows(c).map((d) => d.services)).toEqual([['PARA_AMANHA'], ['EM_2_DIAS', 'EM_2_DIAS_PONTO']]);
    expect((await handovers.list()).results[0].certificates).toEqual(view.certificates);
  });

  it('more or fewer certificates than products → the services are unknown (numbered in the admin)', async () => {
    const { c, handovers, ctt } = setup();
    const ids = [seedShipment(c, { productCode: 'EMSF057.01' }), seedShipment(c, { productCode: 'EMSF056.01' })];
    ctt.closeBody = closeOf([1, 2, 3]);
    const view = await handovers.closeAtStore(ids, 'user:1');
    expect(view.certificates.map((x) => x.serviceIds)).toEqual([[], [], []]);
  });

  it('a certificate that cannot be stored is counted: issued 4, missing 1, the other 3 downloadable', async () => {
    const { c, handovers, ctt } = setup();
    const ids = [1, 2, 3, 4].map((i) => seedShipment(c, { productCode: `EMSF00${i}.01` }));
    ctt.closeBody = closeOf([1, 2, 3, 4]);
    const docs = c.services.EcommerceCttDocumentService;
    const save = docs.save;
    let calls = 0;
    docs.save = async (input: any) => {
      if (++calls === 2) throw new Error('db down');
      return save(input);
    };
    const view = await handovers.closeAtStore(ids, 'user:1');
    docs.save = save;
    expect(view).toMatchObject({ status: 'DONE', certificatesIssued: 4, certificatesMissing: 1 });
    expect(view.certificateIds).toHaveLength(3);
    expect(docRows(c).map((d) => d.content)).toEqual([1, 3, 4].map(pdf));
  });

  it('every certificate stored → issued = stored, none missing', async () => {
    const { c, handovers, ctt } = setup();
    ctt.closeBody = closeOf([1, 2]);
    const view = await handovers.closeAtStore([seedShipment(c), seedShipment(c)], 'user:1');
    expect(view).toMatchObject({ certificatesIssued: 2, certificatesMissing: 0 });
  });

  it('release deletes every certificate of the handover (and only its own)', async () => {
    const { c, handovers, ctt } = setup();
    const keep = seedShipment(c);
    await handovers.closeAtStore([keep], 'user:1');
    const a = seedShipment(c);
    ctt.mode = 'timeout';
    await failureOf(handovers.closeAtStore([a], 'user:1'));
    ctt.mode = 'ok';
    const id = handoverRows(c).find((h) => h.status === 'UNCERTAIN').id;
    docRows(c).push(
      { id: 91, kind: 'CERTIFICATE', filename: 'a.pdf', content: 'eA==', handover: id },
      { id: 92, kind: 'CERTIFICATE', filename: 'b.pdf', content: 'eQ==', handover: id },
      { id: 93, kind: 'CERTIFICATE', filename: 'c.pdf', content: 'eg==', handover: id }
    );
    expect((await handovers.listUnresolved())[0].certificateIds).toEqual([91, 92, 93]);
    await handovers.release(id, 'user:9');
    expect(docRows(c)).toHaveLength(1);
    expect(docRows(c)[0].handover).not.toBe(id);
  });
});

describe('list and certificate', () => {
  it('lists handovers newest first with their certificate flag; the certificate downloads as a PDF', async () => {
    const { c, handovers } = setup();
    const a = seedShipment(c);
    const b = seedShipment(c);
    await handovers.closeAtStore([a], 'user:1');
    await handovers.requestPickup([b], PICKUP, 'user:1');
    const { results, pagination } = await handovers.list({ page: 1, pageSize: 20 });
    expect(results.map((h: any) => h.kind)).toEqual(['PICKUP', 'STORE']);
    expect(results[0]).not.toHaveProperty('content');
    expect(pagination).toMatchObject({ page: 1, total: 2 });

    const doc = await handovers.certificate(results[1].id);
    expect(doc.filename).toBe(`ctt-certificado-${results[1].id}.pdf`);
    expect(doc.content.toString('base64')).toBe(PDF_BASE64);
    await expect(handovers.certificate(999)).rejects.toBeInstanceOf(EcommerceNotFoundError);
  });
});

describe('confirm and release (unresolved handovers)', () => {
  const uncertain = async () => {
    const env = setup();
    const a = seedShipment(env.c);
    env.ctt.mode = 'timeout';
    await failureOf(env.handovers.closeAtStore([a], 'user:1'));
    env.ctt.mode = 'ok';
    return { ...env, a, id: handoverRows(env.c)[0].id as number };
  };

  it('confirm → DONE with the actor recorded, no certificate; it moves to the history', async () => {
    const { c, handovers, a, id } = await uncertain();
    const view = await handovers.confirm(id, 'user:9');
    expect(view).toMatchObject({ id, status: 'DONE', resolvedBy: 'user:9', certificateAvailable: false });
    expect(handoverRows(c)[0]).toMatchObject({ status: 'DONE', resolvedBy: 'user:9' });
    expect(await handovers.isHandedOver(a)).toBe(true);
    expect((await handovers.list()).results.map((h: any) => h.id)).toEqual([id]);
    expect(await handovers.listUnresolved()).toEqual([]);
  });

  it('release → the row is deleted and the shipments are pending again', async () => {
    const { c, handovers, a, id } = await uncertain();
    expect(await handovers.release(id, 'user:9')).toEqual({ id, shipmentIds: [a] });
    expect(handoverRows(c)).toHaveLength(0);
    expect(await handovers.isHandedOver(a)).toBe(false);
    expect((await handovers.listPending()).shipments.map((s: any) => s.id)).toEqual([a]);
  });

  it('release deletes the certificate copies with the row, in one transaction', async () => {
    const { c, handovers, a, id } = await uncertain();
    docRows(c).push({ id: 90, kind: 'CERTIFICATE', filename: 'x.pdf', content: 'eA==', handover: id });
    const query = c.strapi.db.query;
    c.strapi.db.query = (uid: string) => {
      const q = query(uid);
      return uid === UIDS.cttHandover
        ? {
            ...q,
            deleteMany: async () => {
              throw new Error('db down');
            },
          }
        : q;
    };
    await expect(handovers.release(id, 'user:9')).rejects.toThrow('db down');
    c.strapi.db.query = query;
    // Rolled back: neither the row nor its certificate is gone.
    expect(handoverRows(c)).toHaveLength(1);
    expect(docRows(c).map((d) => d.id)).toEqual([90]);
    expect(await handovers.isHandedOver(a)).toBe(true);
    await handovers.release(id, 'user:9');
    expect(docRows(c)).toHaveLength(0);
  });

  it('a DONE or a fresh IN_PROGRESS handover cannot be confirmed or released', async () => {
    const { c, handovers, id } = await uncertain();
    await handovers.confirm(id, 'user:9');
    expect(await codesOf(handovers.release(id, 'user:9'))).toEqual(['CTT_HANDOVER_STATE_CHANGED']);
    const b = seedShipment(c);
    handoverRows(c).push({ id: 50, kind: 'STORE', status: 'IN_PROGRESS', shipmentIds: [b], objectCodes: [], createdAt: new Date().toISOString() });
    expect(await codesOf(handovers.confirm(50, 'user:9'))).toEqual(['CTT_HANDOVER_STATE_CHANGED']);
    expect(await handovers.listUnresolved()).toEqual([]);
    await expect(handovers.release(999, 'user:9')).rejects.toBeInstanceOf(EcommerceNotFoundError);
  });
});

/** A paid CTT order and its CTT shipment, created through the shipment service. */
const realShipment = async (c: Commerce, key: string) => {
  const address = { firstName: 'Ana', lastName: 'Silva', line1: 'Rua A 1', postalCode: '1000-001', city: 'Lisboa', country: 'PT' };
  const order = await c.orders.create(
    {
      customer: { firstName: 'Ana', lastName: 'Silva', email: 'ana@example.pt', phone: '912000111' },
      shippingAddress: address,
      billingAddress: address,
      locale: 'en',
      lines: [{ variantId: 10, quantity: 1 }],
      shipping: { providerId: 'ctt-expresso', serviceId: 'EM_2_DIAS' },
    },
    { actor: 'user:1', source: 'admin' }
  );
  await c.payments.addManualPayment(order.id, { amount: 2500, idempotencyKey: `pay-${order.id}` }, 'user:1');
  const lineId = c.tables[UIDS.orderLine].find((l) => l.order === order.id).id as number;
  const ships = c.services.EcommerceShipmentService;
  const s = await ships.create(
    order.id,
    { lines: [{ orderLineId: lineId, quantity: 1 }], method: { mode: 'CARRIER' }, notifyCustomer: true, idempotencyKey: key },
    'user:1'
  );
  return { ships, shipmentId: s.id as number, orderId: order.id as number };
};

describe('cancel guard (Review Focus 3)', () => {
  it('a CTT shipment handed over at the store cannot be cancelled → CTT_SHIPMENT_CLOSED', async () => {
    const { c, handovers } = setup();
    const order = await c.orders.create(
      {
        customer: { firstName: 'Ana', lastName: 'Silva', email: 'ana@example.pt', phone: '912000111' },
        shippingAddress: { firstName: 'Ana', lastName: 'Silva', line1: 'Rua A 1', postalCode: '1000-001', city: 'Lisboa', country: 'PT' },
        billingAddress: { firstName: 'Ana', lastName: 'Silva', line1: 'Rua A 1', postalCode: '1000-001', city: 'Lisboa', country: 'PT' },
        locale: 'en',
        lines: [{ variantId: 10, quantity: 1 }],
        shipping: { providerId: 'ctt-expresso', serviceId: 'EM_2_DIAS' },
      },
      { actor: 'user:1', source: 'admin' }
    );
    await c.payments.addManualPayment(order.id, { amount: 2500, idempotencyKey: `pay-${order.id}` }, 'user:1');
    const lineId = c.tables[UIDS.orderLine].find((l) => l.order === order.id).id as number;
    const ships = c.services.EcommerceShipmentService;
    const s = await ships.create(
      order.id,
      { lines: [{ orderLineId: lineId, quantity: 1 }], method: { mode: 'CARRIER' }, notifyCustomer: true, idempotencyKey: 'k1' },
      'user:1'
    );
    await handovers.closeAtStore([s.id], 'user:1');
    expect(await codesOf(ships.cancel(s.id, {}, 'user:1'))).toEqual(['CTT_SHIPMENT_CLOSED']);
    expect(c.tables[UIDS.shipment].find((r) => r.id === s.id).status).toBe('ACTIVE');
  });

  it('a cancel while the close waits on CTT is refused, and the close completes', async () => {
    const { c, handovers, ctt } = setup();
    const { ships, shipmentId } = await realShipment(c, 'k1');
    let answer!: () => void;
    ctt.hold = new Promise<void>((resolve) => (answer = resolve));
    const closing = handovers.closeAtStore([shipmentId], 'user:1');
    await vi.waitFor(() => expect(ctt.bodies.some((b) => b.action.includes('CloseShipment'))).toBe(true));
    // The reservation is committed before CTT is called.
    expect(handoverRows(c)[0]).toMatchObject({ status: 'IN_PROGRESS', shipmentIds: [shipmentId] });
    expect(await codesOf(ships.cancel(shipmentId, {}, 'user:1'))).toEqual(['CTT_SHIPMENT_CLOSED']);
    answer();
    expect(await closing).toMatchObject({ status: 'DONE', shipmentIds: [shipmentId] });
    expect(c.tables[UIDS.shipment].find((r) => r.id === shipmentId).status).toBe('ACTIVE');
  });

  it('a shipment cancelled before the reservation is left out of the close', async () => {
    const { c, handovers, ctt } = setup();
    const first = await realShipment(c, 'k1');
    const second = await realShipment(c, 'k2');
    await first.ships.cancel(first.shipmentId, {}, 'user:1');
    const view = await handovers.closeAtStore([first.shipmentId, second.shipmentId], 'user:1');
    expect(view.shipmentIds).toEqual([second.shipmentId]);
    expect(view.skipped).toEqual([first.shipmentId]);
    expect(ctt.bodies.filter((b) => b.action.includes('CloseShipment'))[0].body.match(/<ctt:Shipment2Close>/g)).toHaveLength(1);
  });

  it('a handover committed between the cancel\'s two transactions → refused under the second lock, shipment still ACTIVE', async () => {
    const { c } = setup();
    const { ships, shipmentId } = await realShipment(c, 'k1');
    const isHandedOver = vi.spyOn(c.services.EcommerceCttHandoverService, 'isHandedOver');
    // `adapterFor` runs between the two transactions of the cancel: the reservation (and its CTT
    // Success) "commits" right there, after the first check passed.
    const adapterFor = c.services.EcommerceShippingService.adapterFor;
    c.services.EcommerceShippingService.adapterFor = (providerId: string) => {
      if (isHandedOver.mock.calls.length === 1 && !handoverRows(c).length) {
        handoverRows(c).push({ id: 70, kind: 'STORE', status: 'DONE', shipmentIds: [shipmentId], objectCodes: [], createdAt: new Date().toISOString() });
      }
      return adapterFor(providerId);
    };
    expect(await codesOf(ships.cancel(shipmentId, {}, 'user:1'))).toEqual(['CTT_SHIPMENT_CLOSED']);
    expect(isHandedOver).toHaveBeenCalledTimes(2);
    expect(c.tables[UIDS.shipment].find((r) => r.id === shipmentId)).toMatchObject({ status: 'ACTIVE' });
    expect(c.tables[UIDS.shipmentEvent].some((e) => e.type === 'CANCELLED')).toBe(false);
  });

  it('inside the reservation transaction the order locks come before any shipment or handover read', async () => {
    const { c, handovers } = setup();
    const first = await realShipment(c, 'k1');
    const second = await realShipment(c, 'k2');
    const steps: string[] = [];
    const inTx = () => c.db.inTransaction();
    const lockOrder = c.services.EcommerceOrderService.lockOrder;
    c.services.EcommerceOrderService.lockOrder = async (id: number) => {
      if (inTx()) steps.push(`lock:${id}`);
      return lockOrder(id);
    };
    const query = c.strapi.db.query;
    c.strapi.db.query = (uid: string) => {
      const q = query(uid);
      const tag = uid === UIDS.shipment ? 'shipment' : uid === UIDS.cttHandover ? 'handover' : null;
      if (!tag) return q;
      const wrap = (name: string) => async (args: any) => {
        if (inTx()) steps.push(`${name}:${tag}`);
        return (q as any)[name](args);
      };
      return { ...q, findMany: wrap('findMany'), findOne: wrap('findOne'), count: wrap('count') };
    };
    await handovers.closeAtStore([second.shipmentId, first.shipmentId], 'user:1');
    c.strapi.db.query = query;
    const lastLock = steps.map((x) => x.startsWith('lock:')).lastIndexOf(true);
    const firstRead = steps.findIndex((x) => !x.startsWith('lock:'));
    expect(steps.slice(0, 2)).toEqual([`lock:${first.orderId}`, `lock:${second.orderId}`]);
    expect(firstRead).toBeGreaterThan(lastLock);
  });

  it('the reservation takes the order locks in ascending order id', async () => {
    const { c, handovers } = setup();
    const first = await realShipment(c, 'k1');
    const second = await realShipment(c, 'k2');
    const lock = vi.spyOn(c.services.EcommerceOrderService, 'lockOrder');
    await handovers.closeAtStore([second.shipmentId, first.shipmentId], 'user:1');
    expect(lock.mock.calls.map((call) => call[0])).toEqual([first.orderId, second.orderId]);
  });
});

describe('routes and controller', () => {
  const byPath = (method: string, path: string) =>
    (cttRoutes as any[]).find((r) => r.method === method && r.path === `/admin/ecommerce/ctt/handovers${path}`);

  it('every route needs orders.manage and the module middleware', () => {
    const expected: [string, string, string][] = [
      ['GET', '/status', 'status'],
      ['GET', '/pending', 'pending'],
      ['GET', '', 'list'],
      ['POST', '/close', 'close'],
      ['POST', '/pickup', 'pickup'],
      ['GET', '/unresolved', 'unresolved'],
      ['POST', '/:id/confirm', 'confirm'],
      ['POST', '/:id/release', 'release'],
      ['GET', '/:id/certificate', 'certificate'],
    ];
    for (const [method, path, handler] of expected) {
      const r = byPath(method, path);
      expect(r, `${method} ${path}`).toBeDefined();
      expect(r.handler).toBe(`EcommerceCttHandoverController.${handler}`);
      expect(r.config.policies[1].config.actions).toEqual([ECOMMERCE_PERMISSIONS.ordersManage]);
      expect(r.config.middlewares).toEqual(['plugin::littlebox-strapi-suite.check-module-is-active']);
    }
    expect(cttRoutes).toHaveLength(expected.length);
  });

  const ctxOf = (over: any = {}) => {
    const ctx: any = {
      state: { user: { id: 4 } },
      params: {},
      query: {},
      request: { body: {} },
      set: vi.fn(),
      badRequest: vi.fn((message: string, details: any) => {
        ctx.status = 400;
        ctx.body = { message, details };
      }),
      notFound: vi.fn((message: string) => {
        ctx.status = 404;
        ctx.body = { message };
      }),
      ...over,
    };
    return ctx;
  };

  const controllerWith = (svc: any) =>
    createController({ strapi: { plugin: () => ({ service: () => svc }) } as any });

  it('close parses the ids and passes the actor', async () => {
    const svc = { closeAtStore: vi.fn(async () => ({ id: 1 })) };
    const ctx = ctxOf({ request: { body: { shipmentIds: [3, 4] } } });
    await controllerWith(svc).close(ctx);
    expect(svc.closeAtStore).toHaveBeenCalledWith([3, 4], 'user:4');
    expect(ctx.body).toEqual({ id: 1 });
  });

  it('close refuses ids that are not positive integers', async () => {
    const svc = { closeAtStore: vi.fn() };
    const ctx = ctxOf({ request: { body: { shipmentIds: ['x'] } } });
    await controllerWith(svc).close(ctx);
    expect(ctx.status).toBe(400);
    expect(svc.closeAtStore).not.toHaveBeenCalled();
  });

  it('pickup passes the form through; CTT_NOTHING_TO_HAND_OVER comes back with its code', async () => {
    const svc = {
      requestPickup: vi.fn(async () => {
        throw new EcommerceValidationError('Invalid handover', [
          { path: 'shipmentIds', code: 'CTT_NOTHING_TO_HAND_OVER' },
        ]);
      }),
    };
    const ctx = ctxOf({ request: { body: { shipmentIds: [3], ...PICKUP } } });
    await controllerWith(svc).pickup(ctx);
    expect(svc.requestPickup).toHaveBeenCalledWith([3], PICKUP, 'user:4');
    expect(ctx.status).toBe(400);
    expect(ctx.body.details.code).toBe('CTT_NOTHING_TO_HAND_OVER');
  });

  it('certificate sends a private PDF', async () => {
    const svc = { certificate: vi.fn(async () => ({ filename: 'ctt-certificado-2.pdf', content: Buffer.from('x') })) };
    const ctx = ctxOf({ params: { id: '2' } });
    await controllerWith(svc).certificate(ctx);
    expect(svc.certificate).toHaveBeenCalledWith(2, undefined);
    const one = ctxOf({ params: { id: '2' }, query: { document: '17' } });
    await controllerWith(svc).certificate(one);
    expect(svc.certificate).toHaveBeenLastCalledWith(2, 17);
    const bad = ctxOf({ params: { id: '2' }, query: { document: 'x' } });
    await controllerWith(svc).certificate(bad);
    expect(svc.certificate).toHaveBeenCalledTimes(2);
    expect(ctx.type).toBe('application/pdf');
    expect(ctx.set).toHaveBeenCalledWith('Cache-Control', 'private, no-store');
  });

  it('confirm and release pass the id and the actor', async () => {
    const svc = { confirm: vi.fn(async () => ({ id: 5 })), release: vi.fn(async () => ({ id: 5, shipmentIds: [] })) };
    const ctl = controllerWith(svc);
    await ctl.confirm(ctxOf({ params: { id: '5' } }));
    await ctl.release(ctxOf({ params: { id: '5' } }));
    expect(svc.confirm).toHaveBeenCalledWith(5, 'user:4');
    expect(svc.release).toHaveBeenCalledWith(5, 'user:4');
    const bad = ctxOf({ params: { id: 'x' } });
    await ctl.confirm(bad);
    expect(bad.badRequest).toHaveBeenCalled();
  });

  it('status answers whether the module is active, never failing when it is off', async () => {
    const svc = { isActive: vi.fn(async () => false) };
    const ctx = ctxOf();
    await controllerWith(svc).status(ctx);
    expect(ctx.body).toEqual({ active: false });
  });
});

describe('certificateServices', () => {
  const o = (id: number, product: string, serviceId: string) => ({ id, first: `D${id}`, last: `D${id}`, product, serviceId });
  it('a close: one list per product in request order, services in the CTT order', () => {
    const objects = [o(1, 'A', 'EM_2_DIAS_PONTO'), o(2, 'A', 'EM_2_DIAS'), o(3, 'B', 'EMS_ECONOMY')];
    expect(certificateServices('STORE', objects, 2)).toEqual([['EM_2_DIAS', 'EM_2_DIAS_PONTO'], ['EMS_ECONOMY']]);
  });
  it('a count that does not match the products → unknown', () => {
    expect(certificateServices('STORE', [o(1, 'A', 'EM_2_DIAS')], 2)).toEqual([[], []]);
  });
  it('a pickup: known only with a single product', () => {
    expect(certificateServices('PICKUP', [o(1, 'A', 'EM_2_DIAS'), o(2, 'A', 'EM_2_DIAS')], 1)).toEqual([['EM_2_DIAS']]);
    expect(certificateServices('PICKUP', [o(1, 'A', 'EM_2_DIAS'), o(2, 'B', 'PARA_AMANHA')], 2)).toEqual([[], []]);
  });
});
