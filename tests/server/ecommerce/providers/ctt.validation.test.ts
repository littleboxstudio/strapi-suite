import { readFileSync } from 'fs';
import { join } from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const zipControl = vi.hoisted(() => ({ failNext: 0 }));
vi.mock('../../../../server/src/services/modules/ecommerce/providers/carriers/ctt/zip', async (importOriginal) => {
  const actual: any = await importOriginal();
  return {
    ...actual,
    writeZip: (...args: any[]) => {
      if (zipControl.failNext > 0) {
        zipControl.failNext--;
        throw new Error('zip failed');
      }
      return actual.writeZip(...args);
    },
  };
});

import {
  CTT_VALIDATION_FOLDERS,
  cttValidationExclusive,
  generateCttValidationExamples,
  maskCttXml,
  nextBusinessDay,
} from '../../../../server/src/services/modules/ecommerce/providers/carriers/ctt/validationExamples';
import { EcommerceCarrierError } from '../../../../server/src/services/modules/ecommerce/errors';
import createSettings from '../../../../server/src/controllers/modules/ecommerce/settings';
import settingsRoutes from '../../../../server/src/routes/ecommerce/admin-settings';
import { ECOMMERCE_PERMISSIONS } from '../../../../server/src/services/modules/ecommerce/permissions';
import { readZip } from './cttZipReader';

const fixture = (name: string) => readFileSync(join(__dirname, 'fixtures', 'ctt', name), 'utf8');

// Obviously fake, distinct, with hex letters so a case change is visible.
const AUTH = 'aaaaaaaa-bbbb-cccc-dddd-111111111111';
const USER = 'eeeeeeee-ffff-aaaa-bbbb-222222222222';
const SECRETS = [AUTH, USER];
/** No form of either secret anywhere in the archive's bytes (names, README, every XML). */
const expectNoSecret = (zip: Buffer) => {
  for (const secret of SECRETS) {
    for (const form of [secret, secret.toUpperCase()]) expect(zip.includes(Buffer.from(form))).toBe(false);
  }
};
const SANDBOX = 'https://cttexpressows.qa.ctt.pt/CTTEWSPoolHTTPS/';

const runtime = (config: Record<string, unknown> = {}) => ({
  config: {
    baseUrl: SANDBOX,
    clientId: '0000000000',
    contractId: '0000000000',
    distributionChannel: 99,
    senderName: 'Loja Exemplo',
    senderContact: 'Pessoa Exemplo',
    senderAddress: 'Rua Exemplo 1',
    senderPostalCode: '1000-001',
    senderCity: 'Lisboa',
    senderPhone: '210000000',
    senderEmail: 'loja@example.com',
    ...config,
  },
  secrets: { authenticationId: AUTH, userId: USER },
});

const POINT = { id: '800000', name: 'Loja CTT Exemplo', address: 'Rua dos Pontos 1', postalCode: '1000-002', city: 'Lisboa' };

const xmlResponse = (status: number, body: string) =>
  ({ status, ok: status >= 200 && status < 300, text: async () => body }) as unknown as Response;

const createOk = (code: string) =>
  fixture('create-para-amanha.response.xml')
    .replace(/DA016349385PT/g, code)
    // A response that echoes the credentials must be masked too.
    .replace(
      '<a:Status>',
      `<a:UserID>${USER}</a:UserID><a:Echo AuthenticationID="${AUTH}"/><a:Note>${AUTH.toUpperCase()} ${USER.toUpperCase()}</a:Note><a:Status>`
    );

const pointsOf = (op: string) =>
  fixture('points-todos.response.xml').replace(/ObterTodosPontosEntrega/g, op);

type Plan = { failCreate?: number[]; failClose?: boolean; noAnswer?: string[] };

const opOf = (init: any) => /\/([A-Za-z_0-9]+)"$/.exec(String(init.headers.SOAPAction))![1];

