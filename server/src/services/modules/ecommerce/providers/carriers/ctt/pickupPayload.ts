import { EcommerceCarrierError } from '../../../errors';
import { cut, distinctCertificates, type CttAuth, type CttDocument, type CttParty } from './shipmentPayload';
import { el, fields, readStatus, type XmlEl } from './soap';
import { child, children, text, type XmlNode } from './xml';

/**
 * CTT `NewOfferPickUp` (RecolhasWS), contextualised: the pickup names the object codes it collects,
 * which closes those shipments and returns the acceptance certificate (spec 7.3, Ruling 12). Pure:
 * no I/O, no logging. Every data-contract type goes through `fields()` (XSD order).
 */

export const CTT_PICKUP_PERIODS = ['ALL_DAY', '08-10', '10-13', '13-16', '16-19', '19-22'] as const;
export type CttPickupPeriod = (typeof CTT_PICKUP_PERIODS)[number];

const PERIOD_CODES: Record<Exclude<CttPickupPeriod, 'ALL_DAY'>, string> = {
  '08-10': 'EMSE036.01.60',
  '10-13': 'EMSE037.01.60',
  '13-16': 'EMSE038.01.60',
  '16-19': 'EMSE039.01.60',
  '19-22': 'EMSE040.01.60',
};

export const isCttPickupPeriod = (v: unknown): v is CttPickupPeriod =>
  (CTT_PICKUP_PERIODS as readonly unknown[]).includes(v);

/** CTT's `PickUpPeriod` code; null for the whole day (the element is left out). */
export const pickupPeriodCode = (period: CttPickupPeriod): string | null =>
  period === 'ALL_DAY' ? null : PERIOD_CODES[period];

export type CttPickupInput = {
  /** `ClientRef`. */
  reference: string;
  /** `yyyy-MM-dd`. */
  date: string;
  period: CttPickupPeriod;
  contactName: string;
  phone: string;
  email?: string;
  heightCm: number;
  lengthCm: number;
  widthCm: number;
  /** The first object code of each shipment collected. */
  objectCodes: string[];
  /** Where CTT collects: the sender. */
  pickupAddress: CttParty;
};

const P = 'ctt3:';
const PT_POSTAL = /^(\d{4})-?(\d{3})$/;

/**
 * RecolhasWS wants PT numbers as 9 national digits (EW0074 refuses `+351…`; CTT's sample sends
 * `21xxxxxxx` / `96xxxxxxx`): `+351`, `00351` or a bare `351` prefix of a 12-digit number is
 * stripped, with spaces and separators. Anything else is sent as typed, whitespace removed.
 */
export function cttPickupPhone(v: string | null | undefined): string {
  const raw = (v ?? '').trim();
  const digits = raw.replace(/\D/g, '');
  if (!digits) return '';
  let national = digits;
  if (digits.startsWith('00351')) national = digits.slice(5);
  else if (digits.startsWith('351') && (raw.startsWith('+') || digits.length === 12)) national = digits.slice(3);
  if (/^\d{9}$/.test(national) && (national !== digits || !raw.startsWith('+'))) return national;
  return cut(raw.replace(/\s+/g, ''), 20);
}

/**
 * The numbers of the pickup (the contact's first, then the sender's landline and mobile), national
 * and deduplicated: a PT landline (2…/3…) in `Phone`, any other in `MobilePhone`, the first that
 * fits each. `client` is the contact's number, else the first available (`ClientData.Phone`).
 */
function pickupPhones(input: CttPickupInput): { client: string; phone: string; mobilePhone: string } {
  const a = input.pickupAddress;
  const numbers = [...new Set([input.phone, a.phone, a.mobilePhone].map(cttPickupPhone).filter(Boolean))];
  let phone = '';
  let mobilePhone = '';
  for (const n of numbers) {
    if (/^[23]\d{8}$/.test(n)) phone ||= n;
    else mobilePhone ||= n;
  }
  return { client: numbers[0] ?? '', phone, mobilePhone };
}
const positive = (v: number): number => (Number.isFinite(v) ? Math.max(1, Math.round(v)) : 1);

