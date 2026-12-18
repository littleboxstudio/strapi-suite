import { createHash, randomUUID } from 'crypto';
import { EcommerceCarrierError } from '../../../errors';
import { isCttPointService, type CttServiceId } from '../../../domain/cttServices';
import { el, fields, readStatus, type XmlEl } from './soap';
import { child, children, text, type XmlNode } from './xml';

/**
 * CTT `CreateShipment` / `CloseShipment` bodies and answers (spec 6.1, 7; Ruling 5). Pure: no I/O,
 * no logging. Every data-contract type goes through `fields()`, so members follow the XSD order
 * whatever order they are built in. Texts longer than CTT's limits are cut, never refused.
 */

export type CttAuth = {
  authenticationId: string;
  userId: string;
  clientId: string;
  contractId: string;
  /** `DistributionChannelId` (default 99). */
  distributionChannel: number;
};

export type CttParty = {
  name: string;
  contactName?: string;
  /** One line (`line1` + `line2`); cut to 100. */
  address: string;
  postalCode: string;
  city: string;
  /** ISO-2. */
  country: string;
  phone?: string;
  mobilePhone?: string;
  email?: string;
};

export type CttCustomsItem = {
  detail: string;
  hsCode: string;
  originCountry: string;
  quantity: number;
  /** Value of the shipped line (all units), in cents. */
  valueCents: number;
  /** Weight of the shipped line (all units), in grams. */
  weightGrams: number;
};

export type CttShipmentInput = {
  serviceId: CttServiceId;
  /** The service's CTT product code (`SubProductId`). */
  productCode: string;
  /** `LB-SHP-<id>`; cut to 21. */
  reference: string;
  weightGrams: number;
  /** `Quantity`, 1–99; 1 when absent. */
  parcels?: number;
  sender: CttParty;
  /** The customer. For a point, its address, postal code and city are replaced by the point's. */
  receiver: CttParty;
  /** Point services: the PuP. Its address, postal code and city (all required) become the receiver's. */
  point?: { id: string; name: string; address?: string; postalCode?: string; city?: string };
  /** Shipments abroad. `customs` only outside the EU. */
  abroad?: {
    exportType: string;
    upuCode: string;
    /** Value of the shipped lines, in cents. */
    declaredValueCents: number;
    customs?: {
      items: CttCustomsItem[];
      nonDeliveryCase: string;
      /** `ComercialInvoice` (CTT's spelling): the order number; cut to 30. */
      invoiceNumber: string;
      /** `InvoiceDate`: Lisbon wall time `yyyy-MM-ddTHH:mm:ss` (see `cttInvoiceDate`). */
      invoiceDate: string;
    };
  };
  /** The sender's AT communication code (optional). */
  atCode?: string;
  observations?: string;
};

const P = 'ctt1:';
const SEP = 'ctt2:';

/** Trimmed and cut to `max` characters; '' for anything that is not text. */
export const cut = (value: unknown, max: number): string => {
  if (typeof value !== 'string' && typeof value !== 'number') return '';
  return Array.from(String(value).trim()).slice(0, max).join('').trim();
};

/**
 * E.164 as CTT shows it: `+` and digits, at most 20 characters. `00` becomes `+`; 9 digits without
 * a prefix get `+351` only for a Portuguese party. Anything else without `+` is taken as already
 * international.
 */
export function cttPhone(value: string | null | undefined, country: string): string {
  if (typeof value !== 'string') return '';
  const raw = value.trim();
  let digits = raw.replace(/\D/g, '');
  if (!digits) return '';
  if (!raw.startsWith('+')) {
    if (digits.startsWith('00')) digits = digits.slice(2);
    else if (digits.length === 9 && country.trim().toUpperCase() === 'PT') digits = `351${digits}`;
  }
  return `+${digits}`.slice(0, 20);
}

/**
 * The receiver's numbers in the elements CTT accepts (sandbox, 2026-12-18): CTT refuses a PT
 * mobile in `Phone` ("é um número de telemóvel") and checks `Phone` as a landline. A PT national
 * number starting with 2 or 3 goes only in `Phone`; any other (9…, other prefixes, foreign
 * numbers) only in `MobilePhone`. A foreign receiver has only `MobilePhone` (as CTT's sample).
 * `mobilePhone` is read first; each element keeps the first number that fits it.
 */
