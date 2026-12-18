import type { Core } from '@strapi/strapi';
import { ECOMMERCE_MODULE, PLUGIN_ID, type LtbConfigs } from '../../../../../../config';
import type { CronRunFailure } from '../../../cronRuns';
import { CTT_EXPRESSO_ID, CTT_POINT_SERVICE_IDS, hasCttCredentials, readCttServices } from '../../../domain/cttServices';
import { utcToZonedWallTime, zonedWallTimeToUtc } from '../../../domain/promotions/time';
import type { ProviderRuntime } from '../../registry';
import type { CarrierTrackingEvent } from '../types';
import { CTT_TRACKING_BATCH } from './trackingPayload';

/**
 * The CTT module's scheduled jobs (Ruling 14, spec 5.1 and 8.1), each recorded in the cron log
 * like the retention sweep:
 * - `ctt-tracking`, every hour: one `GetEventosObjectos_V3` call per 99 objects, applied per
 *   shipment through `applyTrackingEvents`.
 * - `ctt-points`, every day at 08:00 Europe/Lisbon: the point copy, only with a point service on.
 * Both do nothing (no CTT call, no cron row) when the e-commerce module or the CTT integration is
 * inactive or the credentials are missing. Logs carry error codes and counts only.
 */

export const CTT_TRACKING_JOB = 'ctt-tracking';
export const CTT_POINTS_JOB = 'ctt-points';
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
/** CTT allows tracking at most hourly (spec 8.1). */
export const CTT_TRACKING_INTERVAL_MS = HOUR_MS;
/** First tracking run after boot, so it does not compete with the start-up work. */
export const CTT_TRACKING_FIRST_RUN_MS = 5 * 60_000;
/**
 * A tracking run is skipped when the cron log has one that started less than this ago (a restart,
 * or another Strapi instance), so CTT is never asked more than about once an hour.
 */
export const CTT_TRACKING_MIN_GAP_MS = 50 * 60_000;
/** Not delivered: tracked while created less than 60 days ago (spec 8.1). */
export const CTT_TRACKING_MAX_AGE_MS = 60 * DAY_MS;
/** Delivered: still tracked for 30 days after `deliveredAt`, so a return (EMM after EMI) is seen. */
export const CTT_RETURN_WINDOW_MS = 30 * DAY_MS;
/** Timeout of one tracking call (one batch). */
export const CTT_TRACK_CALL_TIMEOUT_MS = 30_000;
/**
 * A run still going after this long is recorded as TIMEOUT (as the retention sweep; same value,
 * so neither job's `interruptStale` marks the other's live run). The tracking loop stops at the
 * next batch.
 */
export const CTT_JOB_TIMEOUT_MS = 10 * 60_000;
/** The daily points copy, 08:00 in Lisbon (spec 5.1, CTT's recommendation). */
export const CTT_POINTS_HOUR = '08:00';
/** The first copy on activation runs only when the copy is empty or older than this. */
export const CTT_POINTS_STALE_MS = DAY_MS;
/** Failures listed in one run row (the counts hold the rest). */
const MAX_FAILURES = 20;
const PAGE = 500;
const MAX_PAGES = 200;
const LOG = '[ecommerce] ctt';

type Outcome = { results: Record<string, number>; failures: CronRunFailure[] };
type CronRuns = {
  start(job: string): Promise<number>;
  finish(id: number, status: 'SUCCESS' | 'FAILED' | 'TIMEOUT', outcome?: Partial<Outcome>): Promise<void>;
  interruptStale(olderThanMs: number): Promise<number>;
};
type TrackMany = (
  objects: string[],
  rt: ProviderRuntime,
  opts?: { timeoutMs?: number }
) => Promise<{ events: Map<string, CarrierTrackingEvent[]>; failed: { codes: string[]; error: string }[] }>;
type Runtime = ProviderRuntime & { active: boolean };
type ShipmentRow = { id: number; externalId: string | null; deliveryState: string | null };

const errorName = (e: unknown) => (e instanceof Error ? e.name : typeof e);
/** The error code (carrier code, first validation issue code), else the error name. Never the message. */
const errorCode = (e: unknown): string => {
  const err = e as { code?: unknown; errors?: { code?: unknown }[] } | null;
  if (err && typeof err.code === 'string' && /^[A-Z0-9_]+$/.test(err.code)) return err.code;
  const issue = Array.isArray(err?.errors) ? err.errors[0]?.code : undefined;
  if (typeof issue === 'string' && /^[A-Z0-9_]+$/.test(issue)) return issue;
  return errorName(e);
};