/** `tem:NewOfferPickUp` for the objects of `input` (`TotalObjects`/`TotalWeight`/`TransportDocument` 0). */
export function buildNewOfferPickUp(input: CttPickupInput, auth: CttAuth): XmlEl {
  const address = input.pickupAddress;
  const zip = PT_POSTAL.exec((address.postalCode ?? '').trim());
  if (!zip) {
    throw new EcommerceCarrierError('INVALID_POSTAL_CODE', 'The sender postal code is not NNNN-NNN.');
  }
  const contactName = cut(input.contactName, 60);
  const phones = pickupPhones(input);
  const email = cut(input.email, 200);
  const clientData = fields(`${P}ClientData`, [
    el(`${P}ClientID`, auth.clientId),
    el(`${P}ContactName`, contactName),
    el(`${P}ContractID`, auth.contractId),
    el(`${P}Email`, email),
    el(`${P}Phone`, phones.client),
    el(`${P}RequestedBy`, contactName),
  ]);
  const pickupAddress = fields(`${P}PickupAddress`, [
    el(`${P}Address`, cut(address.address, 100)),
    // Kept as the 3 digits (a leading zero is valid as text and as an integer).
    el(`${P}CP3`, zip[2]),
    el(`${P}CP4`, zip[1]),
    el(`${P}City`, cut(address.city, 50)),
    el(`${P}Contact`, contactName),
    el(`${P}Country`, 'PT'),
    el(`${P}Email`, email || cut(address.email, 200)),
    el(`${P}MobilePhone`, phones.mobilePhone),
    el(`${P}Name`, cut(address.name, 60)),
    el(`${P}Phone`, phones.phone),
  ]);
  const data = fields(`${P}PickUpData`, [
    el(`${P}BiggerObjectHeight`, positive(input.heightCm)),
    el(`${P}BiggerObjectLenght`, positive(input.lengthCm)),
    el(`${P}BiggerObjectWidth`, positive(input.widthCm)),
    clientData,
    el(`${P}ClientRef`, cut(input.reference, 50)),
    el(`${P}Date`, input.date),
    // No HeavierObjectWeight: CTT answers "must be null or 0" and its sample has none.
    el(`${P}PickUpPeriod`, pickupPeriodCode(input.period)),
    pickupAddress,
    el(
      `${P}ShipmentList`,
      input.objectCodes.map((code) => el('arr:string', code))
    ),
    el(`${P}TotalObjects`, 0),
    el(`${P}TotalWeight`, 0),
    el(`${P}TransportDocument`, 0),
  ]);
  return el('tem:NewOfferPickUp', [fields('tem:Input', [el(`${P}AuthenticationID`, auth.authenticationId), data])]);
}

/** `NewPickUpDate` as `yyyy-MM-dd` (CTT sends a dateTime); null when absent. */
const proposedDateOf = (result: XmlNode): string | null => {
  const raw = text(result, 'NewPickUpDate').trim();
  if (!raw) return null;
  const day = /^(\d{4}-\d{2}-\d{2})/.exec(raw);
  return day ? day[1] : raw.slice(0, 32);
};

/**
 * The pickup id, CTT's proposed date (another day, e.g. after the cut-off time) and the distinct
 * certificates (CTT returns each twice; one per product, see `distinctCertificates`). A refusal carries CTT's messages and, when
 * CTT proposes another date, `{ proposedDate }` in `details`.
 */
export function readNewOfferPickUp(result: XmlNode): {
  pickupId: string;
  proposedDate: string | null;
  certificates: CttDocument[];
} {
  const proposedDate = proposedDateOf(result);
  try {
    readStatus(result, { write: true });
  } catch (err) {
    if (err instanceof EcommerceCarrierError && proposedDate) {
      err.details = [...(err.details ?? []), { proposedDate }];
    }
    throw err;
  }
  return {
    pickupId: text(result, 'PickUpID'),
    proposedDate,
    certificates: distinctCertificates(child(result, 'DocumentList')),
  };
}
