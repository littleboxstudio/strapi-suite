import { readCttServices, type CttServiceId } from '../../../domain/cttServices';
import { EcommerceCarrierError } from '../../../errors';
import { str } from '../../http';
import type { ProviderRuntime } from '../../registry';
import { cttAuth, cttSender, cttShipmentInput } from '../cttExpresso';
import type { CarrierShipmentRequest } from '../types';
import { buildNewOfferPickUp, readNewOfferPickUp } from './pickupPayload';
import { buildAllPointsRequest, buildPointsQuery, readPointsResult, type CttPointRecord } from './pointsPayload';
import { buildCloseShipment, buildCreateShipment, readCloseShipment, readCreateShipment } from './shipmentPayload';
import { cttCall, escapeXml, isSafeCttUrl, type CttExchange, type CttService, type XmlEl } from './soap';
import { buildEventsRequest, readEventsResponse } from './trackingPayload';
import type { XmlNode } from './xml';
import { writeZip, type ZipEntry } from './zip';

/**
 * "Gerar exemplos para validação" (spec 12, Ruling 17). CTT validates one example of every flow
 * of every product before it sends the production data, so this runs each flow against the
 * **sandbox** with the configured credentials and sender and fictitious receivers, and returns a
 * zip with the request/response of each (credentials masked) and a README.
 *
 * It goes through the production builders and readers (`cttShipmentInput`, `buildCreateShipment`,
 * `buildCloseShipment`, `buildNewOfferPickUp`, `buildEventsRequest`, `buildAllPointsRequest`) and
 * `cttCall`, whose `onExchange` hook records the raw XML. It never touches orders, shipments or
 * the module's tables (documents, handovers, points copy). Nothing here logs: the exchanges carry
 * the credentials and the zip goes straight to the admin.
 */

export const CTT_VALIDATION_MASK = '********';

/** The flows' folders, in run order (`00-obter-ponto` only appears when CTT is asked for a point). */
export const CTT_VALIDATION_FOLDERS = [
  '01-em-2-dias-morada',
  '02-em-2-dias-ponto',
  '03-para-amanha-morada',
  '04-para-amanha-ponto',
  '05-ems-economy-de',
  '06-ems-economy-ch',
  '07-ems-internacional-de',
  '08-ems-internacional-us',
  '09-envio-para-recolha',
  '10-fecho',
  '11-recolha',
  '12-eventos',
  '13-pontos',
] as const;

const POINT_LOOKUP_FOLDER = '00-obter-ponto';
/** CTT's own test filter (spec 3.3): every point of CP4 1000 (Lisboa). */
const POINT_LOOKUP_FILTER = 'CODIGOPOSTAL:1000';

/** Calls stop once the run is this old: Node's default `requestTimeout` is 300 s. */
export const CTT_VALIDATION_BUDGET_MS = 240_000;
const MIN_CALL_MS = 1_000;
const TIMEOUTS = { create: 30_000, close: 60_000, pickup: 60_000, events: 30_000, points: 60_000, lookup: 20_000 };

export type CttExamplePoint = { id: string; name: string; address: string; postalCode: string; city: string };

export type CttValidationStatus = 'OK' | 'FAILED' | 'SKIPPED';

export type CttValidationFlow = {
  folder: string;
  title: string;
  productCode?: string;
  /** The object codes the flow created or names. */
  objects: string[];
  status: CttValidationStatus;
  /** FAILED: the error code; SKIPPED: why. */
  error?: string;
  /** A note on the example, then CTT's messages (FAILED) or what the flow returned (OK). */
  notes: string[];
};

export type CttValidationOptions = {
  runtime: ProviderRuntime;
  /** A point of the module's copy (Task 4 search); null or a throw → CTT is asked for one. */
  localPoint?: () => Promise<CttExamplePoint | null>;
  now?: Date;
  budgetMs?: number;
};

export type CttValidationResult = { filename: string; zip: Buffer; flows: CttValidationFlow[] };

/** `yyyy-MM-dd` in Lisbon. */
const lisbonDate = (at: Date): string =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Lisbon', year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);

const lisbonDateTime = (at: Date): string =>
  `${lisbonDate(at)} ${new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Lisbon',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(at)}`;

