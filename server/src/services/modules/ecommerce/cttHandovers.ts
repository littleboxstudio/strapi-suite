import type { Core } from '@strapi/strapi';
import { PLUGIN_ID, type LtbConfigs } from '../../../config';
import { CTT_EXPRESSO_ID, CTT_SERVICE_DEFAULTS, CTT_SERVICE_IDS, isCttServiceId, readCttServices } from './domain/cttServices';
import { orderWeightGrams } from './domain/shippingRates';
import { EcommerceCarrierError, EcommerceNotFoundError, EcommerceValidationError } from './errors';
import type { CttDocumentInput } from './cttDocuments';
import { cttAuth, cttSender } from './providers/carriers/cttExpresso';
import {
  buildNewOfferPickUp,
  isCttPickupPeriod,
  readNewOfferPickUp,
  type CttPickupPeriod,
} from './providers/carriers/ctt/pickupPayload';
import { buildCloseShipment, readCloseShipment, type CttDocument } from './providers/carriers/ctt/shipmentPayload';
import { cttCall } from './providers/carriers/ctt/soap';
import type { ProviderRuntime } from './providers/registry';

export type CttHandoverKind = 'STORE' | 'PICKUP';

/** The pickup form (spec 7.3). The page pre-fills the sizes from the variants and the contact from the sender. */
export type CttPickupRequest = {
  date: string;
  period: CttPickupPeriod;
  contactName: string;
  phone: string;
  email: string;
  heightCm: number;
  lengthCm: number;
  widthCm: number;
};

/** A shipment waiting to be handed over: ACTIVE, CTT, with an object code, in no handover. */
export type CttPendingShipment = {
  id: number;
  orderId: number | null;
  orderReference: string | null;
  customerName: string;
  serviceId: string | null;
  serviceName: string;
  objectCode: string;
  createdAt: string | null;
  /** Weight of the shipped units (the variants' weights). */
  weightGrams: number;
  /** The largest variant sizes of the shipment, in cm (0 when unknown): pre-fill only. */
  heightCm: number;
  lengthCm: number;
  widthCm: number;
  /**
   * CTT already reported movement (`deliveryState` past `PRE_ADVISED`): the shipment was most likely
   * closed outside this page (CTT portal). Closing it again would make CTT refuse the whole close,
   * so the page leaves it out of "select all".
   */
  likelyHandedOver: boolean;
};

/**
 * IN_PROGRESS: reserved before CTT is called (its shipments can no longer be cancelled). DONE: CTT
 * answered Success. UNCERTAIN: CTT did not answer; the admin checks the portal and confirms or
 * releases it. Rows written before the status existed (null) read as DONE.
 */
export type CttHandoverStatus = 'IN_PROGRESS' | 'DONE' | 'UNCERTAIN';

export type CttHandoverView = {
  id: number;
  kind: CttHandoverKind;
  status: CttHandoverStatus;
  /** UNCERTAIN, or IN_PROGRESS for longer than any CTT call can take: the admin resolves it. */
  needsReview: boolean;
  shipmentIds: number[];
  objectCodes: string[];
  pickupId: string | null;
  pickupDate: string | null;
  pickupPeriod: string | null;
  proposedDate: string | null;
  actor: string | null;
  createdAt: string | null;
  /** Whether at least one certificate is stored (`certificateIds` not empty). */
  certificateAvailable: boolean;
  /**
   * The stored certificates (document ids, oldest first): one per product of a close or pickup.
   * Download one with `certificate(handoverId, documentId)`; the content is never in the view.
   */
  certificateIds: number[];
  /**
   * The same certificates with the CTT services of each one's product (ids, in the services'
   * order), empty when unknown (the admin then numbers them).
   */
  certificates: CttCertificateView[];
  /** Who confirmed an uncertain handover, and when. */
  resolvedBy: string | null;
  resolvedAt: string | null;
};

export type CttCertificateView = { id: number; serviceIds: string[] };

/**
 * A close/pickup answer: the handover, the selected ids that were not pending (left out), and the
 * distinct certificates CTT issued and how many of them could not be stored (the admin downloads
 * those from the CTT portal).
 */
export type CttHandoverResult = CttHandoverView & {
  skipped: number[];
  certificatesIssued: number;
  certificatesMissing: number;
};

