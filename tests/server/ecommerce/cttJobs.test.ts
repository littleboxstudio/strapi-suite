import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeDb } from './helpers/fakeDb';
import EcommerceCronRunService from '../../../server/src/services/modules/ecommerce/cronRuns';
import destroy from '../../../server/src/destroy';
import EcommerceSettingsController from '../../../server/src/controllers/modules/ecommerce/settings';
import type { CarrierTrackingEvent } from '../../../server/src/services/modules/ecommerce/providers/carriers/types';
import { EcommerceCarrierError } from '../../../server/src/services/modules/ecommerce/errors';
import {
  CTT_POINTS_JOB,
  CTT_RETURN_WINDOW_MS,
  CTT_TRACKING_FIRST_RUN_MS,
  CTT_TRACKING_INTERVAL_MS,
  CTT_JOB_TIMEOUT_MS,
  CTT_TRACKING_MIN_GAP_MS,
  CTT_TRACKING_JOB,
  CTT_TRACKING_MAX_AGE_MS,
  nextCttPointsRunAt,
  runCttPointsJob,
  runCttTrackingJob,
  startCttJobs,
  stopCttJobs,
  syncCttPointsNow,
  triggerCttPointsFirstCopy,
} from '../../../server/src/services/modules/ecommerce/providers/carriers/ctt/jobs';

const P = 'plugin::littlebox-strapi-suite.';
const U = {
  setting: `${P}ltb-st-app-setting`,
  shipment: `${P}ltb-st-module-ecommerce-shipment`,
  cronRun: `${P}ltb-st-module-ecommerce-cron-run`,
  point: `${P}ltb-st-module-ecommerce-ctt-pickup-point`,
};
const DAY = 24 * 3_600_000;
const EMB: CarrierTrackingEvent = {
  code: 'EMB',
  description: 'Em trânsito',
  occurredAt: '2026-12-17T10:00:00.000Z',
  status: 'IN_TRANSIT',
  delivered: false,
};
const NOW = new Date('2026-12-18T10:30:00.000Z');

type Opts = {
  ecommerce?: boolean;
  integration?: boolean;
  credentials?: boolean;
  pointService?: boolean;
  noRuntime?: boolean;
};

const runtimeFor = (o: Opts) => ({
  config: {
    baseUrl: 'https://cttexpressows.qa.ctt.pt/CTTEWSPoolHTTPS/',
    clientId: 'C1',
    contractId: 'K1',
    services: {
      EM_2_DIAS: { active: true, name: { en: 'x' }, tax: 23, productCode: 'EMSF057.01', rates: {} },
      EM_2_DIAS_PONTO: {
        active: o.pointService ?? false,
        name: { en: 'y' },
        tax: 23,
        productCode: 'EMSF057.01',
        rates: {},
      },
    },
  },
  secrets: o.credentials === false ? {} : { authenticationId: 'AUTH', userId: 'USER' },
  active: o.integration ?? true,
});