/** A fake CTT: object codes EA000000001PT…, every operation answers its fixture. */
function stubCtt(plan: Plan = {}) {
  let creates = 0;
  const fn = vi.fn(async (_url: string, init: any) => {
    const op = opOf(init);
    if (plan.noAnswer?.includes(op)) throw new Error('network');
    if (op === 'CreateShipment') {
      creates++;
      if (plan.failCreate?.includes(creates)) return xmlResponse(200, fixture('create-failure.response.xml'));
      return xmlResponse(200, createOk(`EA${String(creates).padStart(9, '0')}PT`));
    }
    if (op === 'CloseShipment') {
      return xmlResponse(200, plan.failClose ? fixture('create-failure.response.xml').replace(/CreateShipment/g, 'CloseShipment') : fixture('close-para-amanha.response.xml'));
    }
    if (op === 'NewOfferPickUp') return xmlResponse(200, fixture('pickup-contextualizada.response.xml'));
    if (op === 'GetEventosObjectos_V3') return xmlResponse(200, fixture('eventos-v3.response.xml'));
    if (op === 'ObterTodosPontosEntrega') return xmlResponse(200, fixture('points-todos.response.xml'));
    if (op === 'ObterDadosPontosEntrega') return xmlResponse(200, pointsOf('ObterDadosPontosEntrega'));
    return xmlResponse(500, '');
  });
  vi.stubGlobal('fetch', fn);
  return fn;
}

const files = (zip: Buffer) => new Map(readZip(zip).map((e) => [e.name, e.content.toString('utf8')]));
const ops = (fn: ReturnType<typeof vi.fn>) => fn.mock.calls.map(([, init]) => opOf(init));

afterEach(() => {
  vi.unstubAllGlobals();
});

const NOW = new Date('2026-12-18T10:00:00Z');

describe('ctt validation examples: guards', () => {
  it('a production URL → CTT_SANDBOX_ONLY with no call', async () => {
    const fn = stubCtt();
    for (const baseUrl of [
      'https://cttexpressows.ctt.pt/CTTEWSPoolHTTPS/',
      'https://qa.ctt.pt.evil.com/',
      'not a url',
      // Clear text would expose the credentials.
      'http://cttexpressows.qa.ctt.pt/CTTEWSPoolHTTPS/',
      // User info: the real host is evil.com; or credentials embedded in the URL.
      'https://cttexpressows.qa.ctt.pt@evil.com/',
      'https://user:pass@cttexpressows.qa.ctt.pt/',
      // Trailing dot.
      'https://cttexpressows.qa.ctt.pt./',
    ]) {
      const err = await generateCttValidationExamples({ runtime: runtime({ baseUrl }), now: NOW }).catch((e) => e);
      expect(err).toBeInstanceOf(EcommerceCarrierError);
      expect(err.code).toBe('CTT_SANDBOX_ONLY');
    }
    expect(fn).not.toHaveBeenCalled();
  });

  it('missing credentials or sender → CARRIER_NOT_CONFIGURED (field names only), no call', async () => {
    const fn = stubCtt();
    const rt = runtime({ clientId: '' });
    rt.secrets.userId = '';
    const err = await generateCttValidationExamples({ runtime: rt, now: NOW }).catch((e) => e);
    expect(err.code).toBe('CARRIER_NOT_CONFIGURED');
    expect(err.message).toContain('userId');
    expect(err.message).toContain('clientId');
    expect(err.message).not.toContain(USER);
    expect(fn).not.toHaveBeenCalled();
  });

  it('the next business day skips weekends (Lisbon)', () => {
    expect(nextBusinessDay(new Date('2026-12-18T10:00:00Z'))).toBe('2026-12-21'); // Friday → Monday
    expect(nextBusinessDay(new Date('2026-12-15T23:30:00Z'))).toBe('2026-12-16'); // Tue 23:30 Lisbon → Wed
    expect(nextBusinessDay(new Date('2026-07-01T23:30:00Z'))).toBe('2026-07-03'); // Thu 00:30 WEST → Fri
  });
});

describe('ctt validation examples: masking', () => {
  it('masks AuthenticationID, UserID and ID (any prefix) and the secret values; keeps ClientId/ContractId', () => {
    const xml =
      `<ctt:AuthenticationID>abc-123-secret</ctt:AuthenticationID><ctt:ClientId>123</ctt:ClientId>` +
      `<ctt:ContractId>456</ctt:ContractId><UserID>u-1</UserID><tem:ID>abc-123-secret</tem:ID>` +
      `<a:PuP_x0020_ID>800000</a:PuP_x0020_ID><ctt:RequestID>r</ctt:RequestID><a:Message>bad abc-123-secret</a:Message>` +
      `<ctt3:AuthenticationID/>`;
    const masked = maskCttXml(xml, ['abc-123-secret']);
    expect(masked).toBe(
      `<ctt:AuthenticationID>********</ctt:AuthenticationID><ctt:ClientId>123</ctt:ClientId>` +
        `<ctt:ContractId>456</ctt:ContractId><UserID>********</UserID><tem:ID>********</tem:ID>` +
        `<a:PuP_x0020_ID>800000</a:PuP_x0020_ID><ctt:RequestID>r</ctt:RequestID><a:Message>bad ********</a:Message>` +
        `<ctt3:AuthenticationID/>`
    );
  });
});