/** The first Monday–Friday after today in Lisbon, `yyyy-MM-dd` (the pickup date). */
export function nextBusinessDay(now: Date = new Date()): string {
  const d = new Date(`${lisbonDate(now)}T00:00:00Z`);
  do d.setUTCDate(d.getUTCDate() + 1);
  while (d.getUTCDay() === 0 || d.getUTCDay() === 6);
  return d.toISOString().slice(0, 10);
}

export const cttValidationFilename = (now: Date = new Date()): string => `comprovantes-ctt-${lisbonDate(now)}.zip`;

/**
 * The sandbox only, over TLS (the credentials travel in the envelope): `https:`, a host ending in
 * `.qa.ctt.pt` (a trailing dot is refused), no user info.
 */
export const isCttSandboxUrl = (url: string): boolean =>
  isSafeCttUrl(url) && new URL(url.trim()).hostname.toLowerCase().endsWith('.qa.ctt.pt');

const MASKED_ELEMENT = /<((?:[\w.-]+:)?(?:AuthenticationID|UserID|ID))(\s[^>]*)?>([^<]*)<\/\1\s*>/g;
const MASKED_ATTRIBUTE = /(\s(?:[\w.-]+:)?(?:AuthenticationID|UserID|ID)\s*=\s*)("[^"]*"|'[^']*')/g;
const regExpEscape = (v: string) => v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * `AuthenticationID`, `UserID` and `ID` (ReferenciasWS/EventosWS) elements → `********`, any
 * prefix; then any remaining occurrence of the secret values (an answer could echo them).
 * `ClientId`/`ContractId` stay: CTT needs them to identify the client.
 */
export function maskCttXml(xml: string, secrets: string[] = []): string {
  let out = xml
    .replace(MASKED_ELEMENT, (match, tag: string, attrs: string | undefined, value: string) =>
      value.trim() ? `<${tag}${attrs ?? ''}>${CTT_VALIDATION_MASK}</${tag}>` : match
    )
    .replace(MASKED_ATTRIBUTE, (_m, name: string) => `${name}"${CTT_VALIDATION_MASK}"`);
  // Case-insensitive: an answer may echo a GUID in another case.
  for (const secret of secrets) {
    if (secret.length < 6) continue;
    for (const form of new Set([secret, escapeXml(secret)])) {
      out = out.replace(new RegExp(regExpEscape(form), 'gi'), CTT_VALIDATION_MASK);
    }
  }
  return out;
}

const REQUIRED = [
  'authenticationId',
  'userId',
  'clientId',
  'contractId',
  'senderName',
  'senderContact',
  'senderAddress',
  'senderPostalCode',
  'senderCity',
  'senderPhone',
  'senderEmail',
];

/** The checks before any call: base URL, sandbox only, credentials and sender (field names only). */
function assertRunnable(rt: ProviderRuntime): void {
  const baseUrl = str(rt, 'baseUrl');
  if (!baseUrl) throw new EcommerceCarrierError('CARRIER_NOT_CONFIGURED', 'Missing CTT fields: baseUrl');
  if (!isCttSandboxUrl(baseUrl)) {
    throw new EcommerceCarrierError('CTT_SANDBOX_ONLY', 'The validation examples run only against the CTT sandbox (*.qa.ctt.pt).');
  }
  const missing = REQUIRED.filter((key) => !str(rt, key).trim());
  if (missing.length) throw new EcommerceCarrierError('CARRIER_NOT_CONFIGURED', `Missing CTT fields: ${missing.join(', ')}`);
}

// ---------------------------------------------------------------------------
// Fictitious data
// ---------------------------------------------------------------------------

type Receiver = { line1: string; postalCode: string; city: string; country: string; phone: string };

const RECEIVERS: Record<'PT' | 'DE' | 'CH' | 'US', Receiver> = {
  PT: { line1: 'Rua de Exemplo 10', postalCode: '1000-001', city: 'Lisboa', country: 'PT', phone: '910000000' },
  DE: { line1: 'Beispielstraße 10', postalCode: '10115', city: 'Berlin', country: 'DE', phone: '+4930000000' },
  CH: { line1: 'Beispielstrasse 10', postalCode: '8001', city: 'Zürich', country: 'CH', phone: '+41440000000' },
  US: { line1: '10 Example Street', postalCode: '10001', city: 'New York', country: 'US', phone: '+12125550123' },
};

