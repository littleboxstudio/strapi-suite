import { EcommerceCarrierError } from '../../../errors';
import { str, timedFetch } from '../../http';
import type { ProviderRuntime } from '../../registry';
import { child, children, find, parseXml, text, type XmlNode } from './xml';

export type { XmlNode } from './xml';

/**
 * CTT Expresso SOAP 1.1 layer (spec 2, Ruling 4), written by hand. WCF's DataContractSerializer
 * reads each type's members in its XSD order (alphabetical, ordinal) and silently ignores members
 * out of order, so the serializer writes children exactly in the order given and the builders use
 * `fields()` for every data-contract type. Nothing here logs: envelopes carry credentials and
 * personal data, answers carry personal data.
 */
export type XmlEl = { name: string; children?: XmlEl[]; text?: string | number | boolean | null };

type ElContent = XmlEl[] | string | number | boolean | null | undefined;

/** An element with child elements or a text value. */
export const el = (name: string, content?: ElContent): XmlEl =>
  Array.isArray(content) ? { name, children: content } : { name, text: content ?? null };

const local = (name: string) => name.slice(name.indexOf(':') + 1);

/** A data-contract type: its members sorted by local name, ordinally (as the XSD; `PTZipCode3` < `Phone`). */
export const fields = (name: string, members: XmlEl[]): XmlEl => ({
  name,
  children: [...members].sort((a, b) => {
    const x = local(a.name);
    const y = local(b.name);
    return x < y ? -1 : x > y ? 1 : 0;
  }),
});

/** Characters XML 1.0 forbids (C0 controls except tab, LF, CR): stripped, never escaped. */
const ILLEGAL_XML = /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g;

export const escapeXml = (v: string): string =>
  v
    .replace(ILLEGAL_XML, '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');

/** Undefined, null or empty text, and an element whose children all were omitted, are left out. */
export function serialize(node: XmlEl): string {
  if (node.children) {
    const inner = node.children.map(serialize).join('');
    return inner ? `<${node.name}>${inner}</${node.name}>` : '';
  }
  if (node.text === undefined || node.text === null || node.text === '') return '';
  return `<${node.name}>${escapeXml(String(node.text))}</${node.name}>`;
}

const SOAP_ENV = 'http://schemas.xmlsoap.org/soap/envelope/';

/** A SOAP 1.1 envelope declaring `ns` (prefix → URI) around `body`. */
export function envelope(ns: Record<string, string>, body: XmlEl): string {
  const decl = Object.entries({ soapenv: SOAP_ENV, ...ns })
    .map(([prefix, uri]) => ` xmlns:${prefix}="${escapeXml(uri)}"`)
    .join('');
  return (
    '<?xml version="1.0" encoding="utf-8"?>' +
    `<soapenv:Envelope${decl}><soapenv:Header/><soapenv:Body>${serialize(body)}</soapenv:Body></soapenv:Envelope>`
  );
}

const DC = 'http://schemas.datacontract.org/2004/07/';

/** Prefixes declared on every CTT envelope (unused ones are harmless). */
export const CTT_NS: Record<string, string> = {
  tem: 'http://tempuri.org/',
  ctt: `${DC}CTTExpressoWS`,
  ctt1: `${DC}CTTExpressoWS.Models.ShipmentProvider`,
  ctt2: `${DC}CTTExpressoWS.Models.ShipmentProvider.SEPs`,
  ctt3: `${DC}CTTExpressoWS.Models.PickUp`,
  be: `${DC}BusinessEntities`,
  arr: 'http://schemas.microsoft.com/2003/10/Serialization/Arrays',
};

export type CttService = 'shipment' | 'events' | 'pickups' | 'refs';

const SERVICES: Record<CttService, { path: string; contract: string }> = {
  shipment: { path: 'CTTShipmentProviderWS.svc', contract: 'ICTTShipmentProviderWS' },
  events: { path: 'EventosWS.svc', contract: 'IEventosWS' },
  pickups: { path: 'RecolhasWS.svc', contract: 'IRecolhasWS' },
  refs: { path: 'Referenciasws.svc', contract: 'IReferenciasWS' },
};

/** The configured base URL (trailing `/` ensured) + the service's `.svc`. */
export const cttServiceUrl = (baseUrl: string, svc: CttService): string =>
  `${baseUrl.trim().replace(/\/*$/, '/')}${SERVICES[svc].path}`;

export const cttSoapAction = (svc: CttService, op: string): string =>
  `http://tempuri.org/${SERVICES[svc].contract}/${op}`;