const service = <T>(strapi: Core.Strapi, name: string): T => strapi.plugin(PLUGIN_ID).service(name) as T;
const uids = (strapi: Core.Strapi) => {
  const config: LtbConfigs = strapi.config.get(`plugin::${PLUGIN_ID}`);
  return { setting: config.uuid.app.setting, ...config.uuid.modules.ecommerce };
};

/**
 * The CTT runtime when the module is usable by a job: e-commerce module on, integration active,
 * every credential present. Otherwise null (the job does nothing).
 */
async function enabledRuntime(strapi: Core.Strapi): Promise<Runtime | null> {
  const setting = await strapi.db
    .query(uids(strapi).setting)
    .findOne({ where: { module: ECOMMERCE_MODULE, property: 'active' } });
  if (setting?.value !== 'true') return null;
  const runtime = await service<{ getRuntime(id: string): Promise<Runtime | null> }>(
    strapi,
    'EcommerceSettingsService'
  ).getRuntime(CTT_EXPRESSO_ID);
  if (!runtime || !runtime.active || !hasCttCredentials(runtime)) return null;
  return runtime;
}

const pointServiceActive = (runtime: Runtime): boolean => {
  const services = readCttServices(runtime.config?.services);
  return CTT_POINT_SERVICE_IDS.some((id) => services[id].active);
};

/** In-process guards: at most one run of each job at a time (the first copy shares the points one). */
const running = { tracking: false, points: false };

/**
 * Runs `work` recorded in the cron log under `job`: a RUNNING row, then SUCCESS (no failure),
 * FAILED, or TIMEOUT after `CTT_JOB_TIMEOUT_MS`. The timeout only writes the TIMEOUT row and turns
 * `aborted()` true (the work stops at its next check); the in-process guard stays held until the
 * work actually settles, so a later run never overlaps one that is still writing.
 */
async function recorded(
  strapi: Core.Strapi,
  job: string,
  guard: keyof typeof running,
  work: (aborted: () => boolean) => Promise<Outcome>
): Promise<Outcome> {
  const runs = () => service<CronRuns>(strapi, 'EcommerceCronRunService');
  const logError = (e: unknown) => strapi.log?.error?.(`[ecommerce] cron log write failed: ${errorName(e)}`);
  let runId: number | null = null;
  try {
    await runs().interruptStale(CTT_JOB_TIMEOUT_MS);
    runId = await runs().start(job);
  } catch (e) {
    logError(e);
  }
  let settled = false;
  let timedOut = false;
  const settle = (status: 'SUCCESS' | 'FAILED' | 'TIMEOUT', outcome?: Partial<Outcome>) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    if (runId !== null) runs().finish(runId, status, outcome).catch(logError);
  };
  const timer = setTimeout(() => {
    timedOut = true;
    strapi.log?.error?.(`${LOG} ${job} timed out`);
    settle('TIMEOUT');
  }, CTT_JOB_TIMEOUT_MS);
  timer.unref?.();
  try {
    const outcome = await work(() => timedOut);
    settle(outcome.failures.length ? 'FAILED' : 'SUCCESS', outcome);
    return outcome;
  } catch (e) {
    const outcome = { results: {}, failures: [{ task: job, error: errorCode(e) }] };
    strapi.log?.error?.(`${LOG} ${job} failed: ${errorCode(e)}`);
    settle('FAILED', outcome);
    return outcome;
  } finally {
    running[guard] = false;
  }
}

/**
 * ACTIVE CTT shipments with an object code that the sweep follows: not delivered and created less
 * than 60 days ago, or delivered less than 30 days ago (`deliveredAt`, or `updatedAt` when a
 * delivered row has none); never RETURNED. CANCELLED, FAILED and PENDING are never tracked.
 */