/** One shipped line with fictitious customs data (used only outside the EU by the builder). */
const EXAMPLE_ITEM: CarrierShipmentRequest['items'][number] = {
  variantId: 1,
  quantity: 1,
  weight: 0.5,
  width: 20,
  height: 10,
  depth: 30,
  productId: 1,
  name: 'T-shirt de algodão (exemplo)',
  unitPrice: 2500,
  customs: { hsCode: '610910', originCountry: 'PT' },
};

type CreateFlow = {
  folder: (typeof CTT_VALIDATION_FOLDERS)[number];
  serviceId: CttServiceId;
  to: keyof typeof RECEIVERS;
  title: string;
  /** Replaces the configured UPU code in this example only. */
  upuCode?: string;
  /** A README line under the flow. */
  note?: string;
};

const CREATES: CreateFlow[] = [
  { folder: '01-em-2-dias-morada', serviceId: 'EM_2_DIAS', to: 'PT', title: 'Em 2 Dias, entrega na morada (PT)' },
  { folder: '02-em-2-dias-ponto', serviceId: 'EM_2_DIAS_PONTO', to: 'PT', title: 'Em 2 Dias, entrega em Ponto CTT' },
  { folder: '03-para-amanha-morada', serviceId: 'PARA_AMANHA', to: 'PT', title: 'Para Amanhã, entrega na morada (PT)' },
  { folder: '04-para-amanha-ponto', serviceId: 'PARA_AMANHA_PONTO', to: 'PT', title: 'Para Amanhã, entrega em Ponto CTT' },
  { folder: '05-ems-economy-de', serviceId: 'EMS_ECONOMY', to: 'DE', title: 'EMS Economy, Alemanha (intra-UE)' },
  { folder: '06-ems-economy-ch', serviceId: 'EMS_ECONOMY', to: 'CH', title: 'EMS Economy, Suíça (extra-UE, com dados alfandegários)' },
  { folder: '07-ems-internacional-de', serviceId: 'EMS_INTERNACIONAL', to: 'DE', title: 'EMS Internacional, Alemanha (intra-UE)' },
  {
    folder: '08-ems-internacional-us',
    serviceId: 'EMS_INTERNACIONAL',
    to: 'US',
    title: 'EMS Internacional, Estados Unidos (extra-UE, com dados alfandegários)',
    // The sandbox refuses any other UPU code here (EW0224), and CTT's own extra-EU sample of EMS
    // Internacional uses Documents. Production keeps the configured code.
    upuCode: 'Documents',
    note: 'UPUCode Documents, como no exemplo extra-UE da CTT para o EMS Internacional (a CTT recusa outro código para este destino, EW0224); o envio de mercadorias para os EUA está por confirmar com a CTT.',
  },
  { folder: '09-envio-para-recolha', serviceId: 'EM_2_DIAS', to: 'PT', title: 'Em 2 Dias, envio adicional para a recolha' },
];

const POINT_SERVICES: readonly CttServiceId[] = ['EM_2_DIAS_PONTO', 'PARA_AMANHA_PONTO'];

/** A point from CTT's answer: a CTT store first (most stable), never a Phone House (type 2). */
function pickPoint(points: CttPointRecord[]): CttExamplePoint | null {
  const usable = points.filter((p) => p.type !== '2' && p.street && p.city && p.name);
  const point = usable.find((p) => p.type === '8') ?? usable[0];
  return point ? { id: point.pupId, name: point.name, address: point.street, postalCode: point.postalCode, city: point.city } : null;
}

// ---------------------------------------------------------------------------
// The run
// ---------------------------------------------------------------------------

type Created = { first: string; last: string; product: string };

const codeOf = (err: unknown): string => (err instanceof EcommerceCarrierError ? err.code : 'CTT_REQUEST_FAILED');
const messagesOf = (err: unknown): string[] =>
  err instanceof EcommerceCarrierError && Array.isArray(err.details)
    ? err.details.map((d) => (typeof d === 'string' ? d : JSON.stringify(d))).filter(Boolean)
    : [];