const setup = (o: Opts = {}) => {
  const db = createFakeDb(Object.values(U));
  db.tables[U.setting].push({
    id: 1,
    module: 'ecommerce',
    property: 'active',
    value: o.ecommerce === false ? 'false' : 'true',
  });
  const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const trackMany = vi.fn(async (codes: string[]) => ({
    events: new Map<string, CarrierTrackingEvent[]>(
      codes.map((c): [string, CarrierTrackingEvent[]] => [c, [EMB]])
    ),
    failed: [] as { codes: string[]; error: string }[],
  }));
  const applyTrackingEvents = vi.fn(async (_id: number, _events: unknown) => undefined);
  const sync = vi.fn(async () => ({ count: 5, syncedAt: new Date().toISOString() }));
  const getRuntime = vi.fn(async () => (o.noRuntime ? null : runtimeFor(o)));
  const services: Record<string, any> = {
    EcommerceSettingsService: { getRuntime },
    EcommerceShippingService: { adapterFor: vi.fn(() => ({ trackMany })) },
    EcommerceShipmentService: { applyTrackingEvents },
    EcommerceCttPickupPointService: { sync },
  };
  const strapi: any = {
    db: { query: db.query, transaction: db.transaction },
    config: {
      get: () => ({
        uuid: {
          app: { setting: U.setting },
          modules: { ecommerce: { shipment: U.shipment, cronRun: U.cronRun, cttPickupPoint: U.point } },
        },
      }),
    },
    plugin: () => ({ service: (name: string) => services[name] }),
    log,
  };
  services.EcommerceCronRunService = EcommerceCronRunService({ strapi });
  let nextId = 1;
  const addShipment = (attrs: Record<string, unknown> = {}) => {
    const id = nextId++;
    const row = {
      id,
      providerId: 'ctt-expresso',
      status: 'ACTIVE',
      externalId: `EA${String(id).padStart(9, '0')}PT`,
      deliveryStatus: null,
      deliveryState: null,
      deliveredAt: null,
      createdAt: new Date(Date.now() - DAY).toISOString(),
      updatedAt: new Date(Date.now() - DAY).toISOString(),
      ...attrs,
    };
    db.tables[U.shipment].push(row);
    return row;
  };
  const runs = () => db.tables[U.cronRun];
  let runSeq = 1000;
  const addRun = (status: string, agoMs: number) =>
    db.tables[U.cronRun].push({
      id: runSeq++,
      job: CTT_TRACKING_JOB,
      status,
      startedAt: new Date(Date.now() - agoMs).toISOString(),
      results: {},
      failures: [],
    });
  return { db, strapi, log, trackMany, applyTrackingEvents, sync, getRuntime, services, addShipment, runs, addRun };
};

const logged = (log: { info: any; warn: any; error: any }) =>
  [...log.info.mock.calls, ...log.warn.mock.calls, ...log.error.mock.calls].map((c) => String(c[0])).join('\n');