describe('ctt validation examples: masking is case-insensitive and covers attributes', () => {
  it('masks a secret echoed in another case, raw or escaped, and AuthenticationID/UserID/ID attributes', () => {
    const xml = `<a:X AuthenticationID="whatever" UserID='x' ID="1" diffgr:id="row1">${AUTH.toUpperCase()}</a:X><b>${USER.replace('eeeeeeee', 'EEEEeeee')}</b>`;
    const masked = maskCttXml(xml, SECRETS);
    expect(masked).toBe(
      `<a:X AuthenticationID="********" UserID="********" ID="********" diffgr:id="row1">********</a:X><b>********</b>`
    );
    expect(maskCttXml('a.b*c+?', ['a.b*c+?'])).toBe('********');
    expect(maskCttXml('aXb*c+?', ['a.b*c+?'])).toBe('aXb*c+?');
  });
});

describe('ctt validation examples: a full run against a fake CTT', () => {
  it('runs every flow in order and returns the zip with the masked request/response of each', async () => {
    const fn = stubCtt();
    const localPoint = vi.fn().mockResolvedValue(POINT);
    const out = await generateCttValidationExamples({ runtime: runtime(), localPoint, now: NOW });

    expect(ops(fn)).toEqual([
      ...Array(9).fill('CreateShipment'),
      'CloseShipment',
      'NewOfferPickUp',
      'GetEventosObjectos_V3',
      'ObterTodosPontosEntrega',
    ]);
    expect(out.filename).toBe('comprovantes-ctt-2026-12-18.zip');
    const zip = files(out.zip);
    const folders = [...new Set([...zip.keys()].filter((n) => n.includes('/')).map((n) => n.split('/')[0]))];
    expect(folders).toEqual([...CTT_VALIDATION_FOLDERS]);
    expect(folders).toEqual([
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
    ]);
    for (const folder of folders) {
      const request = zip.get(`${folder}/request.xml`)!;
      const response = zip.get(`${folder}/response.xml`)!;
      expect(request).toBeDefined();
      expect(response).toBeDefined();
      for (const secret of SECRETS) {
        expect(request).not.toContain(secret);
        expect(response.toLowerCase()).not.toContain(secret);
      }
      expect(request).toMatch(/<(\w+:)?(AuthenticationID|ID)>\*{8}</);
    }
    // Creates and close carry UserID masked; ClientId/ContractId stay (CTT identifies the client).
    expect(zip.get('01-em-2-dias-morada/request.xml')).toContain('<ctt:UserID>********</ctt:UserID>');
    expect(zip.get('01-em-2-dias-morada/request.xml')).toContain('<ctt1:ClientId>0000000000</ctt1:ClientId>');
    expect(zip.get('01-em-2-dias-morada/response.xml')).toContain('<a:UserID>********</a:UserID>');
    // Base64 documents are kept.
    expect(zip.get('01-em-2-dias-morada/response.xml')).toContain('JVBERi0xLjQK');

    // The production builders: product codes, point, customs only outside the EU.
    expect(zip.get('01-em-2-dias-morada/request.xml')).toContain('<ctt1:SubProductId>EMSF057.01</ctt1:SubProductId>');
    expect(zip.get('01-em-2-dias-morada/request.xml')).toContain('MultipleHomeDelivery');
    expect(zip.get('02-em-2-dias-ponto/request.xml')).toContain('<ctt2:Code>800000</ctt2:Code>');
    expect(zip.get('04-para-amanha-ponto/request.xml')).toContain('<ctt1:SubProductId>EMSF056.01</ctt1:SubProductId>');
    expect(zip.get('05-ems-economy-de/request.xml')).toContain('<ctt1:SubProductId>ENCF008.02</ctt1:SubProductId>');
    expect(zip.get('05-ems-economy-de/request.xml')).not.toContain('CustomsData');
    expect(zip.get('06-ems-economy-ch/request.xml')).toContain('<ctt1:HarmonizedCode>');
    expect(zip.get('06-ems-economy-ch/request.xml')).toContain('<ctt1:OriginCountry>PT</ctt1:OriginCountry>');
    expect(zip.get('07-ems-internacional-de/request.xml')).not.toContain('CustomsData');
    expect(zip.get('08-ems-internacional-us/request.xml')).toContain('<ctt1:SubProductId>EMSF001.02</ctt1:SubProductId>');
    expect(zip.get('08-ems-internacional-us/request.xml')).toContain('<ctt1:Country>US</ctt1:Country>');
    expect(zip.get('08-ems-internacional-us/request.xml')).toContain('<ctt1:HarmonizedCode>');
    // EMS Internacional extra-EU: UPUCode Documents, as CTT's own sample (EW0224 refuses Goods to the US).
    expect(zip.get('08-ems-internacional-us/request.xml')).toContain('<ctt1:UPUCode>Documents</ctt1:UPUCode>');
    for (const folder of ['01-em-2-dias-morada', '05-ems-economy-de', '06-ems-economy-ch', '07-ems-internacional-de']) {
      expect(zip.get(`${folder}/request.xml`)).not.toContain('<ctt1:UPUCode>Documents</ctt1:UPUCode>');
    }
    expect(zip.get('06-ems-economy-ch/request.xml')).toContain('<ctt1:UPUCode>Goods</ctt1:UPUCode>');
    // Extra-EU customs: a fictitious invoice number and the run date (Lisbon).
    for (const [folder, n] of [['06-ems-economy-ch', '06'], ['08-ems-internacional-us', '08']]) {
      const xml = zip.get(`${folder}/request.xml`)!;
      expect(xml).toContain(`<ctt1:CustomsData><ctt1:ComercialInvoice>EXEMPLO-00${n}</ctt1:ComercialInvoice>`);
      expect(xml).toContain('<ctt1:InvoiceDate>2026-12-18T10:00:00</ctt1:InvoiceDate>');
    }
    // PT receivers: the fictitious mobile only in MobilePhone.
    const ptReceiver = /<ctt1:ReceiverData>([\s\S]*?)<\/ctt1:ReceiverData>/.exec(zip.get('01-em-2-dias-morada/request.xml')!)![1];
    expect(ptReceiver).toContain('<ctt1:MobilePhone>+351910000000</ctt1:MobilePhone>');
    expect(ptReceiver).not.toContain('<ctt1:Phone>');

    // Close: every created object but the extra one (8; the contextualised pickup closes it);
    // pickup: only the extra one, still open; events: every created object.
    const close = zip.get('10-fecho/request.xml')!;
    expect(close.match(/<ctt:Shipment2Close>/g)).toHaveLength(8);
    expect(close).toContain('EA000000008PT');
    expect(close).not.toContain('EA000000009PT');
    expect(out.flows.find((f) => f.folder === '10-fecho')!.objects).not.toContain('EA000000009PT');
    const pickup = zip.get('11-recolha/request.xml')!;
    // The configured sender (+351 or not) goes as national digits; no HeavierObjectWeight.
    expect(pickup).toContain('<ctt3:Phone>210000000</ctt3:Phone>');
    expect(pickup).not.toContain('+351');
    expect(pickup).not.toContain('HeavierObjectWeight');
    // Plausible fictitious numbers (a 000 NANP exchange is refused by CTT).
    expect(zip.get('08-ems-internacional-us/request.xml')).toContain('<ctt1:MobilePhone>+12125550123</ctt1:MobilePhone>');
    expect(pickup.match(/<arr:string>/g)).toHaveLength(1);
    expect(pickup).toContain('<arr:string>EA000000009PT</arr:string>');
    expect(pickup).toContain('<ctt3:Date>2026-12-21</ctt3:Date>');
    const events = zip.get('12-eventos/request.xml')!;
    expect(events.match(/<arr:string>/g)).toHaveLength(9);

    const readme = zip.get('README.txt')!;
    for (const folder of folders) expect(readme).toContain(folder);
    expect(readme).toContain('EMSF057.01');
    expect(readme).toContain('EA000000001PT');
    expect(readme).toContain('EA000000009PT');
    expect(readme).toContain('35837/26');
    expect(readme).toMatch(/AuthenticationID.*UserID.*ID/s);
    expect(readme).toContain('********');
    expect(readme).toContain('800000');
    expect(readme).toContain('A recolha contextualizada (NewOfferPickUp) fecha ela própria os objetos que pede');
    const line08 = readme.split('\r\n').findIndex((l) => l.startsWith('08-ems-internacional-us'));
    const note08 = readme.split('\r\n')[line08 + 1];
    expect(note08).toMatch(/^ {4}UPUCode Documents/);
    expect(note08).toContain('exemplo extra-UE da CTT');
    expect(note08).toContain('confirmar com a CTT');
    expect(zip.get('01-em-2-dias-morada/response.xml')).toContain('<a:Echo AuthenticationID="********"/>');
    expect(zip.get('01-em-2-dias-morada/response.xml')).toContain('<a:Note>******** ********</a:Note>');
    expectNoSecret(out.zip);
    expect(readme).not.toMatch(/FAILED|SKIPPED/);
    expect(out.flows.every((f) => f.status === 'OK')).toBe(true);
  });

  it('without a local point it asks CTT for one (CODIGOPOSTAL:1000) and records it', async () => {
    const fn = stubCtt();
    const out = await generateCttValidationExamples({ runtime: runtime(), localPoint: async () => null, now: NOW });
    expect(ops(fn)[0]).toBe('ObterDadosPontosEntrega');
    const zip = files(out.zip);
    expect(zip.get('00-obter-ponto/request.xml')).toContain('<tem:parametros>CODIGOPOSTAL:1000</tem:parametros>');
    expect(zip.get('00-obter-ponto/request.xml')).toContain('<tem:ID>********</tem:ID>');
    expect(zip.get('02-em-2-dias-ponto/request.xml')).toMatch(/<ctt2:Code>\d+<\/ctt2:Code>/);
    expect(zip.get('README.txt')).toContain('ObterDadosPontosEntrega');
  });

  it('a local point lookup that fails falls back to CTT', async () => {
    const fn = stubCtt();
    await generateCttValidationExamples({
      runtime: runtime(),
      localPoint: async () => {
        throw new Error('db');
      },
      now: NOW,
    });
    expect(ops(fn)[0]).toBe('ObterDadosPontosEntrega');
  });

  it('a failed create is recorded and left out of the close; the others continue', async () => {
    const fn = stubCtt({ failCreate: [4] });
    const out = await generateCttValidationExamples({ runtime: runtime(), localPoint: async () => POINT, now: NOW });
    expect(ops(fn)).toHaveLength(13);
    const zip = files(out.zip);
    expect(zip.get('04-para-amanha-ponto/response.xml')).toContain('Failure');
    expect(zip.get('10-fecho/request.xml')!.match(/<ctt:Shipment2Close>/g)).toHaveLength(7);
    const readme = zip.get('README.txt')!;
    expect(readme).toMatch(/04-para-amanha-ponto.*FAILED.*CTT_REQUEST_FAILED/);
    expect(readme).toContain('Código postal inválido');
    expect(out.flows.find((f) => f.folder === '04-para-amanha-ponto')!.status).toBe('FAILED');
  });

  it('the extra create failing skips the pickup only', async () => {
    const fn = stubCtt({ failCreate: [9] });
    const out = await generateCttValidationExamples({ runtime: runtime(), localPoint: async () => POINT, now: NOW });
    expect(ops(fn)).not.toContain('NewOfferPickUp');
    expect(ops(fn)).toContain('CloseShipment');
    const flow = out.flows.find((f) => f.folder === '11-recolha')!;
    expect(flow.status).toBe('SKIPPED');
    expect(files(out.zip).get('README.txt')).toMatch(/11-recolha.*SKIPPED/);
  });

  it('a failed close does not stop the pickup (it does not depend on the close); events and points still run', async () => {
    const fn = stubCtt({ failClose: true });
    const out = await generateCttValidationExamples({ runtime: runtime(), localPoint: async () => POINT, now: NOW });
    expect(ops(fn).slice(-4)).toEqual(['CloseShipment', 'NewOfferPickUp', 'GetEventosObjectos_V3', 'ObterTodosPontosEntrega']);
    expect(out.flows.find((f) => f.folder === '10-fecho')!.status).toBe('FAILED');
    expect(out.flows.find((f) => f.folder === '11-recolha')!.status).toBe('OK');
  });

  it('only the extra object created: the close is skipped (nothing to close) and the pickup still runs', async () => {
    const fn = stubCtt({ failCreate: [1, 2, 3, 4, 5, 6, 7, 8] });
    const out = await generateCttValidationExamples({ runtime: runtime(), localPoint: async () => POINT, now: NOW });
    expect(ops(fn)).not.toContain('CloseShipment');
    expect(ops(fn)).toContain('NewOfferPickUp');
    expect(out.flows.find((f) => f.folder === '10-fecho')!.status).toBe('SKIPPED');
    expect(out.flows.find((f) => f.folder === '11-recolha')!.status).toBe('OK');
    expect(files(out.zip).get('11-recolha/request.xml')).toContain('<arr:string>EA000000009PT</arr:string>');
  });

  it('no create answered: close, pickup and events are skipped; the points list still runs', async () => {
    const fn = stubCtt({ noAnswer: ['CreateShipment'] });
    const out = await generateCttValidationExamples({ runtime: runtime(), localPoint: async () => POINT, now: NOW });
    expect(ops(fn)).toEqual([...Array(9).fill('CreateShipment'), 'ObterTodosPontosEntrega']);
    const zip = files(out.zip);
    expect(zip.has('01-em-2-dias-morada/request.xml')).toBe(true);
    expect(zip.has('01-em-2-dias-morada/response.xml')).toBe(false);
    const readme = zip.get('README.txt')!;
    expect(readme).toMatch(/01-em-2-dias-morada.*FAILED.*CTT_REQUEST_FAILED/);
    for (const f of ['10-fecho', '11-recolha', '12-eventos']) {
      expect(out.flows.find((x) => x.folder === f)!.status).toBe('SKIPPED');
    }
    expect(out.flows.find((x) => x.folder === '13-pontos')!.status).toBe('OK');
  });

  it('stops calling CTT when the time budget is spent (remaining flows SKIPPED)', async () => {
    const fn = stubCtt();
    const out = await generateCttValidationExamples({ runtime: runtime(), localPoint: async () => POINT, now: NOW, budgetMs: 0 });
    expect(fn).not.toHaveBeenCalled();
    expect(out.flows.every((f) => f.status === 'SKIPPED')).toBe(true);
  });
});