export async function generateCttValidationExamples(opts: CttValidationOptions): Promise<CttValidationResult> {
  const rt = opts.runtime;
  assertRunnable(rt);
  const now = opts.now ?? new Date();
  const deadline = Date.now() + (opts.budgetMs ?? CTT_VALIDATION_BUDGET_MS);
  const auth = cttAuth(rt);
  const secrets = [auth.authenticationId, auth.userId];
  const services = readCttServices(rt.config.services);
  const day = lisbonDate(now).replace(/-/g, '');
  const exchanges = new Map<string, CttExchange>();
  const flows: CttValidationFlow[] = [];

  const flow = (folder: string, title: string, productCode?: string): CttValidationFlow => {
    const f: CttValidationFlow = { folder, title, objects: [], status: 'OK', notes: [], ...(productCode ? { productCode } : {}) };
    flows.push(f);
    return f;
  };
  const skip = (f: CttValidationFlow, why: string) => {
    f.status = 'SKIPPED';
    f.error = why;
  };
  const fail = (f: CttValidationFlow, err: unknown) => {
    f.status = 'FAILED';
    f.error = codeOf(err);
    f.notes.push(...messagesOf(err));
  };

  /** One CTT call recorded under `f.folder`; null (and `f` SKIPPED/FAILED) when it gave no result. */
  const call = async (
    f: CttValidationFlow,
    svc: CttService,
    op: string,
    build: () => XmlEl,
    timeoutMs: number,
    write: boolean
  ): Promise<XmlNode | null> => {
    const left = deadline - Date.now();
    if (left < MIN_CALL_MS) {
      skip(f, 'tempo limite da geração esgotado');
      return null;
    }
    try {
      // Builders run first: a payload error (e.g. the sender postal code) fails the flow without a call.
      const body = build();
      return await cttCall(rt, svc, op, body, {
        timeoutMs: Math.min(timeoutMs, left),
        write,
        onExchange: (x) => exchanges.set(f.folder, x),
      });
    } catch (err) {
      fail(f, err);
      return null;
    }
  };

  // The point for the point services: the module's copy, else CTT (recorded in 00-obter-ponto).
  let point: CttExamplePoint | null = null;
  let pointSource = '';
  try {
    point = (await opts.localPoint?.()) ?? null;
    if (point) pointSource = 'cópia local dos Pontos CTT do módulo';
  } catch {
    point = null;
  }
  if (!point) {
    const f = flow(POINT_LOOKUP_FOLDER, `ObterDadosPontosEntrega ${POINT_LOOKUP_FILTER} (ponto para os envios em ponto)`);
    const result = await call(f, 'refs', 'ObterDadosPontosEntrega', () => buildPointsQuery(auth.authenticationId, POINT_LOOKUP_FILTER), TIMEOUTS.lookup, false);
    if (result) {
      const read = readPointsResult(result);
      point = pickPoint(read.points);
      if (read.errors.length) f.notes.push(...read.errors);
      if (!point) {
        f.status = 'FAILED';
        f.error = 'PICKUP_POINTS_UNAVAILABLE';
      } else {
        f.notes.push(`${read.points.length} pontos`);
        pointSource = `pedido à CTT com ObterDadosPontosEntrega ${POINT_LOOKUP_FILTER}, pasta ${POINT_LOOKUP_FOLDER}`;
      }
    }
  }

  // 01–09: the creates.
  const created = new Map<string, Created>();
  for (const [i, c] of CREATES.entries()) {
    const productCode = services[c.serviceId].productCode;
    const f = flow(c.folder, c.title, productCode);
    if (c.note) f.notes.push(c.note);
    const isPoint = POINT_SERVICES.includes(c.serviceId);
    if (isPoint && !point) {
      skip(f, 'nenhum Ponto CTT disponível');
      continue;
    }
    const to = RECEIVERS[c.to];
    const n = String(i + 1).padStart(2, '0');
    const req: CarrierShipmentRequest = {
      ourReference: `LB-VAL-${day}-${n}`,
      // The extra-EU commercial invoice number (ComercialInvoice) and date (InvoiceDate): fictitious.
      orderReference: `EXEMPLO-00${n}`,
      orderDate: now.toISOString(),
      serviceId: c.serviceId,
      destination: { firstName: 'Cliente', lastName: 'Exemplo', line1: to.line1, postalCode: to.postalCode, city: to.city, country: to.country, phone: to.phone },
      contact: { name: 'Cliente Exemplo', email: 'cliente.exemplo@example.com', phone: to.phone },
      items: [EXAMPLE_ITEM],
      weightGrams: 500,
      ...(isPoint && point ? { pickupPoint: point } : {}),
    };
    const result = await call(
      f,
      'shipment',
      'CreateShipment',
      () => {
        const input = cttShipmentInput(req, rt);
        if (c.upuCode && input.abroad) input.abroad.upuCode = c.upuCode;
        return buildCreateShipment(input, auth);
      },
      TIMEOUTS.create,
      true
    );
    if (!result) continue;
    try {
      const { firstObject, lastObject } = readCreateShipment(result);
      f.objects = firstObject === lastObject ? [firstObject] : [firstObject, lastObject];
      created.set(c.folder, { first: firstObject, last: lastObject, product: productCode });
    } catch (err) {
      fail(f, err);
    }
  }

  const all = [...created.values()];
  const extra = created.get('09-envio-para-recolha');
  // The contextualised pickup closes its own objects and refuses a closed one (EW0086, CTT sandbox
  // 2026-12-18): the extra object stays out of the close and goes open to the pickup.
  const toClose = [...created.entries()].filter(([folder]) => folder !== '09-envio-para-recolha').map(([, o]) => o);

  // 10: one close of every created object except the extra one.
  const close = flow('10-fecho', 'CloseShipment de todos os objetos criados, exceto o envio adicional (09)');
  close.objects = toClose.map((o) => o.first);
  if (!toClose.length) skip(close, 'nenhum objeto criado para fechar');
  else {
    const result = await call(close, 'shipment', 'CloseShipment', () => buildCloseShipment(toClose, auth), TIMEOUTS.close, true);
    if (result) {
      try {
        const { certificates } = readCloseShipment(result);
        if (certificates.length) close.notes.push(`${certificates.length} certificado(s) distinto(s)`);
      } catch (err) {
        fail(close, err);
      }
    }
  }

  // 11: the pickup of the extra object, still open (the pickup closes it).
  const pickup = flow('11-recolha', 'NewOfferPickUp (recolha contextualizada) do envio adicional, que a fecha');
  if (extra) pickup.objects = [extra.first];
  if (!extra) skip(pickup, 'o envio adicional (09) não foi criado');
  else {
    const sender = cttSender(rt);
    const date = nextBusinessDay(now);
    const result = await call(
      pickup,
      'pickups',
      'NewOfferPickUp',
      () =>
        buildNewOfferPickUp(
          {
            reference: `LB-PCK-VAL-${day}`,
            date,
            period: 'ALL_DAY',
            contactName: sender.contactName || sender.name,
            phone: sender.phone || sender.mobilePhone || '',
            email: sender.email,
            heightCm: 10,
            lengthCm: 30,
            widthCm: 20,
            objectCodes: [extra.first],
            pickupAddress: sender,
          },
          auth
        ),
      TIMEOUTS.pickup,
      true
    );
    if (result) {
      try {
        const answer = readNewOfferPickUp(result);
        pickup.notes.push(`recolha ${answer.pickupId || '(sem número)'}, data ${answer.proposedDate ?? date}`);
      } catch (err) {
        fail(pickup, err);
      }
    }
  }

  // 12: the events of every created object.
  const events = flow('12-eventos', 'GetEventosObjectos_V3 dos objetos criados');
  events.objects = all.map((o) => o.first);
  if (!all.length) skip(events, 'nenhum objeto criado');
  else {
    const result = await call(events, 'events', 'GetEventosObjectos_V3', () => buildEventsRequest(auth.authenticationId, events.objects), TIMEOUTS.events, false);
    if (result) {
      try {
        const read = readEventsResponse(result);
        const count = [...read.values()].reduce((n, list) => n + list.length, 0);
        events.notes.push(`${read.size} objetos com eventos, ${count} eventos`);
      } catch (err) {
        fail(events, err);
      }
    }
  }

  // 13: every point.
  const points = flow('13-pontos', 'ObterTodosPontosEntrega');
  const pointsResult = await call(points, 'refs', 'ObterTodosPontosEntrega', () => buildAllPointsRequest(auth.authenticationId), TIMEOUTS.points, false);
  if (pointsResult) {
    const read = readPointsResult(pointsResult);
    if (read.errors.length || !read.hasDataSet) {
      points.status = 'FAILED';
      points.error = 'CTT_REQUEST_FAILED';
      points.notes.push(...(read.errors.length ? read.errors : ['sem lista de pontos (verifique o AuthenticationID)']));
    } else points.notes.push(`${read.points.length} pontos`);
  }

  const filename = cttValidationFilename(now);
  try {
    const entries: ZipEntry[] = [
      { name: 'README.txt', content: maskCttXml(readme(flows, { rt, now, point, pointSource }), secrets) },
    ];
    for (const f of flows) {
      const x = exchanges.get(f.folder);
      if (!x) continue;
      entries.push({ name: `${f.folder}/request.xml`, content: maskCttXml(x.request, secrets) });
      if (x.status !== null) entries.push({ name: `${f.folder}/response.xml`, content: maskCttXml(x.response, secrets) });
    }
    return { filename, zip: writeZip(entries, now), flows };
  } catch {
    // The sandbox shipments exist now: never lose their object codes. A README alone, no XML.
    return { filename, zip: writeZip([{ name: 'README.txt', content: maskCttXml(fallbackReadme(flows), secrets) }], now), flows };
  }
}

