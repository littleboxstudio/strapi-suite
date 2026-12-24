import type { Core } from '@strapi/strapi';
import { PLUGIN_ID, LtbConfigs } from '../../../config';
import {
  EcommerceCarrierError,
  EcommerceNotFoundError,
  EcommerceValidationError,
  type ValidationIssue,
} from './errors';
import { isUniqueViolation } from './dbErrors';
import { type FulfillmentStatus, type OrderActionKey } from './domain/orders';
import { randomUUID } from 'crypto';
import {
  orderDeliveryStatus,
  reservedQuantities,
  validateDeliveryDate,
  normalizeDeliveryDate,
  validateShipmentRequest,
} from './domain/fulfillment';
import { orderWeightGrams } from './domain/shippingRates';
import {
  deliveryStateKey,
  isDeliveryState,
  latestDeliveryState,
  notifiesDeliveryState,
  type DeliveryState,
} from './domain/deliveryStates';
import { shippingDestination, type ShippingCountry, type ShippingDestination } from './domain/shippingCountries';
import type {
  CarrierAdapter,
  CarrierCallOptions,
  CarrierDocumentStore,
  CarrierTrackingEvent,
  CarrierShipmentItem,
  CarrierShipmentRequest,
  CarrierShipmentResult,
} from './providers/carriers/types';
import type { ProviderRuntime } from './providers/registry';
import type { OrderHistoryEntry } from './orderHistory';
import type { LoadedShipment, OrderState } from './orders';
import type { ManualMethod } from './settings';
import {
  CTT_EXPRESSO_ID,
  CTT_SERVICE_IDS,
  isCttPointService,
  isCttServiceId,
  readCttServices,
  type CttServiceId,
} from './domain/cttServices';
import { DPD_SERVICE_IDS, readDpdServices, type DpdServiceId } from './domain/dpdServices';
import { hasLinePoints, readShippingLines, withoutLinePoints } from './domain/shippingLines';
import {
  applyPickupPoint,
  customerAddressOf,
  customerDestinationOf,
  deliveryChangeEntry,
  isDpdPickup,
  isCttPoint,
  isStorePickup,
  nextPickupPoint,
  readPickupPoint,
  type OrderPickupPoint,
} from './domain/pickupPoints';
import {
  STORE_PICKUP_ID,
  STORE_PICKUP_SERVICE_ID,
  servedStores,
  type PickupStore,
  type StorePickupConfig,
} from './domain/storePickup';
import { MAX_PICKUP_POINT_ID_LENGTH } from './domain/storefront/limits';
import { DPD_PORTUGAL_ID } from './providers/definitions/dpd-portugal';
import { getProviderDefinition } from './providers/registry';

/** Creating a carrier shipment may take long (label generation): 30 s, passed to the adapter. */
export const CREATE_SHIPMENT_TIMEOUT_MS = 30000;
/**
 * CTT Expresso answers CreateShipment in 10–30 s, sometimes more (it generates the guide), so its
 * create call waits 90 s. Still below `STUCK_PENDING_SHIPMENT_MS` with the backstop.
 */
export const CTT_CREATE_SHIPMENT_TIMEOUT_MS = 90000;
/** The create timeout for a carrier: CTT's own, else the common one. */
export const createShipmentTimeout = (providerId: string): number =>
  providerId === CTT_EXPRESSO_ID ? CTT_CREATE_SHIPMENT_TIMEOUT_MS : CREATE_SHIPMENT_TIMEOUT_MS;
/** Every other carrier call (cancel, label). */
export const CARRIER_CALL_TIMEOUT_MS = 15000;
/** Our own backstop on top of the timeout handed to the adapter. */
const BACKSTOP_GRACE_MS = 5000;
/**
 * A carrier shipment still PENDING without an outcome after this long was abandoned between its two
 * transactions (the process died): it is treated as UNCERTAIN, so `retry` can settle it. Well above
 * the create timeout and its backstop, so a request still in flight is never retried.
 */
export const STUCK_PENDING_SHIPMENT_MS = 2 * 60 * 1000;

const MAX_CARRIER_NAME = 120;
const MAX_URL = 2000;
const MAX_TEXT = 255;
const MAX_REASON = 500;
const MAX_ID = 64;
/** Parcels of a carrier shipment (DPD `encomenda_num_volumes`). */
export const MAX_PARCELS = 99;

export type ShipmentInput = {
  lines: { orderLineId: number; quantity: number }[];
  method:
    | {
        mode: 'MANUAL';
        /** Only 'manual'. */
        providerId?: string;
        /** The manual method's id (its name is `carrierName`). */
        serviceId?: string;
        carrierName: string;
        trackingCode?: string;
        trackingUrl?: string;
      }
    | {
        mode: 'CARRIER';
        /** The carrier chosen in the ship modal; absent: the order's method. */
        providerId?: string;
        /** Its service (DPD: EXPRESS / PICKUP); absent with the order's provider: the order's. */
        serviceId?: string | null;
      }
    | {
        /** Store pickup (store pickup ruling 1): no carrier, always notified. */
        mode: 'STORE_PICKUP';
        /** The store; absent: the order's. Another store of the order's market swaps it. */
        pickupPointId?: string;
      };
  /** Ignored for STORE_PICKUP (the customer is always notified). */
  notifyCustomer: boolean;
  idempotencyKey: string;
  /** Carrier shipments: number of parcels, an integer 1–99 (1 when absent). Ignored for STORE_PICKUP. */
  parcels?: number;
};

export type ShipmentItem = {
  orderLineId: number;
  sku: string;
  name: string;
  option: string | null;
  quantity: number;
};

/** A delivery method the ship modal offers (`shipMethods`). */
export type ShipMethodView = {
  providerId: string;
  serviceId: string | null;
  name: string;
  kind: 'MANUAL' | 'CARRIER' | 'STORE_PICKUP';
  /** The order's own method: always listed, preselected. */
  original: boolean;
  /** DPD Pickup: ships to the order's pickup point. */
  requiresPickupPoint?: true;
  /** The number of parcels is asked (DPD). */
  parcels?: true;
  /**
   * STORE_PICKUP: the current stores of the order's market, the order's own store first when it is
   * no longer among them (it is a snapshot).
   */
  stores?: PickupStore[];
  /** STORE_PICKUP: the store the next shipment goes to, or null (not a Store pickup order). */
  selectedStoreId?: string | null;
};

export type ShipmentView = {
  id: number;
  status: string;
  providerId: string;
  serviceId: string | null;
  carrierName: string;
  items: ShipmentItem[];
  trackingCode: string | null;
  trackingUrl: string | null;
  labelAvailable: boolean;
  deliveryStatus: string | null;
  deliverySource: string | null;
  /** The latest normalised carrier state (spec 8.2; `DeliveryState`), null until the carrier reports one. */
  deliveryState: DeliveryState | null;
  deliveryStateAt: string | null;
  shippedAt: string | null;
  deliveredAt: string | null;
  cancelledAt: string | null;
  error: string | null;
  createdAt: string | null;
  /**
   * The shipment's outcome is unknown (uncertain, or stuck PENDING), by the server clock: "Retry"
   * when `carrierSupport.retry`, otherwise "Mark as failed" after checking the carrier's portal.
   */
  retryable: boolean;
  /** What the carrier's integration can do; null for manual and store pickup shipments. */
  carrierSupport: CarrierSupport | null;
  /** Store pickup shipments: the store it was shipped to, as it was then (admin only). */
  store?: PickupStore;
  /** DPD Pickup shipments: the point it was shipped to, as it was then. */
  pickupPoint?: PickupStore;
  events: {
    type: string;
    /** The carrier's event code (TRACKING), or the state (STATE_CHANGED). */
    code: string | null;
    description: string | null;
    /** Where the carrier event happened (a carrier site), when it says. */
    location: string | null;
    occurredAt: string | null;
    source: string | null;
  }[];
};

export type CarrierSupport = {
  /** An uncertain shipment may be created again with the same reference (no duplicate). */
  retry: boolean;
  /** The shipment is cancelled at the carrier (otherwise only here). */
  cancel: boolean;
  /** Tracking can be refreshed from the carrier. */
  tracking: boolean;
};

/** A cancelled shipment; `carrierCancelled` only for one the carrier held (false: cancel it there too). */
export type CancelledShipmentView = ShipmentView & { carrierCancelled?: boolean };

/** A carrier time shown for `row`: never in the future, never before the shipment (as stored events). */
const clampToShipment = (row: any, iso: string, nowMs: number): string => {
  let ms = Math.min(new Date(iso).getTime(), nowMs);
  if (Number.isNaN(ms)) return iso;
  const shippedMs = new Date(row.shippedAt ?? row.createdAt).getTime();
  if (!Number.isNaN(shippedMs)) ms = Math.max(ms, shippedMs);
  return new Date(ms).toISOString();
};

/** The capabilities of `adapter`; an unknown adapter keeps the default (everything attempted). */
export const carrierSupportOf = (adapter: CarrierAdapter | null | undefined): CarrierSupport =>
  adapter
    ? {
        retry: adapter.deduplicatesByReference !== false,
        cancel: typeof adapter.cancelShipment === 'function',
        tracking: typeof adapter.track === 'function',
      }
    : { retry: true, cancel: true, tracking: true };

/** The stored `items` JSON (`{ lines: [...] }`), malformed entries dropped. */
export const shipmentItemsOf = (row: any): ShipmentItem[] => {
  const lines = row?.items?.lines;
  if (!Array.isArray(lines)) return [];
  return lines
    .filter((i: any) => i && typeof i === 'object' && Number.isInteger(Number(i.orderLineId)))
    .map((i: any) => ({
      orderLineId: Number(i.orderLineId),
      sku: typeof i.sku === 'string' ? i.sku : '',
      name: typeof i.name === 'string' ? i.name : '',
      option: typeof i.option === 'string' ? i.option : null,
      quantity: Number.isFinite(Number(i.quantity)) ? Number(i.quantity) : 0,
    }));
};

const clean = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const idOf = (v: any): number | null => (v && typeof v === 'object' ? (v.id ?? null) : (v ?? null));