async function trackedShipments(strapi: Core.Strapi, now: number): Promise<ShipmentRow[]> {
  const activeSince = new Date(now - CTT_TRACKING_MAX_AGE_MS);
  const deliveredSince = new Date(now - CTT_RETURN_WINDOW_MS);
  const out: ShipmentRow[] = [];
  let lastId = 0;
  for (let page = 0; page < MAX_PAGES; page++) {
    const rows: ShipmentRow[] = await strapi.db.query(uids(strapi).shipment).findMany({
      select: ['id', 'externalId', 'deliveryState'],
      where: {
        id: { $gt: lastId },
        providerId: CTT_EXPRESSO_ID,
        status: 'ACTIVE',
        externalId: { $null: false },
        $or: [
          // Not delivered (`<>` never matches NULL, hence the explicit null).
          {
            createdAt: { $gte: activeSince },
            $or: [{ deliveryStatus: { $null: true } }, { deliveryStatus: { $ne: 'DELIVERED' } }],
          },
          // Delivered: a window to see a return (EMM after EMI).
          {
            deliveryStatus: 'DELIVERED',
            $or: [
              { deliveredAt: { $gte: deliveredSince } },
              { deliveredAt: { $null: true }, updatedAt: { $gte: deliveredSince } },
            ],
          },
        ],
      },
      orderBy: { id: 'asc' },
      limit: PAGE,
    });
    for (const r of rows) {
      if (r.deliveryState === 'RETURNED') continue;
      if (typeof r.externalId !== 'string' || !r.externalId.trim()) continue;
      out.push(r);
    }
    if (rows.length < PAGE) break;
    lastId = rows[rows.length - 1].id;
  }
  return out;
}

/**
 * How long until a tracking run may go (0: now). A SUCCESS run, or a RUNNING one that is not stale
 * (another instance), that started less than `CTT_TRACKING_MIN_GAP_MS` ago blocks the rest of the
 * gap. FAILED, TIMEOUT and INTERRUPTED runs never block.
 */
async function gapRemaining(strapi: Core.Strapi, now: number): Promise<number> {
  const since = new Date(now - CTT_TRACKING_MIN_GAP_MS);
  const recent: { startedAt: string | Date } | null = await strapi.db.query(uids(strapi).cronRun).findOne({
    select: ['startedAt'],
    where: {
      job: CTT_TRACKING_JOB,
      $or: [
        { status: 'SUCCESS', startedAt: { $gt: since } },
        { status: 'RUNNING', startedAt: { $gt: new Date(now - CTT_JOB_TIMEOUT_MS) } },
      ],
    },
    orderBy: { startedAt: 'desc' },
  });
  if (!recent) return 0;
  const started = new Date(recent.startedAt).getTime();
  return Number.isNaN(started) ? 0 : Math.max(0, started + CTT_TRACKING_MIN_GAP_MS - now);
}

/** Minimum wait before a retry, so a skipped attempt never spins. */
const MIN_RETRY_MS = 60_000;

/**
 * The hourly tracking sweep. Returns null when it did nothing (module off, credentials missing,
 * another run in progress or a successful one less than 50 minutes ago): no CTT call and no cron
 * row then.
 */
export async function runCttTrackingJob(strapi: Core.Strapi): Promise<Outcome | null> {
  return (await trackingAttempt(strapi)).outcome;
}