describe('CTT tracking job (hourly)', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
  });
  afterEach(() => {
    stopCttJobs();
    vi.useRealTimers();
  });

  it('150 eligible shipments → 2 carrier calls (99 + 51), each shipment updated', async () => {
    const s = setup();
    for (let i = 0; i < 150; i++) s.addShipment();
    const outcome = await runCttTrackingJob(s.strapi);
    expect(s.trackMany).toHaveBeenCalledTimes(2);
    expect(s.trackMany.mock.calls[0][0]).toHaveLength(99);
    expect(s.trackMany.mock.calls[1][0]).toHaveLength(51);
    expect(s.applyTrackingEvents).toHaveBeenCalledTimes(150);
    expect(s.applyTrackingEvents.mock.calls[0][0]).toBe(1);
    expect(outcome?.results).toEqual({ shipments: 150, batches: 2, failedBatches: 0, updated: 150, failedShipments: 0 });
  });

  it('writes a cron-run row with the results', async () => {
    const s = setup();
    s.addShipment();
    s.addShipment();
    await runCttTrackingJob(s.strapi);
    expect(s.runs()).toHaveLength(1);
    expect(s.runs()[0]).toMatchObject({
      job: CTT_TRACKING_JOB,
      status: 'SUCCESS',
      results: { shipments: 2, batches: 1, failedBatches: 0, updated: 2, failedShipments: 0 },
      failures: [],
    });
  });

  it.each([
    ['the e-commerce module inactive', { ecommerce: false }],
    ['the integration inactive', { integration: false }],
    ['the credentials missing', { credentials: false }],
    ['no integration row', { noRuntime: true }],
  ])('%s → no CTT call and no cron row', async (_label, opts) => {
    const s = setup(opts as Opts);
    s.addShipment();
    expect(await runCttTrackingJob(s.strapi)).toBeNull();
    expect(s.trackMany).not.toHaveBeenCalled();
    expect(s.runs()).toHaveLength(0);
  });

  it('skips shipments older than 60 days, RETURNED, delivered more than 30 days ago, non-ACTIVE, other carriers and without object', async () => {
    const s = setup();
    const ok = s.addShipment({ createdAt: new Date(Date.now() - 59 * DAY).toISOString() });
    s.addShipment({ createdAt: new Date(Date.now() - 61 * DAY).toISOString() });
    s.addShipment({ deliveryState: 'RETURNED' });
    s.addShipment({
      deliveryStatus: 'DELIVERED',
      deliveredAt: new Date(Date.now() - 31 * DAY).toISOString(),
    });
    for (const status of ['PENDING', 'FAILED', 'CANCELLED']) s.addShipment({ status });
    s.addShipment({ providerId: 'dpd-portugal' });
    s.addShipment({ externalId: null });
    s.addShipment({ externalId: '' });
    // A delivered shipment stays tracked for 30 days, so a return (EMM after EMI) is seen.
    const recent = s.addShipment({
      deliveryStatus: 'DELIVERED',
      deliveredAt: new Date(Date.now() - 2 * DAY).toISOString(),
      createdAt: new Date(Date.now() - 80 * DAY).toISOString(),
    });
    s.addShipment({
      deliveryStatus: 'DELIVERED',
      deliveryState: 'RETURNED',
      deliveredAt: new Date(Date.now() - 2 * DAY).toISOString(),
    });
    const inTransit = s.addShipment({ deliveryStatus: 'IN_TRANSIT', deliveryState: 'OUT_FOR_DELIVERY' });
    await runCttTrackingJob(s.strapi);
    expect(s.trackMany).toHaveBeenCalledTimes(1);
    expect(s.trackMany.mock.calls[0][0]).toEqual([ok.externalId, recent.externalId, inTransit.externalId]);
    expect(s.applyTrackingEvents.mock.calls.map((c) => c[0])).toEqual([ok.id, recent.id, inTransit.id]);
    expect(CTT_TRACKING_MAX_AGE_MS).toBe(60 * DAY);
    expect(CTT_RETURN_WINDOW_MS).toBe(30 * DAY);
  });

  it('a delivered shipment without deliveredAt uses updatedAt for the 30-day window', async () => {
    const s = setup();
    const recent = s.addShipment({
      deliveryStatus: 'DELIVERED',
      deliveredAt: null,
      updatedAt: new Date(Date.now() - 2 * DAY).toISOString(),
    });
    s.addShipment({
      deliveryStatus: 'DELIVERED',
      deliveredAt: null,
      updatedAt: new Date(Date.now() - 31 * DAY).toISOString(),
    });
    await runCttTrackingJob(s.strapi);
    expect(s.trackMany.mock.calls[0][0]).toEqual([recent.externalId]);
  });

  it('no eligible shipment: no carrier call, the run is still recorded', async () => {
    const s = setup();
    await runCttTrackingJob(s.strapi);
    expect(s.trackMany).not.toHaveBeenCalled();
    expect(s.runs()[0]).toMatchObject({ job: CTT_TRACKING_JOB, status: 'SUCCESS', results: { shipments: 0, batches: 0 } });
  });

  it('a failed batch is logged by code and the other batches still run', async () => {
    const s = setup();
    for (let i = 0; i < 200; i++) s.addShipment();
    s.trackMany.mockImplementationOnce(async () => {
      throw new EcommerceCarrierError('CTT_REQUEST_FAILED', 'secret text <xml/>', false, ['AUTH details']);
    });
    await runCttTrackingJob(s.strapi);
    expect(s.trackMany).toHaveBeenCalledTimes(3);
    expect(s.applyTrackingEvents).toHaveBeenCalledTimes(101);
    expect(s.runs()[0]).toMatchObject({
      status: 'FAILED',
      results: { shipments: 200, batches: 3, failedBatches: 1, updated: 101, failedShipments: 0 },
      failures: [{ task: 'batch:1', error: 'CTT_REQUEST_FAILED' }],
    });
    const text = logged(s.log);
    expect(text).toContain('CTT_REQUEST_FAILED');
    expect(text).not.toContain('secret');
    expect(text).not.toContain('AUTH');
    expect(text).not.toContain('<xml');
  });

  it('a shipment that fails to update is counted; the others are applied', async () => {
    const s = setup();
    s.addShipment();
    s.addShipment();
    s.applyTrackingEvents.mockImplementationOnce(async () => {
      throw new EcommerceCarrierError('CARRIER_REQUEST_FAILED', 'boom');
    });
    await runCttTrackingJob(s.strapi);
    expect(s.applyTrackingEvents).toHaveBeenCalledTimes(2);
    expect(s.runs()[0]).toMatchObject({
      status: 'FAILED',
      results: { updated: 1, failedShipments: 1 },
      failures: [{ task: 'shipment:1', error: 'CARRIER_REQUEST_FAILED' }],
    });
  });

  it('objects CTT did not return (or without events) are not applied', async () => {
    const s = setup();
    s.addShipment();
    s.addShipment();
    s.trackMany.mockImplementationOnce(async (codes: string[]) => ({
      events: new Map<string, CarrierTrackingEvent[]>([
        [codes[0], []],
        ['OTHER', [EMB]],
      ]),
      failed: [],
    }));
    await runCttTrackingJob(s.strapi);
    expect(s.applyTrackingEvents).not.toHaveBeenCalled();
  });

  it('matches CTT codes case-insensitively', async () => {
    const s = setup();
    const row = s.addShipment({ externalId: 'ea123456789pt' });
    await runCttTrackingJob(s.strapi);
    expect(s.trackMany.mock.calls[0][0]).toEqual(['EA123456789PT']);
    expect(s.applyTrackingEvents.mock.calls[0][0]).toBe(row.id);
  });

  it('only one run at a time', async () => {
    const s = setup();
    s.addShipment();
    let release!: () => void;
    s.trackMany.mockImplementationOnce(
      (codes: string[]) =>
        new Promise((resolve) => {
          release = () =>
            resolve({ events: new Map<string, CarrierTrackingEvent[]>(codes.map((c): [string, CarrierTrackingEvent[]] => [c, []])), failed: [] });
        })
    );
    const first = runCttTrackingJob(s.strapi);
    await vi.waitFor(() => expect(s.trackMany).toHaveBeenCalledTimes(1));
    expect(await runCttTrackingJob(s.strapi)).toBeNull();
    release();
    await first;
    expect(s.trackMany).toHaveBeenCalledTimes(1);
    expect(s.runs()).toHaveLength(1);
  });

  it('a run past the timeout: TIMEOUT row, the guard is held until the work settles, which stops at the next shipment', async () => {
    vi.useRealTimers();
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    const s = setup();
    s.addShipment();
    s.addShipment();
    let release!: () => void;
    s.applyTrackingEvents.mockImplementationOnce(() => new Promise<undefined>((r) => (release = () => r(undefined))));
    const first = runCttTrackingJob(s.strapi);
    for (let i = 0; i < 20 && !s.applyTrackingEvents.mock.calls.length; i++) await vi.advanceTimersByTimeAsync(0);
    expect(s.applyTrackingEvents).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(CTT_JOB_TIMEOUT_MS);
    expect(s.runs()[0]).toMatchObject({ job: CTT_TRACKING_JOB, status: 'TIMEOUT' });
    // Still writing: a second run is skipped (no CTT call, no row).
    expect(await runCttTrackingJob(s.strapi)).toBeNull();
    expect(s.trackMany).toHaveBeenCalledTimes(1);
    expect(s.runs()).toHaveLength(1);
    release();
    await first;
    // The second shipment was not applied (aborted), and the late finish did not overwrite TIMEOUT.
    expect(s.applyTrackingEvents).toHaveBeenCalledTimes(1);
    expect(s.runs()[0].status).toBe('TIMEOUT');
    // Settled: the next run proceeds (a TIMEOUT run does not block the gap).
    expect(await runCttTrackingJob(s.strapi)).not.toBeNull();
    expect(s.trackMany).toHaveBeenCalledTimes(2);
  });

  it('the gap counts only SUCCESS runs and live RUNNING ones', async () => {
    const cases: [string, number, boolean][] = [
      ['FAILED', 10 * 60_000, true],
      ['TIMEOUT', 10 * 60_000, true],
      ['INTERRUPTED', 10 * 60_000, true],
      ['RUNNING', 20 * 60_000, true], // stale: older than the job timeout
      ['RUNNING', 5 * 60_000, false], // another instance running now
      ['SUCCESS', 49 * 60_000, false],
      ['SUCCESS', CTT_TRACKING_MIN_GAP_MS + 1000, true],
    ];
    for (const [status, ago, runs] of cases) {
      const s = setup();
      s.addShipment();
      s.addRun(status, ago);
      await runCttTrackingJob(s.strapi);
      expect([status, ago, s.trackMany.mock.calls.length]).toEqual([status, ago, runs ? 1 : 0]);
    }
  });

  it('never runs twice within the hour (a restart or another instance)', async () => {
    const s = setup();
    s.addShipment();
    await runCttTrackingJob(s.strapi);
    vi.setSystemTime(new Date(NOW.getTime() + 20 * 60_000));
    expect(await runCttTrackingJob(s.strapi)).toBeNull();
    expect(s.trackMany).toHaveBeenCalledTimes(1);
    vi.setSystemTime(new Date(NOW.getTime() + CTT_TRACKING_INTERVAL_MS));
    await runCttTrackingJob(s.strapi);
    expect(s.trackMany).toHaveBeenCalledTimes(2);
    expect(s.runs()).toHaveLength(2);
  });
});

