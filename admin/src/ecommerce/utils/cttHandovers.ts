import type { CttPendingShipment, CttPickupContact, CttPickupInput, CttPickupPeriod } from '../cttTypes';

/** The pickup form as typed (numbers as text). */
export type CttPickupDraft = {
  date: string;
  period: CttPickupPeriod;
  contactName: string;
  phone: string;
  email: string;
  heightCm: string;
  lengthCm: string;
  widthCm: string;
};

export type CttPickupField = Exclude<keyof CttPickupDraft, 'period'>;

const maxOf = (list: CttPendingShipment[], key: 'heightCm' | 'lengthCm' | 'widthCm'): string => {
  const max = list.reduce((m, s) => Math.max(m, Number(s[key]) || 0), 0);
  return max > 0 ? String(Math.ceil(max)) : '';
};

/**
 * The pickup form for the selected shipments: the biggest sizes (from the variants; the admin
 * corrects them) and the sender's contact. No weight: CTT refuses `HeavierObjectWeight`.
 */
export function pickupDraftFor(selected: CttPendingShipment[], contact: CttPickupContact, date: string): CttPickupDraft {
  return {
    date,
    period: 'ALL_DAY',
    contactName: contact.contactName ?? '',
    phone: contact.phone ?? '',
    email: contact.email ?? '',
    heightCm: maxOf(selected, 'heightCm'),
    lengthCm: maxOf(selected, 'lengthCm'),
    widthCm: maxOf(selected, 'widthCm'),
  };
}

const INT = /^\d+$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** The request of a valid draft, or the invalid fields. */
export function pickupDraftToInput(draft: CttPickupDraft): { input: CttPickupInput | null; errors: CttPickupField[] } {
  const errors: CttPickupField[] = [];
  const whole = (field: 'heightCm' | 'lengthCm' | 'widthCm'): number => {
    const raw = draft[field].trim();
    const n = INT.test(raw) ? Number(raw) : NaN;
    if (!Number.isInteger(n) || n < 1) {
      errors.push(field);
      return 0;
    }
    return n;
  };
  const date = draft.date.trim();
  if (!DAY.test(date)) errors.push('date');
  const contactName = draft.contactName.trim();
  if (!contactName) errors.push('contactName');
  const phone = draft.phone.trim();
  if (!phone) errors.push('phone');
  const email = draft.email.trim();
  if (email && !EMAIL.test(email)) errors.push('email');
  const heightCm = whole('heightCm');
  const lengthCm = whole('lengthCm');
  const widthCm = whole('widthCm');
  if (errors.length) return { input: null, errors };
  return {
    input: { date, period: draft.period, contactName, phone, email, heightCm, lengthCm, widthCm },
    errors: [],
  };
}

/**
 * The ids "select all" picks: every pending shipment except those CTT already moved (likely
 * closed on the CTT portal; closing them again would make CTT refuse the whole close).
 */
export const selectableIds = (list: CttPendingShipment[]): number[] =>
  list.filter((s) => !s.likelyHandedOver).map((s) => s.id);

/** Error codes the page explains (`ecommerce.ctt.errors.<code>`). */
const CTT_PAGE_ERRORS = [
  'CTT_NOTHING_TO_HAND_OVER',
  'CARRIER_RETRY_UNSAFE',
  'CTT_REQUEST_FAILED',
  'CARRIER_NOT_CONFIGURED',
  'INVALID_POSTAL_CODE',
  'CTT_MULTI_PARCEL_PICKUP',
  'CTT_HANDOVER_STATE_CHANGED',
];

const errorOf = (err: unknown): any => (err as any)?.response?.data?.error;

/** The translation id (without the plugin prefix) of a failed request; `fallback` for other errors. */
export function cttErrorMessageId(err: unknown, fallback: string): string {
  const error = errorOf(err);
  let code: unknown = error?.details?.code;
  if (typeof code !== 'string' && Array.isArray(error?.details?.errors)) {
    code = error.details.errors.find((e: any) => typeof e?.code === 'string')?.code;
  }
  return typeof code === 'string' && CTT_PAGE_ERRORS.includes(code) ? `ecommerce.ctt.errors.${code}` : fallback;
}

/**
 * What the admin needs to fix a refused request: CTT's own messages (its ErrorsList), or the
 * object codes of the multi-parcel shipments of a pickup; joined, null when there is none.
 */