describe('ctt validation examples: assembly failure', () => {
  it('falls back to a README-only zip with the object codes created so far', async () => {
    stubCtt({ failCreate: [4] });
    zipControl.failNext = 1;
    const out = await generateCttValidationExamples({ runtime: runtime(), localPoint: async () => POINT, now: NOW });
    const entries = readZip(out.zip);
    expect(entries.map((e) => e.name)).toEqual(['README.txt']);
    const readme = entries[0].content.toString('utf8');
    expect(readme).toContain('EA000000001PT');
    expect(readme).toContain('EA000000009PT');
    expect(readme).toMatch(/04-para-amanha-ponto - FAILED \(CTT_REQUEST_FAILED\)/);
    expect(readme).toContain('10-fecho - OK');
    expectNoSecret(out.zip);
  });
});

describe('ctt validation examples: one run at a time', () => {
  it('a second run while one is in progress answers { alreadyRunning: true } without running', async () => {
    let release!: () => void;
    const first = cttValidationExclusive(() => new Promise<string>((r) => (release = () => r('done'))));
    const second = vi.fn(async () => 'second');
    expect(await cttValidationExclusive(second)).toEqual({ alreadyRunning: true });
    expect(second).not.toHaveBeenCalled();
    release();
    expect(await first).toBe('done');
    expect(await cttValidationExclusive(second)).toBe('second');
  });

  it('the lock is released after a failure', async () => {
    await expect(cttValidationExclusive(async () => Promise.reject(new Error('x')))).rejects.toThrow('x');
    expect(await cttValidationExclusive(async () => 1)).toBe(1);
  });
});