describe('CTT points job (daily 08:00 Lisbon)', () => {
  afterEach(() => {
    stopCttJobs();
    vi.useRealTimers();
  });

  it('nextCttPointsRunAt is 08:00 Europe/Lisbon (winter UTC+0, summer UTC+1)', () => {
    expect(new Date(nextCttPointsRunAt(Date.parse('2026-12-18T07:59:00Z'))).toISOString()).toBe('2026-12-18T08:00:00.000Z');
    expect(new Date(nextCttPointsRunAt(Date.parse('2026-12-18T08:00:00Z'))).toISOString()).toBe('2026-12-19T08:00:00.000Z');
    expect(new Date(nextCttPointsRunAt(Date.parse('2026-07-01T06:30:00Z'))).toISOString()).toBe('2026-07-01T07:00:00.000Z');
    expect(new Date(nextCttPointsRunAt(Date.parse('2026-07-01T07:30:00Z'))).toISOString()).toBe('2026-07-02T07:00:00.000Z');
    // The night of the change to summer time (29 March 2026).
    expect(new Date(nextCttPointsRunAt(Date.parse('2026-03-28T09:00:00Z'))).toISOString()).toBe('2026-03-29T07:00:00.000Z');
    expect(new Date(nextCttPointsRunAt(Date.parse('2026-12-31T23:00:00Z'))).toISOString()).toBe('2027-01-01T08:00:00.000Z');
  });

  it('runs at 08:00 Lisbon with a point service active, recording the run', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-07-01T06:00:00.000Z'));
    const s = setup({ pointService: true });
    startCttJobs(s.strapi);
    await vi.advanceTimersByTimeAsync(59 * 60_000);
    expect(s.sync).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(s.sync).toHaveBeenCalledTimes(1);
    const runs = s.runs().filter((r: any) => r.job === CTT_POINTS_JOB);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ status: 'SUCCESS', results: { points: 5 }, failures: [] });
    // And again the next day at 08:00.
    await vi.advanceTimersByTimeAsync(DAY - 60_000);
    expect(s.sync).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(s.sync).toHaveBeenCalledTimes(2);
  });

  it('without a point service active: no sync and no cron row', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    const s = setup({ pointService: false });
    expect(await runCttPointsJob(s.strapi)).toBeNull();
    expect(s.sync).not.toHaveBeenCalled();
    expect(s.runs()).toHaveLength(0);
  });

  it.each([
    ['the e-commerce module inactive', { ecommerce: false }],
    ['the integration inactive', { integration: false }],
    ['the credentials missing', { credentials: false }],
  ])('%s → no sync and no cron row', async (_label, opts) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    const s = setup({ pointService: true, ...(opts as Opts) });
    expect(await runCttPointsJob(s.strapi)).toBeNull();
    expect(s.sync).not.toHaveBeenCalled();
    expect(s.runs()).toHaveLength(0);
  });

  it('a failed sync is recorded as FAILED with the code only', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    const s = setup({ pointService: true });
    s.sync.mockRejectedValueOnce(
      new EcommerceCarrierError('CTT_POINTS_SYNC_FAILED', 'kept', false, ['CTT says AUTH bad'])
    );
    await runCttPointsJob(s.strapi);
    expect(s.runs()[0]).toMatchObject({
      job: CTT_POINTS_JOB,
      status: 'FAILED',
      failures: [{ task: 'sync', error: 'CTT_POINTS_SYNC_FAILED' }],
    });
    expect(logged(s.log)).not.toContain('AUTH');
  });
});

