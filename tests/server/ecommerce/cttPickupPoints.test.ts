import { readFileSync } from 'fs';
import { join } from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import EcommerceCttPickupPointService from '../../../server/src/services/modules/ecommerce/cttPickupPoints';
import {
  buildAllPointsRequest,
  buildPointsQuery,
  readPointsResult,
} from '../../../server/src/services/modules/ecommerce/providers/carriers/ctt/pointsPayload';
import { find, parseXml } from '../../../server/src/services/modules/ecommerce/providers/carriers/ctt/xml';
import { serialize } from '../../../server/src/services/modules/ecommerce/providers/carriers/ctt/soap';
import cttExpresso, {
  CTT_TEST_TIMEOUT_MS,
} from '../../../server/src/services/modules/ecommerce/providers/definitions/ctt-expresso';
import { EcommerceCarrierError, EcommerceValidationError } from '../../../server/src/services/modules/ecommerce/errors';
import createStorefront from '../../../server/src/controllers/modules/ecommerce/storefront';
import createOrders from '../../../server/src/controllers/modules/ecommerce/orders';
import createSettings from '../../../server/src/controllers/modules/ecommerce/settings';
import storefrontRoutes from '../../../server/src/routes/ecommerce/content-api-storefront';
import orderRoutes from '../../../server/src/routes/ecommerce/admin-orders';
import settingsRoutes from '../../../server/src/routes/ecommerce/admin-settings';
import { ECOMMERCE_PERMISSIONS } from '../../../server/src/services/modules/ecommerce/permissions';
import { createFakeDb } from './helpers/fakeDb';
import { toShippingCountries } from './helpers/shippingCountries';

const FIXTURE = readFileSync(join(__dirname, 'providers', 'fixtures', 'ctt', 'points-todos.response.xml'), 'utf8');
/** The sandbox's real answer to an invalid AuthenticationID: HTTP 200, no Erros, a nil DataSet. */
const BAD_ID = readFileSync(join(__dirname, 'providers', 'fixtures', 'ctt', 'points-badid.response.xml'), 'utf8');
const UID = 'plugin::littlebox-strapi-suite.ltb-st-module-ecommerce-ctt-pickup-point';
const AUTH_ID = '00000000-0000-0000-0000-00000000abcd';
const BRACKETS = [{ upTo: null, price: 400 }];

/** The fixture as the answer of another Referencias operation. */
const asOp = (xml: string, op: string) => xml.replace(/ObterTodosPontosEntrega/g, op);
const withErros = (xml: string, message: string) =>
  xml.replace(
    /<a:_x003C_Erros_x003E_k__BackingField([^>]*)\/>/,
    `<a:_x003C_Erros_x003E_k__BackingField$1><b:string>${message}</b:string></a:_x003C_Erros_x003E_k__BackingField>`
  );
const withoutRows = (xml: string) => xml.replace(/<TBLPontosEntrega [\s\S]*<\/TBLPontosEntrega>/, '');
const SOAP_FAULT =
  '<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body><s:Fault>' +
  '<faultcode>a:DeserializationFailed</faultcode><faultstring xml:lang="en-US">The formatter threw an exception.</faultstring>' +
  '</s:Fault></s:Body></s:Envelope>';

const response = (status: number, body: string) =>
  ({ status, ok: status >= 200 && status < 300, text: async () => body }) as unknown as Response;
const stubFetch = (impl: (url: string, init: any) => any) => {
  const fn = vi.fn(impl);
  vi.stubGlobal('fetch', fn);
  return fn;
};

const resultOf = (xml: string, op = 'ObterTodosPontosEntrega') => find(parseXml(xml), `${op}Result`)!;

type RtOver = { active?: boolean; services?: any; config?: any; secrets?: any };
const runtime = (over: RtOver = {}) => ({
  active: over.active ?? true,
  config: {
    baseUrl: 'https://ctt.test/Pool/',
    services: over.services ?? {
      EM_2_DIAS: { active: true, rates: { PT: BRACKETS } },
      EM_2_DIAS_PONTO: { active: true, rates: { PT: BRACKETS } },
    },
    ...over.config,
  },
  secrets: { authenticationId: AUTH_ID, userId: AUTH_ID, ...over.secrets },
});