describe('ctt validation examples: route and controller', () => {
  const route = () =>
    (settingsRoutes as any[]).find((r) => r.path === '/admin/ecommerce/settings/carriers/ctt-expresso/validation-examples');

  it('POST …/ctt-expresso/validation-examples needs the settings manage permission', () => {
    expect(route()).toMatchObject({ method: 'POST', handler: 'EcommerceSettingsController.cttValidationExamples' });
    expect(route().config.policies[1].config.actions).toEqual([ECOMMERCE_PERMISSIONS.settingsManage]);
  });

  const strapiWith = (rt: any, search: any = vi.fn().mockResolvedValue([{ ...POINT, type: 'STORE' }])) => {
    const query = vi.fn(() => {
      throw new Error('the generator must not touch the database');
    });
    return {
      strapi: {
        plugin: () => ({
          service: (n: string) =>
            n === 'EcommerceSettingsService'
              ? { getRuntime: vi.fn().mockResolvedValue(rt) }
              : n === 'EcommerceCttPickupPointService'
                ? { search }
                : undefined,
        }),
        db: { query, transaction: query },
        entityService: new Proxy({}, { get: () => query }),
        documents: query,
        log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      } as any,
      query,
      search,
    };
  };

  it('answers application/zip with a Content-Disposition filename; no order, shipment or module row is written', async () => {
    stubCtt();
    const { strapi, query, search } = strapiWith({ ...runtime(), active: false });
    const controller = createSettings({ strapi });
    const set = vi.fn();
    const ctx: any = { request: { body: {} }, state: { user: { id: 1 } }, set };
    await controller.cttValidationExamples(ctx);
    expect(ctx.type).toBe('application/zip');
    expect(set).toHaveBeenCalledWith('Content-Disposition', expect.stringMatching(/^attachment; filename="comprovantes-ctt-\d{4}-\d{2}-\d{2}\.zip"$/));
    expect(Buffer.isBuffer(ctx.body)).toBe(true);
    expect(ctx.body.subarray(0, 4).toString('binary')).toBe('PK\x03\x04');
    expect(search).toHaveBeenCalledWith({ postalCode: '1000-001' });
    expect(query).not.toHaveBeenCalled();
  });

  it('the controller answers 409 { alreadyRunning } while a run is in progress, without calling CTT', async () => {
    const fn = stubCtt();
    const { strapi } = strapiWith({ ...runtime(), active: true });
    const controller = createSettings({ strapi });
    let release!: () => void;
    const held = cttValidationExclusive(() => new Promise<void>((r) => (release = r)));
    const ctx: any = { request: { body: {} }, state: { user: { id: 1 } }, set: vi.fn() };
    await controller.cttValidationExamples(ctx);
    release();
    await held;
    expect(ctx.status).toBe(409);
    expect(ctx.body.error.details).toEqual({ code: 'CTT_VALIDATION_RUNNING', alreadyRunning: true });
    expect(fn).not.toHaveBeenCalled();
  });

  it('the local point is the first result that is not a Phone House', async () => {
    stubCtt();
    const phoneHouse = { id: '200001', name: 'Phone House', address: 'Rua X 1', postalCode: '1000-003', city: 'Lisboa', type: undefined };
    const search = vi.fn().mockResolvedValue([phoneHouse, { ...POINT, id: '200002', type: 'STORE' }, { ...POINT, type: 'STORE' }]);
    const { strapi } = strapiWith({ ...runtime(), active: true }, search);
    const controller = createSettings({ strapi });
    const ctx: any = { request: { body: {} }, state: { user: { id: 1 } }, set: vi.fn() };
    await controller.cttValidationExamples(ctx);
    const zip = files(ctx.body);
    expect(zip.get('02-em-2-dias-ponto/request.xml')).toContain('<ctt2:Code>800000</ctt2:Code>');
    expect(zip.has('00-obter-ponto/request.xml')).toBe(false);
  });

  it('maps CTT_SANDBOX_ONLY to 400 with its code', async () => {
    const fn = stubCtt();
    const { strapi } = strapiWith({ ...runtime({ baseUrl: 'https://cttexpressows.ctt.pt/CTTEWSPoolHTTPS/' }), active: true });
    const controller = createSettings({ strapi });
    const badRequest = vi.fn();
    const ctx: any = { request: { body: {} }, state: { user: { id: 1 } }, set: vi.fn(), badRequest };
    await controller.cttValidationExamples(ctx);
    expect(badRequest).toHaveBeenCalledWith(expect.any(String), { code: 'CTT_SANDBOX_ONLY' });
    expect(fn).not.toHaveBeenCalled();
  });

  it('without the integration → CARRIER_NOT_CONFIGURED', async () => {
    const { strapi } = strapiWith(null);
    const controller = createSettings({ strapi });
    const badRequest = vi.fn();
    await controller.cttValidationExamples({ request: { body: {} }, state: {}, set: vi.fn(), badRequest } as any);
    expect(badRequest).toHaveBeenCalledWith(expect.any(String), { code: 'CARRIER_NOT_CONFIGURED' });
  });
});