/** A close or a pickup carries many objects and returns the certificate twice. */
export const CTT_HANDOVER_TIMEOUT_MS = 60_000;
/** One close/pickup carries at most this many shipments. */
export const MAX_HANDOVER_SHIPMENTS = 500;
const MAX_PAGE_SIZE = 100;
const LOG = '[ecommerce] ctt handover';
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** `ctt-certificado-<handover>.pdf`, or `…-<n>.pdf` when the handover has several. */
const certificateFilename = (handoverId: number, index: number, total: number): string =>
  total > 1 ? `ctt-certificado-${handoverId}-${index + 1}.pdf` : `ctt-certificado-${handoverId}.pdf`;

/** An IN_PROGRESS row older than this is no longer waiting for CTT (calls time out at 60 s). */
export const CTT_HANDOVER_STALE_MS = 10 * 60_000;

const nothingToHandOver = () =>
  new EcommerceValidationError('Nothing to hand over', [{ path: 'shipmentIds', code: 'CTT_NOTHING_TO_HAND_OVER' }]);
/** CTT may have closed the shipments: the admin checks the portal before trying again (Ruling 12). */
const retryUnsafe = () =>
  new EcommerceValidationError('Check the CTT portal', [{ path: 'action', code: 'CARRIER_RETRY_UNSAFE' }]);

const stateChanged = () =>
  new EcommerceValidationError('Handover changed', [{ path: 'id', code: 'CTT_HANDOVER_STATE_CHANGED' }]);

const clean = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : 0;
};
const idOf = (v: unknown): number | null => {
  const n = Number(v && typeof v === 'object' ? (v as any).id : v);
  return Number.isInteger(n) && n > 0 ? n : null;
};
const ids = (v: unknown): number[] => {
  const list = typeof v === 'string' ? safeJson(v) : v;
  return Array.isArray(list) ? list.map(Number).filter((n) => Number.isInteger(n) && n > 0) : [];
};
const strings = (v: unknown): string[] => {
  const list = typeof v === 'string' ? safeJson(v) : v;
  return Array.isArray(list) ? list.filter((s): s is string => typeof s === 'string') : [];
};
function safeJson(v: string): unknown {
  try {
    return JSON.parse(v);
  } catch {
    return null;
  }
}
const isoOrNull = (v: unknown): string | null =>
  v instanceof Date ? v.toISOString() : typeof v === 'string' && v ? v : null;

/** Today in Lisbon as `yyyy-MM-dd`. */
const lisbonToday = (): string =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Lisbon', year: 'numeric', month: '2-digit', day: '2-digit' }).format(
    new Date()
  );

const isRealDay = (v: string): boolean => {
  if (!DAY.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
};

/** Package sizes CTT accepts: whole cm, at least 1. */
const MAX_CM = 999;

/** Field checks of the pickup form (before any CTT call). */
export function validatePickupRequest(input: CttPickupRequest, today: string = lisbonToday()): CttPickupRequest {
  const errors: { path: string; code: string }[] = [];
  const date = clean(input?.date);
  if (!isRealDay(date)) errors.push({ path: 'date', code: 'invalid' });
  else if (date < today) errors.push({ path: 'date', code: 'past' });
  // Optional: the whole day (09:00–19:00) is the only period (time windows are a paid CTT service).
  const period = input?.period ?? 'ALL_DAY';
  if (!isCttPickupPeriod(period)) errors.push({ path: 'period', code: 'invalid' });
  const contactName = clean(input?.contactName);
  if (!contactName) errors.push({ path: 'contactName', code: 'required' });
  const phone = clean(input?.phone);
  if (!phone) errors.push({ path: 'phone', code: 'required' });
  const email = clean(input?.email);
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) errors.push({ path: 'email', code: 'invalid' });
  const size = (path: keyof CttPickupRequest, max: number): number => {
    const v = (input as any)?.[path];
    if (typeof v !== 'number' || !Number.isInteger(v) || v < 1 || v > max) {
      errors.push({ path, code: 'invalid' });
      return 0;
    }
    return v;
  };
  const heightCm = size('heightCm', MAX_CM);
  const lengthCm = size('lengthCm', MAX_CM);
  const widthCm = size('widthCm', MAX_CM);
  if (errors.length) throw new EcommerceValidationError('Invalid pickup', errors);
  return { date, period: period as CttPickupPeriod, contactName, phone, email, heightCm, lengthCm, widthCm };
}

