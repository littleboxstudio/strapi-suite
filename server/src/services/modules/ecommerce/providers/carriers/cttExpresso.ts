import {
  CTT_SERVICE_DEFAULTS,
  CTT_SERVICE_IDS,
  isCttPointService,
  isCttServiceId,
  readCttServices,
} from '../../domain/cttServices';
import { DOMESTIC_COUNTRY, isExtraEu } from '../../domain/euCountries';
import { orderWeightGrams, selectRate } from '../../domain/shippingRates';
import { shippingDestination } from '../../domain/shippingCountries';
import { EcommerceCarrierError } from '../../errors';
import type { ProviderRuntime } from '../registry';
import type { ShippingOption } from '../../shipping';
import { cttCall } from './ctt/soap';
import {
  buildCreateShipment,
  cttInvoiceDate,
  readCreateShipment,
  type CttAuth,
  type CttCustomsItem,
  type CttParty,
  type CttShipmentInput,
} from './ctt/shipmentPayload';
import { CTT_TRACKING_BATCH, buildEventsRequest, readEventsResponse } from './ctt/trackingPayload';
import type {
  CarrierAdapter,
  CarrierCallOptions,
  CarrierShipmentItem,
  CarrierShipmentRequest,
  CarrierTrackingEvent,
} from './types';

/** Used when the caller passes no timeout (the shipment service always does). */
const DEFAULT_CREATE_TIMEOUT_MS = 30000;
const DEFAULT_TRACK_TIMEOUT_MS = 15000;
/** The guide's reference on the shipment (`labelRef`): the stored document's id (Ruling 6). */
export const CTT_DOC_PREFIX = 'ctt-doc:';

/** CTT's public tracking page for an object code (Ruling 7). */
export const cttTrackingUrl = (code: string): string => {
  const c = encodeURIComponent(code);
  return `https://appserver.ctt.pt/CustomerArea/PublicArea_Detail?ObjectCodeInput=${c}&SearchInput=${c}`;
};

const safeFilePart = (v: string) => v.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64) || 'guide';
export const cttGuideFilename = (object: string) => `ctt-${safeFilePart(object)}.pdf`;

const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '');

/** The CTT credentials of the runtime (`DistributionChannelId` 99 when unset). */
export const cttAuth = (rt: ProviderRuntime): CttAuth => {
  const channel = Number(rt.config.distributionChannel);
  return {
    authenticationId: str(rt.secrets.authenticationId),
    userId: str(rt.secrets.userId),
    clientId: str(rt.config.clientId),
    contractId: str(rt.config.contractId),
    distributionChannel: Number.isInteger(channel) && channel > 0 ? channel : 99,
  };
};

/** The configured sender (also where CTT collects a pickup). */
export const cttSender = (rt: ProviderRuntime): CttParty => ({
  name: str(rt.config.senderName),
  contactName: str(rt.config.senderContact),
  address: str(rt.config.senderAddress),
  postalCode: str(rt.config.senderPostalCode),
  city: str(rt.config.senderCity),
  country: DOMESTIC_COUNTRY,
  phone: str(rt.config.senderPhone),
  mobilePhone: str(rt.config.senderMobile),
  email: str(rt.config.senderEmail),
});

/** The customer: name and contacts, at the delivery address (a point service replaces the address). */
const receiver = (req: CarrierShipmentRequest): CttParty => {
  const d = req.destination;
  const name = `${str(d.firstName)} ${str(d.lastName)}`.trim() || str(req.contact.name);
  const phone = str(d.phone) || str(req.contact.phone);
  return {
    name,
    contactName: name,
    address: [str(d.line1), str(d.line2)].filter(Boolean).join(' '),
    postalCode: str(d.postalCode),
    city: str(d.city),
    country: str(d.country).toUpperCase(),
    phone,
    mobilePhone: phone,
    email: str(req.contact.email),
  };
};

const lineValue = (item: CarrierShipmentItem): number =>
  Math.max(0, Math.round(Number(item.unitPrice) || 0)) * Math.max(0, item.quantity);
const lineGrams = (item: CarrierShipmentItem): number => orderWeightGrams([item]);

/**
 * Extra-EU customs items, one per shipped line; every product needs its HS code and origin
 * (Ruling 16) or the shipment is refused before CTT is called.
 */
