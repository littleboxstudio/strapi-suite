import type { Core } from '@strapi/strapi';
import { PLUGIN_ID, type LtbConfigs } from '../../../config';
import { CTT_EXPRESSO_ID, CTT_POINT_SERVICE_IDS, readCttServices } from './domain/cttServices';
import type { PickupPointInput } from './domain/pickupPoints';
import { shippingDestination } from './domain/shippingCountries';
import { selectRate } from './domain/shippingRates';
import { EcommerceCarrierError, EcommerceValidationError } from './errors';
import { buildAllPointsRequest, readPointsResult, type CttPointHours, type CttPointVacation } from './providers/carriers/ctt/pointsPayload';
import { cttCall } from './providers/carriers/ctt/soap';
import { str } from './providers/http';
import type { ProviderRuntime } from './providers/registry';
import type { StoreSettings } from './settings';

export type CttPointType = 'STORE' | 'POST' | 'PAYSHOP' | 'LOCKER';

/** A CTT point as the storefront and the admin receive it (the DPD shape plus `type`, spec 5.3). */
export type CttPickupPoint = {
  id: string;
  name: string;
  address: string;
  address2: null;
  postalCode: string;
  city: string;
  country: 'PT';
  type: CttPointType;
  openingHours: CttPointHours[];
};

/** PuP ID first digit → type. Phone House (2) is inactive at CTT and never offered. */
const POINT_TYPES: Record<string, CttPointType> = { '8': 'STORE', '9': 'POST', '3': 'PAYSHOP', '4': 'LOCKER' };
const DEFAULT_POINT_TYPES = '8,9,3,4';
export const CTT_SEARCH_LIMIT = 10;
/** The full list is ~4.5 MB and takes ~12 s in the sandbox. */
export const CTT_SYNC_TIMEOUT_MS = 60_000;
const INSERT_CHUNK = 200;
const POSTAL_CODE = /^\d{4}-?\d{3}$/;
const LOG = '[ecommerce] ctt points';
/** `details` of a sync whose answer has no DataSet (CTT's answer to an invalid AuthenticationID). */
export const NO_DATASET_HINT = 'No point list returned (check the AuthenticationID).';

type Row = {
  id: number;
  pupId: string;
  type: string;
  name: string | null;
  street: string | null;
  postalCode: string;
  city: string | null;
  latitude: number | string | null;
  longitude: number | string | null;
  openingHours: unknown;
  vacations: unknown;
};

type Settings = {
  getStoreSettings(): Promise<StoreSettings>;
  getRuntime(id: string): Promise<(ProviderRuntime & { active: boolean }) | null>;
};

const invalid = (code: string) => new EcommerceValidationError(code, [{ path: 'postalCode', code }]);

/** The configured point types (Ruling 3: `pointTypes`, default "8,9,3,4"), known types only. */
const configuredTypes = (value: unknown): Set<string> => {
  const raw = typeof value === 'string' ? value : DEFAULT_POINT_TYPES;
  return new Set(
    raw
      .split(',')
      .map((t) => t.trim())
      .filter((t) => t in POINT_TYPES)
  );
};

/** Today in Lisbon as `yyyy-MM-dd`. */
const lisbonToday = (): string =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Lisbon', year: 'numeric', month: '2-digit', day: '2-digit' }).format(
    new Date()
  );