describe('manual "Atualizar pontos" (shares the points guard)', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
  });
  afterEach(() => vi.useRealTimers());

  it('answers { alreadyRunning: true } without calling CTT while the points job runs; works after', async () => {
    const s = setup({ pointService: true });
    let finish!: () => void;
    s.sync.mockImplementationOnce(
      () => new Promise((resolve) => (finish = () => resolve({ count: 5, syncedAt: NOW.toISOString() })))
    );
    const job = runCttPointsJob(s.strapi);
    await vi.waitFor(() => expect(s.sync).toHaveBeenCalledTimes(1));
    const controller = EcommerceSettingsController({ strapi: s.strapi });
    const ctx: any = { request: { body: {} }, state: { user: { id: 1 } } };
    await controller.syncCttPickupPoints(ctx);
    expect(ctx.body).toEqual({ alreadyRunning: true });
    expect(s.sync).toHaveBeenCalledTimes(1);
    finish();
    await job;
    expect(await syncCttPointsNow(s.strapi)).toMatchObject({ count: 5 });
    expect(s.sync).toHaveBeenCalledTimes(2);
  });

  it('while the manual sync runs, the 08:00 job and the first copy are skipped; errors reach the caller', async () => {
    const s = setup({ pointService: true });
    let fail!: () => void;
    s.sync.mockImplementationOnce(
      () => new Promise((_r, reject) => (fail = () => reject(new EcommerceCarrierError('CTT_POINTS_SYNC_FAILED', 'x'))))
    );
    const manual = syncCttPointsNow(s.strapi);
    expect(await runCttPointsJob(s.strapi)).toBeNull();
    await triggerCttPointsFirstCopy(s.strapi);
    expect(s.sync).toHaveBeenCalledTimes(1);
    fail();
    await expect(manual).rejects.toMatchObject({ code: 'CTT_POINTS_SYNC_FAILED' });
    expect(await runCttPointsJob(s.strapi)).not.toBeNull();
  });
});

