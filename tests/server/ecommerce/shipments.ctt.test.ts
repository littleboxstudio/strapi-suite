import { readFileSync } from 'fs';
import { join } from 'path';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import EcommerceShipmentService from '../../../server/src/services/modules/ecommerce/shipments';
import EcommerceShippingService from '../../../server/src/services/modules/ecommerce/shipping';
import EcommerceCttDocumentService from '../../../server/src/services/modules/ecommerce/cttDocuments';
import EcommerceCttHandoverService from '../../../server/src/services/modules/ecommerce/cttHandovers';
import { __resetEventHandlersForTests } from '../../../server/src/services/modules/ecommerce/events';
import {
  EcommerceCarrierError,
  EcommerceValidationError,
} from '../../../server/src/services/modules/ecommerce/errors';
import { setupCommerce, UIDS, type Commerce } from './helpers/commerceSetup';

const fixture = (name: string) =>
  readFileSync(join(__dirname, 'providers', 'fixtures', 'ctt', name), 'utf8');
const CREATED = fixture('create-para-amanha.response.xml');
const FAILURE = fixture('create-failure.response.xml');
const OBJECT = 'DA016349385PT';
const PDF_BASE64 =
  'JVBERi0xLjQKMSAwIG9iajw8L1R5cGUvQ2F0YWxvZy9QYWdlcyAyIDAgUj4+ZW5kb2JqCjIgMCBvYmo8PC9UeXBlL1BhZ2VzL0tpZHNbXS9Db3VudCAwPj5lbmRvYmoKdHJhaWxlcjw8L1Jvb3QgMSAwIFI+PgolJUVPRgo=';
const TRACKING_URL = `https://appserver.ctt.pt/CustomerArea/PublicArea_Detail?ObjectCodeInput=${OBJECT}&SearchInput=${OBJECT}`;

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
    senderEmail: 'loja@example.com',
    exportType: 'Permanent',
    upuCode: 'Goods',
    nonDeliveryCase: 'GiveBack',
    services: allServices(['EM_2_DIAS', 'PARA_AMANHA_PONTO', 'EMS_ECONOMY', 'EMS_INTERNACIONAL']),
  },
  secrets: { authenticationId: 'auth-guid-x', userId: 'user-guid-y' },
});

const address = {
  firstName: 'Ana',
  lastName: 'Silva',
  line1: 'Rua A 1',
  postalCode: '1000-001',
  city: 'Lisboa',
  country: 'PT',
};

const CTT_POINT = {
  id: '8810363',
  name: 'Loja CTT Lousã',
  address: 'Rua Dr. João Santos',
  address2: null,
  postalCode: '3200-999',
  city: 'Lousã',
  country: 'PT',
};

type Ctt = { bodies: string[]; fetch: ReturnType<typeof vi.fn>; mode: 'ok' | 'timeout' | 'failure'; failureBody?: string };

const stubCtt = (): Ctt => {
  const ctt: Ctt = { bodies: [], fetch: vi.fn(), mode: 'ok' };
  ctt.fetch.mockImplementation(async (url: string, init: any) => {
    if (!String(url).startsWith('https://ctt.test/Pool/')) throw new Error(`unexpected fetch ${url}`);
    ctt.bodies.push(String(init.body));
    if (ctt.mode === 'timeout') {
      const err = new Error('The operation was aborted');
      err.name = 'AbortError';
      throw err;
    }
    const body = ctt.mode === 'failure' ? (ctt.failureBody ?? FAILURE) : CREATED;
    return { status: 200, ok: true, text: async () => body } as unknown as Response;
  });
  vi.stubGlobal('fetch', ctt.fetch);
  return ctt;
};

function setup() {
  const c = setupCommerce();
  const variant = c.tables[UIDS.variant].find((v) => v.id === 10);
  variant.stock = 50;
  variant.weight = 0.25; // kilograms
  const state = { runtime: cttRuntime() };
  const baseRuntime = c.services.EcommerceSettingsService.getRuntime;
  c.services.EcommerceSettingsService.getRuntime = async (id: string) =>
    id === 'ctt-expresso' ? state.runtime : baseRuntime(id);
  const real = EcommerceShippingService({ strapi: c.strapi } as any);
  c.services.EcommerceShippingService.carrierFor = vi.fn(real.carrierFor);
  c.services.EcommerceShippingService.adapterFor = real.adapterFor;
  c.services.EcommerceCttDocumentService = EcommerceCttDocumentService({ strapi: c.strapi });
  c.services.EcommerceCttHandoverService = EcommerceCttHandoverService({ strapi: c.strapi });
  c.services.EcommerceShipmentService = EcommerceShipmentService({ strapi: c.strapi });
  // The local CTT point copy (Task 5: point services need an offered point at order creation).
  c.services.EcommerceCttPickupPointService = {
    findPoint: vi.fn(async (id: string) => (id === CTT_POINT.id ? { ...CTT_POINT } : null)),
    search: vi.fn(),
  };
  return { c, ships: c.services.EcommerceShipmentService, state, ctt: stubCtt() };
}

