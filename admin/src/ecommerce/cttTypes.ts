/** "Expedição CTT" (CTT Expresso module page, spec 7.3). */

/** The CTT Expresso module's provider id (the server's `CTT_EXPRESSO_ID`). */
export const CTT_EXPRESSO_ID = 'ctt-expresso';

/** Always the whole day: CTT collects between 09:00 and 19:00 (time windows are a paid service). */
export type CttPickupPeriod = 'ALL_DAY';

/** A CTT shipment waiting to be handed over (closed at a store or collected). */
export type CttPendingShipment = {
  id: number;
  orderId: number | null;
  orderReference: string | null;
  customerName: string;
  serviceId: string | null;
  serviceName: string;
  objectCode: string;
  createdAt: string | null;
  weightGrams: number;
  /** The largest variant sizes of the shipment, in cm (0 when unknown). */
  heightCm: number;
  lengthCm: number;
  widthCm: number;
  /** CTT already reported movement: most likely closed outside this page (CTT portal). */
  likelyHandedOver: boolean;
};

/** The sender's contact, to pre-fill a pickup. */
export type CttPickupContact = { contactName: string; phone: string; email: string };

export type CttPending = { shipments: CttPendingShipment[]; contact: CttPickupContact };

export type CttPickupInput = {
  date: string;
  period: CttPickupPeriod;
  contactName: string;
  phone: string;
  email: string;
  heightCm: number;
  lengthCm: number;
  widthCm: number;
};

/** IN_PROGRESS: CTT is being called. UNCERTAIN: CTT did not answer (the admin resolves it). */
export type CttHandoverStatus = 'IN_PROGRESS' | 'DONE' | 'UNCERTAIN';

export type CttHandover = {
  id: number;
  kind: 'STORE' | 'PICKUP';
  status: CttHandoverStatus;
  /** UNCERTAIN, or IN_PROGRESS for too long: confirm or release it after checking the CTT portal. */
  needsReview: boolean;
  shipmentIds: number[];
  objectCodes: string[];
  pickupId: string | null;
  pickupDate: string | null;
  pickupPeriod: CttPickupPeriod | null;
  proposedDate: string | null;
  actor: string | null;
  createdAt: string | null;
  certificateAvailable: boolean;
  /** The stored certificates (document ids): one per product of the close or pickup. */
  certificateIds: number[];
  /** The same certificates with the CTT services of each one's product; empty `serviceIds` when unknown. */
  certificates?: { id: number; serviceIds: string[] }[];
  resolvedBy: string | null;
  resolvedAt: string | null;
};

/** A close/pickup answer: the handover and the selected ids that were no longer pending. */
export type CttHandoverResult = CttHandover & {
  skipped: number[];
  /** Distinct certificates CTT issued (one per product). */
  certificatesIssued?: number;
  /** Of those, how many could not be stored (the admin downloads them from the CTT portal). */
  certificatesMissing?: number;
};

export type CttHandoverPage = {
  results: CttHandover[];
  pagination: { page: number; pageSize: number; pageCount: number; total: number };
};