const asArray = <T>(v: unknown): T[] => {
  if (Array.isArray(v)) return v as T[];
  if (typeof v === 'string') {
    try {
      const parsed = JSON.parse(v);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
};

const onVacation = (row: Row, today: string): boolean =>
  asArray<CttPointVacation>(row.vacations).some(
    (v) => typeof v?.from === 'string' && typeof v?.to === 'string' && v.from <= today && today <= v.to
  );

const num = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

type Located = { row: Row; lat: number | null; lon: number | null; cp4: number };

const RAD = Math.PI / 180;
/** Great-circle distance in km. */
const haversine = (aLat: number, aLon: number, bLat: number, bLon: number): number => {
  const dLat = (bLat - aLat) * RAD;
  const dLon = (bLon - aLon) * RAD;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(aLat * RAD) * Math.cos(bLat * RAD) * Math.sin(dLon / 2) ** 2;
  return 12742 * Math.asin(Math.min(1, Math.sqrt(h)));
};

const centroid = (points: Located[]): { lat: number; lon: number } | null => {
  const located = points.filter((p) => p.lat !== null && p.lon !== null);
  if (!located.length) return null;
  return {
    lat: located.reduce((s, p) => s + (p.lat as number), 0) / located.length,
    lon: located.reduce((s, p) => s + (p.lon as number), 0) / located.length,
  };
};

const byName = (a: Located, b: Located) =>
  String(a.row.name ?? '').localeCompare(String(b.row.name ?? ''), 'pt') || a.row.pupId.localeCompare(b.row.pupId);

/**
 * Ruling 10: same CP4 first (by name); then by distance from the centroid of the same-CP4 points
 * or, with none, of the numerically nearest CP4 that has points (the lower one on a tie). Points
 * without coordinates come last.
 */
export function rankPoints<T extends Located>(candidates: T[], cp4: number, limit = CTT_SEARCH_LIMIT): T[] {
  if (!candidates.length) return [];
  const same = candidates.filter((c) => c.cp4 === cp4).sort(byName);
  let anchorCp4 = cp4;
  if (!same.length) {
    anchorCp4 = candidates.reduce((best, c) => {
      const d = Math.abs(c.cp4 - cp4);
      const bd = Math.abs(best - cp4);
      return d < bd || (d === bd && c.cp4 < best) ? c.cp4 : best;
    }, candidates[0].cp4);
  }
  const center = centroid(candidates.filter((c) => c.cp4 === anchorCp4));
  const rest = candidates
    .filter((c) => c.cp4 !== cp4)
    .map((c) => ({
      c,
      d: center && c.lat !== null && c.lon !== null ? haversine(center.lat, center.lon, c.lat, c.lon) : Infinity,
    }))
    .sort((a, b) => a.d - b.d || byName(a.c, b.c))
    .map((x) => x.c);
  return [...same, ...rest].slice(0, limit);
}

const toPoint = (row: Row): CttPickupPoint => ({
  id: row.pupId,
  name: String(row.name ?? ''),
  address: String(row.street ?? ''),
  address2: null,
  postalCode: row.postalCode,
  city: String(row.city ?? ''),
  country: 'PT',
  type: POINT_TYPES[row.type],
  openingHours: asArray<CttPointHours>(row.openingHours),
});

/**
 * CTT Expresso pickup points (Rulings 9–10, spec 5): the module's own copy of CTT's point list
 * (refreshed daily and from the admin), searched locally. Isolated from DPD's `pickupPoints.ts`.
 * Logs carry only an error code or a count: never the AuthenticationID, the XML or point data.
 */
const EcommerceCttPickupPointService = ({ strapi }: { strapi: Core.Strapi }) => {
  const uid = () => {
    const config: LtbConfigs = strapi.config.get(`plugin::${PLUGIN_ID}`);
    return config.uuid.modules.ecommerce.cttPickupPoint;
  };
  const settings = (): Settings => strapi.plugin(PLUGIN_ID).service('EcommerceSettingsService');

  /** The module active with a point service active that has a rate for the postal code (`PICKUP_NOT_AVAILABLE`). */
  const assertAvailable = async (postalCode: string): Promise<ProviderRuntime> => {
    const svc = settings();
    const [runtime, store] = await Promise.all([svc.getRuntime(CTT_EXPRESSO_ID), svc.getStoreSettings()]);
    if (!runtime || !runtime.active) throw invalid('PICKUP_NOT_AVAILABLE');
    const services = readCttServices(runtime.config.services);
    const destination = shippingDestination(store.shippingCountries ?? [], 'PT', postalCode);
    const available = CTT_POINT_SERVICE_IDS.some(
      (id) => services[id].active && selectRate(services[id].rates, destination, 0).ok
    );
    if (!available) throw invalid('PICKUP_NOT_AVAILABLE');
    return runtime;
  };

  const search = async (input: { postalCode: string }): Promise<CttPickupPoint[]> => {
    const raw = input?.postalCode;
    if (typeof raw !== 'string' || !POSTAL_CODE.test(raw)) throw invalid('INVALID_POSTAL_CODE');
    const digits = raw.replace(/\D/g, '');
    const postalCode = `${digits.slice(0, 4)}-${digits.slice(4)}`;
    const runtime = await assertAvailable(postalCode);

    const rows: Row[] = await strapi.db.query(uid()).findMany({
      select: ['id', 'pupId', 'type', 'name', 'street', 'postalCode', 'city', 'latitude', 'longitude', 'openingHours', 'vacations'],
    });
    if (!rows.length) throw new EcommerceCarrierError('PICKUP_POINTS_UNAVAILABLE', 'There is no copy of the CTT points.');

    const types = configuredTypes(runtime.config.pointTypes);
    const today = lisbonToday();
    const candidates: Located[] = rows
      .filter((r) => types.has(String(r.type)) && !onVacation(r, today))
      .map((row) => ({
        row,
        lat: num(row.latitude),
        lon: num(row.longitude),
        cp4: Number(String(row.postalCode).slice(0, 4)),
      }))
      .filter((c) => Number.isInteger(c.cp4));
    return rankPoints(candidates, Number(digits.slice(0, 4))).map((c) => toPoint(c.row));
  };

  const failed = (details?: string[]) => {
    strapi.log?.warn?.(`${LOG} sync failed: CTT_POINTS_SYNC_FAILED`);
    return new EcommerceCarrierError(
      'CTT_POINTS_SYNC_FAILED',
      'The CTT points could not be refreshed; the previous copy is kept.',
      false,
      details?.length ? details : undefined
    );
  };

  return {
    search,

    /** Ruling 10's search by postal code (`NNNN-NNN` or `NNNNNNN`). */
    searchPoints: (postalCode: string) => search({ postalCode }),

    /**
     * The point `id` from the copy (any postal code), in the order's pickup point shape; null when
     * absent. `offered: true` (checkout) also requires a configured type (never Phone House) and
     * no vacation today (Lisbon), as the search; without the integration it is null. Module
     * availability itself (active, point service, rate) is the caller's check.
     */
    async findPoint(id: string, opts: { offered?: boolean } = {}): Promise<PickupPointInput | null> {
      if (typeof id !== 'string' || id.trim() === '') return null;
      const row: Row | null = await strapi.db.query(uid()).findOne({ where: { pupId: id.trim() } });
      if (!row) return null;
      if (opts.offered) {
        const runtime = await settings().getRuntime(CTT_EXPRESSO_ID);
        if (!runtime) return null;
        if (!configuredTypes(runtime.config.pointTypes).has(String(row.type))) return null;
        if (onVacation(row, lisbonToday())) return null;
      }
      const { openingHours: _h, type: _t, ...point } = toPoint(row);
      return point;
    },

    /** How many points the copy has. */
    async count(): Promise<number> {
      return strapi.db.query(uid()).count({});
    },

    /**
     * The copy's status for the admin (spec 5.1): how many points and when they were copied
     * (every row of one sync shares its `syncedAt`); `syncedAt` null when there is no copy.
     */
    async status(): Promise<{ count: number; syncedAt: string | null }> {
      const q = strapi.db.query(uid());
      const count = await q.count({});
      if (!count) return { count: 0, syncedAt: null };
      const newest = await q.findOne({ select: ['syncedAt'], orderBy: { syncedAt: 'desc' } });
      const at = newest?.syncedAt ? new Date(newest.syncedAt) : null;
      return { count, syncedAt: at && !Number.isNaN(at.getTime()) ? at.toISOString() : null };
    },

    /**
     * Refreshes the copy from `ObterTodosPontosEntrega` and replaces every row in one transaction.
     * A failed answer, an `Erros` entry or 0 points keeps the old rows (`CTT_POINTS_SYNC_FAILED`,
     * CTT's messages in `details`). Missing base URL or AuthenticationID: `CARRIER_NOT_CONFIGURED`.
     */
    async sync(): Promise<{ count: number; syncedAt: string }> {
      const runtime = await settings().getRuntime(CTT_EXPRESSO_ID);
      const authenticationId = runtime ? str(runtime, 'authenticationId') : '';
      if (!runtime || !str(runtime, 'baseUrl') || !authenticationId) {
        throw new EcommerceCarrierError('CARRIER_NOT_CONFIGURED', 'Missing CTT fields: baseUrl, authenticationId');
      }
      let read: ReturnType<typeof readPointsResult>;
      try {
        const result = await cttCall(runtime, 'refs', 'ObterTodosPontosEntrega', buildAllPointsRequest(authenticationId), {
          timeoutMs: CTT_SYNC_TIMEOUT_MS,
          write: false,
        });
        read = readPointsResult(result);
      } catch {
        throw failed();
      }
      if (read.errors.length) throw failed(read.errors);
      if (!read.hasDataSet) throw failed([NO_DATASET_HINT]);
      if (!read.points.length) throw failed();

      const syncedAt = new Date().toISOString();
      const data = read.points.map((p) => ({ ...p, syncedAt }));
      try {
        await strapi.db.transaction(async () => {
          const q = strapi.db.query(uid());
          await q.deleteMany({ where: {} });
          for (let i = 0; i < data.length; i += INSERT_CHUNK) {
            await q.createMany({ data: data.slice(i, i + INSERT_CHUNK) });
          }
        });
      } catch {
        // The transaction rolled back: the old copy stays.
        throw failed();
      }
      strapi.log?.info?.(`${LOG} synced: ${data.length} points`);
      return { count: data.length, syncedAt };
    },
  };
};

export default EcommerceCttPickupPointService;