/** A paid CTT order with `quantity` units of variant 10 (product 1, "Shirt"). */
const paidCttOrder = async (c: Commerce, serviceId = 'EM_2_DIAS', quantity = 2) => {
  const order = await c.orders.create(
    {
      customer: { firstName: 'Ana', lastName: 'Silva', email: 'ana@example.pt', phone: '912000111' },
      shippingAddress: address,
      billingAddress: address,
      locale: 'en',
      lines: [{ variantId: 10, quantity }],
      shipping: { providerId: 'ctt-expresso', serviceId },
      ...(serviceId.endsWith('_PONTO') ? { pickupPointId: CTT_POINT.id } : {}),
    },
    { actor: 'user:1', source: 'admin' }
  );
  await c.payments.addManualPayment(
    order.id,
    { amount: quantity * 2000 + 500, idempotencyKey: `pay-${order.id}` },
    'user:1'
  );
  const lineId = c.tables[UIDS.orderLine].find((l) => l.order === order.id).id as number;
  return { id: order.id as number, lineId };
};

/** Sends the order abroad (the store's shipping countries only matter for quotes). */
const shipAbroad = (c: Commerce, orderId: number, country: string, postalCode: string) => {
  const row = c.tables[UIDS.order].find((o) => o.id === orderId);
  row.shippingAddress = { ...address, line1: 'Bahnhofstrasse 1', postalCode, city: 'Zürich', country };
  row.shippingMethod = { ...row.shippingMethod, serviceId: 'EMS_INTERNACIONAL', name: 'EMS International' };
};

const carrier = (lineId: number, quantity: number, key: string, extra: Record<string, unknown> = {}) => ({
  lines: [{ orderLineId: lineId, quantity }],
  method: { mode: 'CARRIER' as const },
  notifyCustomer: true,
  idempotencyKey: key,
  ...extra,
});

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

const rows = (c: Commerce) => c.tables[UIDS.shipment];

beforeEach(() => __resetEventHandlersForTests());
afterEach(() => vi.unstubAllGlobals());

