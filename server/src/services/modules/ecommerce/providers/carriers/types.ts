import type { Address } from '../../domain/orders';
import type { ProviderRuntime } from '../registry';
import type { ShippingOption, ShippingQuoteRequest } from '../../shipping';
import type { DeliveryState } from '../../domain/deliveryStates';

export type CarrierShipmentRequest = {
  /** LB-SHP-<shipmentId> */
  ourReference: string;
  orderReference: string;
  serviceId: string;
  destination: Address;
  contact: { name: string; email: string; phone?: string };
  items: CarrierShipmentItem[];
  /**
   * DPD Pickup / CTT point services: the order's pickup point. CTT also needs its address, postal
   * code and city (the receiver's address becomes the point's). Other carriers ignore it.
   */
  pickupPoint?: { id: string; name: string; address?: string; postalCode?: string; city?: string };
  /** Number of parcels (DPD); 1 when absent. */
  parcels?: number;
  /** Weight of the shipped units in grams (as `orderWeightGrams`); from `items` when absent. */
  weightGrams?: number;
  /**
   * When the order was created (ISO 8601). CTT sends it as the extra-EU `InvoiceDate`; other
   * carriers ignore it.
   */
  orderDate?: string;
};

/** A shipped line: the quote item plus what customs declarations need (filled by `shipments.ts`). */
export type CarrierShipmentItem = ShippingQuoteRequest['items'][number] & {
  /** The order line's product and name (snapshot). */
  productId?: number;
  name?: string;
  /** Price of one unit after its unit discount, in cents. */
  unitPrice?: number;
  /** The product's customs data (spec 10, Ruling 16). */
  customs?: { hsCode: string | null; originCountry: string | null };
};

export type CarrierShipmentResult = {
  externalId: string;
  trackingCode: string | null;
  trackingUrl: string | null;
  /** Reported by the carrier; not stored (shipments carry no cost). */
  cost: number | null;
  labelAvailable: boolean;
  /** Private carrier reference to fetch the label later (DPD: the label URL). Never serialized. */
  labelRef?: string;
  /** Carrier data merged into the shipment's `metadata` (CTT: `{ ctt: { firstObject, lastObject, productCode } }`). */
  metadata?: Record<string, unknown>;
};

export type CarrierTrackingEvent = {
  /** The carrier's event code (CTT: `EMI`, …). */
  code: string;
  description: string;
  /** ISO-8601 instant (UTC). */
  occurredAt: string;
  delivered: boolean;
  /** Normalised delivery state (spec 8.2); absent when the event does not change it. */
  status?: DeliveryState;
  /** Carrier reason / situation codes, as received (CTT: `_CodigoMotivo`, `_CodigoSituacao`). */
  reasonCode?: string;
  situationCode?: string;
  /** Where it happened (a carrier site name; never a person). */
  location?: string;
  /** Short reason text for the customer (failed attempt, on hold), sent with `SHIPMENT_STATUS_CHANGED`. */
  reason?: string;
};

/**
 * Passed by the services on every carrier call, quotes included: adapters hand `timeoutMs` to
 * `timedFetch` (which assumes 10 s otherwise). A timed-out write must be thrown as `uncertain`.
 */
export type CarrierCallOptions = {
  timeoutMs: number;
  /**
   * Private document storage for carriers whose label exists only in the create answer (CTT):
   * `save` returns the stored document's id, `read` its bytes. Passed by `shipments.ts` to the
   * carriers that use it, bound to the shipment.
   */
  documents?: CarrierDocumentStore;
};

export type CarrierDocumentStore = {
  save(doc: { kind: 'GUIDE' | 'CERTIFICATE'; filename: string; base64: string }): Promise<number>;
  read(id: number): Promise<{ filename: string; content: Buffer } | null>;
};

export type CarrierAdapter = {
  /**
   * The carrier recognises a repeated `ourReference` and returns the shipment it already created,
   * so a manual retry after an uncertain outcome is safe. Absent means true; a carrier that may
   * create a second shipment (DPD) sets false and its uncertain shipments are settled by hand.
   */
  deduplicatesByReference?: boolean;
  quote?(
    req: ShippingQuoteRequest,
    rt: ProviderRuntime,
    opts?: CarrierCallOptions
  ): Promise<ShippingOption[]>;
  /** Retried with the same `ourReference` only when `deduplicatesByReference` is not false. */
  createShipment?(
    req: CarrierShipmentRequest,
    rt: ProviderRuntime,
    opts?: CarrierCallOptions
  ): Promise<CarrierShipmentResult>;
  cancelShipment?(externalId: string, rt: ProviderRuntime, opts?: CarrierCallOptions): Promise<void>;
  getLabel?(
    externalId: string,
    rt: ProviderRuntime,
    opts?: CarrierCallOptions,
    /** The shipment's `labelRef`, when the carrier returned one. */
    labelRef?: string
  ): Promise<{ filename: string; content: Buffer }>;
  track?(
    s: { externalId: string; trackingCode: string | null },
    rt: ProviderRuntime,
    opts?: CarrierCallOptions
  ): Promise<CarrierTrackingEvent[]>;
};