describe('scheduling', () => {
  afterEach(() => {
    stopCttJobs();
    vi.useRealTimers();
  });

  it('tracking runs after start-up and then every hour; stop clears the timers', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    const s = setup();
    s.addShipment();
    startCttJobs(s.strapi);
    startCttJobs(s.strapi); // idempotent
    await vi.advanceTimersByTimeAsync(CTT_TRACKING_FIRST_RUN_MS - 1000);
    expect(s.trackMany).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1000);
    expect(s.trackMany).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(CTT_TRACKING_INTERVAL_MS);
    expect(s.trackMany).toHaveBeenCalledTimes(2);
    stopCttJobs();
    await vi.advanceTimersByTimeAsync(3 * CTT_TRACKING_INTERVAL_MS);
    expect(s.trackMany).toHaveBeenCalledTimes(2);
  });

  it('a restart soon after a run retries when the gap ends, not an hour later', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    const s = setup();
    s.addShipment();
    s.addRun('SUCCESS', 30 * 60_000); // the gap ends 20 minutes from now
    startCttJobs(s.strapi);
    await vi.advanceTimersByTimeAsync(CTT_TRACKING_FIRST_RUN_MS);
    expect(s.trackMany).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(20 * 60_000 - CTT_TRACKING_FIRST_RUN_MS - 1000);
    expect(s.trackMany).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1000);
    expect(s.trackMany).toHaveBeenCalledTimes(1);
    // Then hourly again.
    await vi.advanceTimersByTimeAsync(CTT_TRACKING_INTERVAL_MS);
    expect(s.trackMany).toHaveBeenCalledTimes(2);
  });

  it('the plugin destroy stops the CTT jobs', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    const s = setup({ pointService: true });
    s.addShipment();
    startCttJobs(s.strapi);
    destroy({ strapi: s.strapi });
    await vi.advanceTimersByTimeAsync(2 * DAY);
    expect(s.trackMany).not.toHaveBeenCalled();
    expect(s.sync).not.toHaveBeenCalled();
  });

  it('module inactive: timers fire but nothing is called or recorded', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    const s = setup({ ecommerce: false, pointService: true });
    s.addShipment();
    startCttJobs(s.strapi);
    await vi.advanceTimersByTimeAsync(2 * DAY);
    expect(s.trackMany).not.toHaveBeenCalled();
    expect(s.sync).not.toHaveBeenCalled();
    expect(s.runs()).toHaveLength(0);
  });
});