type Opts = { runtime?: any; markets?: string[] };
function setup(opts: Opts = {}) {
  const db = createFakeDb([UID], {}, { enforceUnique: [UID] });
  const settings = {
    getRuntime: vi.fn(async () => ('runtime' in opts ? opts.runtime : runtime())),
    getStoreSettings: async () => ({ shippingCountries: toShippingCountries(opts.markets ?? ['PT', 'ES']) }),
  };
  const log = { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() };
  const strapi: any = {
    db: { query: db.query, transaction: db.transaction },
    log,
    config: { get: () => ({ uuid: { modules: { ecommerce: { cttPickupPoint: UID } } } }) },
    plugin: () => ({ service: () => settings }),
  };
  return { svc: EcommerceCttPickupPointService({ strapi }), db, log, settings, strapi };
}

const codeOf = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (err) {
    if (err instanceof EcommerceValidationError) return (err.errors[0] as any).code;
    if (err instanceof EcommerceCarrierError) return err.code;
    throw err;
  }
  return 'OK';
};

/** A copy synced from the 5-row fixture. */
async function synced(opts: Opts = {}) {
  const s = setup({ markets: opts.markets });
  stubFetch(async () => response(200, FIXTURE));
  await s.svc.sync();
  // The copy was made with the default runtime; searches then see `opts.runtime`.
  if ('runtime' in opts) s.settings.getRuntime.mockResolvedValue(opts.runtime);
  return s;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('pointsPayload', () => {
  it('builds ObterTodosPontosEntrega with the ID, and ObterDadosPontosEntrega with ID then parametros', () => {
    expect(serialize(buildAllPointsRequest(AUTH_ID))).toBe(
      `<tem:ObterTodosPontosEntrega><tem:ID>${AUTH_ID}</tem:ID></tem:ObterTodosPontosEntrega>`
    );
    expect(serialize(buildPointsQuery(AUTH_ID, 'CODIGOPOSTAL:1000'))).toBe(
      `<tem:ObterDadosPontosEntrega><tem:ID>${AUTH_ID}</tem:ID><tem:parametros>CODIGOPOSTAL:1000</tem:parametros></tem:ObterDadosPontosEntrega>`
    );
  });

  it('reads the DataSet rows: id, type, name, street, postal code, town, coordinates', () => {
    const { errors, points } = readPointsResult(resultOf(FIXTURE));
    expect(errors).toEqual([]);
    expect(points.map((p) => p.pupId)).toEqual(['8810363', '9905410', '4000005', '8810357', '3000213']);
    expect(points[0]).toMatchObject({
      pupId: '8810363',
      type: '8',
      name: 'Loja CTT Lousã',
      street: 'PRAÇA CANDIDO DOS REIS Nº 5',
      postalCode: '3200-999',
      city: 'Lousã',
      vacations: [],
    });
    expect(points[0].latitude).toBeCloseTo(40.1103992393, 8);
    expect(points[0].longitude).toBeCloseTo(-8.24648318184, 8);
  });

  it('maps two shifts on weekdays and none (closed) on an empty weekend', () => {
    const lousa = readPointsResult(resultOf(FIXTURE)).points[0];
    expect(lousa.openingHours).toEqual(
      [1, 2, 3, 4, 5].flatMap((day) => [
        { day, from: '09:00', to: '12:30' },
        { day, from: '14:00', to: '18:00' },
      ])
    );
  });

  it('maps 00:00–23:59 to one interval per day, Saturday and Sunday columns matched case-insensitively', () => {
    const locker = readPointsResult(resultOf(FIXTURE)).points.find((p) => p.pupId === '4000005')!;
    expect(locker.type).toBe('4');
    expect(locker.openingHours).toEqual([1, 2, 3, 4, 5, 6, 7].map((day) => ({ day, from: '00:00', to: '23:59' })));
  });

  it('reads the Erros entries', () => {
    const { errors } = readPointsResult(resultOf(withErros(FIXTURE, 'ID inválido')));
    expect(errors).toEqual(['ID inválido']);
  });

  it('reads vacation periods as dates (ISO or dd-MM-yyyy), skipping incomplete ones', () => {
    const xml = FIXTURE.replace('<firstVacationStart/><firstVacationEnd/><secondVacationStart/><secondVacationEnd/>',
      '<firstVacationStart>2026-08-01T00:00:00+01:00</firstVacationStart><firstVacationEnd>2026-08-15T00:00:00+01:00</firstVacationEnd>' +
        '<secondVacationStart>24-12-2026</secondVacationStart><secondVacationEnd>26/12/2026</secondVacationEnd>'
    ).replace('<thirdVacationStart/>', '<thirdVacationStart>2026-01-01</thirdVacationStart>');
    expect(readPointsResult(resultOf(xml)).points[0].vacations).toEqual([
      { from: '2026-08-01', to: '2026-08-15' },
      { from: '2026-12-24', to: '2026-12-26' },
    ]);
  });

  it('no rows: no points, but a DataSet', () => {
    const read = readPointsResult(resultOf(withoutRows(FIXTURE)));
    expect(read.points).toEqual([]);
    expect(read.hasDataSet).toBe(true);
    expect(readPointsResult(resultOf(FIXTURE)).hasDataSet).toBe(true);
  });

  it('a nil PontosDeEntrega (invalid ID) has no DataSet, and no errors', () => {
    const read = readPointsResult(resultOf(BAD_ID, 'ObterDadosPontosEntrega'));
    expect(read).toEqual({ errors: [], points: [], hasDataSet: false });
  });

  it('a PontosDeEntrega without a diffgram, or absent, has no DataSet', () => {
    const noDiffgram = FIXTURE.replace(/<diffgr:diffgram[\s\S]*<\/diffgr:diffgram>/, '');
    expect(readPointsResult(resultOf(noDiffgram)).hasDataSet).toBe(false);
    const absent = FIXTURE.replace(
      /<a:_x003C_PontosDeEntrega_x003E_k__BackingField>[\s\S]*<\/a:_x003C_PontosDeEntrega_x003E_k__BackingField>/,
      ''
    );
    expect(readPointsResult(resultOf(absent)).hasDataSet).toBe(false);
  });
});

describe('EcommerceCttPickupPointService.sync', () => {
  it('replaces the copy with CTT’s full list (ObterTodosPontosEntrega, refs service)', async () => {
    const { svc, db, log } = setup();
    const fetch = stubFetch(async () => response(200, FIXTURE));
    const res = await svc.sync();
    expect(res.count).toBe(5);
    expect(typeof res.syncedAt).toBe('string');
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe('https://ctt.test/Pool/Referenciasws.svc');
    expect(init.headers.SOAPAction).toBe('"http://tempuri.org/IReferenciasWS/ObterTodosPontosEntrega"');
    expect(init.body).toContain(`<tem:ID>${AUTH_ID}</tem:ID>`);
    expect(db.tables[UID]).toHaveLength(5);
    expect(db.tables[UID][0]).toMatchObject({
      pupId: '8810363',
      type: '8',
      postalCode: '3200-999',
      syncedAt: res.syncedAt,
    });
    expect(await svc.count()).toBe(5);
    expect(db.transaction).toHaveBeenCalled();
    // Only a count: never the ID or the answer.
    for (const call of [...log.info.mock.calls, ...log.warn.mock.calls]) {
      expect(String(call[0])).not.toContain(AUTH_ID);
      expect(String(call[0])).not.toContain('Lousã');
    }
  });

  it('a second sync replaces every row (no stale points)', async () => {
    const { svc, db } = setup();
    stubFetch(async () => response(200, FIXTURE));
    await svc.sync();
    const only = FIXTURE.replace(/<TBLPontosEntrega diffgr:id="TBLPontosEntrega2"[\s\S]*<\/TBLPontosEntrega>/, '');
    stubFetch(async () => response(200, only));
    expect((await svc.sync()).count).toBe(1);
    expect(db.tables[UID].map((r: any) => r.pupId)).toEqual(['8810363']);
  });

  it.each([
    ['CTT returns 0 points', () => response(200, withoutRows(FIXTURE))],
    ['CTT answers with an Erros entry', () => response(200, withErros(FIXTURE, 'ID inválido'))],
    ['HTTP 500', () => response(500, SOAP_FAULT)],
    ['no answer', () => Promise.reject(new Error('network'))],
  ])('%s: keeps the old rows and fails with CTT_POINTS_SYNC_FAILED', async (_label, answer) => {
    const { svc, db, log } = await synced();
    const before = JSON.stringify(db.tables[UID]);
    stubFetch(answer as any);
    expect(await codeOf(svc.sync())).toBe('CTT_POINTS_SYNC_FAILED');
    expect(JSON.stringify(db.tables[UID])).toBe(before);
    expect(log.warn).toHaveBeenCalledWith(expect.stringContaining('CTT_POINTS_SYNC_FAILED'));
    for (const call of log.warn.mock.calls) expect(String(call[0])).not.toContain('inválido');
  });

  it('a nil DataSet (invalid ID): CTT_POINTS_SYNC_FAILED with a hint in details, old rows kept', async () => {
    const { svc, db } = await synced();
    const before = JSON.stringify(db.tables[UID]);
    stubFetch(async () => response(200, asOp(BAD_ID, 'ObterTodosPontosEntrega').replace(/ObterDadosPontosEntrega/g, 'ObterTodosPontosEntrega')));
    const err: any = await svc.sync().catch((e) => e);
    expect(err).toBeInstanceOf(EcommerceCarrierError);
    expect(err.code).toBe('CTT_POINTS_SYNC_FAILED');
    expect(err.details).toEqual(['No point list returned (check the AuthenticationID).']);
    expect(JSON.stringify(db.tables[UID])).toBe(before);
  });

  it('a database failure while replacing rolls back: old rows kept, CTT_POINTS_SYNC_FAILED', async () => {
    const { svc, db, strapi } = await synced();
    const before = JSON.stringify(db.tables[UID]);
    stubFetch(async () => response(200, FIXTURE));
    const query = strapi.db.query;
    strapi.db.query = (uid: string) => ({
      ...query(uid),
      createMany: async () => {
        throw new Error('disk full');
      },
    });
    expect(await codeOf(svc.sync())).toBe('CTT_POINTS_SYNC_FAILED');
    expect(JSON.stringify(db.tables[UID])).toBe(before);
  });

  it('without the base URL or the AuthenticationID: CARRIER_NOT_CONFIGURED, no request', async () => {
    const fetch = stubFetch(async () => response(200, FIXTURE));
    const a = setup({ runtime: runtime({ secrets: { authenticationId: '' } }) });
    expect(await codeOf(a.svc.sync())).toBe('CARRIER_NOT_CONFIGURED');
    const b = setup({ runtime: null });
    expect(await codeOf(b.svc.sync())).toBe('CARRIER_NOT_CONFIGURED');
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('EcommerceCttPickupPointService.status', () => {
  it('an empty copy: 0 points, never synchronised', async () => {
    const { svc } = setup();
    expect(await svc.status()).toEqual({ count: 0, syncedAt: null });
  });

  it('after a sync: the count and the time of the copy', async () => {
    const { svc } = await synced();
    const res = await svc.status();
    expect(res.count).toBe(5);
    expect(typeof res.syncedAt).toBe('string');
    expect(new Date(res.syncedAt!).toISOString()).toBe(res.syncedAt);
  });
});

describe('EcommerceCttPickupPointService.search', () => {
  it('3200-999 returns the Lousã point first, then the same CP4, then by distance', async () => {
    const { svc } = await synced();
    const points = await svc.search({ postalCode: '3200-999' });
    expect(points.map((p) => p.id)).toEqual(['8810363', '9905410', '8810357', '3000213', '4000005']);
    expect(points[0]).toEqual({
      id: '8810363',
      name: 'Loja CTT Lousã',
      address: 'PRAÇA CANDIDO DOS REIS Nº 5',
      address2: null,
      postalCode: '3200-999',
      city: 'Lousã',
      country: 'PT',
      type: 'STORE',
      openingHours: expect.arrayContaining([{ day: 1, from: '09:00', to: '12:30' }]),
    });
    expect(points.map((p) => p.type)).toEqual(['STORE', 'POST', 'STORE', 'PAYSHOP', 'LOCKER']);
  });

  it('accepts NNNNNNN', async () => {
    const { svc } = await synced();
    expect((await svc.search({ postalCode: '3200999' }))[0].id).toBe('8810363');
    expect((await svc.searchPoints('3200999'))[0].id).toBe('8810363');
  });

  it('a CP4 without points returns the nearest by distance from the numerically nearest CP4 with points', async () => {
    const { svc } = await synced();
    // 3221 has no points; 3220 (Miranda do Corvo) is the nearest CP4.
    const points = await svc.search({ postalCode: '3221-100' });
    expect(points[0].id).toBe('8810357');
    expect(points.map((p) => p.id).slice(3)).toEqual(['3000213', '4000005']);
    // 3201 → 3200: the Lousã / Serpins pair first.
    const near3200 = await svc.search({ postalCode: '3201-000' });
    expect(near3200.slice(0, 2).map((p) => p.id).sort()).toEqual(['8810363', '9905410']);
    expect(near3200[2].id).toBe('8810357');
  });

  it('type filter 8 excludes lockers, posts and Payshop agents', async () => {
    const { svc } = await synced({ runtime: runtime({ config: { pointTypes: '8' } }) });
    expect((await svc.search({ postalCode: '3200-999' })).map((p) => p.id)).toEqual(['8810363', '8810357']);
  });

  it('the default types (8,9,3,4) include the locker; unknown types (Phone House 2) are never offered', async () => {
    const { svc, db } = await synced({ runtime: runtime({ config: { pointTypes: '2,4' } }) });
    db.tables[UID][0].type = '2';
    expect((await svc.search({ postalCode: '3200-999' })).map((p) => p.id)).toEqual(['4000005']);
  });

  it('a point on vacation today (Lisbon) is left out', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-08-14T23:30:00Z')); // 2026-08-15 00:30 in Lisbon
    const { svc, db } = await synced();
    db.tables[UID][0].vacations = [{ from: '2026-08-01', to: '2026-08-15' }];
    db.tables[UID][1].vacations = [{ from: '2026-08-16', to: '2026-08-20' }];
    const ids = (await svc.search({ postalCode: '3200-999' })).map((p) => p.id);
    expect(ids).not.toContain('8810363');
    expect(ids[0]).toBe('9905410');
  });

  it('returns at most 10', async () => {
    const { svc, db } = await synced();
    for (let i = 0; i < 12; i++) {
      await db.query(UID).create({
        data: { ...db.tables[UID][0], id: undefined, pupId: `88100${10 + i}`, name: `Loja ${i}` },
      });
    }
    expect(await svc.search({ postalCode: '3200-999' })).toHaveLength(10);
  });

  it.each(['12', '', '3200', '3200-99', '32000-999', ' 3200-999'])('%j → INVALID_POSTAL_CODE', async (postalCode) => {
    const { svc } = await synced();
    expect(await codeOf(svc.search({ postalCode }))).toBe('INVALID_POSTAL_CODE');
  });

  it.each([
    ['no integration', { runtime: null }],
    ['the module inactive', { runtime: runtime({ active: false }) }],
    [
      'no point service active',
      { runtime: runtime({ services: { EM_2_DIAS: { active: true, rates: { PT: BRACKETS } } } }) },
    ],
    [
      'the point service without a PT rate',
      { runtime: runtime({ services: { EM_2_DIAS_PONTO: { active: true, rates: {} } } }) },
    ],
    ['PT not a shipping country', { markets: ['ES'] }],
  ])('%s → PICKUP_NOT_AVAILABLE', async (_label, opts) => {
    const { svc } = await synced(opts as Opts);
    expect(await codeOf(svc.search({ postalCode: '3200-999' }))).toBe('PICKUP_NOT_AVAILABLE');
  });

  it('either point service with a PT rate is enough', async () => {
    const { svc } = await synced({
      runtime: runtime({ services: { PARA_AMANHA_PONTO: { active: true, rates: { PT: BRACKETS } } } }),
    });
    expect(await svc.search({ postalCode: '3200-999' })).toHaveLength(5);
  });

  it('no rows → PICKUP_POINTS_UNAVAILABLE', async () => {
    const { svc } = setup();
    expect(await codeOf(svc.search({ postalCode: '3200-999' }))).toBe('PICKUP_POINTS_UNAVAILABLE');
  });
});

describe('EcommerceCttPickupPointService.findPoint', () => {
  it('reads the row from the copy (any postal code), without CTT', async () => {
    const { svc } = await synced();
    const fetch = stubFetch(async () => response(500, ''));
    expect(await svc.findPoint('4000005')).toEqual({
      id: '4000005',
      name: 'Cacifo 24H EmPark',
      address: 'Praça dos Restauradores,',
      address2: null,
      postalCode: '2664-500',
      city: 'Lisboa',
      country: 'PT',
    });
    expect(await svc.findPoint('nope')).toBeNull();
    expect(await svc.findPoint('')).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('by default returns any row: an unoffered type, type 2 or a point on vacation', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-08-10T12:00:00Z'));
    const { svc, db } = await synced({ runtime: runtime({ config: { pointTypes: '8' } }) });
    db.tables[UID][0].vacations = [{ from: '2026-08-01', to: '2026-08-15' }];
    db.tables[UID][3].type = '2';
    expect((await svc.findPoint('8810363'))?.id).toBe('8810363');
    expect((await svc.findPoint('4000005'))?.id).toBe('4000005');
    expect((await svc.findPoint('8810357'))?.id).toBe('8810357');
  });

  it('{ offered: true } applies the configured types and the vacation-today filter', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-08-10T12:00:00Z'));
    const { svc, db } = await synced({ runtime: runtime({ config: { pointTypes: '8,2' } }) });
    db.tables[UID][0].vacations = [{ from: '2026-08-01', to: '2026-08-15' }];
    db.tables[UID][3].type = '2';
    const offered = { offered: true };
    expect(await svc.findPoint('8810363', offered)).toBeNull(); // on vacation today
    expect(await svc.findPoint('4000005', offered)).toBeNull(); // locker not configured
    expect(await svc.findPoint('9905410', offered)).toBeNull(); // post not configured
    expect(await svc.findPoint('8810357', offered)).toBeNull(); // Phone House: never offered
    db.tables[UID][0].vacations = [{ from: '2026-07-01', to: '2026-08-09' }];
    expect((await svc.findPoint('8810363', offered))?.id).toBe('8810363');
  });

  it('{ offered: true } without the integration: null', async () => {
    const { svc } = await synced({ runtime: null });
    expect(await svc.findPoint('8810363', { offered: true })).toBeNull();
    expect((await svc.findPoint('8810363'))?.id).toBe('8810363');
  });
});

describe('ctt-expresso testConnection', () => {
  const rt = (secrets: any = {}) => ({
    config: { baseUrl: 'https://ctt.test/Pool' },
    secrets: { authenticationId: AUTH_ID, ...secrets },
  });

  it('ObterDadosPontosEntrega CODIGOPOSTAL:1000 with a 10 s timeout: ok', async () => {
    const fetch = stubFetch(async () => response(200, asOp(FIXTURE, 'ObterDadosPontosEntrega')));
    expect(await cttExpresso.testConnection!(rt())).toEqual({ ok: true });
    expect(CTT_TEST_TIMEOUT_MS).toBe(10000);
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe('https://ctt.test/Pool/Referenciasws.svc');
    expect(init.headers.SOAPAction).toBe('"http://tempuri.org/IReferenciasWS/ObterDadosPontosEntrega"');
    expect(init.body).toContain(`<tem:ID>${AUTH_ID}</tem:ID><tem:parametros>CODIGOPOSTAL:1000</tem:parametros>`);
  });

  it('an Erros entry → INVALID_CREDENTIALS', async () => {
    stubFetch(async () => response(200, withErros(asOp(FIXTURE, 'ObterDadosPontosEntrega'), 'ID inválido')));
    expect(await cttExpresso.testConnection!(rt())).toMatchObject({ ok: false, code: 'INVALID_CREDENTIALS' });
  });

  it('the sandbox answer to an invalid ID (HTTP 200, no Erros, nil DataSet) → INVALID_CREDENTIALS', async () => {
    stubFetch(async () => response(200, BAD_ID));
    expect(await cttExpresso.testConnection!(rt())).toMatchObject({ ok: false, code: 'INVALID_CREDENTIALS' });
  });

  it('a SOAP fault → INVALID_CREDENTIALS', async () => {
    stubFetch(async () => response(500, SOAP_FAULT));
    expect(await cttExpresso.testConnection!(rt())).toMatchObject({ ok: false, code: 'INVALID_CREDENTIALS' });
  });

  it.each([
    ['no answer', () => Promise.reject(new Error('network'))],
    ['HTTP 404 (wrong URL)', () => response(404, '<html>Not found</html>')],
    ['HTTP 200 without a result', () => response(200, '<html></html>')],
  ])('%s → UNREACHABLE', async (_label, answer) => {
    stubFetch(answer as any);
    expect(await cttExpresso.testConnection!(rt())).toMatchObject({ ok: false, code: 'UNREACHABLE' });
  });

  it('without the AuthenticationID: MISSING_FIELDS and no request', async () => {
    const fetch = stubFetch(async () => response(200, FIXTURE));
    expect(await cttExpresso.testConnection!(rt({ authenticationId: '' }))).toMatchObject({
      ok: false,
      code: 'MISSING_FIELDS',
    });
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('CTT pickup point routes and controllers', () => {
  const POINT = {
    id: '8810363',
    name: 'Loja',
    address: 'Rua A 1',
    address2: null,
    postalCode: '3200-999',
    city: 'Lousã',
    country: 'PT',
    type: 'STORE',
    openingHours: [],
  };
  const SESSION = { id: 5, expiresAt: '2026-11-15T12:00:00Z', emailVerification: null, cart: null };
  const strapiWith = (services: Record<string, any>) =>
    ({ plugin: () => ({ service: (n: string) => services[n] }), log: { warn: vi.fn() } }) as any;

  it('declares the storefront, admin search and admin sync routes', () => {
    const sf = storefrontRoutes.find((r) => r.path === '/ecommerce/storefront/shipping/ctt/pickup-points');
    expect(sf).toMatchObject({ method: 'GET', handler: 'EcommerceStorefrontController.cttPickupPoints' });
    expect(sf!.config.policies).toEqual(['check-storefront-token']);
    const admin = (orderRoutes as any[]).find((r) => r.path === '/admin/ecommerce/orders/ctt/pickup-points');
    expect(admin).toMatchObject({ method: 'GET', handler: 'EcommerceOrderController.cttPickupPoints' });
    expect(admin.config.policies[1].config.actions).toEqual([ECOMMERCE_PERMISSIONS.ordersManage]);
    // Before '/:id' so it is never read as an order id.
    const idx = (orderRoutes as any[]).indexOf(admin);
    expect(idx).toBeLessThan((orderRoutes as any[]).findIndex((r) => r.path === '/admin/ecommerce/orders/:id'));
    const sync = (settingsRoutes as any[]).find(
      (r) => r.path === '/admin/ecommerce/settings/carriers/ctt-expresso/pickup-points/sync'
    );
    expect(sync).toMatchObject({ method: 'POST', handler: 'EcommerceSettingsController.syncCttPickupPoints' });
    expect(sync.config.policies[1].config.actions).toEqual([ECOMMERCE_PERMISSIONS.settingsManage]);
  });

  it('storefront GET /shipping/ctt/pickup-points answers { points } from the CTT service', async () => {
    const search = vi.fn().mockResolvedValue([POINT]);
    const dpd = vi.fn();
    const controller = createStorefront({
      strapi: strapiWith({
        EcommerceCttPickupPointService: { search },
        EcommercePickupPointService: { search: dpd },
        EcommerceStorefrontSessionService: { resolve: async (t: string) => (t === 'tok' ? SESSION : null) },
        EcommerceSettingsService: { getStoreSettings: async () => ({ customerAccountsMode: 'GUEST_ONLY' }) },
      }),
    });
    const ctx: any = {
      query: { postalCode: '3200-999', junk: 'x' },
      request: { headers: { 'x-checkout-session': 'tok' }, body: {} },
      set: vi.fn(),
    };
    await controller.cttPickupPoints(ctx);
    expect(search).toHaveBeenCalledWith({ postalCode: '3200-999' });
    expect(dpd).not.toHaveBeenCalled();
    expect(ctx.status).toBe(200);
    expect(ctx.body).toEqual({ points: [POINT] });

    search.mockRejectedValueOnce(
      new EcommerceValidationError('PICKUP_NOT_AVAILABLE', [{ path: 'postalCode', code: 'PICKUP_NOT_AVAILABLE' }])
    );
    const ctx2: any = { ...ctx, status: undefined, body: undefined };
    await controller.cttPickupPoints(ctx2);
    expect(ctx2.status).toBe(400);
    expect(ctx2.body.error.details.code).toBe('PICKUP_NOT_AVAILABLE');
  });

  it('admin GET /orders/ctt/pickup-points answers { points }', async () => {
    const search = vi.fn().mockResolvedValue([POINT]);
    const controller = createOrders({ strapi: strapiWith({ EcommerceCttPickupPointService: { search } }) });
    const ctx: any = { query: { postalCode: '3200-999' } };
    await controller.cttPickupPoints(ctx);
    expect(search).toHaveBeenCalledWith({ postalCode: '3200-999' });
    expect(ctx.body).toEqual({ points: [POINT] });
  });

  it('admin GET pickup-points/status answers the copy status (settings read)', async () => {
    const route = (settingsRoutes as any[]).find(
      (r) => r.path === '/admin/ecommerce/settings/carriers/ctt-expresso/pickup-points/status'
    );
    expect(route).toMatchObject({ method: 'GET', handler: 'EcommerceSettingsController.cttPickupPointsStatus' });
    expect(route.config.policies[1].config.actions).toEqual([ECOMMERCE_PERMISSIONS.settingsRead]);
    const status = vi.fn().mockResolvedValue({ count: 5, syncedAt: '2026-12-18T08:00:00.000Z' });
    const controller = createSettings({ strapi: strapiWith({ EcommerceCttPickupPointService: { status } }) });
    const ctx: any = { request: { body: {} }, state: { user: { id: 1 } } };
    await controller.cttPickupPointsStatus(ctx);
    expect(ctx.body).toEqual({ count: 5, syncedAt: '2026-12-18T08:00:00.000Z' });
  });

  it('admin POST sync answers the count and maps CTT_POINTS_SYNC_FAILED to 400 with its code', async () => {
    const sync = vi.fn().mockResolvedValue({ count: 5, syncedAt: '2026-12-18T08:00:00.000Z' });
    const controller = createSettings({ strapi: strapiWith({ EcommerceCttPickupPointService: { sync } }) });
    const ctx: any = { request: { body: {} }, state: { user: { id: 1 } } };
    await controller.syncCttPickupPoints(ctx);
    expect(ctx.body).toEqual({ count: 5, syncedAt: '2026-12-18T08:00:00.000Z' });

    sync.mockRejectedValueOnce(new EcommerceCarrierError('CTT_POINTS_SYNC_FAILED' as any));
    const badRequest = vi.fn();
    const ctx2: any = { request: { body: {} }, state: { user: { id: 1 } }, badRequest };
    await controller.syncCttPickupPoints(ctx2);
    expect(badRequest).toHaveBeenCalledWith(expect.any(String), { code: 'CTT_POINTS_SYNC_FAILED' });
  });
});