function customsItems(items: CarrierShipmentItem[]): CttCustomsItem[] {
  const missing = new Map<number, { productId: number; name: string }>();
  for (const item of items) {
    if (item.customs?.hsCode && item.customs?.originCountry) continue;
    const productId = Number(item.productId) || 0;
    if (!missing.has(productId)) missing.set(productId, { productId, name: str(item.name) });
  }
  if (missing.size) {
    throw new EcommerceCarrierError(
      'CUSTOMS_DATA_MISSING',
      'Some products have no HS code or country of origin.',
      false,
      [...missing.values()]
    );
  }
  return items.map((item) => ({
    detail: str(item.name),
    hsCode: item.customs!.hsCode!,
    originCountry: item.customs!.originCountry!,
    quantity: item.quantity,
    valueCents: lineValue(item),
    weightGrams: lineGrams(item),
  }));
}

/** The pure `CreateShipment` input of a request (throws the payload errors before any call). */
export function cttShipmentInput(req: CarrierShipmentRequest, rt: ProviderRuntime): CttShipmentInput {
  if (!isCttServiceId(req.serviceId)) {
    throw new EcommerceCarrierError('CARRIER_REQUEST_FAILED', 'Unknown CTT service.');
  }
  const serviceId = req.serviceId;
  const services = readCttServices(rt.config.services);
  const to = receiver(req);
  // A missing country would read as "abroad, outside the EU": refuse it before any branch.
  if (!/^[A-Z]{2}$/.test(to.country)) {
    throw new EcommerceCarrierError('CARRIER_REQUEST_FAILED', 'The delivery address has no country.');
  }
  const abroad = to.country !== DOMESTIC_COUNTRY;
  const p = req.pickupPoint;
  return {
    serviceId,
    productCode: services[serviceId].productCode,
    reference: req.ourReference,
    weightGrams: req.weightGrams ?? orderWeightGrams(req.items),
    // One parcel per CTT shipment: production creates objects volume by volume (CTT, 2026-12-21;
    // several per shipment is a paid service).
    parcels: 1,
    sender: cttSender(rt),
    receiver: to,
    ...(isCttPointService(serviceId) && p
      ? { point: { id: p.id, name: p.name, address: p.address, postalCode: p.postalCode, city: p.city } }
      : {}),
    ...(abroad
      ? {
          abroad: {
            exportType: str(rt.config.exportType) || 'Permanent',
            upuCode: str(rt.config.upuCode) || 'Goods',
            declaredValueCents: req.items.reduce((sum, item) => sum + lineValue(item), 0),
            ...(isExtraEu(to.country)
              ? {
                  customs: {
                    items: customsItems(req.items),
                    nonDeliveryCase: str(rt.config.nonDeliveryCase) || 'GiveBack',
                    // The order number and the order's creation (Lisbon); now when the date is unknown.
                    invoiceNumber: str(req.orderReference).replace(/^#/, ''),
                    invoiceDate: cttInvoiceDate(req.orderDate ?? new Date()),
                  },
                }
              : {}),
          },
        }
      : {}),
    atCode: str(rt.config.atCode),
  };
}

/**
 * CTT Expresso. Quotes are local: the prices come from the rate tables of the services in
 * `config.services`, CTT is never called. Each active service with a table for the address's
 * market and a bracket covering the order weight gives one option; the point services need a
 * pickup point.
 *
 * Shipments (spec 6): `CreateShipment` with the service's product code. CTT does not deduplicate
 * by reference, so an uncertain create is never retried. The guide PDF exists only in the answer:
 * it is stored in the module's private document table and `labelRef` = `ctt-doc:<id>`. There is no
 * cancel API (cancel on the CTT portal).
 *
 * Tracking (spec 8): `GetEventosObjectos_V3` on EventosWS by the first object code (`externalId`),
 * a read. `trackMany` serves the hourly job: one call per 99 objects.
 */
/** A batch CTT did not answer: its object codes and the error code only (never CTT's text). */
export type CttTrackFailure = { codes: string[]; error: string };

export type CttTrackManyResult = {
  /** The events of each object CTT returned (upper case code); objects it did not return are absent. */
  events: Map<string, CarrierTrackingEvent[]>;
  /** Batches that failed; the others are still in `events`. */
  failed: CttTrackFailure[];
};

export type CttExpressoAdapter = CarrierAdapter & {
  trackMany(objects: string[], rt: ProviderRuntime, opts?: CarrierCallOptions): Promise<CttTrackManyResult>;
};

const errorCodeOf = (err: unknown): string =>
  err instanceof EcommerceCarrierError ? err.code : 'CTT_REQUEST_FAILED';

/**
 * The events of each object code, in batches of at most 99 objects, one request after the other
 * (codes upper-cased and deduplicated). A failed batch does not stop the others: it is listed in
 * `failed`. Throws only when every batch failed: a single batch rethrows its own error (so `track`
 * behaves as one call), several throw `CTT_REQUEST_FAILED` with the failures in `details`.
 */
export async function cttTrackMany(
  objects: string[],
  rt: ProviderRuntime,
  opts?: CarrierCallOptions
): Promise<CttTrackManyResult> {
  const codes = [...new Set(objects.map((o) => str(o).toUpperCase()).filter(Boolean))];
  const out: CttTrackManyResult = { events: new Map(), failed: [] };
  if (!codes.length) return out;
  const { authenticationId } = cttAuth(rt);
  if (!authenticationId) {
    throw new EcommerceCarrierError('CARRIER_NOT_CONFIGURED', 'Missing CTT fields: authenticationId');
  }
  let batches = 0;
  let lastError: unknown;
  for (let i = 0; i < codes.length; i += CTT_TRACKING_BATCH) {
    const batch = codes.slice(i, i + CTT_TRACKING_BATCH);
    batches++;
    try {
      const result = await cttCall(rt, 'events', 'GetEventosObjectos_V3', buildEventsRequest(authenticationId, batch), {
        timeoutMs: opts?.timeoutMs ?? DEFAULT_TRACK_TIMEOUT_MS,
        write: false,
      });
      for (const [code, events] of readEventsResponse(result)) out.events.set(code, events);
    } catch (err) {
      lastError = err;
      out.failed.push({ codes: batch, error: errorCodeOf(err) });
    }
  }
  if (out.failed.length === batches) {
    if (batches === 1) throw lastError;
    throw new EcommerceCarrierError('CTT_REQUEST_FAILED', 'CTT tracking failed for every batch.', false, out.failed);
  }
  return out;
}

export const cttExpressoAdapter: CttExpressoAdapter = {
  deduplicatesByReference: false,

  async quote(req, rt) {
    const services = readCttServices(rt.config.services);
    const countries = req.countries ?? [{ country: req.country, active: true, zones: [] }];
    const dest = req.destination ?? shippingDestination(countries, req.country, req.postalCode);
    const grams = orderWeightGrams(req.items);
    const options: ShippingOption[] = [];
    for (const serviceId of CTT_SERVICE_IDS) {
      const service = services[serviceId];
      if (!service.active) continue;
      const choice = selectRate(service.rates, dest, grams);
      if (!choice.ok) continue;
      const name =
        service.name[req.locale] ||
        (req.defaultLocale ? service.name[req.defaultLocale] : undefined) ||
        CTT_SERVICE_DEFAULTS[serviceId].name.en;
      options.push({
        providerId: 'ctt-expresso',
        serviceId,
        name,
        price: choice.price,
        tax: service.tax,
        zoneRate: choice.zoneRate,
        ...(isCttPointService(serviceId) ? { requiresPickupPoint: true } : {}),
      });
    }
    return options;
  },

  async createShipment(req, rt, opts) {
    // Every payload check (customs, point, postal codes) runs before CTT is called.
    const input = cttShipmentInput(req, rt);
    const body = buildCreateShipment(input, cttAuth(rt));
    const result = await cttCall(rt, 'shipment', 'CreateShipment', body, {
      timeoutMs: opts?.timeoutMs ?? DEFAULT_CREATE_TIMEOUT_MS,
      write: true,
    });
    const { firstObject, lastObject, guide } = readCreateShipment(result);
    // The shipment exists at CTT now: a guide that cannot be stored only leaves it without a label.
    let labelRef: string | undefined;
    if (guide && opts?.documents) {
      try {
        const id = await opts.documents.save({ kind: 'GUIDE', filename: cttGuideFilename(firstObject), base64: guide.base64 });
        labelRef = `${CTT_DOC_PREFIX}${id}`;
      } catch {
        labelRef = undefined;
      }
    }
    return {
      externalId: firstObject,
      trackingCode: firstObject,
      trackingUrl: cttTrackingUrl(firstObject),
      cost: null,
      labelAvailable: !!labelRef,
      ...(labelRef ? { labelRef } : {}),
      metadata: { ctt: { firstObject, lastObject, productCode: input.productCode } },
    };
  },

  async getLabel(externalId, _rt, opts, labelRef) {
    const ref = typeof labelRef === 'string' ? labelRef.trim() : '';
    const id = ref.startsWith(CTT_DOC_PREFIX) ? Number(ref.slice(CTT_DOC_PREFIX.length)) : NaN;
    const doc = Number.isInteger(id) && id > 0 && opts?.documents ? await opts.documents.read(id) : null;
    if (!doc) throw new EcommerceCarrierError('CARRIER_REQUEST_FAILED', 'The CTT guide is not stored.');
    return { filename: cttGuideFilename(externalId), content: doc.content };
  },

  async track(s, rt, opts) {
    const code = str(s.externalId).toUpperCase();
    return (await cttTrackMany([code], rt, opts)).events.get(code) ?? [];
  },

  trackMany: cttTrackMany,
};