/** The README when the full zip could not be assembled: each flow's state and object codes. */
function fallbackReadme(flows: CttValidationFlow[]): string {
  const lines = [
    'Comprovantes de validação CTT Expresso',
    '',
    'Não foi possível montar o arquivo completo (pedidos e respostas). Estes são os fluxos executados',
    'e os objetos criados no sandbox até aqui:',
    '',
  ];
  for (const f of flows) {
    const state = f.status === 'OK' ? 'OK' : `${f.status} (${f.error ?? ''})`;
    lines.push([f.folder, state, f.objects.length ? `objetos: ${f.objects.join(', ')}` : ''].filter(Boolean).join(' - '));
  }
  lines.push('');
  return lines.join('\r\n');
}

export type CttValidationAlreadyRunning = { alreadyRunning: true };

let validationRunning = false;

/**
 * Runs `fn` unless a validation run is already in progress in this process: then
 * `{ alreadyRunning: true }` without running it (a double submit would create every sandbox
 * shipment twice).
 */
export async function cttValidationExclusive<T>(fn: () => Promise<T>): Promise<T | CttValidationAlreadyRunning> {
  if (validationRunning) return { alreadyRunning: true };
  validationRunning = true;
  try {
    return await fn();
  } finally {
    validationRunning = false;
  }
}