/** One tracking attempt; `retryInMs` is set when the gap skipped it (the rest of the gap). */
async function trackingAttempt(strapi: Core.Strapi): Promise<{ outcome: Outcome | null; retryInMs?: number }> {
  if (running.tracking) return { outcome: null };
  running.tracking = true;
  let handedOver = false;
  try {
    const runtime = await enabledRuntime(strapi);
    if (!runtime) return { outcome: null };
    const wait = await gapRemaining(strapi, Date.now());
    if (wait > 0) return { outcome: null, retryInMs: Math.max(wait, MIN_RETRY_MS) };
    const adapter = service<{ adapterFor(id: string): { trackMany?: TrackMany } | null }>(
      strapi,
      'EcommerceShippingService'
    ).adapterFor(CTT_EXPRESSO_ID);
    const trackMany = adapter?.trackMany;
    if (typeof trackMany !== 'function') return { outcome: null };
    const shipments = () =>
      service<{ applyTrackingEvents(id: number, events: CarrierTrackingEvent[]): Promise<void> }>(
        strapi,
        'EcommerceShipmentService'
      );

    handedOver = true;
    const outcome = await recorded(strapi, CTT_TRACKING_JOB, 'tracking', async (aborted) => {
      const rows = await trackedShipments(strapi, Date.now());
      const byCode = new Map<string, ShipmentRow[]>();
      for (const r of rows) {
        const code = (r.externalId as string).trim().toUpperCase();
        byCode.set(code, [...(byCode.get(code) ?? []), r]);
      }
      const codes = [...byCode.keys()];
      const results = { shipments: rows.length, batches: 0, failedBatches: 0, updated: 0, failedShipments: 0 };
      const failures: CronRunFailure[] = [];
      const fail = (task: string, error: string) => {
        if (failures.length < MAX_FAILURES) failures.push({ task, error });
      };
      for (let i = 0; i < codes.length; i += CTT_TRACKING_BATCH) {
        if (aborted()) break;
        const batchNo = ++results.batches;
        const batch = codes.slice(i, i + CTT_TRACKING_BATCH);
        let answer: Awaited<ReturnType<TrackMany>>;
        try {
          answer = await trackMany(batch, runtime, { timeoutMs: CTT_TRACK_CALL_TIMEOUT_MS });
        } catch (e) {
          results.failedBatches++;
          fail(`batch:${batchNo}`, errorCode(e));
          strapi.log?.warn?.(`${LOG} tracking batch ${batchNo} failed: ${errorCode(e)} (${batch.length} objects)`);
          continue;
        }
        for (const f of answer.failed ?? []) {
          results.failedBatches++;
          fail(`batch:${batchNo}`, f.error);
          strapi.log?.warn?.(`${LOG} tracking batch ${batchNo} failed: ${f.error} (${f.codes.length} objects)`);
        }
        for (const [code, events] of answer.events) {
          if (!Array.isArray(events) || !events.length) continue;
          for (const row of byCode.get(code.toUpperCase()) ?? []) {
            if (aborted()) break;
            try {
              await shipments().applyTrackingEvents(row.id, events);
              results.updated++;
            } catch (e) {
              results.failedShipments++;
              fail(`shipment:${row.id}`, errorCode(e));
              strapi.log?.warn?.(`${LOG} tracking update failed: ${errorCode(e)} (shipment ${row.id})`);
            }
          }
        }
      }
      return { results, failures };
    });
    return { outcome };
  } finally {
    // `recorded` releases the guard once the work settles; otherwise release it here.
    if (!handedOver) running.tracking = false;
  }
}

/** Refreshes the points copy, recorded under `ctt-points`. `null`: nothing was done. */
async function pointsRun(strapi: Core.Strapi, when: (runtime: Runtime) => Promise<boolean>): Promise<Outcome | null> {
  if (running.points) return null;
  running.points = true;
  let handedOver = false;
  try {
    const runtime = await enabledRuntime(strapi);
    if (!runtime || !pointServiceActive(runtime) || !(await when(runtime))) return null;
    handedOver = true;
    return await recorded(strapi, CTT_POINTS_JOB, 'points', async () => {
      try {
        const { count } = await service<{ sync(): Promise<{ count: number }> }>(
          strapi,
          'EcommerceCttPickupPointService'
        ).sync();
        return { results: { points: count }, failures: [] };
      } catch (e) {
        strapi.log?.warn?.(`${LOG} points job failed: ${errorCode(e)}`);
        return { results: { points: 0 }, failures: [{ task: 'sync', error: errorCode(e) }] };
      }
    });
  } finally {
    if (!handedOver) running.points = false;
  }
}

/** What the admin "refresh points" button gets when a copy is already running. */
export type CttPointsAlreadyRunning = { alreadyRunning: true };

/**
 * The admin "Atualizar pontos" button (Task 4's endpoint): the same `sync()` under the same
 * in-process guard as the 08:00 job and the first copy, so it never overlaps them. When one is
 * running it answers `{ alreadyRunning: true }` without calling CTT. Errors reach the caller as
 * before (`CTT_POINTS_SYNC_FAILED` with `details`, `CARRIER_NOT_CONFIGURED`); no cron row.
 */