const isHttpUrl = (v: string): boolean => {
  if (v.length > MAX_URL) return false;
  try {
    const u = new URL(v);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
};

const invalid = (path: string, code: string) =>
  new EcommerceValidationError('Invalid shipment', [{ path, code }]);

const notAvailable = () => invalid('action', 'ACTION_NOT_AVAILABLE');

/** A carrier error code safe to store and return; anything else is CARRIER_REQUEST_FAILED. */
const carrierCode = (err: unknown): EcommerceCarrierError['code'] =>
  err instanceof EcommerceCarrierError ? err.code : 'CARRIER_REQUEST_FAILED';

/**
 * PENDING/UNCERTAIN, or PENDING with no outcome recorded for longer than
 * `STUCK_PENDING_SHIPMENT_MS` (abandoned between the two transactions).
 */
const isRetryable = (row: any, now: number): boolean => {
  if (row?.status !== 'PENDING') return false;
  if (row.error === 'UNCERTAIN') return true;
  if (row.error) return false;
  const created = Date.parse(row.createdAt ?? '');
  return Number.isFinite(created) && now - created > STUCK_PENDING_SHIPMENT_MS;
};

/**
 * Only an `EcommerceCarrierError` without `uncertain` proves the carrier did nothing. Any other
 * failure (a timeout, an unexpected exception) may have happened after the carrier accepted.
 */
const isUncertain = (err: unknown): boolean =>
  !(err instanceof EcommerceCarrierError) || err.uncertain;

const withTimeout = <T>(work: Promise<T>, ms: number, uncertain: boolean): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new EcommerceCarrierError('TIMEOUT', 'TIMEOUT', uncertain)),
      ms
    );
  });
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
};

type NormalizedInput = {
  lines: { orderLineId: number; quantity: number }[];
  method:
    | {
        mode: 'MANUAL';
        serviceId: string | null;
        carrierName: string;
        trackingCode: string | null;
        trackingUrl: string | null;
      }
    | { mode: 'CARRIER'; providerId?: string; serviceId?: string | null }
    | { mode: 'STORE_PICKUP'; pickupPointId: string | null };
  notifyCustomer: boolean;
  idempotencyKey: string;
  parcels: number;
};

const normalizeInput = (input: ShipmentInput): NormalizedInput => {
  const errors: ValidationIssue[] = [];
  const raw = (input && typeof input === 'object' ? input : {}) as Partial<ShipmentInput>;

  const idempotencyKey = clean(raw.idempotencyKey);
  if (!idempotencyKey) errors.push({ path: 'idempotencyKey', code: 'required' });
  else if (idempotencyKey.length > MAX_TEXT)
    errors.push({ path: 'idempotencyKey', code: 'too_long' });

  const m = (raw.method && typeof raw.method === 'object' ? raw.method : {}) as Record<
    string,
    unknown
  >;
  // Store pickup always notifies and has no parcels: both are ignored.
  const storePickup = m.mode === 'STORE_PICKUP';

  const notifyCustomer = storePickup || raw.notifyCustomer === undefined ? true : raw.notifyCustomer;
  if (typeof notifyCustomer !== 'boolean') errors.push({ path: 'notifyCustomer', code: 'invalid' });

  /** An optional id (provider or service): a non-blank string of at most 64 characters. */
  const optionalId = (key: 'providerId' | 'serviceId'): string | undefined => {
    const v = m[key];
    if (v === undefined || v === null) return undefined;
    const id = clean(v);
    if (!id || id.length > MAX_ID) {
      errors.push({ path: `method.${key}`, code: 'invalid' });
      return undefined;
    }
    return id;
  };
  let method: NormalizedInput['method'] = { mode: 'CARRIER' };
  if (m.mode === 'MANUAL') {
    const providerId = optionalId('providerId');
    if (providerId !== undefined && providerId !== 'manual')
      errors.push({ path: 'method.providerId', code: 'invalid' });
    const serviceId = optionalId('serviceId') ?? null;
    const carrierName = clean(m.carrierName);
    if (!carrierName) errors.push({ path: 'method.carrierName', code: 'required' });
    else if (carrierName.length > MAX_CARRIER_NAME)
      errors.push({ path: 'method.carrierName', code: 'too_long' });
    const trackingCode = clean(m.trackingCode) || null;
    if (trackingCode && trackingCode.length > MAX_TEXT)
      errors.push({ path: 'method.trackingCode', code: 'too_long' });
    const trackingUrl = clean(m.trackingUrl) || null;
    if (trackingUrl && !isHttpUrl(trackingUrl))
      errors.push({ path: 'method.trackingUrl', code: 'invalid_url' });
    method = { mode: 'MANUAL', serviceId, carrierName, trackingCode, trackingUrl };
  } else if (m.mode === 'CARRIER') {
    const providerId = optionalId('providerId');
    // `null`: no service; absent: the order's (with its provider).
    const serviceId = m.serviceId === null ? null : optionalId('serviceId');
    method = {
      mode: 'CARRIER',
      ...(providerId !== undefined ? { providerId } : {}),
      ...(serviceId !== undefined ? { serviceId } : {}),
    };
  } else if (storePickup) {
    const v = m.pickupPointId;
    let pickupPointId: string | null = null;
    if (v !== undefined && v !== null) {
      if (typeof v !== 'string') errors.push({ path: 'method.pickupPointId', code: 'invalid' });
      else pickupPointId = clean(v) || null;
    }
    method = { mode: 'STORE_PICKUP', pickupPointId };
  } else {
    errors.push({ path: 'method.mode', code: 'invalid_mode' });
  }

  const parcels = storePickup || raw.parcels === undefined || raw.parcels === null ? 1 : raw.parcels;
  if (typeof parcels !== 'number' || !Number.isInteger(parcels) || parcels < 1 || parcels > MAX_PARCELS)
    errors.push({ path: 'parcels', code: 'invalid' });

  if (errors.length) throw new EcommerceValidationError('Invalid shipment', errors);
  return {
    lines: Array.isArray(raw.lines) ? raw.lines : [],
    method,
    notifyCustomer: notifyCustomer as boolean,
    idempotencyKey,
    parcels: parcels as number,
  };
};

type Collector = { emit(e: any): void; flush(): Promise<void> };

/**
 * The outcome of `createShipment`. `contacted: false` means the request never left (building it
 * failed), so the outcome is definitive.
 */
type CarrierCall =
  | { result: CarrierShipmentResult; externalId: string }
  | { error: unknown; contacted: boolean; externalId?: undefined };