function receiverPhones(party: CttParty, country: string): { phone: string; mobilePhone: string } {
  const numbers = [...new Set([cttPhone(party.mobilePhone, country), cttPhone(party.phone, country)].filter(Boolean))];
  if (country !== 'PT') return { phone: '', mobilePhone: numbers[0] ?? '' };
  let phone = '';
  let mobilePhone = '';
  for (const n of numbers) {
    if (/^\+351[23]/.test(n)) phone ||= n;
    else mobilePhone ||= n;
  }
  return { phone, mobilePhone };
}

/** `InvoiceDate`: the Europe/Lisbon wall time of `at`, `yyyy-MM-ddTHH:mm:ss` (as CTT's sample). */
export function cttInvoiceDate(at: string | Date): string {
  const date = at instanceof Date ? at : new Date(at);
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Europe/Lisbon',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(Number.isNaN(date.getTime()) ? new Date() : date)
      .map((p) => [p.type, p.value])
  );
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}`;
}

const PT_POSTAL = /^(\d{4})-?(\d{3})$/;

const euros = (cents: number) => (Math.round(Number.isFinite(cents) ? cents : 0) / 100).toFixed(2);
/** Customs weights in kg with 3 decimals (`0.100`), as CTT's extra-EU sample (confirmed 2026-12-18). */
const kilos = (grams: number) => (Math.max(0, Number.isFinite(grams) ? grams : 0) / 1000).toFixed(3);
const int = (v: number, min: number, max: number, fallback: number) =>
  Number.isFinite(v) ? Math.min(max, Math.max(min, Math.round(v))) : fallback;

/** `AddressData`: PT postal codes split into `PTZipCode4`/`PTZipCode3`, others in `NonPTZipCode`. */
function addressData(name: string, party: CttParty, type: 'Receiver' | 'Sender'): XmlEl {
  const country = cut(party.country, 2).toUpperCase();
  const city = cut(party.city, 50);
  const pt = country === 'PT' ? PT_POSTAL.exec((party.postalCode ?? '').trim()) : null;
  if (country === 'PT' && !pt) {
    throw new EcommerceCarrierError('INVALID_POSTAL_CODE', `The ${type.toLowerCase()} postal code is not NNNN-NNN.`);
  }
  const zip = pt
    ? [el(`${P}PTZipCode4`, parseInt(pt[1], 10)), el(`${P}PTZipCode3`, parseInt(pt[2], 10)), el(`${P}PTZipCodeLocation`, city)]
    : [el(`${P}NonPTZipCode`, cut(party.postalCode, 10)), el(`${P}NonPTZipCodeLocation`, city)];
  // The sender is sent as configured (CTT accepted it); only the receiver's numbers are sorted.
  const phones =
    type === 'Receiver'
      ? receiverPhones(party, country)
      : { phone: cttPhone(party.phone, country), mobilePhone: cttPhone(party.mobilePhone, country) };
  return fields(name, [
    el(`${P}Type`, type),
    el(`${P}Name`, cut(party.name, 60)),
    el(`${P}ContactName`, cut(party.contactName, 60)),
    el(`${P}Address`, cut(party.address, 100)),
    el(`${P}City`, city),
    el(`${P}Country`, country),
    el(`${P}Phone`, phones.phone),
    el(`${P}MobilePhone`, phones.mobilePhone),
    el(`${P}Email`, cut(party.email, 200)),
    ...zip,
  ]);
}

/**
 * The point receiver: the point's address, postal code and city with its name as contact; the
 * customer's name and contacts. A point service never falls back to the customer's address.
 */
function receiverParty(input: CttShipmentInput): CttParty {
  const { receiver, point } = input;
  if (!isCttPointService(input.serviceId)) return receiver;
  if (!point || !point.id?.trim()) {
    throw new EcommerceCarrierError('PICKUP_POINT_REQUIRED', 'A CTT point service needs a pickup point.');
  }
  const address = point.address?.trim() ?? '';
  const postalCode = point.postalCode?.trim() ?? '';
  const city = point.city?.trim() ?? '';
  if (!address || !postalCode || !city) {
    throw new EcommerceCarrierError('PICKUP_POINT_INVALID', 'The CTT point has no address, postal code or city.');
  }
  return { ...receiver, contactName: point.name, address, postalCode, city, country: 'PT' };
}

function customsData(customs: NonNullable<NonNullable<CttShipmentInput['abroad']>['customs']>): XmlEl {
  const items = customs.items.map((item, i) =>
    fields(`${P}CustomsItemsData`, [
      el(`${P}Currency`, 'EUR'),
      el(`${P}Detail`, cut(item.detail, 50)),
      el(`${P}HarmonizedCode`, cut(item.hsCode, 20)),
      el(`${P}ItemNumber`, i + 1),
      el(`${P}OriginCountry`, cut(item.originCountry, 2).toUpperCase()),
      el(`${P}Quantity`, int(item.quantity, 1, Number.MAX_SAFE_INTEGER, 1)),
      el(`${P}Value`, euros(item.valueCents)),
      el(`${P}Weight`, kilos(item.weightGrams)),
    ])
  );
  const sum = (f: (item: CttCustomsItem) => number) =>
    customs.items.reduce((total, item) => total + (Number.isFinite(f(item)) ? f(item) : 0), 0);
  return fields(`${P}CustomsData`, [
    // Required by CTT for extra-EU ("O Nº Factura Comercial é obrigatório", "O campo DataFactura é
    // obrigatório"); `ComercialInvoice` is CTT's spelling. `fields()` puts it first and
    // `InvoiceDate` after `CustomsTotalWeight`, as CTT's sample.
    el(`${P}ComercialInvoice`, cut(customs.invoiceNumber, 30)),
    el(`${P}InvoiceDate`, customs.invoiceDate),
    el(`${P}CustomsItemsData`, items),
    el(`${P}CustomsTotalItems`, sum((item) => int(item.quantity, 1, Number.MAX_SAFE_INTEGER, 1))),
    el(`${P}CustomsTotalValue`, euros(sum((item) => item.valueCents))),
    el(`${P}CustomsTotalWeight`, kilos(sum((item) => item.weightGrams))),
    el(`${P}NonDeliveryCase`, customs.nonDeliveryCase),
    // Required by the XSD (no minOccurs=0); values as in CTT's extra-EU sample, to be confirmed in
    // the sandbox validation (spec 6.1 [Construtor]).
    el(`${P}SachetDocumentation`, true),
    el(`${P}VATExportDeclaration`, false),
    el(`${P}VATRate`, true),
  ]);
}

function shipmentData(input: CttShipmentInput): XmlEl {
  const abroad = input.abroad;
  return fields(`${P}ShipmentData`, [
    el(`${P}ATCode`, cut(input.atCode, 50)),
    el(`${P}ClientReference`, cut(input.reference, 21)),
    el(`${P}IsDevolution`, false),
    el(`${P}Observations`, cut(input.observations, 50)),
    el(`${P}Quantity`, int(input.parcels ?? 1, 1, 99, 1)),
    el(`${P}Weight`, int(input.weightGrams, 1, Number.MAX_SAFE_INTEGER, 1)),
    ...(abroad
      ? [
          el(`${P}ExportType`, abroad.exportType),
          el(`${P}UPUCode`, abroad.upuCode),
          el(`${P}DeclaredValue`, euros(abroad.declaredValueCents)),
          ...(abroad.customs ? [customsData(abroad.customs)] : []),
        ]
      : []),
  ]);
}

const HOME_SERVICES: readonly CttServiceId[] = ['EM_2_DIAS', 'PARA_AMANHA'];

/** Lockers have PuP IDs starting with 4; every other point is a post office/agent. */
export const deliveryPointType = (pupId: string): 'ParcelLocker' | 'PostOffice' =>
  pupId.trim().startsWith('4') ? 'ParcelLocker' : 'PostOffice';

function specialServices(input: CttShipmentInput): XmlEl[] {
  if (isCttPointService(input.serviceId)) {
    const point = input.point;
    if (!point || !point.id.trim()) {
      throw new EcommerceCarrierError('PICKUP_POINT_REQUIRED', 'A CTT point service needs a pickup point.');
    }
    return [
      fields(`${P}SpecialService`, [
        el(`${P}SpecialServiceType`, 'DeliveryPoint'),
        fields(`${P}DeliveryPoint`, [
          el(`${SEP}Type`, deliveryPointType(point.id)),
          el(`${SEP}Name`, cut(point.name, 60)),
          el(`${SEP}Code`, point.id.trim()),
        ]),
      ]),
    ];
  }
  if (HOME_SERVICES.includes(input.serviceId)) {
    return [
      fields(`${P}SpecialService`, [
        el(`${P}SpecialServiceType`, 'MultipleHomeDelivery'),
        fields(`${P}MultipleHomeDelivery`, [
          el(`${SEP}InNonDeliveryCase`, 'PostOfficeNotiffied'),
          el(`${SEP}AttemptsNumber`, 1),
        ]),
      ]),
    ];
  }
  return [];
}

/** `tem:CreateShipment` with one `ShipmentCTT`. `requestId` defaults to a new GUID. */
export function buildCreateShipment(input: CttShipmentInput, auth: CttAuth, requestId: string = randomUUID()): XmlEl {
  const shipment = fields(`${P}ShipmentCTT`, [
    el(`${P}HasSenderInformation`, true),
    addressData(`${P}SenderData`, input.sender, 'Sender'),
    addressData(`${P}ReceiverData`, receiverParty(input), 'Receiver'),
    shipmentData(input),
    el(`${P}SpecialServices`, specialServices(input)),
  ]);
  const deliveryNote = fields('ctt:DeliveryNote', [
    el(`${P}ClientId`, auth.clientId),
    el(`${P}ContractId`, auth.contractId),
    el(`${P}DistributionChannelId`, auth.distributionChannel),
    el(`${P}ShipmentCTT`, [shipment]),
    el(`${P}SubProductId`, input.productCode),
  ]);
  return el('tem:CreateShipment', [
    fields('tem:Input', [
      el('ctt:AuthenticationID', auth.authenticationId),
      deliveryNote,
      el('ctt:RequestID', requestId),
      el('ctt:UserID', auth.userId),
    ]),
  ]);
}

/** `tem:CloseShipment`: one `Shipment2Close` per shipment, in the order given. */
export function buildCloseShipment(
  list: { first: string; last: string; product: string }[],
  auth: CttAuth,
  requestId: string = randomUUID()
): XmlEl {
  return el('tem:CloseShipment', [
    fields('tem:Input', [
      el('ctt:AuthenticationID', auth.authenticationId),
      el('ctt:ClientId', auth.clientId),
      el('ctt:ContractId', auth.contractId),
      el('ctt:DistributionChannel', auth.distributionChannel),
      el(
        'ctt:ListOfShipmentToClose',
        list.map((s) =>
          fields('ctt:Shipment2Close', [
            el('ctt:FirstObjectCode', s.first),
            el('ctt:LastObjectCode', s.last),
            el('ctt:SubProductCode', s.product),
          ])
        )
      ),
      el('ctt:RequestID', requestId),
      el('ctt:UserID', auth.userId),
    ]),
  ]);
}

export type CttDocument = { filename: string; base64: string };

/** The first `DocumentData` with content (Base64 without whitespace). */
function firstDocument(list: XmlNode | undefined, fallbackName: string): CttDocument | null {
  for (const doc of children(list, 'DocumentData')) {
    const base64 = text(doc, 'File').replace(/\s+/g, '');
    if (base64) return { filename: text(doc, 'FileName') || fallbackName, base64 };
  }
  return null;
}

/**
 * Every distinct `DocumentData` with content, in order, named `certificado-<n>.pdf`. CTT returns
 * each certificate twice (original and duplicate) and, for a close of several products, one
 * certificate per product (sandbox, 2026-12-18: 8 Files all named `CA1`, 4 distinct): duplicates
 * are dropped by the SHA-256 of their content.
 */
export function distinctCertificates(list: XmlNode | undefined): CttDocument[] {
  const seen = new Set<string>();
  const out: CttDocument[] = [];
  for (const doc of children(list, 'DocumentData')) {
    const base64 = text(doc, 'File').replace(/\s+/g, '');
    if (!base64) continue;
    const hash = createHash('sha256').update(Buffer.from(base64, 'base64')).digest('hex');
    if (seen.has(hash)) continue;
    seen.add(hash);
    out.push({ filename: `certificado-${out.length + 1}.pdf`, base64 });
  }
  return out;
}

/**
 * The created objects and the guide PDF (`OIB.pdf` / `GIC.pdf` / `GEC.pdf`). A success without an
 * object code is uncertain: CTT may have created the shipment (it does not deduplicate).
 */
export function readCreateShipment(result: XmlNode): {
  firstObject: string;
  lastObject: string;
  guide: CttDocument | null;
} {
  readStatus(result, { write: true });
  const output = child(child(result, 'ShipmentData'), 'ShipmentDataOutput');
  const firstObject = text(output, 'FirstObject');
  if (!firstObject) {
    throw new EcommerceCarrierError('CTT_REQUEST_FAILED', 'CTT answered without an object code.', true);
  }
  return {
    firstObject,
    lastObject: text(output, 'LastObject') || firstObject,
    guide: firstDocument(child(output, 'DocumentsList'), 'guide.pdf'),
  };
}

/** The close certificates: one per product, each once (see `distinctCertificates`). */
export function readCloseShipment(result: XmlNode): { certificates: CttDocument[] } {
  readStatus(result, { write: true });
  return { certificates: distinctCertificates(child(result, 'DocumentsList')) };
}