type Settings = { getRuntime(id: string): Promise<(ProviderRuntime & { active: boolean }) | null> };
type Documents = {
  save(input: CttDocumentInput): Promise<number>;
  read(id: number, scope?: { kind?: 'GUIDE' | 'CERTIFICATE'; handoverId?: number }): Promise<{ filename: string; content: Buffer } | null>;
};
type Orders = { lockOrder(orderId: number): Promise<void> };

type Objects = { id: number; first: string; last: string; product: string; serviceId: string }[];
type Reserved = { row: any; objects: Objects; skipped: number[] };

const errorName = (err: unknown): string => (err instanceof Error ? err.name : typeof err);

/**
 * The CTT services of each certificate, by position. CTT issues one certificate per product, in the
 * order of the products in the request (sandbox, 2026-12-24: a close of Para Amanhã + Em 2 Dias
 * returned their certificates in that order). A close sends its objects grouped by product, so
 * certificate n is the n-th product; a pickup lists them by shipment id, so only a single-product
 * pickup is known. Any count mismatch → unknown (empty lists). No PDF is read.
 */
export function certificateServices(kind: CttHandoverKind, objects: Objects, count: number): string[][] {
  const products: { product: string; services: Set<string> }[] = [];
  for (const o of objects) {
    let group = products.find((p) => p.product === o.product);
    if (!group) products.push((group = { product: o.product, services: new Set() }));
    if (o.serviceId) group.services.add(o.serviceId);
  }
  const known = products.length === count && (kind === 'STORE' || products.length === 1);
  const order = (id: string) => {
    const i = (CTT_SERVICE_IDS as readonly string[]).indexOf(id);
    return i < 0 ? CTT_SERVICE_IDS.length : i;
  };
  return Array.from({ length: count }, (_, i) =>
    known ? [...products[i].services].sort((a, b) => order(a) - order(b)) : []
  );
}

const statusOf = (row: any): CttHandoverStatus =>
  row?.status === 'IN_PROGRESS' || row?.status === 'UNCERTAIN' ? row.status : 'DONE';

/** UNCERTAIN, or an IN_PROGRESS row older than any CTT call (its request died with the process). */
export const handoverNeedsReview = (row: any, now: number = Date.now()): boolean => {
  const status = statusOf(row);
  if (status === 'UNCERTAIN') return true;
  if (status !== 'IN_PROGRESS') return false;
  const started = Date.parse(isoOrNull(row?.createdAt) ?? '');
  return !Number.isFinite(started) || now - started > CTT_HANDOVER_STALE_MS;
};

/**
 * CTT Expresso handovers (spec 7, Ruling 12): closing the day's shipments at a CTT store
 * (`CloseShipment`) or asking CTT to collect them (`NewOfferPickUp`, contextualised). The state
 * lives only in the module's own `ctt-handover` table (and the certificates in `ctt-document`):
 * nothing is written on the shipment or the order. "Pending" is computed, never stored.
 *
 * Correctness does not depend on the in-process queue: before CTT is called, the shipments are
 * reserved in one transaction under the same order locks the cancel path takes (an IN_PROGRESS
 * row), so a cancel either commits first (the shipment is left out) or sees the row and is
 * refused. Success → DONE; a certain failure deletes the reservation; no answer → UNCERTAIN, which
 * the admin confirms or releases after checking the CTT portal. Logs carry ids, codes and counts.
 */
