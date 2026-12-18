import { readFileSync } from 'fs';
import { join } from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CTT_NS,
  cttCall,
  isSafeCttUrl,
  el,
  envelope,
  fields,
  readStatus,
  serialize,
} from '../../../../server/src/services/modules/ecommerce/providers/carriers/ctt/soap';
import { child, children, find, parseXml, text } from '../../../../server/src/services/modules/ecommerce/providers/carriers/ctt/xml';
import { EcommerceCarrierError } from '../../../../server/src/services/modules/ecommerce/errors';

const fixture = (name: string) => readFileSync(join(__dirname, 'fixtures', 'ctt', name), 'utf8');

const rt = (baseUrl = 'https://ctt.test/Pool') => ({
  config: { baseUrl, clientId: '0000000000', contractId: '0000000000' },
  secrets: {
    authenticationId: '00000000-0000-0000-0000-000000000000',
    userId: '00000000-0000-0000-0000-000000000000',
  },
});

const xmlResponse = (status: number, body: string) =>
  ({ status, ok: status >= 200 && status < 300, text: async () => body }) as unknown as Response;

const stubFetch = (impl: (url: string, init: any) => any) => {
  const fn = vi.fn(impl);
  vi.stubGlobal('fetch', fn);
  return fn;
};

const catchErr = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (err) {
    return err as EcommerceCarrierError;
  }
  throw new Error('expected a rejection');
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('serialize / el / fields', () => {
  it('writes children in the order given and escapes text', () => {
    const out = serialize(el('a:Root', [el('a:Z', 'x<y & "z"'), el('a:A', 1), el('a:M', false)]));
    expect(out).toBe('<a:Root><a:Z>x&lt;y &amp; &quot;z&quot;</a:Z><a:A>1</a:A><a:M>false</a:M></a:Root>');
  });

  it('strips XML 1.0-illegal control characters, keeping tab, LF and CR', () => {
    const out = serialize(el('R', 'a\u0000b\u0008c\u000Bd\u000Ce\u000Ef\u001Fg\th\ni\rj'));
    expect(out).toBe('<R>abcdefg\th\ni\rj</R>');
  });

  it('omits undefined, null, empty text and empty children', () => {
    const out = serialize(el('R', [el('A', undefined), el('B', null), el('C', ''), el('D', []), el('E', 0)]));
    expect(out).toBe('<R><E>0</E></R>');
  });

  it('fields() orders a type by local name, ordinally (as the XSD)', () => {
    const node = fields('ctt1:AddressData', [
      el('ctt1:Phone', '1'),
      el('ctt1:PTZipCode4', 1000),
      el('ctt1:Address', 'x'),
      el('ctt1:PTZipCode3', 100),
      el('ctt1:Type', 'Receiver'),
    ]);
    expect(node.children!.map((c) => c.name)).toEqual([
      'ctt1:Address',
      'ctt1:PTZipCode3',
      'ctt1:PTZipCode4',
      'ctt1:Phone',
      'ctt1:Type',
    ]);
  });

  it('envelope declares the namespaces and wraps the body', () => {
    const out = envelope({ tem: 'http://tempuri.org/' }, el('tem:Ping', [el('tem:X', 'y')]));
    expect(out).toContain('<?xml version="1.0" encoding="utf-8"?>');
    expect(out).toContain('xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/"');
    expect(out).toContain('xmlns:tem="http://tempuri.org/"');
    expect(out).toContain('<soapenv:Header/><soapenv:Body><tem:Ping><tem:X>y</tem:X></tem:Ping></soapenv:Body>');
    expect(out).not.toContain('?</');
  });

  it('CTT_NS has the shipment namespaces', () => {
    expect(CTT_NS.tem).toBe('http://tempuri.org/');
    expect(CTT_NS.ctt).toBe('http://schemas.datacontract.org/2004/07/CTTExpressoWS');
    expect(CTT_NS.ctt1).toBe('http://schemas.datacontract.org/2004/07/CTTExpressoWS.Models.ShipmentProvider');
    expect(CTT_NS.ctt2).toBe('http://schemas.datacontract.org/2004/07/CTTExpressoWS.Models.ShipmentProvider.SEPs');
  });
});