describe('first copy when a point service is activated (spec 5.1)', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
  });
  afterEach(() => vi.useRealTimers());

  it('an empty copy is synced and recorded', async () => {
    const s = setup({ pointService: true });
    await triggerCttPointsFirstCopy(s.strapi);
    expect(s.sync).toHaveBeenCalledTimes(1);
    expect(s.runs()[0]).toMatchObject({ job: CTT_POINTS_JOB, status: 'SUCCESS' });
  });

  it('a copy older than a day is synced; a fresh one is not', async () => {
    const s = setup({ pointService: true });
    s.db.tables[U.point].push({ id: 1, pupId: '8810363', syncedAt: new Date(Date.now() - 2 * 3_600_000).toISOString() });
    await triggerCttPointsFirstCopy(s.strapi);
    expect(s.sync).not.toHaveBeenCalled();
    s.db.tables[U.point][0].syncedAt = new Date(Date.now() - DAY - 60_000).toISOString();
    await triggerCttPointsFirstCopy(s.strapi);
    expect(s.sync).toHaveBeenCalledTimes(1);
  });

  it('no point service, integration inactive or module inactive: nothing', async () => {
    for (const opts of [{ pointService: false }, { pointService: true, integration: false }, { pointService: true, ecommerce: false }]) {
      const s = setup(opts);
      await triggerCttPointsFirstCopy(s.strapi);
      expect(s.sync).not.toHaveBeenCalled();
      expect(s.runs()).toHaveLength(0);
    }
  });

  it('never throws; a failure is logged by code only', async () => {
    const s = setup({ pointService: true });
    s.sync.mockRejectedValueOnce(new EcommerceCarrierError('CTT_POINTS_SYNC_FAILED', 'msg', false, ['AUTH']));
    await expect(triggerCttPointsFirstCopy(s.strapi)).resolves.toBeUndefined();
    expect(logged(s.log)).toContain('CTT_POINTS_SYNC_FAILED');
    expect(logged(s.log)).not.toContain('AUTH');
    const broken: any = { plugin: () => ({ service: () => undefined }), config: { get: () => undefined }, log: s.log };
    await expect(triggerCttPointsFirstCopy(broken)).resolves.toBeUndefined();
  });

  it('the services save triggers it without waiting for it', async () => {
    const s = setup({ pointService: true });
    let finish!: () => void;
    s.sync.mockImplementationOnce(
      () => new Promise((resolve) => (finish = () => resolve({ count: 5, syncedAt: NOW.toISOString() })))
    );
    s.services.EcommerceSettingsService.saveCttServices = vi.fn(async () => ({ services: {}, active: true }));
    const controller = EcommerceSettingsController({ strapi: s.strapi });
    const ctx: any = { request: { body: {} }, state: { user: { id: 1 } } };
    await controller.saveCttServices(ctx);
    expect(ctx.body).toEqual({ services: {}, active: true });
    await vi.waitFor(() => expect(s.sync).toHaveBeenCalledTimes(1));
    finish();
  });

  it('activating the integration triggers it; other providers and deactivation do not', async () => {
    const s = setup({ pointService: true });
    s.services.EcommerceSettingsService.setActive = vi.fn(async (id: string, active: boolean) => ({ id, active }));
    const controller = EcommerceSettingsController({ strapi: s.strapi });
    await controller.setIntegrationActive({ request: { body: { active: false } }, params: { id: 'ctt-expresso' } } as any);
    await controller.setIntegrationActive({ request: { body: { active: true } }, params: { id: 'dpd-portugal' } } as any);
    await new Promise((r) => setImmediate(r));
    expect(s.sync).not.toHaveBeenCalled();
    await controller.setIntegrationActive({ request: { body: { active: true } }, params: { id: 'ctt-expresso' } } as any);
    await vi.waitFor(() => expect(s.sync).toHaveBeenCalledTimes(1));
  });

  it('a save that leaves the integration inactive does not trigger it', async () => {
    const s = setup({ pointService: true });
    s.services.EcommerceSettingsService.saveCttServices = vi.fn(async () => ({ services: {}, active: false }));
    const controller = EcommerceSettingsController({ strapi: s.strapi });
    await controller.saveCttServices({ request: { body: {} }, state: {} } as any);
    await new Promise((r) => setImmediate(r));
    expect(s.sync).not.toHaveBeenCalled();
  });
});