export type CttCallOptions = {
  timeoutMs: number;
  /** A write (Create, Close, Pickup): no answer means CTT may have processed it (`uncertain`). */
  write: boolean;
  /** Namespaces to declare instead of `CTT_NS`. */
  ns?: Record<string, string>;
  /**
   * Sees the raw exchange (the validation generator records it; Ruling 17). Called once per call,
   * before any status check: `status` null and `response` '' when CTT did not answer. The envelope
   * carries the credentials: the receiver masks them and never logs it.
   */
  onExchange?: (exchange: CttExchange) => void;
};

export type CttExchange = { request: string; status: number | null; response: string };

const GATEWAY_STATUSES = [502, 503, 504];

/**
 * A base URL the credentials may travel to: `https:` and no user info (CTT's WSDL also advertises
 * `http://`, which would send the AuthenticationID/UserID in clear). Used by `cttCall`, the
 * connection test, the integration save and the validation generator.
 */
export function isSafeCttUrl(url: unknown): boolean {
  if (typeof url !== 'string' || !url.trim()) return false;
  try {
    const u = new URL(url.trim());
    return u.protocol === 'https:' && !u.username && !u.password && !!u.hostname;
  } catch {
    return false;
  }
}

export const UNSAFE_CTT_URL_MESSAGE = 'The CTT base URL must be https:// without user info.';

const failed = (message: string, uncertain = false) =>
  new EcommerceCarrierError('CTT_REQUEST_FAILED', message, uncertain);

/**
 * Posts `body` (the operation element, e.g. `tem:CreateShipment`) and returns the `<op>Result`
 * node. Callers check it with `readStatus` where the result has a `Status`. Errors never carry the
 * URL, the request or the answer.
 */
export async function cttCall(
  rt: ProviderRuntime,
  svc: CttService,
  op: string,
  body: XmlEl,
  opts: CttCallOptions
): Promise<XmlNode> {
  const baseUrl = str(rt, 'baseUrl');
  if (!baseUrl) throw new EcommerceCarrierError('CARRIER_NOT_CONFIGURED', 'Missing CTT fields: baseUrl');
  if (!isSafeCttUrl(baseUrl)) throw new EcommerceCarrierError('CARRIER_NOT_CONFIGURED', UNSAFE_CTT_URL_MESSAGE);
  const request = envelope(opts.ns ?? CTT_NS, body);
  // The callback never throws, so `null` means only "no answer" (network failure or timeout).
  const res = await timedFetch<{ status: number; body: string }>(
    cttServiceUrl(baseUrl, svc),
    {
      method: 'POST',
      headers: { 'Content-Type': 'text/xml; charset=utf-8', SOAPAction: `"${cttSoapAction(svc, op)}"` },
      body: request,
    },
    async (r) => {
      let text = '';
      try {
        text = await r.text();
      } catch {
        text = '';
      }
      return { status: r.status, body: text };
    },
    opts.timeoutMs
  );
  opts.onExchange?.({ request, status: res ? res.status : null, response: res ? res.body : '' });
  if (!res) throw failed(`Could not reach CTT (${op}).`, opts.write);
  // A gateway error on a write may hide a request CTT processed (controller ruling amending Ruling 4).
  if (res.status !== 200) {
    throw failed(`CTT failed (${op}, HTTP ${res.status}).`, opts.write && GATEWAY_STATUSES.includes(res.status));
  }
  const result = find(parseXml(res.body), `${op}Result`);
  if (!result) throw failed(`CTT answered without a result (${op}).`, opts.write);
  return result;
}

/**
 * `Status=Failure` (or no `Status`) → `CTT_REQUEST_FAILED` with `ErrorsList[].Message` (`ErrorList`
 * in RecolhasWS) in `details`.
 * No `Status` on a write is uncertain, like a missing `<op>Result`.
 */
export function readStatus(result: XmlNode, opts: { write?: boolean } = {}): void {
  const status = text(result, 'Status');
  if (status === 'Success') return;
  // RecolhasWS names the list `ErrorList`; the other services `ErrorsList`.
  const messages = children(child(result, 'ErrorsList') ?? child(result, 'ErrorList'), 'ErrorData')
    .map((e) => text(e, 'Message'))
    .filter((m) => m !== '');
  const missing = status === '';
  throw new EcommerceCarrierError(
    'CTT_REQUEST_FAILED',
    missing ? 'CTT answered without a status.' : 'CTT refused the request.',
    missing && opts.write === true,
    messages
  );
}