describe('parseXml', () => {
  it('decodes entities and drops namespace prefixes', () => {
    const root = parseXml(
      '<?xml version="1.0"?><s:Env xmlns:s="x"><a:N i:nil="true"/><a:T>A &amp; B &#231;&#xE7; &lt;&gt;&quot;&apos;</a:T><a:C><![CDATA[<raw>&amp;]]></a:C></s:Env>'
    );
    const env = child(root, 'Env')!;
    expect(env.name).toBe('Env');
    expect(env.attrs['xmlns:s']).toBe('x');
    expect(text(env, 'T')).toBe('A & B çç <>"\'');
    expect(text(env, 'C')).toBe('<raw>&amp;');
    expect(child(env, 'N')!.attrs['i:nil']).toBe('true');
    expect(text(env, 'N')).toBe('');
    expect(text(env, 'Missing')).toBe('');
  });

  it('children() and find() walk the tree', () => {
    const root = parseXml(fixture('close-para-amanha.response.xml'));
    const result = find(root, 'CloseShipmentResult')!;
    expect(result).toBeTruthy();
    expect(children(child(result, 'DocumentsList')!, 'DocumentData')).toHaveLength(2);
    expect(text(result, 'Status')).toBe('Success');
  });
});

describe('readStatus', () => {
  it('passes on Success', () => {
    const root = parseXml(fixture('create-para-amanha.response.xml'));
    expect(() => readStatus(find(root, 'CreateShipmentResult')!)).not.toThrow();
  });

  it('Status=Failure → CTT_REQUEST_FAILED with the CTT messages in details', () => {
    const root = parseXml(fixture('create-failure.response.xml'));
    let err: EcommerceCarrierError | undefined;
    try {
      readStatus(find(root, 'CreateShipmentResult')!);
    } catch (e) {
      err = e as EcommerceCarrierError;
    }
    expect(err).toBeInstanceOf(EcommerceCarrierError);
    expect(err!.code).toBe('CTT_REQUEST_FAILED');
    expect(err!.uncertain).toBe(false);
    expect(err!.details).toEqual(['Código postal inválido', 'Peso & volumes inválidos']);
    expect(err!.message).not.toContain('Código postal');
  });

  it('a missing Status is a failure, uncertain only for a write', () => {
    const node = child(parseXml('<R><ErrorsList/></R>'), 'R')!;
    const caught = (write?: boolean) => {
      try {
        readStatus(node, write === undefined ? undefined : { write });
      } catch (e) {
        return e as EcommerceCarrierError;
      }
      throw new Error('expected a throw');
    };
    expect(caught().code).toBe('CTT_REQUEST_FAILED');
    expect(caught().uncertain).toBe(false);
    expect(caught(false).uncertain).toBe(false);
    expect(caught(true).uncertain).toBe(true);
  });

  it('a Failure on a write stays certain', () => {
    const root = parseXml(fixture('create-failure.response.xml'));
    try {
      readStatus(find(root, 'CreateShipmentResult')!, { write: true });
    } catch (e) {
      expect((e as EcommerceCarrierError).uncertain).toBe(false);
      return;
    }
    throw new Error('expected a throw');
  });
});