const EcommerceCttHandoverService = ({ strapi }: { strapi: Core.Strapi }) => {
  const uids = () => {
    const config: LtbConfigs = strapi.config.get(`plugin::${PLUGIN_ID}`);
    return config.uuid.modules.ecommerce;
  };
  const settings = (): Settings => strapi.plugin(PLUGIN_ID).service('EcommerceSettingsService');
  const documents = (): Documents => strapi.plugin(PLUGIN_ID).service('EcommerceCttDocumentService');
  const orders = (): Orders => strapi.plugin(PLUGIN_ID).service('EcommerceOrderService');
  const handovers = () => strapi.db.query(uids().cttHandover);

  /** Close, pickup, confirm and release run one at a time in this process (a convenience only). */
  let queue: Promise<unknown> = Promise.resolve();
  const exclusive = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = queue.then(fn, fn);
    queue = run.catch(() => undefined);
    return run;
  };

  const activeRuntime = async (): Promise<ProviderRuntime & { active: boolean }> => {
    const rt = await settings().getRuntime(CTT_EXPRESSO_ID);
    if (!rt || !rt.active) throw new EcommerceCarrierError('CARRIER_NOT_CONFIGURED', 'CTT Expresso is not active.');
    return rt;
  };

  /**
   * Every shipment id in a handover row, whatever its status (IN_PROGRESS, UNCERTAIN, DONE).
   * A full scan of the rows' json lists: fine at about one handover a day; a join table if the
   * volume grows.
   */
  const handedOverIds = async (): Promise<Set<number>> => {
    const rows: any[] = await handovers().findMany({ select: ['id', 'shipmentIds'] });
    return new Set(rows.flatMap((r) => ids(r.shipmentIds)));
  };

  /** Pending shipment rows (optionally only `only`), newest first. */
  const pendingRows = async (only?: number[]): Promise<any[]> => {
    const where: Record<string, unknown> = {
      providerId: CTT_EXPRESSO_ID,
      status: 'ACTIVE',
      externalId: { $null: false },
    };
    if (only) where.id = { $in: only };
    const rows: any[] = await strapi.db.query(uids().shipment).findMany({
      where,
      populate: { order: { select: ['id', 'reference', 'customerSnapshot'] } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });
    const handed = await handedOverIds();
    return rows.filter((r) => clean(r.externalId) !== '' && !handed.has(r.id));
  };

  /** One `Shipment2Close` per shipment, grouped by product (spec 7.3). */
  const objectsOf = (rows: any[], rt: ProviderRuntime): Objects => {
    const services = readCttServices(rt.config.services);
    return rows
      .map((r) => {
        const ctt = (r.metadata && typeof r.metadata === 'object' ? r.metadata.ctt : null) ?? {};
        const first = clean(ctt.firstObject) || clean(r.externalId);
        const product =
          clean(ctt.productCode) || (isCttServiceId(r.serviceId) ? services[r.serviceId].productCode : '');
        return { id: r.id as number, first, last: clean(ctt.lastObject) || first, product, serviceId: clean(r.serviceId) };
      })
      .sort((a, b) => (a.product < b.product ? -1 : a.product > b.product ? 1 : 0));
  };

  const wantedOf = (shipmentIds: number[]): number[] => {
    const wanted = [...new Set((Array.isArray(shipmentIds) ? shipmentIds : []).filter((n) => Number.isInteger(n) && n > 0))];
    if (!wanted.length) throw nothingToHandOver();
    return wanted;
  };

  /**
   * Reserves the selected shipments: an IN_PROGRESS row written under the order locks.
   *
   * Ordering matters on MySQL/MariaDB (InnoDB REPEATABLE READ): the first read inside a
   * transaction fixes its snapshot, so a read before the lock wait could miss a cancel or a rival
   * reservation that committed meanwhile. So the order ids are looked up first, outside the
   * transaction (a shipment never changes order, so this read cannot go stale), and inside the
   * transaction the orders are locked (ascending ids, the lock the cancel path takes) before ANY
   * read; only then are the shipments and the handover rows read. None pending →
   * `CTT_NOTHING_TO_HAND_OVER`.
   */
  const reserve = async (
    kind: CttHandoverKind,
    wanted: number[],
    rt: ProviderRuntime,
    actor: string,
    check?: (objects: Objects) => void
  ): Promise<Reserved> => {
    const candidates: any[] = await strapi.db.query(uids().shipment).findMany({
      where: { id: { $in: wanted } },
      select: ['id'],
      populate: { order: { select: ['id'] } },
    });
    const orderIds = [...new Set(candidates.map((r) => idOf(r.order)).filter((n): n is number => n !== null))].sort(
      (a, b) => a - b
    );
    if (!orderIds.length) throw nothingToHandOver();
    // Strapi types `transaction` as Promise<ReturnType<cb>> (a promise of a promise): unwrapped here.
    return strapi.db.transaction(async (): Promise<Reserved> => {
      for (const orderId of orderIds) await orders().lockOrder(orderId);
      // Every read from here on runs after the last lock.
      const rows = (await pendingRows(wanted)).filter((r) => orderIds.includes(idOf(r.order) as number));
      if (!rows.length) throw nothingToHandOver();
      let objects = objectsOf(rows, rt);
      // A pickup lists its objects by shipment id; a close groups them by product.
      if (kind === 'PICKUP') objects = [...objects].sort((a, b) => a.id - b.id);
      check?.(objects);
      const row = await handovers().create({
        data: {
          kind,
          status: 'IN_PROGRESS',
          shipmentIds: objects.map((o) => o.id),
          objectCodes: objects.map((o) => o.first),
          actor,
          createdAt: new Date().toISOString(),
        },
      });
      return { row, objects, skipped: wanted.filter((id) => !objects.some((o) => o.id === id)) };
    }) as unknown as Promise<Reserved>;
  };

  const toView = (row: any, certificates: CttCertificateView[]): CttHandoverView => ({
    id: row.id,
    kind: row.kind,
    status: statusOf(row),
    needsReview: handoverNeedsReview(row),
    shipmentIds: ids(row.shipmentIds),
    objectCodes: strings(row.objectCodes),
    pickupId: row.pickupId ?? null,
    pickupDate: row.pickupDate ? String(row.pickupDate).slice(0, 10) : null,
    pickupPeriod: row.pickupPeriod ?? null,
    proposedDate: row.proposedDate ?? null,
    actor: row.actor ?? null,
    createdAt: isoOrNull(row.createdAt),
    certificateAvailable: certificates.length > 0,
    certificateIds: certificates.map((c) => c.id),
    certificates,
    resolvedBy: row.resolvedBy ?? null,
    resolvedAt: isoOrNull(row.resolvedAt),
  });

  /**
   * Calls CTT for a reservation and settles it: Success → every certificate stored, row DONE (a failed
   * update leaves the row IN_PROGRESS for the admin and answers `CARRIER_RETRY_UNSAFE`); no answer →
   * UNCERTAIN and `CARRIER_RETRY_UNSAFE`; a certain failure removes the reservation and rethrows.
   */
  const settle = async <A>(
    op: 'close' | 'pickup',
    reserved: Reserved,
    callCtt: (handoverId: number) => Promise<A>,
    done: (answer: A) => { data: Record<string, unknown>; certificates: CttDocument[] }
  ): Promise<CttHandoverResult> => {
    const { row, skipped } = reserved;
    let answer: A;
    try {
      answer = await callCtt(row.id);
    } catch (err) {
      const uncertain = err instanceof EcommerceCarrierError && err.uncertain;
      const code = err instanceof EcommerceCarrierError ? err.code : errorName(err);
      strapi.log?.warn?.(`${LOG} ${row.id} ${op} failed: ${code}${uncertain ? ' (uncertain)' : ''}`);
      if (uncertain) {
        try {
          await handovers().update({ where: { id: row.id }, data: { status: 'UNCERTAIN' } });
        } catch (e) {
          // Still IN_PROGRESS: the page lists it for review once stale.
          strapi.log?.error?.(`${LOG} ${row.id}: not marked uncertain (${errorName(e)})`);
        }
        throw retryUnsafe();
      }
      try {
        await handovers().delete({ where: { id: row.id } });
      } catch (e) {
        strapi.log?.error?.(`${LOG} ${row.id}: reservation not removed (${errorName(e)})`);
      }
      throw err;
    }

    const { data, certificates } = done(answer);
    // One per product: each is its own document of the handover.
    const stored: CttCertificateView[] = [];
    const servicesOf = certificateServices(row.kind, reserved.objects, certificates.length);
    for (const [i, certificate] of certificates.entries()) {
      try {
        const id = await documents().save({
          kind: 'CERTIFICATE',
          filename: certificateFilename(row.id, i, certificates.length),
          base64: certificate.base64,
          handoverId: row.id,
          services: servicesOf[i],
        });
        stored.push({ id, serviceIds: servicesOf[i] });
      } catch (e) {
        // The handover stands (CTT closed the shipments); only this certificate copy is missing.
        strapi.log?.error?.(`${LOG} ${row.id}: certificate ${i + 1} not stored (${errorName(e)})`);
      }
    }
    let saved: any = null;
    try {
      saved = await handovers().update({ where: { id: row.id }, data: { ...data, status: 'DONE' } });
    } catch (e) {
      strapi.log?.error?.(`${LOG} ${row.id}: succeeded at CTT, row not finalised (${errorName(e)})`);
      throw retryUnsafe();
    }
    if (!saved) {
      strapi.log?.error?.(`${LOG} ${row.id}: succeeded at CTT, row not finalised (missing)`);
      throw retryUnsafe();
    }
    strapi.log?.info?.(`${LOG} ${row.id}: ${String(row.kind)} with ${reserved.objects.length} shipments`);
    return {
      ...toView(saved, stored),
      skipped,
      certificatesIssued: certificates.length,
      certificatesMissing: certificates.length - stored.length,
    };
  };

  /** The row of an unresolved handover (UNCERTAIN or stale IN_PROGRESS), else an error. */
  const unresolvedRow = async (handoverId: number): Promise<any> => {
    const id = Number(handoverId);
    const row = Number.isInteger(id) && id > 0 ? await handovers().findOne({ where: { id } }) : null;
    if (!row) throw new EcommerceNotFoundError('Handover not found');
    if (!handoverNeedsReview(row)) throw stateChanged();
    return row;
  };

  /** The certificates of each handover (document id and services), oldest first. */
  const certificateIds = async (handoverIds: number[]): Promise<Map<number, CttCertificateView[]>> => {
    const out = new Map<number, CttCertificateView[]>();
    if (!handoverIds.length) return out;
    const docs: any[] = await strapi.db.query(uids().cttDocument).findMany({
      where: { kind: 'CERTIFICATE', handover: { $in: handoverIds } },
      select: ['id', 'handover', 'services'],
      orderBy: { id: 'asc' },
    });
    for (const d of docs) {
      const h = Number(d.handover);
      const serviceIds = Array.isArray(d.services) ? d.services.filter((x: unknown) => typeof x === 'string') : [];
      out.set(h, [...(out.get(h) ?? []), { id: Number(d.id), serviceIds }]);
    }
    return out;
  };

  return {
    /** Whether the module's page and endpoints are available (the integration is active). */
    async isActive(): Promise<boolean> {
      const rt = await settings().getRuntime(CTT_EXPRESSO_ID);
      return !!rt && rt.active;
    },

    /**
     * The shipments waiting to be handed over, and the sender's contact to pre-fill a pickup.
     * Service names in `locale` (the default English name as fallback).
     */
    async listPending(
      locale?: string
    ): Promise<{ shipments: CttPendingShipment[]; contact: { contactName: string; phone: string; email: string } }> {
      const rt = await activeRuntime();
      const rows = await pendingRows();
      const services = readCttServices(rt.config.services);

      const lineIds = [...new Set(rows.flatMap((r) => (r.items?.lines ?? []).map((l: any) => Number(l?.orderLineId))))].filter(
        (n) => Number.isInteger(n) && n > 0
      );
      const lines: any[] = lineIds.length
        ? await strapi.db.query(uids().orderLine).findMany({ where: { id: { $in: lineIds } } })
        : [];
      const variantOfLine = new Map(lines.map((l) => [l.id, Number(l.variantId)]));
      const variantIds = [...new Set(lines.map((l) => Number(l.variantId)))].filter((n) => Number.isInteger(n) && n > 0);
      const variants: any[] = variantIds.length
        ? await strapi.db.query(uids().variant).findMany({ where: { id: { $in: variantIds } } })
        : [];
      const variantById = new Map(variants.map((v) => [v.id, v]));

      const shipments = rows.map((r): CttPendingShipment => {
        const items = (Array.isArray(r.items?.lines) ? r.items.lines : []).map((l: any) => ({
          variant: variantById.get(variantOfLine.get(Number(l?.orderLineId)) ?? 0),
          quantity: Math.max(0, Number(l?.quantity) || 0),
        }));
        const max = (key: string) => items.reduce((m: number, i: any) => Math.max(m, num(i.variant?.[key])), 0);
        const snapshot = (r.order?.customerSnapshot ?? {}) as Record<string, unknown>;
        const service = isCttServiceId(r.serviceId) ? services[r.serviceId] : null;
        return {
          id: r.id,
          orderId: idOf(r.order),
          orderReference: r.order?.reference ?? null,
          customerName: `${clean(snapshot.firstName)} ${clean(snapshot.lastName)}`.trim(),
          serviceId: r.serviceId ?? null,
          serviceName:
            (service && ((locale && service.name[locale]) || service.name.en)) ||
            (isCttServiceId(r.serviceId) ? CTT_SERVICE_DEFAULTS[r.serviceId].name.en : clean(r.carrierName)),
          objectCode: clean(r.externalId),
          createdAt: isoOrNull(r.createdAt),
          weightGrams: orderWeightGrams(items.map((i: any) => ({ weight: num(i.variant?.weight), quantity: i.quantity }))),
          heightCm: Math.ceil(max('height')),
          lengthCm: Math.ceil(max('depth')),
          widthCm: Math.ceil(max('width')),
          likelyHandedOver: !!clean(r.deliveryState) && clean(r.deliveryState) !== 'PRE_ADVISED',
        };
      });
      const config = rt.config;
      return {
        shipments,
        contact: {
          contactName: clean(config.senderContact) || clean(config.senderName),
          phone: clean(config.senderPhone) || clean(config.senderMobile),
          email: clean(config.senderEmail),
        },
      };
    },

    /**
     * Closes the selected pending shipments (`CloseShipment`) before they are taken to a CTT store.
     * Ids that are not pending are left out (`skipped`); none pending → `CTT_NOTHING_TO_HAND_OVER`.
     */
    closeAtStore(shipmentIds: number[], actor: string): Promise<CttHandoverResult> {
      return exclusive(async () => {
        const rt = await activeRuntime();
        const reserved = await reserve('STORE', wantedOf(shipmentIds), rt, actor);
        return settle(
          'close',
          reserved,
          async () =>
            readCloseShipment(
              await cttCall(rt, 'shipment', 'CloseShipment', buildCloseShipment(reserved.objects, cttAuth(rt)), {
                timeoutMs: CTT_HANDOVER_TIMEOUT_MS,
                write: true,
              })
            ),
          (answer) => ({ data: {}, certificates: answer.certificates })
        );
      });
    },

    /**
     * Asks CTT to collect the selected pending shipments (`NewOfferPickUp` with their objects), which
     * also closes them. CTT may propose another date (`proposedDate`). A shipment with several
     * parcels (first ≠ last object) is refused (`CTT_MULTI_PARCEL_PICKUP`): only its first object
     * code is known, so CTT could not be told to collect every parcel.
     */
    requestPickup(shipmentIds: number[], input: CttPickupRequest, actor: string): Promise<CttHandoverResult> {
      return exclusive(async () => {
        const rt = await activeRuntime();
        const form = validatePickupRequest(input);
        const reserved = await reserve('PICKUP', wantedOf(shipmentIds), rt, actor, (objects) => {
          const multi = objects.filter((o) => o.last !== o.first);
          if (multi.length) {
            throw new EcommerceCarrierError(
              'CTT_MULTI_PARCEL_PICKUP',
              'A pickup cannot include shipments with several parcels.',
              false,
              multi.map((o) => ({ shipmentId: o.id, objectCode: o.first, lastObjectCode: o.last }))
            );
          }
        });
        return settle(
          'pickup',
          reserved,
          async (handoverId) => {
            const body = buildNewOfferPickUp(
              {
                reference: `LB-PCK-${handoverId}`,
                date: form.date,
                period: form.period,
                contactName: form.contactName,
                phone: form.phone,
                email: form.email,
                heightCm: form.heightCm,
                lengthCm: form.lengthCm,
                widthCm: form.widthCm,
                objectCodes: reserved.objects.map((o) => o.first),
                pickupAddress: cttSender(rt),
              },
              cttAuth(rt)
            );
            return readNewOfferPickUp(
              await cttCall(rt, 'pickups', 'NewOfferPickUp', body, { timeoutMs: CTT_HANDOVER_TIMEOUT_MS, write: true })
            );
          },
          (answer) => ({
            data: {
              pickupId: answer.pickupId || null,
              pickupDate: form.date,
              pickupPeriod: form.period,
              proposedDate: answer.proposedDate,
            },
            certificates: answer.certificates,
          })
        );
      });
    },

    /** Previous (DONE) handovers, newest first, with their stored certificates (ids). */
    async list(params: { page?: number; pageSize?: number } = {}): Promise<{
      results: CttHandoverView[];
      pagination: { page: number; pageSize: number; pageCount: number; total: number };
    }> {
      // No CTT call: readable and resolvable with the integration off (the e-commerce module gate still applies).
      const page = Number.isInteger(params.page) && (params.page as number) > 0 ? (params.page as number) : 1;
      const pageSize = Math.min(
        MAX_PAGE_SIZE,
        Number.isInteger(params.pageSize) && (params.pageSize as number) > 0 ? (params.pageSize as number) : 20
      );
      const where = { $or: [{ status: 'DONE' }, { status: { $null: true } }] };
      const [rows, total] = await Promise.all([
        handovers().findMany({
          where,
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          offset: (page - 1) * pageSize,
          limit: pageSize,
        }) as Promise<any[]>,
        handovers().count({ where }) as Promise<number>,
      ]);
      const withCertificate = await certificateIds(rows.map((r) => r.id));
      return {
        results: rows.map((r) => toView(r, withCertificate.get(r.id) ?? [])),
        pagination: { page, pageSize, pageCount: Math.ceil(total / pageSize), total },
      };
    },

    /** Handovers the admin must resolve: UNCERTAIN, and IN_PROGRESS ones older than any CTT call. */
    async listUnresolved(): Promise<CttHandoverView[]> {
      // No CTT call: readable and resolvable with the integration off (the e-commerce module gate still applies).
      const rows: any[] = await handovers().findMany({
        where: { status: { $in: ['IN_PROGRESS', 'UNCERTAIN'] } },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      });
      const open = rows.filter((r) => handoverNeedsReview(r));
      const withCertificate = await certificateIds(open.map((r) => r.id));
      return open.map((r) => toView(r, withCertificate.get(r.id) ?? []));
    },

    /** "Confirmar entrega": the admin saw on the CTT portal that it was closed → DONE (no certificate). */
    confirm(handoverId: number, actor: string): Promise<CttHandoverView> {
      return exclusive(async () => {
        // No CTT call: readable and resolvable with the integration off (the e-commerce module gate still applies).
        const row = await unresolvedRow(handoverId);
        const resolvedAt = new Date().toISOString();
        const { count } = await handovers().updateMany({
          where: { id: row.id, status: row.status },
          data: { status: 'DONE', resolvedBy: actor, resolvedAt },
        });
        if (!count) throw stateChanged();
        strapi.log?.info?.(`${LOG} ${row.id}: confirmed`);
        const withCertificate = await certificateIds([row.id]);
        return toView({ ...row, status: 'DONE', resolvedBy: actor, resolvedAt }, withCertificate.get(row.id) ?? []);
      });
    },

    /**
     * "Libertar envios": the admin saw on the CTT portal that nothing was closed → the row (and every
     * certificate copy of it) is deleted and its shipments are pending (and cancellable) again.
     */
    release(handoverId: number, actor: string): Promise<{ id: number; shipmentIds: number[] }> {
      return exclusive(async () => {
        // No CTT call: readable and resolvable with the integration off (the e-commerce module gate still applies).
        const row = await unresolvedRow(handoverId);
        // One transaction: the row and its certificate copies go together (or neither does).
        await strapi.db.transaction(async () => {
          await strapi.db.query(uids().cttDocument).deleteMany({ where: { handover: row.id } });
          const { count } = await handovers().deleteMany({ where: { id: row.id, status: row.status } });
          if (!count) throw stateChanged();
        });
        strapi.log?.info?.(`${LOG} ${row.id}: released by ${actor}`);
        return { id: row.id, shipmentIds: ids(row.shipmentIds) };
      });
    },

    /**
     * A certificate PDF of the handover: `documentId` (one of its `certificateIds`), else the first.
     * A document of another handover, or none → `EcommerceNotFoundError`.
     */
    async certificate(handoverId: number, documentId?: number): Promise<{ filename: string; content: Buffer }> {
      // No CTT call: readable and resolvable with the integration off (the e-commerce module gate still applies).
      const id = Number(handoverId);
      if (!Number.isInteger(id) || id < 1) throw new EcommerceNotFoundError('Certificate not found');
      const list = ((await certificateIds([id])).get(id) ?? []).map((c) => c.id);
      const index = documentId === undefined ? 0 : list.indexOf(Number(documentId));
      const docId = index >= 0 ? list[index] : undefined;
      const read = docId ? await documents().read(docId, { kind: 'CERTIFICATE', handoverId: id }) : null;
      if (!read) throw new EcommerceNotFoundError('Certificate not found');
      return { filename: certificateFilename(id, index, list.length), content: read.content };
    },

    /**
     * Whether the shipment is in a handover row of any status: DONE (closed / collected),
     * IN_PROGRESS (CTT is being called) or UNCERTAIN (CTT may have closed it). The cancel guard asks
     * this under the order lock (spec 6.4, Ruling 8) and refuses with `CTT_SHIPMENT_CLOSED`; it
     * works with the module off.
     */
    async isHandedOver(shipmentId: number): Promise<boolean> {
      const id = Number(shipmentId);
      if (!Number.isInteger(id) || id < 1) return false;
      return (await handedOverIds()).has(id);
    },
  };
};

export default EcommerceCttHandoverService;