describe('CTT Expresso shipments', () => {
  it('EM_2_DIAS: ACTIVE with the object code, the public URL, the stored guide and the product code in metadata', async () => {
    const { c, ships, ctt } = setup();
    const { id, lineId } = await paidCttOrder(c, 'EM_2_DIAS', 2);
    const s = await ships.create(id, carrier(lineId, 2, 'k1'), 'user:1');

    expect(ctt.bodies).toHaveLength(1);
    const body = ctt.bodies[0];
    expect(body).toContain('<ctt1:SubProductId>EMSF057.01</ctt1:SubProductId>');
    expect(body).toContain(`<ctt1:ClientReference>LB-SHP-${s.id}</ctt1:ClientReference>`);
    // 2 units × 0.25 kg, in grams.
    expect(body).toContain('<ctt1:Weight>500</ctt1:Weight>');
    expect(body).toContain('MultipleHomeDelivery');
    expect(body).toContain('<ctt1:PTZipCode4>1000</ctt1:PTZipCode4>');

    expect(s).toMatchObject({
      status: 'ACTIVE',
      providerId: 'ctt-expresso',
      serviceId: 'EM_2_DIAS',
      trackingCode: OBJECT,
      trackingUrl: TRACKING_URL,
      labelAvailable: true,
    });
    const row = rows(c)[0];
    expect(row.externalId).toBe(OBJECT);
    expect(row.labelRef).toMatch(/^ctt-doc:\d+$/);
    expect(row.metadata).toMatchObject({
      notify: true,
      parcels: 1,
      ctt: { firstObject: OBJECT, lastObject: OBJECT, productCode: 'EMSF057.01' },
    });

    const docs = c.tables[UIDS.cttDocument];
    expect(docs).toHaveLength(1);
    expect(row.labelRef).toBe(`ctt-doc:${docs[0].id}`);
    expect(docs[0]).toMatchObject({ kind: 'GUIDE', filename: `ctt-${OBJECT}.pdf`, shipment: s.id, content: PDF_BASE64 });
    // The private reference and the guide never reach a view.
    expect(s).not.toHaveProperty('labelRef');
    expect(JSON.stringify(await ships.listForOrder(id))).not.toContain(PDF_BASE64);
    expect(JSON.stringify(await c.orders.get(id))).not.toContain('ctt-doc:');
  });

  it('one parcel per shipment: parcels sent for a CTT shipment are ignored (Quantity 1, metadata 1)', async () => {
    const { c, ships, ctt } = setup();
    const { id, lineId } = await paidCttOrder(c, 'EM_2_DIAS', 2);
    await ships.create(id, carrier(lineId, 2, 'k1', { parcels: 3 }), 'user:1');

    // CTT production creates objects volume by volume (several per shipment is a paid service).
    expect(ctt.bodies[0]).toContain('<ctt1:Quantity>1</ctt1:Quantity>');
    expect(ctt.bodies[0]).not.toContain('<ctt1:Quantity>3</ctt1:Quantity>');
    expect(rows(c)[0].metadata).toMatchObject({ parcels: 1 });
  });

  it('getLabel returns the stored PDF without calling CTT', async () => {
    const { c, ships, ctt } = setup();
    const { id, lineId } = await paidCttOrder(c);
    const s = await ships.create(id, carrier(lineId, 1, 'k1'), 'user:1');
    const calls = ctt.fetch.mock.calls.length;

    const label = await ships.getLabel(s.id);
    expect(label.filename).toBe(`ctt-${OBJECT}.pdf`);
    expect(label.content.equals(Buffer.from(PDF_BASE64, 'base64'))).toBe(true);
    expect(label.content.subarray(0, 5).toString()).toBe('%PDF-');
    expect(ctt.fetch.mock.calls.length).toBe(calls);
  });

  it('getLabel of a shipment whose guide is gone is CARRIER_REQUEST_FAILED', async () => {
    const { c, ships } = setup();
    const { id, lineId } = await paidCttOrder(c);
    const s = await ships.create(id, carrier(lineId, 1, 'k1'), 'user:1');
    c.tables[UIDS.cttDocument].length = 0;
    expect(await codesOf(ships.getLabel(s.id))).toEqual(['CARRIER_REQUEST_FAILED']);
  });

  it("getLabel reads only this shipment's guide: another shipment's document is CARRIER_REQUEST_FAILED", async () => {
    const { c, ships } = setup();
    const { id, lineId } = await paidCttOrder(c, 'EM_2_DIAS', 2);
    const a = await ships.create(id, carrier(lineId, 1, 'k1'), 'user:1');
    const b = await ships.create(id, carrier(lineId, 1, 'k2'), 'user:1');
    const rowA = rows(c).find((r) => r.id === a.id);
    const rowB = rows(c).find((r) => r.id === b.id);
    // B's labelRef pointing at A's guide (or at a certificate) is refused.
    rowB.labelRef = rowA.labelRef;
    expect(await codesOf(ships.getLabel(b.id))).toEqual(['CARRIER_REQUEST_FAILED']);
    const docA = c.tables[UIDS.cttDocument].find((d) => `ctt-doc:${d.id}` === rowA.labelRef);
    docA.kind = 'CERTIFICATE';
    expect(await codesOf(ships.getLabel(a.id))).toEqual(['CARRIER_REQUEST_FAILED']);
  });

  it('a destination without a country is refused before CTT (not taken as extra-EU)', async () => {
    const { c, ships, ctt } = setup();
    const { id, lineId } = await paidCttOrder(c, 'EMS_INTERNACIONAL');
    shipAbroad(c, id, '', '8001');
    const err = await failureOf(ships.create(id, carrier(lineId, 1, 'k1'), 'user:1'));
    expect(err.code).toBe('CARRIER_REQUEST_FAILED');
    expect(ctt.fetch).not.toHaveBeenCalled();
  });

  it('a timeout is UNCERTAIN and retry is refused with CARRIER_RETRY_UNSAFE', async () => {
    const { c, ships, ctt } = setup();
    const { id, lineId } = await paidCttOrder(c);
    ctt.mode = 'timeout';
    const s = await ships.create(id, carrier(lineId, 1, 'k1'), 'user:1');
    expect(s).toMatchObject({
      status: 'PENDING',
      error: 'UNCERTAIN',
      retryable: true,
      carrierSupport: { retry: false, cancel: false },
    });
    ctt.mode = 'ok';
    expect(await codesOf(ships.retry(s.id, 'user:1'))).toEqual(['CARRIER_RETRY_UNSAFE']);
    expect(ctt.bodies).toHaveLength(1);
    expect(c.tables[UIDS.cttDocument]).toHaveLength(0);
  });

  it('a CTT refusal is FAILED with CTT_REQUEST_FAILED and its messages in details', async () => {
    const { c, ships, ctt } = setup();
    const { id, lineId } = await paidCttOrder(c);
    ctt.mode = 'failure';
    const err = await failureOf(ships.create(id, carrier(lineId, 1, 'k1'), 'user:1'));
    expect(err).toBeInstanceOf(EcommerceCarrierError);
    expect(err.code).toBe('CTT_REQUEST_FAILED');
    expect(Array.isArray(err.details) && err.details.length).toBeTruthy();
    expect(rows(c)[0]).toMatchObject({ status: 'FAILED', error: 'CTT_REQUEST_FAILED' });
  });

  it("CTT's EW0224 message (UPU code) reaches the admin word for word in details", async () => {
    const { c, ships, ctt } = setup();
    const { id, lineId } = await paidCttOrder(c, 'EMS_INTERNACIONAL');
    shipAbroad(c, id, 'US', '10001');
    Object.assign(c.tables[UIDS.product].find((p) => p.id === 1), { hsCode: '61091000', originCountry: 'PT' });
    const msg = "For the selected product and destination country, only the UPUCode 'Documents' is allowed";
    ctt.mode = 'failure';
    ctt.failureBody = FAILURE.replace(
      /<a:ErrorsList>[\s\S]*<\/a:ErrorsList>/,
      `<a:ErrorsList><a:ErrorData><a:Code>1</a:Code><a:ErrorCode>EW0224</a:ErrorCode><a:Message>${msg.replace(/'/g, '&apos;')}</a:Message></a:ErrorData></a:ErrorsList>`
    );
    const err = await failureOf(ships.create(id, carrier(lineId, 1, 'k1'), 'user:1'));
    expect(err).toBeInstanceOf(EcommerceCarrierError);
    expect(err.code).toBe('CTT_REQUEST_FAILED');
    expect(err.details).toEqual([msg]);
    expect(rows(c)[0]).toMatchObject({ status: 'FAILED', error: 'CTT_REQUEST_FAILED' });
  });

  it('a PT receiver mobile goes only in MobilePhone (no Phone element)', async () => {
    const { c, ships, ctt } = setup();
    const { id, lineId } = await paidCttOrder(c);
    await ships.create(id, carrier(lineId, 1, 'k1'), 'user:1');
    const receiverData = /<ctt1:ReceiverData>([\s\S]*?)<\/ctt1:ReceiverData>/.exec(ctt.bodies[0])![1];
    expect(receiverData).toContain('<ctt1:MobilePhone>+351912000111</ctt1:MobilePhone>');
    expect(receiverData).not.toContain('<ctt1:Phone>');
    const senderData = /<ctt1:SenderData>([\s\S]*?)<\/ctt1:SenderData>/.exec(ctt.bodies[0])![1];
    expect(senderData).toContain('<ctt1:Phone>+351220000000</ctt1:Phone>');
  });

  it('extra-EU CustomsData carries the order number as ComercialInvoice and its Lisbon creation time as InvoiceDate', async () => {
    const { c, ships, ctt } = setup();
    const { id, lineId } = await paidCttOrder(c, 'EMS_INTERNACIONAL');
    shipAbroad(c, id, 'CH', '8001');
    Object.assign(c.tables[UIDS.product].find((p) => p.id === 1), { hsCode: '61091000', originCountry: 'PT' });
    const order = c.tables[UIDS.order].find((o) => o.id === id);
    order.createdAt = '2026-07-01T23:30:05.000Z';
    await ships.create(id, carrier(lineId, 1, 'k1'), 'user:1');
    const body = ctt.bodies[0];
    expect(body).toContain(`<ctt1:CustomsData><ctt1:ComercialInvoice>${order.reference}</ctt1:ComercialInvoice><ctt1:CustomsItemsData>`);
    expect(body).toContain('<ctt1:InvoiceDate>2026-07-02T00:30:05</ctt1:InvoiceDate><ctt1:NonDeliveryCase>');
  });

  it('extra-EU with a product without hsCode → CUSTOMS_DATA_MISSING naming the product; CTT is not called', async () => {
    const { c, ships, ctt } = setup();
    const { id, lineId } = await paidCttOrder(c, 'EMS_INTERNACIONAL');
    shipAbroad(c, id, 'CH', '8001');
    c.tables[UIDS.product].find((p) => p.id === 1).originCountry = 'PT';

    const err = await failureOf(ships.create(id, carrier(lineId, 1, 'k1'), 'user:1'));
    expect(err).toBeInstanceOf(EcommerceCarrierError);
    expect(err.code).toBe('CUSTOMS_DATA_MISSING');
    expect(err.details).toEqual([{ productId: 1, name: 'Shirt' }]);
    expect(ctt.fetch).not.toHaveBeenCalled();
    expect(c.tables[UIDS.cttDocument]).toHaveLength(0);
  });

  it('extra-EU with customs data sends CustomsData from the product', async () => {
    const { c, ships, ctt } = setup();
    const { id, lineId } = await paidCttOrder(c, 'EMS_INTERNACIONAL');
    shipAbroad(c, id, 'CH', '8001');
    Object.assign(c.tables[UIDS.product].find((p) => p.id === 1), { hsCode: '61091000', originCountry: 'PT' });

    const s = await ships.create(id, carrier(lineId, 2, 'k1'), 'user:1');
    expect(s.status).toBe('ACTIVE');
    const body = ctt.bodies[0];
    expect(body).toContain('<ctt1:SubProductId>EMSF001.02</ctt1:SubProductId>');
    expect(body).toContain('<ctt1:HarmonizedCode>61091000</ctt1:HarmonizedCode>');
    expect(body).toContain('<ctt1:OriginCountry>PT</ctt1:OriginCountry>');
    expect(body).toContain('<ctt1:Detail>Shirt</ctt1:Detail>');
    expect(body).toContain('<ctt1:DeclaredValue>40.00</ctt1:DeclaredValue>');
    expect(body).toContain('<ctt1:NonPTZipCode>8001</ctt1:NonPTZipCode>');
    expect(rows(c)[0].metadata.ctt.productCode).toBe('EMSF001.02');
  });

  it('intra-EU needs no customs data', async () => {
    const { c, ships, ctt } = setup();
    const { id, lineId } = await paidCttOrder(c, 'EMS_INTERNACIONAL');
    shipAbroad(c, id, 'DE', '10115');
    const s = await ships.create(id, carrier(lineId, 1, 'k1'), 'user:1');
    expect(s.status).toBe('ACTIVE');
    expect(ctt.bodies[0]).toContain('<ctt1:DeclaredValue>20.00</ctt1:DeclaredValue>');
    expect(ctt.bodies[0]).not.toContain('CustomsData');
  });

  it('a point service sends the order point (address, postal code, city) as DeliveryPoint', async () => {
    const { c, ships, ctt } = setup();
    const { id, lineId } = await paidCttOrder(c, 'PARA_AMANHA_PONTO');
    expect(c.tables[UIDS.order].find((o) => o.id === id).pickupPoint).toMatchObject({ id: '8810363', kind: 'CTT' });
    const s = await ships.create(id, carrier(lineId, 1, 'k1'), 'user:1');
    expect(s.status).toBe('ACTIVE');
    const body = ctt.bodies[0];
    expect(body).toContain('<ctt2:Code>8810363</ctt2:Code>');
    expect(body).toContain('<ctt2:Type>PostOffice</ctt2:Type>');
    expect(body).toContain('<ctt1:PTZipCode4>3200</ctt1:PTZipCode4>');
    expect(body).toContain('<ctt1:ContactName>Loja CTT Lousã</ctt1:ContactName>');
    expect(body).toContain('<ctt1:SubProductId>EMSF056.01</ctt1:SubProductId>');
    expect(rows(c)[0].metadata.pickupPoint).toMatchObject({ id: '8810363', postalCode: '3200-999' });
  });

  it('a point service without a stored point is refused before any row (PICKUP_POINT_REQUIRED)', async () => {
    const { c, ships, ctt } = setup();
    const { id, lineId } = await paidCttOrder(c, 'PARA_AMANHA_PONTO');
    const row = c.tables[UIDS.order].find((o) => o.id === id);
    row.shippingAddress = row.pickupPoint.customerAddress;
    row.pickupPoint = null;
    expect(await codesOf(ships.create(id, carrier(lineId, 1, 'k1'), 'user:1'))).toEqual([
      'PICKUP_POINT_REQUIRED',
    ]);
    expect(rows(c)).toHaveLength(0);
    expect(ctt.fetch).not.toHaveBeenCalled();
  });

  it('a stale DPD point on the order is never sent to CTT (PICKUP_POINT_REQUIRED)', async () => {
    const { c, ships, ctt } = setup();
    const { id, lineId } = await paidCttOrder(c, 'PARA_AMANHA_PONTO');
    const row = c.tables[UIDS.order].find((o) => o.id === id);
    // A DPD point, as stored before CTT (no kind).
    row.pickupPoint = {
      id: 'PT12345',
      name: 'Papelaria Central',
      address: 'Rua do Ponto 10',
      address2: null,
      postalCode: '4000-200',
      city: 'Porto',
      country: 'PT',
      customerAddress: address,
    };
    expect(await codesOf(ships.create(id, carrier(lineId, 1, 'k1'), 'user:1'))).toEqual([
      'PICKUP_POINT_REQUIRED',
    ]);
    expect(rows(c)).toHaveLength(0);
    expect(ctt.fetch).not.toHaveBeenCalled();
  });

  it('cancel is local (no CTT cancel API): carrierCancelled false', async () => {
    const { c, ships, ctt } = setup();
    const { id, lineId } = await paidCttOrder(c);
    const s = await ships.create(id, carrier(lineId, 1, 'k1'), 'user:1');
    expect(s.carrierSupport).toMatchObject({ retry: false, cancel: false });
    const calls = ctt.fetch.mock.calls.length;
    const cancelled = await ships.cancel(s.id, {}, 'user:1');
    expect(cancelled).toMatchObject({ status: 'CANCELLED', carrierCancelled: false });
    expect(ctt.fetch.mock.calls.length).toBe(calls);
  });

  it('a handed-over CTT shipment cannot be cancelled (CTT_SHIPMENT_CLOSED)', async () => {
    const { c, ships } = setup();
    const { id, lineId } = await paidCttOrder(c);
    const s = await ships.create(id, carrier(lineId, 1, 'k1'), 'user:1');
    const isHandedOver = vi.fn(async (_id: number) => true);
    c.services.EcommerceCttHandoverService = { isHandedOver };
    expect(await codesOf(ships.cancel(s.id, {}, 'user:1'))).toEqual(['CTT_SHIPMENT_CLOSED']);
    expect(isHandedOver).toHaveBeenCalledWith(s.id);
    expect(rows(c)[0].status).toBe('ACTIVE');
  });

  it('with no handover recorded, nothing is handed over', async () => {
    const { c } = setup();
    expect(await c.services.EcommerceCttHandoverService.isHandedOver(1)).toBe(false);
  });
});

describe('EcommerceCttDocumentService', () => {
  it('saves Base64 content and reads it back as bytes', async () => {
    const { c } = setup();
    const docs = c.services.EcommerceCttDocumentService;
    const id = await docs.save({ kind: 'GUIDE', filename: 'ctt-X.pdf', base64: PDF_BASE64, shipmentId: 7 });
    expect(typeof id).toBe('number');
    expect(c.tables[UIDS.cttDocument][0]).toMatchObject({ kind: 'GUIDE', shipment: 7, handover: null });
    const read = await docs.read(id);
    expect(read?.filename).toBe('ctt-X.pdf');
    expect(read?.content.equals(Buffer.from(PDF_BASE64, 'base64'))).toBe(true);
    expect(await docs.read(id + 100)).toBeNull();
    // Scoped reads: the kind and the shipment must match.
    expect((await docs.read(id, { kind: 'GUIDE', shipmentId: 7 }))?.filename).toBe('ctt-X.pdf');
    expect(await docs.read(id, { kind: 'GUIDE', shipmentId: 8 })).toBeNull();
    expect(await docs.read(id, { kind: 'CERTIFICATE' })).toBeNull();
  });
});