describe('cttCall', () => {
  const body = el('tem:CreateShipment', [el('tem:Input', [el('ctt:AuthenticationID', '00000000-0000-0000-0000-000000000000')])]);

  it.each([
    'http://cttexpressows.qa.ctt.pt/CTTEWSPoolHTTPS/',
    'https://user:pass@ctt.test/Pool/',
    'https://ctt.test@evil.test/Pool/',
    'ftp://ctt.test/Pool/',
    'not a url',
  ])('a base URL that is not https:// without user info (%s) → CARRIER_NOT_CONFIGURED, nothing sent', async (url) => {
    const fn = stubFetch(async () => xmlResponse(200, fixture('create-para-amanha.response.xml')));
    const err = await catchErr(cttCall(rt(url), 'shipment', 'CreateShipment', body, { timeoutMs: 1000, write: true }));
    expect(err.code).toBe('CARRIER_NOT_CONFIGURED');
    expect(err.message).not.toContain(url);
    expect(fn).not.toHaveBeenCalled();
  });

  it.each([
    ['https://cttexpressows.qa.ctt.pt/CTTEWSPoolHTTPS/', true],
    ['https://cttexpressows.ctt.pt/CTTEWSPoolHTTPS/', true],
    ['HTTPS://ctt.test/', true],
    ['http://cttexpressows.ctt.pt/CTTEWSPoolHTTPS/', false],
    ['https://u@ctt.test/', false],
    ['https://u:p@ctt.test/', false],
    ['', false],
    ['//ctt.test/', false],
  ])('isSafeCttUrl(%j) → %s', (url, ok) => {
    expect(isSafeCttUrl(url)).toBe(ok);
  });

  it('posts the envelope to the service URL with the SOAPAction and returns the Result node', async () => {
    const fn = stubFetch(async () => xmlResponse(200, fixture('create-para-amanha.response.xml')));
    const result = await cttCall(rt(), 'shipment', 'CreateShipment', body, { timeoutMs: 5000, write: true });
    expect(result.name).toBe('CreateShipmentResult');
    expect(text(result, 'Status')).toBe('Success');
    const [url, init] = fn.mock.calls[0];
    expect(url).toBe('https://ctt.test/Pool/CTTShipmentProviderWS.svc');
    expect(init.method).toBe('POST');
    expect(init.headers['Content-Type']).toBe('text/xml; charset=utf-8');
    expect(init.headers.SOAPAction).toBe('"http://tempuri.org/ICTTShipmentProviderWS/CreateShipment"');
    expect(init.body).toContain('<tem:CreateShipment>');
    expect(init.body).toContain(`xmlns:ctt1="${CTT_NS.ctt1}"`);
  });

  it.each([
    ['events', 'GetEventosObjectos_V3', 'EventosWS.svc', 'IEventosWS'],
    ['pickups', 'NewOfferPickUp', 'RecolhasWS.svc', 'IRecolhasWS'],
    ['refs', 'ObterTodosPontosEntrega', 'Referenciasws.svc', 'IReferenciasWS'],
  ] as const)('%s uses %s on its endpoint', async (svc, op, path, iface) => {
    const fn = stubFetch(async () => xmlResponse(200, `<s:Envelope><s:Body><${op}Response><${op}Result/></${op}Response></s:Body></s:Envelope>`));
    const result = await cttCall(rt('https://ctt.test/Pool/'), svc, op, el(`tem:${op}`, [el('tem:X', 1)]), { timeoutMs: 1000, write: false });
    expect(result.name).toBe(`${op}Result`);
    expect(fn.mock.calls[0][0]).toBe(`https://ctt.test/Pool/${path}`);
    expect(fn.mock.calls[0][1].headers.SOAPAction).toBe(`"http://tempuri.org/${iface}/${op}"`);
  });

  it('a network failure on a write is uncertain', async () => {
    stubFetch(async () => {
      throw new Error('ECONNRESET https://ctt.test/Pool');
    });
    const err = await catchErr(cttCall(rt(), 'shipment', 'CreateShipment', body, { timeoutMs: 1000, write: true }));
    expect(err).toBeInstanceOf(EcommerceCarrierError);
    expect(err.code).toBe('CTT_REQUEST_FAILED');
    expect(err.uncertain).toBe(true);
    expect(err.message).not.toContain('ctt.test');
  });

  it('a timeout on a write is uncertain', async () => {
    stubFetch(() => new Promise(() => undefined));
    const err = await catchErr(cttCall(rt(), 'shipment', 'CloseShipment', body, { timeoutMs: 20, write: true }));
    expect(err.code).toBe('CTT_REQUEST_FAILED');
    expect(err.uncertain).toBe(true);
  });

  it('a network failure on a read is certain', async () => {
    stubFetch(async () => {
      throw new Error('down');
    });
    const err = await catchErr(cttCall(rt(), 'events', 'GetEventosObjectos_V3', body, { timeoutMs: 1000, write: false }));
    expect(err.code).toBe('CTT_REQUEST_FAILED');
    expect(err.uncertain).toBe(false);
  });

  it('HTTP 500 on a write → certain CTT_REQUEST_FAILED', async () => {
    stubFetch(async () => xmlResponse(500, '<s:Envelope><s:Body><s:Fault/></s:Body></s:Envelope>'));
    const err = await catchErr(cttCall(rt(), 'shipment', 'CreateShipment', body, { timeoutMs: 1000, write: true }));
    expect(err.code).toBe('CTT_REQUEST_FAILED');
    expect(err.message).toContain('500');
    expect(err.uncertain).toBe(false);
  });

  it.each([502, 503, 504])('HTTP %s on a write is uncertain', async (status) => {
    stubFetch(async () => xmlResponse(status, 'Gateway'));
    const err = await catchErr(cttCall(rt(), 'shipment', 'CloseShipment', body, { timeoutMs: 1000, write: true }));
    expect(err.code).toBe('CTT_REQUEST_FAILED');
    expect(err.uncertain).toBe(true);
  });

  it('HTTP 504 on a read is certain', async () => {
    stubFetch(async () => xmlResponse(504, 'Gateway'));
    const err = await catchErr(cttCall(rt(), 'events', 'GetEventosObjectos_V3', body, { timeoutMs: 1000, write: false }));
    expect(err.code).toBe('CTT_REQUEST_FAILED');
    expect(err.uncertain).toBe(false);
  });

  it('HTTP 404 on a write is certain', async () => {
    stubFetch(async () => xmlResponse(404, 'Not found'));
    const err = await catchErr(cttCall(rt(), 'shipment', 'CreateShipment', body, { timeoutMs: 1000, write: true }));
    expect(err.uncertain).toBe(false);
  });

  it('a 200 without the Result node is uncertain on a write', async () => {
    stubFetch(async () => xmlResponse(200, '<html>proxy</html>'));
    const err = await catchErr(cttCall(rt(), 'shipment', 'CreateShipment', body, { timeoutMs: 1000, write: true }));
    expect(err.code).toBe('CTT_REQUEST_FAILED');
    expect(err.uncertain).toBe(true);
  });

  it('a missing base URL → CARRIER_NOT_CONFIGURED without a request', async () => {
    const fn = stubFetch(async () => xmlResponse(200, ''));
    const err = await catchErr(cttCall(rt(''), 'shipment', 'CreateShipment', body, { timeoutMs: 1000, write: true }));
    expect(err.code).toBe('CARRIER_NOT_CONFIGURED');
    expect(fn).not.toHaveBeenCalled();
  });

  it('onExchange sees the sent envelope and the raw answer, on success, refusal and no answer', async () => {
    const seen: any[] = [];
    const fn = stubFetch(async () => xmlResponse(200, fixture('create-para-amanha.response.xml')));
    await cttCall(rt(), 'shipment', 'CreateShipment', body, { timeoutMs: 1000, write: true, onExchange: (x) => seen.push(x) });
    expect(seen).toEqual([{ request: fn.mock.calls[0][1].body, status: 200, response: fixture('create-para-amanha.response.xml') }]);

    stubFetch(async () => xmlResponse(500, 'oops'));
    await catchErr(cttCall(rt(), 'shipment', 'CreateShipment', body, { timeoutMs: 1000, write: true, onExchange: (x) => seen.push(x) }));
    expect(seen[1]).toMatchObject({ status: 500, response: 'oops' });

    stubFetch(async () => {
      throw new Error('network');
    });
    const err = await catchErr(cttCall(rt(), 'shipment', 'CreateShipment', body, { timeoutMs: 1000, write: true, onExchange: (x) => seen.push(x) }));
    expect(err.code).toBe('CTT_REQUEST_FAILED');
    expect(seen[2]).toEqual({ request: expect.stringContaining('<tem:CreateShipment>'), status: null, response: '' });
  });

  it('never logs', async () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) => vi.spyOn(console, m));
    stubFetch(async () => xmlResponse(200, fixture('create-failure.response.xml')));
    const result = await cttCall(rt(), 'shipment', 'CreateShipment', body, { timeoutMs: 1000, write: true });
    expect(() => readStatus(result)).toThrow();
    for (const s of spies) expect(s).not.toHaveBeenCalled();
  });
});