/** Shipments (design 4.10): manual, or created through the order's carrier adapter. */
const EcommerceShipmentService = ({ strapi }: { strapi: Core.Strapi }) => {
  const uids = () => {
    const config: LtbConfigs = strapi.config.get(`plugin::${PLUGIN_ID}`);
    return config.uuid.modules.ecommerce;
  };
  const service = (name: string): any => strapi.plugin(PLUGIN_ID).service(name);
  const orders = (): {
    lockOrder(orderId: number): Promise<void>;
    computeOrderState(orderId: number): Promise<OrderState>;
    assertAction(state: OrderState, action: OrderActionKey, allowed?: boolean): void;
    recalculate(
      orderId: number,
      opts?: { actor?: string; operationId?: string }
    ): Promise<{ fulfillmentStatus: FulfillmentStatus }>;
  } => service('EcommerceOrderService');
  const shipping = (): {
    carrierFor(
      providerId: string,
      opts?: { forShipment?: boolean }
    ): Promise<{ adapter: CarrierAdapter; runtime: ProviderRuntime }>;
    adapterFor(providerId: string): CarrierAdapter | null;
  } => service('EcommerceShippingService');
  /** Manual and store pickup shipments never go through a carrier. */
  const carrierless = (providerId: string): boolean =>
    !providerId || providerId === 'manual' || providerId === STORE_PICKUP_ID;
  /** The registered adapter of a carrier shipment (null for manual, store pickup or an unknown provider). */
  const adapterOf = (providerId: string): CarrierAdapter | null =>
    carrierless(providerId) ? null : (shipping().adapterFor(providerId) ?? null);
  const supportOf = (providerId: string): CarrierSupport | null =>
    carrierless(providerId) ? null : carrierSupportOf(adapterOf(providerId));
  const history = (): { record(entry: OrderHistoryEntry): Promise<void> } =>
    service('EcommerceOrderHistoryService');
  const settings = (): {
    getActiveProviders(category: 'carrier'): Promise<string[]>;
    listManualMethods(): Promise<ManualMethod[]>;
    getRuntime(id: string): Promise<(ProviderRuntime & { active: boolean }) | null>;
    getStorePickup(): Promise<StorePickupConfig>;
    findStore(country: string, id: string): Promise<PickupStore | null>;
    getStoreSettings(): Promise<{ shippingCountries?: ShippingCountry[] }>;
  } => service('EcommerceSettingsService');
  const defaultLocale = async (): Promise<string> =>
    strapi.plugin('i18n').service('locales').getDefaultLocale();
  /** A localized name: `locale`, then the default locale, then any. */
  const nameIn = (names: unknown, locale: string | undefined, fallback: string): string => {
    const map = (names && typeof names === 'object' ? names : {}) as Record<string, unknown>;
    const pick = (l: string | undefined) => (l ? clean(map[l]) : '');
    return pick(locale) || pick(fallback) || Object.values(map).map(clean).find(Boolean) || '';
  };
  const definitionName = (providerId: string): string =>
    getProviderDefinition(providerId)?.name ?? providerId;
  const isDpdService = (id: unknown): id is DpdServiceId =>
    (DPD_SERVICE_IDS as readonly unknown[]).includes(id);
  const events = (): { collector(): Collector } => service('EcommerceEventBus');
  /** CTT Expresso module services: its private documents and its handovers (Rulings 6, 8). */
  const cttDocuments = (): {
    save(input: { kind: 'GUIDE' | 'CERTIFICATE'; filename: string; base64: string; shipmentId?: number | null }): Promise<number>;
    read(
      id: number,
      scope?: { kind?: 'GUIDE' | 'CERTIFICATE'; shipmentId?: number }
    ): Promise<{ filename: string; content: Buffer } | null>;
  } => service('EcommerceCttDocumentService');
  const cttHandovers = (): { isHandedOver(shipmentId: number): Promise<boolean> } =>
    service('EcommerceCttHandoverService');
  /**
   * The carrier call options of a shipment: CTT keeps its guides in the module's private document
   * table, bound to the shipment. Other carriers get the timeout only.
   */
  // The guide is saved during `createShipment`, outside the transactions. If transaction 2 then
  // aborts (ORDER_CHANGED, SHIPMENT_STATE_CHANGED), the document stays stored with its `shipment`
  // id but no `labelRef` points at it: unlinked, never served (reads are scoped to the shipment).
  const callOptions = (providerId: string, shipmentId: number, timeoutMs: number): CarrierCallOptions => {
    if (providerId !== CTT_EXPRESSO_ID) return { timeoutMs };
    const documents: CarrierDocumentStore = {
      save: async (doc) => {
        try {
          return await cttDocuments().save({ ...doc, shipmentId });
        } catch (err) {
          strapi.log?.warn?.(`[ecommerce] CTT guide of shipment ${shipmentId} not stored: ${err instanceof Error ? err.name : typeof err}`);
          throw err;
        }
      },
      // Only this shipment's guide: a labelRef can never reach another shipment's or a certificate.
      read: (id) => cttDocuments().read(id, { kind: 'GUIDE', shipmentId }),
    };
    return { timeoutMs, documents };
  };

  // ---------------------------------------------------------------------------
  // The order's point (DPD Pickup or Store pickup)
  // ---------------------------------------------------------------------------

  /** The order's current method (kept in step with its shipping lines by order editing). */
  const methodOf = (order: any): { providerId: string; serviceId: string | null; name: string } => {
    const m = (order?.shippingMethod ?? {}) as Record<string, unknown>;
    return {
      providerId: clean(m.providerId),
      serviceId: m.serviceId != null ? String(m.serviceId) : null,
      name: clean(m.name),
    };
  };
  /**
   * The DPD point the order's next shipment goes to (the order is DPD Pickup), or null: the point
   * of its current shipping line once it has shipments, else its own (`nextPickupPoint`).
   */
  const dpdPointOf = (order: any): OrderPickupPoint | null => {
    const point = nextPickupPoint(order);
    const m = methodOf(order);
    return point && clean(point.id) && isDpdPickup(m.providerId, m.serviceId) ? point : null;
  };
  /**
   * The CTT point the order's next shipment goes to (the order's method is a CTT point service), or
   * null: a CTT point of its current line or of the order (`nextPickupPoint` matches the kind, so a
   * stale DPD point or a store is never sent to CTT).
   */
  const cttPointOf = (order: any): OrderPickupPoint | null => {
    const point = nextPickupPoint(order);
    const m = methodOf(order);
    return point && clean(point.id) && isCttPoint(m.providerId, m.serviceId) ? point : null;
  };
  /** The store the order's next shipment goes to (the order is Store pickup), or null. */
  const storePointOf = (order: any): OrderPickupPoint | null => {
    const point = nextPickupPoint(order);
    const m = methodOf(order);
    return point && clean(point.id) && isStorePickup(m.providerId, m.serviceId) ? point : null;
  };

  /** A store's public fields (a stored point without the customer's address). */
  const storeOf = (p: any): PickupStore | null =>
    p && typeof p === 'object' && typeof p.id === 'string' && p.id
      ? {
          id: p.id,
          name: typeof p.name === 'string' ? p.name : '',
          address: typeof p.address === 'string' ? p.address : '',
          address2: typeof p.address2 === 'string' ? p.address2 : null,
          postalCode: typeof p.postalCode === 'string' ? p.postalCode : '',
          city: typeof p.city === 'string' ? p.city : '',
          country: typeof p.country === 'string' ? p.country : '',
        }
      : null;
  /** The shipping countries and the order's destination (its customer's own address, `customerDestinationOf`). */
  const destinationOfOrder = async (order: any): Promise<{ destination: ShippingDestination; countries: ShippingCountry[] }> => {
    const countries = (await settings().getStoreSettings()).shippingCountries ?? [];
    return { destination: customerDestinationOf(order, countries), countries };
  };
  /** The store pickup method's name: the order's own when it is a Store pickup order, else the config's. */
  const storePickupName = async (order: any, config: StorePickupConfig, locale?: string) => {
    const m = methodOf(order);
    const own = isStorePickup(m.providerId, m.serviceId) ? m.name : '';
    const name = own || nameIn(config.name, locale, await defaultLocale()) || definitionName(STORE_PICKUP_ID);
    return name.slice(0, MAX_CARRIER_NAME);
  };

  // ---------------------------------------------------------------------------
  // Reads
  // ---------------------------------------------------------------------------

  const findRow = (where: Record<string, unknown>) =>
    strapi.db.query(uids().shipment).findOne({ where, populate: { order: { select: ['id'] } } });

  const loadRow = async (shipmentId: number) => {
    const row = await findRow({ id: Number(shipmentId) });
    if (!row) throw new EcommerceNotFoundError('Shipment not found');
    return row;
  };

  const toViews = async (rows: any[]): Promise<ShipmentView[]> => {
    if (!rows.length) return [];
    const eventRows: any[] = await strapi.db.query(uids().shipmentEvent).findMany({
      where: { shipment: { id: { $in: rows.map((r) => r.id) } } },
      populate: { shipment: { select: ['id'] } },
      orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }],
    });
    const now = Date.now();
    return rows.map((r) => ({
      id: r.id,
      status: r.status,
      providerId: r.providerId,
      serviceId: r.serviceId ?? null,
      carrierName: r.carrierName,
      items: shipmentItemsOf(r),
      trackingCode: r.trackingCode ?? null,
      trackingUrl: r.trackingUrl ?? null,
      labelAvailable: !!r.labelAvailable,
      deliveryStatus: r.deliveryStatus ?? null,
      deliverySource: r.deliverySource ?? null,
      deliveryState: isDeliveryState(r.deliveryState) ? r.deliveryState : null,
      deliveryStateAt: r.deliveryStateAt ? clampToShipment(r, r.deliveryStateAt, now) : null,
      shippedAt: r.shippedAt ?? null,
      deliveredAt: r.deliveredAt ?? null,
      cancelledAt: r.cancelledAt ?? null,
      error: r.error ?? null,
      createdAt: r.createdAt ?? null,
      retryable: isRetryable(r, now),
      carrierSupport: supportOf(r.providerId),
      ...(r.providerId === STORE_PICKUP_ID && storeOf(r.metadata?.store)
        ? { store: storeOf(r.metadata.store)! }
        : {}),
      ...((isDpdPickup(r.providerId, r.serviceId) || isCttPoint(r.providerId, r.serviceId)) &&
      storeOf(r.metadata?.pickupPoint)
        ? { pickupPoint: storeOf(r.metadata.pickupPoint)! }
        : {}),
      events: eventRows
        .filter((e) => idOf(e.shipment) === r.id)
        .map((e) => ({
          type: e.type,
          code: e.code ?? null,
          description: e.description ?? null,
          location: e.location ?? null,
          occurredAt: e.occurredAt ?? null,
          source: e.source ?? null,
        })),
    }));
  };

  const viewOf = async (shipmentId: number): Promise<ShipmentView> =>
    (await toViews([await loadRow(shipmentId)]))[0];

  /** `rows`: the order's shipment rows when the caller already loaded them. */
  const listForOrder = async (orderId: number, rows?: any[]): Promise<ShipmentView[]> =>
    toViews(
      rows ??
        (await strapi.db.query(uids().shipment).findMany({
          where: { order: { id: Number(orderId) } },
          orderBy: { id: 'asc' },
        }))
    );

  // ---------------------------------------------------------------------------
  // Shared writes (inside the caller's transaction)
  // ---------------------------------------------------------------------------

  /**
   * The success tail of every shipment (MANUAL in its only transaction, CARRIER in the second):
   * the CREATED shipment event, the SHIPMENT_CREATED history entry, `recalculate` and the
   * SHIPMENT_CREATED domain event.
   */
  const recordShipmentCreated = async (
    shipment: any,
    orderId: number,
    notify: boolean,
    ctx: { actor: string; collector: Collector }
  ): Promise<void> => {
    const now = new Date().toISOString();
    const items = shipmentItemsOf(shipment);
    await strapi.db.query(uids().shipmentEvent).create({
      data: {
        shipment: shipment.id,
        order: orderId,
        type: 'CREATED',
        code: 'CREATED',
        description: `Shipped with ${shipment.carrierName}`,
        occurredAt: now,
        source: 'ADMIN',
        actor: ctx.actor,
        uniqueKey: `shp:${shipment.id}:created`,
      },
    });
    await history().record({
      orderId,
      type: 'SHIPMENT_CREATED',
      description: `Shipment #${shipment.id} created (${shipment.carrierName})`,
      previousValue: null,
      newValue: {
        shipmentId: shipment.id,
        carrierName: shipment.carrierName,
        trackingCode: shipment.trackingCode ?? null,
        items: items.map((i) => ({ orderLineId: i.orderLineId, quantity: i.quantity })),
      },
      actor: ctx.actor,
    });
    const { fulfillmentStatus } = await orders().recalculate(orderId, { actor: ctx.actor });
    const state = await orders().computeOrderState(orderId);
    ctx.collector.emit({
      type: 'SHIPMENT_CREATED',
      orderId,
      payload: {
        shipmentId: shipment.id,
        full: fulfillmentStatus === 'FULFILLED',
        notify,
        // Store pickup: the "ready for pickup" e-mail instead of the shipment ones (ruling 9).
        ...(shipment.providerId === STORE_PICKUP_ID ? { storePickup: true } : {}),
        pending: state.lines
          .filter((l) => l.pending > 0)
          .map((l) => ({ orderLineId: l.id, quantity: l.pending })),
      },
    });
  };

  const recordFailure = async (shipment: any, orderId: number, code: string, actor: string) => {
    await history().record({
      orderId,
      type: 'SHIPMENT_FAILED',
      description: `Shipment #${shipment.id} failed (${code})`,
      previousValue: null,
      newValue: { shipmentId: shipment.id, error: code },
      actor,
    });
  };

  // ---------------------------------------------------------------------------
  // Carrier
  // ---------------------------------------------------------------------------

  /** The order's carrier adapter, refusing up front when it cannot `method`. */
  const carrierWith = async (
    providerId: string,
    method: 'createShipment' | 'cancelShipment' | 'getLabel' | 'track'
  ) => {
    if (carrierless(providerId)) throw new EcommerceCarrierError('CARRIER_NOT_CONFIGURED');
    // Creating a shipment and printing its label work for an order whose carrier service was
    // switched off since (spec 7); quotes still require the integration active.
    const forShipment = method === 'createShipment' || method === 'getLabel';
    const carrier = await (forShipment
      ? shipping().carrierFor(providerId, { forShipment: true })
      : shipping().carrierFor(providerId));
    if (typeof carrier.adapter[method] !== 'function')
      throw new EcommerceCarrierError('NOT_SUPPORTED');
    return carrier;
  };

  const buildCarrierRequest = async (
    shipment: any,
    order: any
  ): Promise<CarrierShipmentRequest> => {
    const items = shipmentItemsOf(shipment);
    const lines: any[] = await strapi.db.query(uids().orderLine).findMany({
      where: { id: { $in: items.map((i) => i.orderLineId) } },
    });
    const variantOf = new Map(lines.map((l) => [l.id, Number(l.variantId)]));
    const lineById = new Map(lines.map((l) => [l.id, l]));
    // Customs data (spec 10) comes from the products of the shipped lines.
    const productIds = [...new Set(lines.map((l) => Number(l.productId)).filter((id) => Number.isInteger(id) && id > 0))];
    const products: any[] = productIds.length
      ? await strapi.db.query(uids().product).findMany({ where: { id: { $in: productIds } } })
      : [];
    const productById = new Map(products.map((p) => [p.id, p]));
    const variantIds = [...new Set(lines.map((l) => Number(l.variantId)))];
    const variants: any[] = variantIds.length
      ? await strapi.db.query(uids().variant).findMany({ where: { id: { $in: variantIds } } })
      : [];
    const variantById = new Map(variants.map((v) => [v.id, v]));
    const customer = (order.customerSnapshot ?? {}) as Record<string, unknown>;
    const name = `${clean(customer.firstName)} ${clean(customer.lastName)}`.trim();
    const requestItems = items.map((i): CarrierShipmentItem => {
      const variantId = variantOf.get(i.orderLineId) ?? 0;
      const v = variantById.get(variantId);
      const line = lineById.get(i.orderLineId);
      const productId = Number(line?.productId);
      const product = productById.get(productId);
      return {
        variantId,
        quantity: i.quantity,
        weight: num(v?.weight),
        width: num(v?.width),
        height: num(v?.height),
        depth: num(v?.depth),
        ...(Number.isInteger(productId) && productId > 0 ? { productId } : {}),
        name: clean(line?.name),
        unitPrice: Math.max(0, num(line?.unitPrice) - num(line?.unitDiscount)),
        customs: { hsCode: clean(product?.hsCode) || null, originCountry: clean(product?.originCountry) || null },
      };
    });
    // Only a pickup shipment goes to a point: the one recorded on it when created, else the
    // order's next one. Another shipment goes to the customer's own address.
    const isCtt = isCttPoint(shipment.providerId, shipment.serviceId);
    const toPoint = isDpdPickup(shipment.providerId, shipment.serviceId) || isCtt;
    // A shipment made before points were recorded on it goes to the order's own point.
    const recorded = toPoint ? storeOf(shipment.metadata?.pickupPoint) : null;
    // A point of the shipment's own kind only: a CTT shipment never takes a stale DPD point, and
    // a DPD shipment never takes a CTT point.
    const orderPoint = readPickupPoint(order);
    const fallback = orderPoint && (orderPoint.kind === 'CTT') === isCtt ? orderPoint : null;
    const point = toPoint ? (recorded ?? fallback) : null;
    const pointId = clean(point?.id);
    const own = customerAddressOf(order) ?? order.shippingAddress;
    const destination = toPoint && point ? applyPickupPoint(own, point).shippingAddress : own;
    const parcels = Number(shipment.metadata?.parcels);
    const created = order.createdAt ? new Date(order.createdAt) : null;
    const orderDate = created && !Number.isNaN(created.getTime()) ? created.toISOString() : undefined;
    return {
      ourReference: `LB-SHP-${shipment.id}`,
      orderReference: String(order.reference),
      serviceId: shipment.serviceId ?? '',
      destination,
      contact: {
        name,
        email: clean(customer.email),
        ...(clean(customer.phone) ? { phone: clean(customer.phone) } : {}),
      },
      items: requestItems,
      ...(pointId
        ? {
            pickupPoint: {
              id: pointId,
              name: clean(point?.name),
              // CTT sends the point's address as the receiver's (Ruling 5).
              ...(isCtt
                ? { address: clean(point?.address), postalCode: clean(point?.postalCode), city: clean(point?.city) }
                : {}),
            },
          }
        : {}),
      parcels: Number.isInteger(parcels) && parcels >= 1 && parcels <= MAX_PARCELS ? parcels : 1,
      // Variant weights are in kilograms; the shipped units only.
      weightGrams: orderWeightGrams(requestItems),
      // CTT's extra-EU invoice date; other carriers ignore it.
      ...(orderDate ? { orderDate } : {}),
    };
  };

  /** Calls `createShipment` outside any transaction; never throws. */
  const callCreateShipment = async (
    shipment: any,
    order: any,
    carrier: { adapter: CarrierAdapter; runtime: ProviderRuntime }
  ): Promise<CarrierCall> => {
    let request: CarrierShipmentRequest;
    try {
      request = await buildCarrierRequest(shipment, order);
    } catch {
      // Nothing reached the carrier: a definitive failure.
      return { error: new EcommerceCarrierError('CARRIER_REQUEST_FAILED'), contacted: false };
    }
    try {
      const result = await withTimeout(
        carrier.adapter.createShipment!(
          request,
          carrier.runtime,
          callOptions(shipment.providerId, shipment.id, createShipmentTimeout(shipment.providerId))
        ),
        createShipmentTimeout(shipment.providerId) + BACKSTOP_GRACE_MS,
        true
      );
      const externalId = typeof result?.externalId === 'string' ? clean(result.externalId) : '';
      // A "success" without the carrier's id cannot be cancelled or tracked: its outcome is unknown.
      if (!externalId) {
        return {
          error: new EcommerceCarrierError(
            'CARRIER_REQUEST_FAILED',
            'CARRIER_REQUEST_FAILED',
            true
          ),
          contacted: true,
        };
      }
      return { result, externalId };
    } catch (error) {
      return { error, contacted: true };
    }
  };

  /**
   * Transaction 2 of a carrier shipment: under the order lock, re-reads the order and the row,
   * then records the adapter's outcome. Uncertain outcomes stay PENDING (`UNCERTAIN`) for a
   * manual `retry`; they are never retried automatically.
   */
  const completeCarrierShipment = async (
    shipmentId: number,
    orderId: number,
    call: CarrierCall,
    actor: string
  ): Promise<ShipmentView> => {
    const u = uids();
    const collector = events().collector();
    let failure: Error | null = null;
    await strapi.db.transaction(async () => {
      await orders().lockOrder(orderId);
      const order = await strapi.db.query(u.order).findOne({ where: { id: orderId } });
      const current = await loadRow(shipmentId);
      const returnedId = call.externalId ?? null;

      if (current.status !== 'PENDING') {
        // A concurrent retry already concluded it: report the state it reached.
        if (current.status === 'ACTIVE') return;
        // FAILED/CANCELLED meanwhile: keep the carrier's id so `cancel` can reach it.
        if (returnedId && !current.externalId) {
          await strapi.db.query(u.shipment).update({
            where: { id: shipmentId },
            data: { externalId: returnedId },
          });
        }
        failure = invalid('status', 'SHIPMENT_STATE_CHANGED');
        return;
      }
      if (order?.orderStatus !== 'OPEN') {
        await strapi.db.query(u.shipment).update({
          where: { id: shipmentId },
          data: {
            status: 'FAILED',
            error: 'ORDER_CHANGED',
            externalId: returnedId ?? current.externalId ?? null,
          },
        });
        await recordFailure(current, orderId, 'ORDER_CHANGED', actor);
        failure = invalid('order', 'ORDER_CHANGED');
        return;
      }

      if ('result' in call) {
        const r = (call.result ?? {}) as Partial<CarrierShipmentResult>;
        const trackingCode = clean(r.trackingCode);
        const trackingUrl = clean(r.trackingUrl);
        const labelRef = clean(r.labelRef);
        const carrierMetadata = isRecord(r.metadata) ? r.metadata : null;
        const updated = await strapi.db.query(u.shipment).update({
          where: { id: shipmentId },
          data: {
            // The carrier's own data (CTT: objects and product code, for the close) joins ours.
            ...(carrierMetadata ? { metadata: { ...(isRecord(current.metadata) ? current.metadata : {}), ...carrierMetadata } } : {}),
            status: 'ACTIVE',
            error: null,
            externalId: returnedId,
            trackingCode: trackingCode && trackingCode.length <= MAX_TEXT ? trackingCode : null,
            trackingUrl: trackingUrl && isHttpUrl(trackingUrl) ? trackingUrl : null,
            labelAvailable: r.labelAvailable === true,
            // Private (never in a view): how the label is fetched later.
            labelRef: labelRef || null,
            shippedAt: new Date().toISOString(),
          },
        });
        await recordShipmentCreated(updated, orderId, current.metadata?.notify !== false, {
          actor,
          collector,
        });
        return;
      }

      const code = carrierCode(call.error);
      strapi.log?.warn?.(`[ecommerce] carrier shipment ${shipmentId} failed: ${code}`);
      if (call.contacted && isUncertain(call.error)) {
        await strapi.db.query(u.shipment).update({
          where: { id: shipmentId },
          data: { error: 'UNCERTAIN' },
        });
        return;
      }
      await strapi.db.query(u.shipment).update({
        where: { id: shipmentId },
        data: { status: 'FAILED', error: code },
      });
      await recordFailure(current, orderId, code, actor);
      failure =
        call.error instanceof EcommerceCarrierError ? call.error : new EcommerceCarrierError(code);
    });
    await collector.flush();
    if (failure) throw failure;
    return viewOf(shipmentId);
  };

  // ---------------------------------------------------------------------------
  // Create / retry
  // ---------------------------------------------------------------------------

  /**
   * The carrier a CARRIER shipment goes through: the order's method (no `providerId`, or the same
   * provider: spec 7 rules, so a carrier switched off since still ships), or another active carrier
   * that creates shipments (else CARRIER_NOT_CONFIGURED on `method.providerId`). DPD Pickup needs
   * the order's pickup point.
   */
  const carrierTarget = async (
    order: any,
    input: { providerId?: string; serviceId?: string | null }
  ): Promise<{
    providerId: string;
    serviceId: string | null;
    carrierName: string;
    carrier: { adapter: CarrierAdapter; runtime: ProviderRuntime };
  }> => {
    const original = (order.shippingMethod ?? {}) as Record<string, unknown>;
    const originalProvider = clean(original.providerId);
    const originalService = original.serviceId != null ? String(original.serviceId) : null;
    const providerId = input.providerId ?? originalProvider;
    // Manual methods ship as MANUAL, store pickup as STORE_PICKUP; a bare CARRIER on such an order
    // keeps its carrier error.
    if (input.providerId === 'manual' || input.providerId === STORE_PICKUP_ID)
      throw invalid('method.providerId', 'CARRIER_NOT_CONFIGURED');
    const sameProvider = providerId === originalProvider;
    const serviceId =
      input.serviceId !== undefined ? input.serviceId : sameProvider ? originalService : null;

    if (providerId === DPD_PORTUGAL_ID && !isDpdService(serviceId)) throw invalid('method.serviceId', 'invalid');
    if (providerId === CTT_EXPRESSO_ID && !isCttServiceId(serviceId)) throw invalid('method.serviceId', 'invalid');
    // Only a DPD point goes to DPD: a Store pickup order's point is a store.
    if (isDpdPickup(providerId, serviceId) && !dpdPointOf(order))
      throw invalid('method.serviceId', 'PICKUP_POINT_REQUIRED');
    // A CTT point service ships to the order's CTT point.
    if (isCttPoint(providerId, serviceId) && !cttPointOf(order))
      throw invalid('method.serviceId', 'PICKUP_POINT_REQUIRED');

    let carrier: { adapter: CarrierAdapter; runtime: ProviderRuntime };
    if (sameProvider) {
      carrier = await carrierWith(providerId, 'createShipment');
    } else {
      const notConfigured = () => invalid('method.providerId', 'CARRIER_NOT_CONFIGURED');
      if (!providerId) throw notConfigured();
      try {
        carrier = await shipping().carrierFor(providerId);
      } catch {
        throw notConfigured();
      }
      if (typeof carrier.adapter.createShipment !== 'function') throw notConfigured();
    }

    let carrierName = '';
    if (sameProvider && serviceId === originalService) carrierName = clean(original.name);
    if (!carrierName && providerId === DPD_PORTUGAL_ID && isDpdService(serviceId)) {
      const services = readDpdServices(carrier.runtime.config?.services);
      carrierName = nameIn(services[serviceId].name, undefined, await defaultLocale());
    }
    if (!carrierName && providerId === CTT_EXPRESSO_ID && isCttServiceId(serviceId)) {
      const services = readCttServices(carrier.runtime.config?.services);
      carrierName = nameIn(services[serviceId].name, undefined, await defaultLocale());
    }
    carrierName = (carrierName || definitionName(providerId)).slice(0, MAX_CARRIER_NAME);
    return { providerId, serviceId, carrierName, carrier };
  };

  /**
   * The delivery methods the ship modal offers (names in `locale`, then the default locale):
   * the active manual methods, the active services of every active carrier that creates
   * shipments (DPD Pickup only for a DPD Pickup order: it needs its DPD point), Store pickup only
   * for a Store pickup order (with the stores of its market) and, always, the order's own method
   * (`original`, even when switched off since: spec 7), listed first when not offered.
   */
  const shipMethods = async (
    rawOrderId: number | string,
    locale?: string
  ): Promise<{ methods: ShipMethodView[] }> => {
    const order = await strapi.db.query(uids().order).findOne({ where: { id: Number(rawOrderId) } });
    if (!order) throw new EcommerceNotFoundError('Order not found');
    const svc = settings();
    const fallback = await defaultLocale();
    const hasDpdPoint = !!dpdPointOf(order);
    const isStoreOrder = isStorePickup(methodOf(order).providerId, methodOf(order).serviceId);
    const original = (order.shippingMethod ?? {}) as Record<string, unknown>;
    const originalProvider = clean(original.providerId);
    const originalService = original.serviceId != null ? String(original.serviceId) : null;
    const methods: ShipMethodView[] = [];

    const dpdEntry = (serviceId: DpdServiceId, name: string): ShipMethodView => ({
      providerId: DPD_PORTUGAL_ID,
      serviceId,
      name,
      kind: 'CARRIER',
      original: false,
      ...(serviceId === 'PICKUP' ? { requiresPickupPoint: true as const } : {}),
      parcels: true,
    });

    const cttEntry = (serviceId: CttServiceId, name: string): ShipMethodView => ({
      providerId: CTT_EXPRESSO_ID,
      serviceId,
      name,
      kind: 'CARRIER',
      original: false,
      ...(isCttPointService(serviceId) ? { requiresPickupPoint: true as const } : {}),
      // No parcels: one parcel per CTT shipment (CTT creates objects volume by volume).
    });

    /** Store pickup: the stores of the order's destination, its own store first when no longer there. */
    const storeEntry = async (name?: string): Promise<ShipMethodView> => {
      const config = await svc.getStorePickup();
      const own = storeOf(storePointOf(order));
      const { destination, countries } = await destinationOfOrder(order);
      const current = servedStores(config, destination, countries);
      return {
        providerId: STORE_PICKUP_ID,
        serviceId: STORE_PICKUP_SERVICE_ID,
        name: name ?? (await storePickupName(order, config, locale)),
        kind: 'STORE_PICKUP',
        original: false,
        stores: own && !current.some((st) => st.id === own.id) ? [own, ...current] : current,
        selectedStoreId: own?.id ?? null,
      };
    };

    const active = await svc.getActiveProviders('carrier');
    if (active.includes('manual')) {
      for (const m of await svc.listManualMethods()) {
        if (!m.active) continue;
        methods.push({
          providerId: 'manual',
          serviceId: String(m.id),
          name: nameIn(m.name, locale, fallback) || definitionName('manual'),
          kind: 'MANUAL',
          original: false,
        });
      }
    }
    for (const providerId of active) {
      if (providerId === 'manual') continue;
      if (providerId === STORE_PICKUP_ID) {
        // Only for a Store pickup order (as DPD Pickup only with a DPD point).
        if (isStoreOrder) methods.push(await storeEntry());
        continue;
      }
      if (typeof shipping().adapterFor(providerId)?.createShipment !== 'function') continue;
      if (providerId === DPD_PORTUGAL_ID) {
        const services = readDpdServices((await svc.getRuntime(providerId))?.config?.services);
        for (const id of DPD_SERVICE_IDS) {
          if (!services[id].active || (id === 'PICKUP' && !hasDpdPoint)) continue;
          methods.push(dpdEntry(id, nameIn(services[id].name, locale, fallback) || definitionName(providerId)));
        }
        continue;
      }
      if (providerId === CTT_EXPRESSO_ID) {
        const services = readCttServices((await svc.getRuntime(providerId))?.config?.services);
        for (const id of CTT_SERVICE_IDS) {
          // A point service needs the order's point: only offered to an order that already has one.
          const isOriginal = originalProvider === providerId && originalService === id;
          if (!services[id].active || (isCttPointService(id) && !isOriginal)) continue;
          methods.push(cttEntry(id, nameIn(services[id].name, locale, fallback) || definitionName(providerId)));
        }
        continue;
      }
      methods.push({
        providerId,
        serviceId: providerId === originalProvider ? originalService : null,
        name: definitionName(providerId),
        kind: 'CARRIER',
        original: false,
      });
    }

    if (originalProvider) {
      // Carriers without services match by provider; manual methods, DPD and CTT by service too.
      const byService =
        originalProvider === 'manual' ||
        originalProvider === DPD_PORTUGAL_ID ||
        originalProvider === CTT_EXPRESSO_ID ||
        originalProvider === STORE_PICKUP_ID;
      const own = methods.find(
        (m) => m.providerId === originalProvider && (!byService || m.serviceId === originalService)
      );
      if (own) {
        own.original = true;
      } else {
        const name = (clean(original.name) || definitionName(originalProvider)).slice(0, MAX_CARRIER_NAME);
        methods.unshift(
          originalProvider === DPD_PORTUGAL_ID && isDpdService(originalService)
            ? { ...dpdEntry(originalService, name), original: true }
            : originalProvider === CTT_EXPRESSO_ID && isCttServiceId(originalService)
              ? { ...cttEntry(originalService, name), original: true }
              : isStorePickup(originalProvider, originalService)
              ? { ...(await storeEntry(name)), original: true }
              : {
                  providerId: originalProvider,
                  serviceId: originalService,
                  name,
                  kind: originalProvider === 'manual' ? 'MANUAL' : 'CARRIER',
                  original: true,
                }
        );
      }
    }
    return { methods };
  };

  /**
   * Inside the create transaction, under the order lock: the store a STORE_PICKUP shipment goes
   * to. Only a Store pickup order (with its store) ships this way: any other order is refused
   * (PICKUP_POINT_REQUIRED on `method.mode`). No `pickupPointId`, or the order's own store: that
   * store (a snapshot, even when removed from the config since). Another id must be a store of the
   * order's market in the current config (PICKUP_POINT_INVALID otherwise) and becomes the order's
   * store (delivery address and point, recorded as an address change, the price unchanged: ruling 7)
   * while nothing has shipped yet. Once the order has an active shipment its delivery address and
   * point stay as they are: the store is recorded on this shipment only.
   */
  const storeTarget = async (
    order: any,
    pickupPointId: string | null,
    actor: string,
    shipped: boolean
  ): Promise<PickupStore> => {
    const point = storePointOf(order);
    const own = storeOf(point);
    if (!point || !own) throw invalid('method.mode', 'PICKUP_POINT_REQUIRED');
    if (!pickupPointId || own.id === pickupPointId) return own;
    let store: PickupStore | null = null;
    if (pickupPointId.length <= MAX_PICKUP_POINT_ID_LENGTH) {
      // A store of the customer's country in the customer's effective zone (as quoted).
      const { destination, countries } = await destinationOfOrder(order);
      const found = await settings().findStore(destination.country, pickupPointId);
      const zone = found ? shippingDestination(countries, found.country, found.postalCode).effectiveZone : null;
      store = found && zone === destination.effectiveZone ? found : null;
    }
    if (!store) throw invalid('method.pickupPointId', 'PICKUP_POINT_INVALID');
    if (shipped) return storeOf(store)!;
    const change = applyPickupPoint(point.customerAddress, store);
    // The order's own point is set again: points kept on its shipping lines no longer apply.
    const lines = readShippingLines(order);
    await strapi.db.query(uids().order).update({
      where: { id: order.id },
      data: {
        shippingAddress: change.shippingAddress,
        pickupPoint: change.pickupPoint,
        ...(hasLinePoints(lines) ? { shippingLines: { lines: withoutLinePoints(lines) } } : {}),
      },
    });
    await history().record({ orderId: order.id, ...deliveryChangeEntry(order, change), actor });
    return storeOf(store)!;
  };

  /** The shipment created with `key`, refusing a key already used on another order. */
  const findByKey = async (orderId: number, key: string) => {
    const row = await findRow({ idempotencyKey: key });
    if (row && idOf(row.order) !== orderId)
      throw invalid('idempotencyKey', 'IDEMPOTENCY_KEY_CONFLICT');
    return row;
  };

  const create = async (
    rawOrderId: number | string,
    input: ShipmentInput,
    actor: string
  ): Promise<ShipmentView> => {
    const orderId = Number(rawOrderId);
    const n = normalizeInput(input);
    const u = uids();

    const existing = await findByKey(orderId, n.idempotencyKey);
    if (existing) return viewOf(existing.id);

    const order = await strapi.db.query(u.order).findOne({ where: { id: orderId } });
    if (!order) throw new EcommerceNotFoundError('Order not found');
    const target = n.method.mode === 'CARRIER' ? await carrierTarget(order, n.method) : null;
    const carrier = target?.carrier ?? null;
    const storePickupCarrierName =
      n.method.mode === 'STORE_PICKUP'
        ? await storePickupName(order, await settings().getStorePickup())
        : '';

    const collector = events().collector();
    let row: any;
    try {
      row = await strapi.db.transaction(async () => {
        await orders().lockOrder(orderId);
        // A request with the same key that held the lock first already answered.
        const winner = await findByKey(orderId, n.idempotencyKey);
        if (winner) return { ...winner, replay: true };

        const state = await orders().computeOrderState(orderId);
        // Everything already reserved (another tab shipped it): the units are the reason.
        // `pending` leaves refunded units out: they never ship.
        const allReserved =
          state.order.orderStatus === 'OPEN' && state.lines.every((l) => l.pending === 0);
        if (!allReserved) orders().assertAction(state, 'SHIP');
        const reserved = reservedQuantities(state.shipments as LoadedShipment[]);
        const issues = validateShipmentRequest(
          state.lines.map((l) => ({ id: l.id, quantity: Math.max(0, l.quantity - l.refundCredited) })),
          reserved,
          n.lines
        );
        if (issues.length) throw new EcommerceValidationError('Invalid shipment', issues);
        // While the order owes money, only paid units ship (`shippable`).
        const unpaid = n.lines.flatMap((r, i) => {
          const line = state.lines.find((l) => l.id === r.orderLineId);
          return line && r.quantity > line.shippable
            ? [{ path: `lines.${i}.quantity`, code: 'UNITS_NOT_PAID' }]
            : [];
        });
        if (unpaid.length) throw new EcommerceValidationError('Invalid shipment', unpaid);

        const lineById = new Map(state.lines.map((l) => [l.id, l]));
        const items: ShipmentItem[] = n.lines.map((r) => {
          const l = lineById.get(r.orderLineId)!;
          return {
            orderLineId: l.id,
            sku: l.sku,
            name: l.name,
            option: l.option ?? null,
            quantity: r.quantity,
          };
        });
        const common = {
          order: orderId,
          items: { lines: items },
          labelAvailable: false,
          deliveryStatus: 'IN_TRANSIT',
          idempotencyKey: n.idempotencyKey,
          actor,
          metadata: { notify: n.notifyCustomer, parcels: n.parcels },
        };

        if (n.method.mode === 'STORE_PICKUP') {
          const store = await storeTarget(state.order, n.method.pickupPointId, actor, state.editing.hasShipments);
          const created = await strapi.db.query(u.shipment).create({
            data: {
              ...common,
              metadata: { notify: true, store },
              providerId: STORE_PICKUP_ID,
              serviceId: STORE_PICKUP_SERVICE_ID,
              carrierName: storePickupCarrierName,
              status: 'ACTIVE',
              trackingCode: null,
              trackingUrl: null,
              shippedAt: new Date().toISOString(),
            },
          });
          await recordShipmentCreated(created, orderId, true, { actor, collector });
          return created;
        }

        if (n.method.mode === 'MANUAL') {
          const created = await strapi.db.query(u.shipment).create({
            data: {
              ...common,
              providerId: 'manual',
              serviceId: n.method.serviceId,
              carrierName: n.method.carrierName,
              status: 'ACTIVE',
              trackingCode: n.method.trackingCode,
              trackingUrl: n.method.trackingUrl,
              shippedAt: new Date().toISOString(),
            },
          });
          await recordShipmentCreated(created, orderId, n.notifyCustomer, { actor, collector });
          return created;
        }

        // DPD Pickup: the point it goes to is recorded on the shipment.
        const toCttPoint = isCttPoint(target!.providerId, target!.serviceId);
        const point = isDpdPickup(target!.providerId, target!.serviceId)
          ? storeOf(dpdPointOf(state.order))
          : toCttPoint
            ? storeOf(cttPointOf(state.order))
            : null;
        if ((isDpdPickup(target!.providerId, target!.serviceId) || toCttPoint) && !point)
          throw invalid('method.serviceId', 'PICKUP_POINT_REQUIRED');
        // CTT: one parcel per shipment (production creates objects volume by volume).
        const metadata = {
          ...common.metadata,
          ...(target!.providerId === CTT_EXPRESSO_ID ? { parcels: 1 } : {}),
          ...(point ? { pickupPoint: point } : {}),
        };
        return strapi.db.query(u.shipment).create({
          data: {
            ...common,
            metadata,
            providerId: target!.providerId,
            serviceId: target!.serviceId,
            carrierName: target!.carrierName,
            status: 'PENDING',
          },
        });
      });
    } catch (err) {
      // A concurrent request with the same key committed first: its shipment is the answer.
      if (isUniqueViolation(err)) {
        const winner = await findByKey(orderId, n.idempotencyKey);
        if (winner) return viewOf(winner.id);
      }
      throw err;
    }
    if (row.replay) return viewOf(row.id);
    await collector.flush();
    if (n.method.mode !== 'CARRIER') return viewOf(row.id);

    const call = await callCreateShipment(row, order, carrier!);
    return completeCarrierShipment(row.id, orderId, call, actor);
  };

  /**
   * Repeats `createShipment` for a PENDING shipment whose outcome is uncertain, with the same
   * `ourReference` (LB-SHP-<id>): a carrier that deduplicates by it returns the shipment it did
   * create instead of creating it twice. Refused (CARRIER_RETRY_UNSAFE) for a carrier that does
   * not: the admin checks its portal and uses `markFailed`.
   */
  const retry = async (shipmentId: number | string, actor: string): Promise<ShipmentView> => {
    const row = await loadRow(Number(shipmentId));
    if (!isRetryable(row, Date.now())) throw notAvailable();
    if (!carrierSupportOf(adapterOf(row.providerId)).retry) {
      throw invalid('action', 'CARRIER_RETRY_UNSAFE');
    }
    const orderId = idOf(row.order) as number;
    const carrier = await carrierWith(row.providerId, 'createShipment');
    const order = await strapi.db.query(uids().order).findOne({ where: { id: orderId } });
    if (!order) throw new EcommerceNotFoundError('Order not found');
    const call = await callCreateShipment(row, order, carrier);
    // Nothing reached the carrier this time, but the first attempt may have: the shipment stays
    // PENDING/UNCERTAIN (never FAILED, which `cancel` would close without asking the carrier).
    if ('contacted' in call && !call.contacted) throw call.error;
    return completeCarrierShipment(row.id, orderId, call, actor);
  };

  /**
   * Settles an uncertain shipment of a carrier that does not deduplicate (DPD): the admin checked
   * the carrier's portal and it is not there. FAILED frees its units for a new shipment.
   */
  const markFailed = async (shipmentId: number | string, actor: string): Promise<ShipmentView> => {
    const first = await loadRow(Number(shipmentId));
    const orderId = idOf(first.order) as number;
    await strapi.db.transaction(async () => {
      await orders().lockOrder(orderId);
      const row = await loadRow(first.id);
      const unsafe = !carrierSupportOf(adapterOf(row.providerId)).retry;
      if (carrierless(row.providerId) || !unsafe || !isRetryable(row, Date.now())) throw notAvailable();
      await strapi.db.query(uids().shipment).update({
        where: { id: row.id },
        data: { status: 'FAILED', error: 'MARKED_FAILED' },
      });
      await recordFailure(row, orderId, 'MARKED_FAILED', actor);
    });
    return viewOf(first.id);
  };

  // ---------------------------------------------------------------------------
  // Cancel
  // ---------------------------------------------------------------------------

  /** Throws unless `row` may be cancelled now. */
  const assertCancellable = (row: any, state: OrderState): void => {
    if (state.order.orderStatus === 'ARCHIVED' || row.status === 'CANCELLED') throw notAvailable();
    if (row.status === 'ACTIVE' && row.deliveryStatus === 'DELIVERED') {
      throw invalid('status', 'ALREADY_DELIVERED');
    }
    // The carrier may hold it: only `retry` can tell (never cancelled silently).
    if (row.status === 'PENDING' && !row.externalId) throw invalid('status', 'SHIPMENT_UNCERTAIN');
    if (row.status === 'ACTIVE') {
      const lineById = new Map(state.lines.map((l) => [l.id, l]));
      for (const item of shipmentItemsOf(row)) {
        const l = lineById.get(item.orderLineId);
        if (l && l.shipped - item.quantity < l.physicallyReturned) {
          throw invalid('lines', 'SHIPMENT_HAS_RETURNS');
        }
      }
    }
  };

  /** A shipment the carrier knows about (it holds an `externalId`) is cancelled there first. */
  const heldByCarrier = (row: any): boolean =>
    !!row.externalId && row.providerId !== 'manual' && row.status !== 'CANCELLED';

  const cancel = async (
    shipmentId: number | string,
    input: { reason?: string },
    actor: string
  ): Promise<CancelledShipmentView> => {
    const u = uids();
    const reason = clean(input?.reason).slice(0, MAX_REASON) || null;
    const first = await loadRow(Number(shipmentId));
    const orderId = idOf(first.order) as number;
    // The local rules are checked under the order lock before the carrier is contacted.
    const before = await strapi.db.transaction(async () => {
      await orders().lockOrder(orderId);
      const row = await loadRow(first.id);
      assertCancellable(row, await orders().computeOrderState(orderId));
      // CTT has no cancel API and cancels only before the handover (spec 6.4, Ruling 8); the
      // module's own tables say whether it was handed over.
      if (row.providerId === CTT_EXPRESSO_ID && (await cttHandovers().isHandedOver(row.id))) {
        throw new EcommerceCarrierError('CTT_SHIPMENT_CLOSED');
      }
      return row;
    });

    const held = heldByCarrier(before);
    // A carrier without a cancel API (DPD): cancelled here only, the admin cancels it there too.
    const known = adapterOf(before.providerId);
    const localOnly = held && !!known && typeof known.cancelShipment !== 'function';
    const carrierCancelled = held && !localOnly;
    if (carrierCancelled) {
      const carrier = await carrierWith(before.providerId, 'cancelShipment');
      await withTimeout(
        carrier.adapter.cancelShipment!(before.externalId, carrier.runtime, {
          timeoutMs: CARRIER_CALL_TIMEOUT_MS,
        }),
        CARRIER_CALL_TIMEOUT_MS + BACKSTOP_GRACE_MS,
        true
      );
    }

    let refusal: Error | null = null;
    await strapi.db.transaction(async () => {
      await orders().lockOrder(orderId);
      const row = await loadRow(before.id);
      try {
        if (row.status !== before.status) throw notAvailable();
        assertCancellable(row, await orders().computeOrderState(orderId));
        // Again under this lock: a CTT handover reserved after the first check (its reservation
        // takes the same order lock) must not end with a cancelled shipment inside it.
        if (row.providerId === CTT_EXPRESSO_ID && (await cttHandovers().isHandedOver(row.id))) {
          throw new EcommerceCarrierError('CTT_SHIPMENT_CLOSED');
        }
      } catch (err) {
        if (!carrierCancelled) throw err;
        // The carrier already cancelled it but the shipment changed meanwhile (delivered,
        // returned...): leave a trace and a clear error instead of silently diverging.
        const refusedWith =
          err instanceof EcommerceValidationError ? String(err.errors[0]?.code) : 'UNKNOWN';
        await strapi.db.query(u.shipment).update({
          where: { id: row.id },
          data: { error: 'CARRIER_CANCELLED' },
        });
        await history().record({
          orderId,
          type: 'SHIPMENT_CARRIER_CANCELLED',
          description: `Shipment #${row.id} was cancelled at the carrier but not here (${refusedWith})`,
          previousValue: { status: row.status },
          newValue: { status: row.status, carrierCancelled: true, refusedWith, reason },
          actor,
        });
        refusal = invalid('status', 'SHIPMENT_STATE_CHANGED');
        return;
      }
      const now = new Date().toISOString();
      await strapi.db.query(u.shipment).update({
        where: { id: row.id },
        data: { status: 'CANCELLED', cancelledAt: now },
      });
      await strapi.db.query(u.shipmentEvent).create({
        data: {
          shipment: row.id,
          order: orderId,
          type: 'CANCELLED',
          code: 'CANCELLED',
          description: reason ?? 'Shipment cancelled',
          occurredAt: now,
          source: 'ADMIN',
          actor,
          uniqueKey: `shp:${row.id}:cancelled`,
        },
      });
      await history().record({
        orderId,
        type: 'SHIPMENT_CANCELLED',
        description: `Shipment #${row.id} cancelled`,
        previousValue: { status: row.status },
        newValue: { status: 'CANCELLED', reason },
        actor,
      });
      await orders().recalculate(orderId, { actor });
    });
    if (refusal) throw refusal;
    const view = await viewOf(before.id);
    return held ? { ...view, carrierCancelled } : view;
  };

  // ---------------------------------------------------------------------------
  // Label
  // ---------------------------------------------------------------------------

  const getLabel = async (
    shipmentId: number | string
  ): Promise<{ filename: string; content: Buffer }> => {
    const row = await loadRow(Number(shipmentId));
    if (row.status !== 'ACTIVE' || !row.labelAvailable || !row.externalId) {
      throw invalid('label', 'LABEL_NOT_AVAILABLE');
    }
    const carrier = await carrierWith(row.providerId, 'getLabel');
    const labelRef = clean(row.labelRef);
    const opts = callOptions(row.providerId, row.id, CARRIER_CALL_TIMEOUT_MS);
    const label = await withTimeout(
      labelRef
        ? carrier.adapter.getLabel!(row.externalId, carrier.runtime, opts, labelRef)
        : carrier.adapter.getLabel!(row.externalId, carrier.runtime, opts),
      CARRIER_CALL_TIMEOUT_MS + BACKSTOP_GRACE_MS,
      false
    );
    if (!label || typeof label.filename !== 'string' || !Buffer.isBuffer(label.content)) {
      throw new EcommerceCarrierError('CARRIER_REQUEST_FAILED');
    }
    return { filename: label.filename, content: label.content };
  };

  // ---------------------------------------------------------------------------
  // Deliveries and tracking
  // ---------------------------------------------------------------------------

  /**
   * Marks `row` delivered under the caller's transaction and order lock. The conditional
   * `updateMany` is the guard: with 0 rows another request already delivered it. Returns whether
   * this call did it. Does not touch FulfillmentStatus or OrderStatus.
   */
  const markDelivered = async (
    row: any,
    orderId: number,
    ctx: {
      deliveredAt: string;
      source: 'MANUAL' | 'CARRIER';
      actor: string;
      description: string;
      notifyCustomer: boolean;
      collector: Collector;
    }
  ): Promise<boolean> => {
    const u = uids();
    const res = await strapi.db.query(u.shipment).updateMany({
      where: {
        id: row.id,
        $or: [{ deliveryStatus: { $null: true } }, { deliveryStatus: { $ne: 'DELIVERED' } }],
      },
      data: {
        deliveryStatus: 'DELIVERED',
        deliveredAt: ctx.deliveredAt,
        deliverySource: ctx.source,
      },
    });
    if (!res?.count) return false;
    await strapi.db.query(u.shipmentEvent).create({
      data: {
        shipment: row.id,
        order: orderId,
        type: 'DELIVERED',
        code: 'DELIVERED',
        description: ctx.description,
        occurredAt: ctx.deliveredAt,
        source: ctx.source === 'MANUAL' ? 'ADMIN' : 'CARRIER',
        actor: ctx.actor,
        uniqueKey: `shp:${row.id}:delivered`,
      },
    });
    await history().record({
      orderId,
      type: 'SHIPMENT_DELIVERED',
      description: `${ctx.description} (shipment #${row.id}, ${ctx.deliveredAt})`,
      previousValue: { deliveryStatus: row.deliveryStatus ?? null },
      newValue: {
        shipmentId: row.id,
        deliveryStatus: 'DELIVERED',
        deliveredAt: ctx.deliveredAt,
        deliverySource: ctx.source,
      },
      actor: ctx.actor,
    });
    const state = await orders().computeOrderState(orderId);
    ctx.collector.emit({
      type: 'SHIPMENT_DELIVERED',
      orderId,
      payload: {
        shipmentId: row.id,
        deliveredAt: ctx.deliveredAt,
        allDelivered:
          orderDeliveryStatus(state.order.fulfillmentStatus, state.shipments) === 'DELIVERED',
        notify: ctx.notifyCustomer && state.order.orderStatus === 'OPEN',
      },
    });
    return true;
  };

  const confirmDelivery = async (
    shipmentId: number | string,
    input: { deliveredAt: string; notifyCustomer?: boolean },
    actor: string
  ): Promise<ShipmentView> => {
    const first = await loadRow(Number(shipmentId));
    const orderId = idOf(first.order) as number;
    const notifyCustomer = input?.notifyCustomer === undefined ? true : input.notifyCustomer;
    if (typeof notifyCustomer !== 'boolean') {
      throw new EcommerceValidationError('Invalid delivery', [
        { path: 'notifyCustomer', code: 'invalid' },
      ]);
    }
    const collector = events().collector();
    await strapi.db.transaction(async () => {
      await orders().lockOrder(orderId);
      const row = await loadRow(first.id);
      const state = await orders().computeOrderState(orderId);
      if (state.order.orderStatus === 'ARCHIVED' || row.status !== 'ACTIVE') throw notAvailable();
      if (row.deliveryStatus === 'DELIVERED') throw invalid('status', 'ALREADY_DELIVERED');
      const issues = validateDeliveryDate(
        input?.deliveredAt,
        row.shippedAt ?? row.createdAt,
        new Date()
      );
      if (issues.length) throw new EcommerceValidationError('Invalid delivery', issues);
      const deliveredAt = normalizeDeliveryDate(input.deliveredAt, row.shippedAt ?? row.createdAt);
      const done = await markDelivered(row, orderId, {
        deliveredAt,
        source: 'MANUAL',
        actor,
        description: 'Delivery confirmed manually',
        notifyCustomer,
        collector,
      });
      if (!done) throw invalid('status', 'ALREADY_DELIVERED');
    });
    await collector.flush();
    return viewOf(first.id);
  };

  const updateTracking = async (
    shipmentId: number | string,
    input: { trackingCode?: string | null; trackingUrl?: string | null },
    actor: string
  ): Promise<ShipmentView> => {
    const u = uids();
    const raw = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
    const errors: ValidationIssue[] = [];
    const data: Record<string, string | null> = {};
    if (raw.trackingCode !== undefined) {
      const code = clean(raw.trackingCode) || null;
      if (code && code.length > MAX_TEXT) errors.push({ path: 'trackingCode', code: 'too_long' });
      data.trackingCode = code;
    }
    if (raw.trackingUrl !== undefined) {
      const url = clean(raw.trackingUrl) || null;
      if (url && !isHttpUrl(url)) errors.push({ path: 'trackingUrl', code: 'invalid_url' });
      data.trackingUrl = url;
    }
    if (!Object.keys(data).length) errors.push({ path: 'trackingCode', code: 'required' });
    if (errors.length) throw new EcommerceValidationError('Invalid tracking', errors);

    const first = await loadRow(Number(shipmentId));
    // A store pickup shipment has no tracking (store pickup spec 7).
    if (first.providerId === STORE_PICKUP_ID) throw invalid('trackingCode', 'invalid');
    const orderId = idOf(first.order) as number;
    const collector = events().collector();
    await strapi.db.transaction(async () => {
      await orders().lockOrder(orderId);
      const row = await loadRow(first.id);
      if (row.status === 'CANCELLED') throw notAvailable();
      const now = new Date().toISOString();
      await strapi.db.query(u.shipment).update({ where: { id: row.id }, data });
      await strapi.db.query(u.shipmentEvent).create({
        data: {
          shipment: row.id,
          order: orderId,
          type: 'TRACKING_UPDATED',
          code: 'TRACKING_UPDATED',
          description: 'Tracking updated',
          occurredAt: now,
          source: 'ADMIN',
          actor,
          uniqueKey: `shp:${row.id}:tracking:${randomUUID()}`,
        },
      });
      await history().record({
        orderId,
        type: 'SHIPMENT_TRACKING_UPDATED',
        description: `Shipment #${row.id} tracking updated`,
        previousValue: {
          trackingCode: row.trackingCode ?? null,
          trackingUrl: row.trackingUrl ?? null,
        },
        newValue: { shipmentId: row.id, ...data },
        actor,
      });
      // The customer hears about it only when the tracking really changed and something is left.
      const nextCode = 'trackingCode' in data ? data.trackingCode : (row.trackingCode ?? null);
      const nextUrl = 'trackingUrl' in data ? data.trackingUrl : (row.trackingUrl ?? null);
      const changed =
        nextCode !== (row.trackingCode ?? null) || nextUrl !== (row.trackingUrl ?? null);
      if (row.status === 'ACTIVE' && changed && (nextCode || nextUrl)) {
        collector.emit({
          type: 'SHIPMENT_TRACKING_UPDATED',
          orderId,
          payload: { shipmentId: row.id },
        });
      }
    });
    await collector.flush();
    return viewOf(first.id);
  };

  /** Optional carrier text: trimmed and cut, absent when empty. */
  const optText = (v: unknown, max = MAX_TEXT): string | undefined =>
    typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined;

  /** Events the adapter returned, malformed ones dropped; an unknown `status` is ignored. */
  const validTrackingEvents = (raw: unknown): CarrierTrackingEvent[] => {
    if (!Array.isArray(raw)) return [];
    return raw
      .filter(
        (e: any) =>
          e &&
          typeof e.code === 'string' &&
          e.code.trim() &&
          typeof e.occurredAt === 'string' &&
          !Number.isNaN(new Date(e.occurredAt).getTime())
      )
      .map((e: any) => {
        const reasonCode = optText(e.reasonCode);
        const situationCode = optText(e.situationCode);
        const location = optText(e.location);
        const reason = optText(e.reason);
        return {
          code: e.code.trim().slice(0, MAX_TEXT),
          description: typeof e.description === 'string' ? e.description : '',
          occurredAt: new Date(e.occurredAt).toISOString(),
          delivered: e.delivered === true,
          ...(isDeliveryState(e.status) ? { status: e.status } : {}),
          ...(reasonCode ? { reasonCode } : {}),
          ...(situationCode ? { situationCode } : {}),
          ...(location ? { location } : {}),
          ...(reason ? { reason } : {}),
        };
      })
      .sort((a, b) => a.occurredAt.localeCompare(b.occurredAt));
  };

  /**
   * Stores carrier events on an ACTIVE shipment, under the order lock: new events (deduplicated),
   * the delivery (`markDelivered`, never from RETURNED), and the delivery state of the latest event
   * with a `status` (spec 8.2). Entering a notified state emits `SHIPMENT_STATUS_CHANGED` once per
   * shipment and state (`shp:<id>:state:<state>`). Used by `refreshTracking` and the tracking job,
   * which fetches the events itself (CTT: one call per 99 objects). Never calls the carrier.
   */
  const applyTrackingEvents = async (shipmentId: number | string, raw: unknown): Promise<void> => {
    const u = uids();
    const first = await loadRow(Number(shipmentId));
    const orderId = idOf(first.order) as number;
    const trackingEvents = validTrackingEvents(raw);
    const collector = events().collector();
    await strapi.db.transaction(async () => {
      await orders().lockOrder(orderId);
      const row = await loadRow(first.id);
      if (row.status !== 'ACTIVE') throw invalid('status', 'SHIPMENT_STATE_CHANGED');
      const actor = `carrier:${row.providerId}`;
      // Carrier timestamps are normalised, never rejected: never in the future, never before
      // the shipment. The dedup key keeps the carrier's own value so it stays stable.
      const shippedMs = new Date(row.shippedAt ?? row.createdAt).getTime();
      const clamp = (iso: string): string => {
        let ms = Math.min(new Date(iso).getTime(), Date.now());
        if (!Number.isNaN(shippedMs)) ms = Math.max(ms, shippedMs);
        return new Date(ms).toISOString();
      };
      for (const e of trackingEvents) {
        const uniqueKey = `trk:${row.id}:${e.code}:${e.occurredAt}`;
        const dup = await strapi.db.query(u.shipmentEvent).findOne({ where: { uniqueKey } });
        if (dup) continue;
        await strapi.db.query(u.shipmentEvent).create({
          data: {
            shipment: row.id,
            order: orderId,
            type: 'TRACKING',
            code: e.code,
            description: e.description || null,
            reasonCode: e.reasonCode ?? null,
            situationCode: e.situationCode ?? null,
            location: e.location ?? null,
            occurredAt: clamp(e.occurredAt),
            source: 'CARRIER',
            actor,
            uniqueKey,
          },
        });
      }
      const delivered = trackingEvents.find((e) => e.delivered);
      let isDelivered = row.deliveryStatus === 'DELIVERED';
      if (delivered && !isDelivered) {
        // A false result means a concurrent confirmation won under the order lock: nothing to add.
        await markDelivered(row, orderId, {
          deliveredAt: clamp(delivered.occurredAt),
          source: 'CARRIER',
          actor,
          description: 'Delivery confirmed by the carrier',
          notifyCustomer: true,
          collector,
        });
        isDelivered = true;
      }

      const latest = latestDeliveryState(trackingEvents);
      if (!latest) return;
      // `deliveryStateAt` keeps the carrier's own time (for ordering); the view clamps it.
      const at = latest.occurredAt;
      const previousAt: string | null = row.deliveryStateAt
        ? new Date(row.deliveryStateAt).toISOString()
        : null;
      // An older answer never moves the state back.
      if (previousAt && at < previousAt) return;
      if (latest.status === row.deliveryState) {
        // The same state again, later (another attempt): only its time moves.
        if (!previousAt || at > previousAt) {
          await strapi.db.query(u.shipment).update({ where: { id: row.id }, data: { deliveryStateAt: at } });
        }
        return;
      }
      await strapi.db.query(u.shipment).update({
        where: { id: row.id },
        data: { deliveryState: latest.status, deliveryStateAt: at },
      });
      // A delivered shipment (by the carrier or by hand) only tells the customer about a return.
      if (!notifiesDeliveryState(latest.status) || (isDelivered && latest.status !== 'RETURNED')) return;
      const uniqueKey = deliveryStateKey(row.id, latest.status);
      if (await strapi.db.query(u.shipmentEvent).findOne({ where: { uniqueKey } })) return;
      const reason = latest.reason ?? null;
      await strapi.db.query(u.shipmentEvent).create({
        data: {
          shipment: row.id,
          order: orderId,
          type: 'STATE_CHANGED',
          code: latest.status,
          description: reason,
          reasonCode: latest.reasonCode ?? null,
          situationCode: latest.situationCode ?? null,
          location: latest.location ?? null,
          occurredAt: clamp(at),
          source: 'CARRIER',
          actor,
          uniqueKey,
        },
      });
      collector.emit({
        type: 'SHIPMENT_STATUS_CHANGED',
        orderId,
        payload: { shipmentId: row.id, status: latest.status, reason },
      });
    });
    await collector.flush();
  };

  /** "Refresh tracking" (admin): fetches the carrier events, then `applyTrackingEvents`. */
  const refreshTracking = async (
    shipmentId: number | string,
    _actor: string
  ): Promise<ShipmentView> => {
    const first = await loadRow(Number(shipmentId));
    if (carrierless(first.providerId)) throw invalid('shipment', 'NOT_SUPPORTED');
    if (first.status !== 'ACTIVE' || !first.externalId) throw notAvailable();
    const carrier = await carrierWith(first.providerId, 'track');
    // Never inside a transaction: the carrier may be slow.
    const fetched = await withTimeout(
      carrier.adapter.track!(
        { externalId: first.externalId, trackingCode: first.trackingCode ?? null },
        carrier.runtime,
        { timeoutMs: CARRIER_CALL_TIMEOUT_MS }
      ),
      CARRIER_CALL_TIMEOUT_MS + BACKSTOP_GRACE_MS,
      false
    );
    await applyTrackingEvents(first.id, fetched);
    return viewOf(first.id);
  };

  return {
    create,
    shipMethods,
    retry,
    markFailed,
    cancel,
    getLabel,
    listForOrder,
    confirmDelivery,
    updateTracking,
    refreshTracking,
    applyTrackingEvents,
  };
};

export default EcommerceShipmentService;
