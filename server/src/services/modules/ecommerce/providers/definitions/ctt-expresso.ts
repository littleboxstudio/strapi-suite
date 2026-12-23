import type { ConnectionResult, ProviderDefinition, ProviderRuntime } from '../registry';
import { CTT_EXPRESSO_ID } from '../../domain/cttServices';
import { INVALID_CREDENTIALS, UNREACHABLE, missingFields, str, timedFetch } from '../http';
import { CTT_NS, UNSAFE_CTT_URL_MESSAGE, cttServiceUrl, cttSoapAction, envelope, isSafeCttUrl } from '../carriers/ctt/soap';
import { buildPointsQuery, isSoapFault, readPointsResult } from '../carriers/ctt/pointsPayload';
import { find, parseXml } from '../carriers/ctt/xml';

const L = 'ecommerce.settings.providers.ctt-expresso.fields';

/** The sandbox endpoint: the default until the production URL is configured. */
export const CTT_SANDBOX_BASE_URL = 'https://cttexpressows.qa.ctt.pt/CTTEWSPoolHTTPS/';

/** Spec 3.3: the connection test's timeout. */
export const CTT_TEST_TIMEOUT_MS = 10000;
const TEST_OP = 'ObterDadosPontosEntrega';
const TEST_FILTER = 'CODIGOPOSTAL:1000';

/**
 * Spec 3.3: `ObterDadosPontosEntrega` `CODIGOPOSTAL:1000` (read-only). It checks the URL and the
 * AuthenticationID only (CTT has no test operation: UserID, client and contract are checked by the
 * first shipment). An `Erros` entry, a SOAP fault or an answer without the points DataSet (CTT's
 * answer to an invalid ID) is `INVALID_CREDENTIALS`; no answer, another
 * HTTP error or an answer without the result is `UNREACHABLE`. Nothing is logged.
 */
async function testCttConnection(rt: ProviderRuntime): Promise<ConnectionResult> {
  const missing = ['baseUrl', 'authenticationId'].filter((key) => !str(rt, key));
  if (missing.length) return missingFields(missing);
  // Never send the AuthenticationID over http:// or to a URL with user info.
  if (!isSafeCttUrl(str(rt, 'baseUrl'))) return { ok: false, code: 'MISSING_FIELDS', message: `Invalid fields: baseUrl. ${UNSAFE_CTT_URL_MESSAGE}` };
  const res = await timedFetch<{ status: number; body: string }>(
    cttServiceUrl(str(rt, 'baseUrl'), 'refs'),
    {
      method: 'POST',
      headers: { 'Content-Type': 'text/xml; charset=utf-8', SOAPAction: `"${cttSoapAction('refs', TEST_OP)}"` },
      body: envelope(CTT_NS, buildPointsQuery(str(rt, 'authenticationId'), TEST_FILTER)),
    },
    async (r) => ({ status: r.status, body: await r.text().catch(() => '') }),
    CTT_TEST_TIMEOUT_MS
  );
  if (!res) return UNREACHABLE;
  const root = parseXml(res.body);
  if (isSoapFault(root)) return INVALID_CREDENTIALS;
  if (res.status !== 200) return UNREACHABLE;
  const result = find(root, `${TEST_OP}Result`);
  if (!result) return UNREACHABLE;
  const read = readPointsResult(result);
  // An invalid ID: HTTP 200, no Erros, a nil PontosDeEntrega (sandbox capture).
  return read.errors.length || !read.hasDataSet ? INVALID_CREDENTIALS : { ok: true };
}

const field = (
  key: string,
  type: 'string' | 'secret' | 'number' | 'select',
  required: boolean,
  extra: { default?: unknown; options?: string[] } = {}
) => ({ key, type, required, ...extra, label: `${L}.${key}` });

const cttExpresso: ProviderDefinition = {
  id: CTT_EXPRESSO_ID,
  category: 'carrier',
  name: 'CTT Expresso',
  exclusive: false,
  fields: [
    field('baseUrl', 'string', true, { default: CTT_SANDBOX_BASE_URL }),
    field('authenticationId', 'secret', true),
    field('userId', 'secret', true),
    field('clientId', 'string', true),
    field('contractId', 'string', true),
    field('distributionChannel', 'number', false, { default: 99 }),
    field('senderName', 'string', true),
    field('senderContact', 'string', true),
    field('senderAddress', 'string', true),
    field('senderPostalCode', 'string', true),
    field('senderCity', 'string', true),
    field('senderPhone', 'string', true),
    field('senderEmail', 'string', true),
    field('senderMobile', 'string', false),
    field('atCode', 'string', false),
    field('exportType', 'select', false, {
      default: 'Permanent',
      options: ['Permanent', 'TemporaryPassiveImprovement', 'TemporaryExhibition'],
    }),
    field('upuCode', 'select', false, {
      default: 'Goods',
      options: ['Goods', 'Gift', 'Samples', 'Documents', 'Others'],
    }),
    field('nonDeliveryCase', 'select', false, { default: 'GiveBack', options: ['GiveBack', 'ToAbandon'] }),
    // Last: a column of checkboxes, one point type per line (half width, as every field).
    field('pointTypes', 'string', false, { default: '8,9,3,4' }),
  ],
  testConnection: testCttConnection,
};

export default cttExpresso;