function readme(
  flows: CttValidationFlow[],
  ctx: { rt: ProviderRuntime; now: Date; point: CttExamplePoint | null; pointSource: string }
): string {
  let host = '';
  try {
    host = new URL(str(ctx.rt, 'baseUrl')).host;
  } catch {
    host = '';
  }
  const lines = [
    'Comprovantes de validação CTT Expresso',
    '',
    `Gerado em: ${lisbonDateTime(ctx.now)} (hora de Lisboa)`,
    `Ambiente: ${host} (sandbox)`,
    `ClientId: ${str(ctx.rt, 'clientId')} | ContractId: ${str(ctx.rt, 'contractId')}`,
    '',
    `Os valores de AuthenticationID, UserID e ID (ReferenciasWS/EventosWS) estão mascarados como ${CTT_VALIDATION_MASK}`,
    'em todos os pedidos (request.xml) e respostas (response.xml). ClientId e ContractId mantêm-se para',
    'identificar o cliente. Os documentos em Base64 (guias e certificados) mantêm-se nas respostas.',
    'Os destinatários são fictícios; o remetente é o configurado.',
    '',
    ctx.point
      ? `Ponto CTT dos envios em ponto: ${ctx.point.id} - ${ctx.point.name} (${ctx.pointSource})`
      : 'Ponto CTT dos envios em ponto: nenhum disponível (envios em ponto não executados)',
    '',
    'A recolha contextualizada (NewOfferPickUp) fecha ela própria os objetos que pede e recusa um objeto',
    'já fechado (EW0086; comportamento do sandbox CTT, 2026-12-18). Por isso o objeto do envio 09 não',
    'está no CloseShipment (10) e vai aberto para a recolha (11).',
    '',
    'Fluxos (pasta - descrição - produto - estado - objetos):',
  ];
  for (const f of flows) {
    const state = f.status === 'OK' ? 'OK' : `${f.status} (${f.error ?? ''})`;
    const parts = [f.folder, f.title, f.productCode ? `produto ${f.productCode}` : '', state, f.objects.length ? `objetos: ${f.objects.join(', ')}` : ''];
    lines.push(parts.filter(Boolean).join(' - '));
    for (const note of f.notes) lines.push(`    ${note}`);
  }
  lines.push('', 'Uma pasta sem response.xml: a CTT não respondeu (rede ou tempo limite).', '');
  return lines.join('\r\n');
}