export function cttErrorDetail(err: unknown): string | null {
  const details: unknown[] = Array.isArray(errorOf(err)?.details?.details) ? errorOf(err).details.details : [];
  const messages = details
    .map((d) =>
      typeof d === 'string' ? d.trim() : typeof (d as any)?.objectCode === 'string' ? (d as any).objectCode.trim() : ''
    )
    .filter((d) => d !== '');
  return messages.length ? messages.join('; ') : null;
}

/**
 * The notification after a close or a pickup: shipments left out and a date CTT proposed turn it
 * into a warning. `certificates` (always given) makes the text say how many when CTT issued
 * several (one per product).
 */
export function handoverSuccessMessage(
  result: {
    skipped?: number[];
    proposedDate?: string | null;
    certificateIds?: number[];
    certificatesIssued?: number;
    certificatesMissing?: number;
  },
  action: 'store' | 'pickup'
): { id: string; values: Record<string, string | number>; type: 'success' | 'warning' } {
  // A certificate CTT issued that was not stored comes first: the admin must fetch it from the portal.
  const missing = Number(result.certificatesMissing) || 0;
  if (missing > 0) {
    const issued = Number(result.certificatesIssued) || missing;
    return { id: 'ecommerce.ctt.certificate.missing', values: { issued, missing }, type: 'warning' };
  }
  const skipped = Array.isArray(result.skipped) ? result.skipped.length : 0;
  const certificates = Array.isArray(result.certificateIds) ? result.certificateIds.length : 0;
  if (action === 'pickup' && result.proposedDate) {
    return skipped
      ? { id: 'ecommerce.ctt.pickup.proposedSkipped', values: { skipped, date: result.proposedDate, certificates }, type: 'warning' }
      : { id: 'ecommerce.ctt.pickup.proposed', values: { date: result.proposedDate, certificates }, type: 'warning' };
  }
  return skipped
    ? { id: `ecommerce.ctt.${action}.successSkipped`, values: { skipped, certificates }, type: 'warning' }
    : { id: `ecommerce.ctt.${action}.success`, values: { certificates }, type: 'success' };
}

export type CttCertificateLink = {
  documentId: number | null;
  /** The CTT services of the certificate's product (ids); empty when unknown. */
  serviceIds: string[];
  label: { id: string; values: Record<string, number> };
  /** As the server names it: `ctt-certificado-<handover>.pdf`, or `…-<n>.pdf` (1-based) when several. */
  filename: string;
};

/**
 * One entry per stored certificate of a handover (CTT issues one per product). The button reads
 * "Certificate" when the certificate's services are known (they name the row) or when there is only
 * one, else "Certificate 1", "Certificate 2"… A view without the list falls back to the flag (the
 * first certificate, `documentId` null).
 */
export function certificateLinks(h: {
  id?: number;
  certificateIds?: number[];
  certificates?: { id: number; serviceIds: string[] }[];
  certificateAvailable?: boolean;
}): CttCertificateLink[] {
  const ids: (number | null)[] = Array.isArray(h.certificateIds) ? h.certificateIds : h.certificateAvailable ? [null] : [];
  const servicesOf = (id: number | null): string[] => {
    const found = Array.isArray(h.certificates) ? h.certificates.find((c) => c.id === id) : undefined;
    return Array.isArray(found?.serviceIds) ? found!.serviceIds : [];
  };
  return ids.map((documentId, i): CttCertificateLink => {
    const serviceIds = servicesOf(documentId);
    return {
      documentId,
      serviceIds,
      label:
        ids.length > 1 && !serviceIds.length
          ? { id: 'ecommerce.ctt.certificate.downloadNumbered', values: { n: i + 1 } }
          : { id: 'ecommerce.ctt.certificate.download', values: {} },
      filename:
        ids.length > 1 ? `ctt-certificado-${h.id ?? ''}-${i + 1}.pdf` : `ctt-certificado-${h.id ?? ''}.pdf`,
    };
  });
}

/** The date CTT proposes for a refused pickup (e.g. after the cut-off time), or null. */
export function cttProposedDate(err: unknown): string | null {
  const details: unknown[] = Array.isArray(errorOf(err)?.details?.details) ? errorOf(err).details.details : [];
  const found = details.find((d) => typeof (d as any)?.proposedDate === 'string') as { proposedDate: string } | undefined;
  return found ? found.proposedDate : null;
}

/** Today in Lisbon as `yyyy-MM-dd` (the pickup date's default and minimum). */
export const lisbonToday = (): string =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Lisbon', year: 'numeric', month: '2-digit', day: '2-digit' }).format(
    new Date()
  );