export async function syncCttPointsNow(
  strapi: Core.Strapi
): Promise<{ count: number; syncedAt: string } | CttPointsAlreadyRunning> {
  if (running.points) return { alreadyRunning: true };
  running.points = true;
  try {
    return await service<{ sync(): Promise<{ count: number; syncedAt: string }> }>(
      strapi,
      'EcommerceCttPickupPointService'
    ).sync();
  } finally {
    running.points = false;
  }
}

/** The daily points copy (only with a point service active). */
export const runCttPointsJob = (strapi: Core.Strapi): Promise<Outcome | null> => pointsRun(strapi, async () => true);

/**
 * Spec 5.1: the first copy when a point service is activated. Runs the points job when the copy
 * is empty or older than a day. Never throws (it runs after the save has answered); failures are
 * logged by code only.
 */
export async function triggerCttPointsFirstCopy(strapi: Core.Strapi): Promise<void> {
  try {
    await pointsRun(strapi, async () => {
      const newest = await strapi.db.query(uids(strapi).cttPickupPoint).findOne({
        select: ['syncedAt'],
        orderBy: { syncedAt: 'desc' },
      });
      const at = newest?.syncedAt ? new Date(newest.syncedAt).getTime() : NaN;
      return Number.isNaN(at) || Date.now() - at > CTT_POINTS_STALE_MS;
    });
  } catch (e) {
    strapi.log?.warn?.(`${LOG} points first copy skipped: ${errorCode(e)}`);
  }
}

/** The next 08:00 Europe/Lisbon strictly after `nowMs` (DST-safe: computed from the wall date). */
export function nextCttPointsRunAt(nowMs: number): number {
  const wall = utcToZonedWallTime(new Date(nowMs).toISOString(), 'Europe/Lisbon');
  const [y, m, d] = (wall ?? new Date(nowMs).toISOString()).slice(0, 10).split('-').map(Number);
  for (let add = 0; add < 3; add++) {
    const day = new Date(Date.UTC(y, m - 1, d + add)).toISOString().slice(0, 10);
    const at = Date.parse(zonedWallTimeToUtc(`${day}T${CTT_POINTS_HOUR}`, 'Europe/Lisbon') ?? '');
    if (!Number.isNaN(at) && at > nowMs) return at;
  }
  return nowMs + DAY_MS;
}

let timers: { tracking: NodeJS.Timeout | null; points: NodeJS.Timeout | null } | null = null;

const quietly = (strapi: Core.Strapi, job: string, p: Promise<unknown>) =>
  p.catch((e) => strapi.log?.error?.(`${LOG} ${job} failed: ${errorCode(e)}`));

/**
 * Schedules both jobs (tracking 5 minutes after boot and then hourly; points daily at 08:00
 * Lisbon). Idempotent; stop with `stopCttJobs`. The timers never keep the process alive.
 * A tracking attempt skipped by the gap (a restart soon after a run) retries when the gap ends,
 * not a full hour later.
 */
export function startCttJobs(strapi: Core.Strapi): void {
  if (timers) return;
  const state: NonNullable<typeof timers> = { tracking: null, points: null };
  const scheduleTracking = (delay: number) => {
    if (timers !== state) return;
    state.tracking = setTimeout(async () => {
      const startedAt = Date.now();
      let next = CTT_TRACKING_INTERVAL_MS;
      try {
        const { retryInMs } = await trackingAttempt(strapi);
        next = retryInMs ?? Math.max(MIN_RETRY_MS, startedAt + CTT_TRACKING_INTERVAL_MS - Date.now());
      } catch (e) {
        strapi.log?.error?.(`${LOG} ${CTT_TRACKING_JOB} failed: ${errorCode(e)}`);
      }
      scheduleTracking(next);
    }, delay);
    state.tracking.unref?.();
  };
  const schedulePoints = () => {
    if (timers !== state) return;
    const now = Date.now();
    state.points = setTimeout(() => {
      void quietly(strapi, CTT_POINTS_JOB, runCttPointsJob(strapi));
      schedulePoints();
    }, nextCttPointsRunAt(now) - now);
    state.points.unref?.();
  };
  timers = state;
  scheduleTracking(CTT_TRACKING_FIRST_RUN_MS);
  schedulePoints();
}

export function stopCttJobs(): void {
  if (!timers) return;
  if (timers.tracking) clearTimeout(timers.tracking);
  if (timers.points) clearTimeout(timers.points);
  timers = null;
}
