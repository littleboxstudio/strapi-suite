import { describe, it, expect, vi, beforeEach } from 'vitest';

// The gateway module imports the Strapi admin fetch client; the test injects its own HTTP client.
const fetchClient = { get: vi.fn(), post: vi.fn() };
vi.mock('@strapi/strapi/admin', () => ({ getFetchClient: () => fetchClient }));

import Registry from '../../../admin/src/core/di/registry';
import { PLUGIN_ID } from '../../../admin/src/pluginId';
import { EcommerceSettingsGatewayHttp } from '../../../admin/src/ecommerce/gateways/ecommerceSettingsGateway';
import FetchCttServices from '../../../admin/src/ecommerce/usecases/settings/fetchCttServices';
import SaveCttServices from '../../../admin/src/ecommerce/usecases/settings/saveCttServices';
import SyncCttPoints from '../../../admin/src/ecommerce/usecases/settings/syncCttPoints';
import FetchCttPointsStatus from '../../../admin/src/ecommerce/usecases/settings/fetchCttPointsStatus';
import GenerateCttValidation from '../../../admin/src/ecommerce/usecases/settings/generateCttValidation';
import {
  CTT_POINT_TYPES,
  CTT_SERVICE_IDS,
  activeCttServiceCount,
  cttModuleIssueMessageId,
  cttPointsStatusMessage,
  cttPointsSyncNotice,
  cttServiceErrorMessageId,
  cttServiceMarkets,
  cttServiceToDraft,
  cttServicesErrorMap,
  cttSettingsError,
  cttValidationFilename,
  draftToCttService,
  formatCttPointTypes,
  isCttSandboxUrl,
  isCttValidationRunning,
  parseCttPointTypes,
  validateCttConfigForm,
  cttFieldErrorId,
  withCttServiceActive,
} from '../../../admin/src/ecommerce/utils/cttServicesForm';
import type { CttService, CttServices } from '../../../admin/src/ecommerce/settingsTypes';

const svc = (over: Partial<CttService> = {}): CttService => ({
  active: false,
  name: { pt: 'Serviço' },
  tax: 23,
  productCode: 'EMSF057.01',
  rates: {},
  ...over,
});

const SERVICES: CttServices = {
  EM_2_DIAS: svc({
    active: true,
    name: { pt: 'Em 2 Dias', en: 'In 2 Days' },
    rates: {
      PT: {
        base: [
          { upTo: 2, price: 495 },
          { upTo: null, price: 990 },
        ],
        zones: {},
      },
      ES: { base: [{ upTo: null, price: 1290 }], zones: {} },
    },
  }),
  PARA_AMANHA: svc({ name: { pt: 'Para Amanhã' }, productCode: 'EMSF056.01' }),
  EM_2_DIAS_PONTO: svc({ name: { pt: 'Em 2 Dias – Ponto CTT' } }),
  PARA_AMANHA_PONTO: svc({ name: { pt: 'Para Amanhã – Ponto CTT' }, productCode: 'EMSF056.01' }),
  EMS_ECONOMY: svc({ name: { pt: 'EMS Economy' }, productCode: 'ENCF008.02', tax: 0 }),
  EMS_INTERNACIONAL: svc({ name: { pt: 'EMS Internacional' }, productCode: 'EMSF001.02' }),
};

describe('ctt services form', () => {
  it('lists the six services in the spec order', () => {
    expect(CTT_SERVICE_IDS).toEqual([
      'EM_2_DIAS',
      'PARA_AMANHA',
      'EM_2_DIAS_PONTO',
      'PARA_AMANHA_PONTO',
      'EMS_ECONOMY',
      'EMS_INTERNACIONAL',
    ]);
  });

  it('round-trips a service, product code included', () => {
    const draft = cttServiceToDraft(SERVICES.EM_2_DIAS, ['pt', 'en'], 'pt', ['PT', 'ES']);
    expect(draft).toMatchObject({
      names: { pt: 'Em 2 Dias', en: 'In 2 Days' },
      markets: ['PT', 'ES'],
      productCode: 'EMSF057.01',
      taxChoice: '23',
      active: true,
    });
    expect(draftToCttService(draft, 'pt')).toEqual({ errors: {}, service: SERVICES.EM_2_DIAS });
    const economy = cttServiceToDraft(SERVICES.EMS_ECONOMY, ['pt'], 'pt', ['PT', 'ES']);
    expect(draftToCttService(economy, 'pt')).toEqual({ errors: {}, service: SERVICES.EMS_ECONOMY });
  });

  it('keeps an edited product code, trimmed', () => {
    const draft = cttServiceToDraft(SERVICES.PARA_AMANHA, ['pt'], 'pt', ['PT']);
    draft.productCode = '  EMSF099.01 ';
    expect(draftToCttService(draft, 'pt').service?.productCode).toBe('EMSF099.01');
  });

  it('requires the product code (max 20 characters)', () => {
    const draft = cttServiceToDraft(SERVICES.PARA_AMANHA, ['pt'], 'pt', ['PT']);
    draft.productCode = '   ';
    expect(draftToCttService(draft, 'pt')).toEqual({ errors: { productCode: 'required' } });
    draft.productCode = 'X'.repeat(21);
    expect(draftToCttService(draft, 'pt')).toEqual({ errors: { productCode: 'too_long' } });
    draft.productCode = 'X'.repeat(20);
    expect(draftToCttService(draft, 'pt').service?.productCode).toBe('X'.repeat(20));
  });

  it('reports the product code together with the other errors', () => {
    const draft = cttServiceToDraft(SERVICES.PARA_AMANHA, ['pt'], 'pt', ['PT']);
    draft.productCode = '';
    draft.names.pt = ' ';
    expect(draftToCttService(draft, 'pt')).toEqual({
      errors: { productCode: 'required', 'name.pt': 'required' },
    });
  });

  it('allows a service without countries (it serves none)', () => {
    const draft = cttServiceToDraft(SERVICES.EMS_INTERNACIONAL, ['pt'], 'pt', ['PT']);
    draft.active = true;
    expect(draftToCttService(draft, 'pt').service).toEqual({ ...SERVICES.EMS_INTERNACIONAL, active: true });
  });

  it('point services only offer Portugal', () => {
    expect(cttServiceMarkets('EM_2_DIAS_PONTO', ['ES', 'FR', 'PT'])).toEqual(['PT']);
    expect(cttServiceMarkets('PARA_AMANHA_PONTO', ['ES'])).toEqual([]);
    expect(cttServiceMarkets('EM_2_DIAS', ['ES', 'PT'])).toEqual(['ES', 'PT']);
    expect(cttServiceMarkets('EMS_ECONOMY', ['ES', 'PT'])).toEqual(['ES', 'PT']);
    // A stored non-PT rate on a point service is not offered in its draft.
    const stored = svc({ rates: { ES: { base: [{ upTo: null, price: 100 }], zones: {} } } });
    const draft = cttServiceToDraft(stored, ['pt'], 'pt', cttServiceMarkets('EM_2_DIAS_PONTO', ['ES', 'PT']));
    expect(draft.markets).toEqual([]);
  });

  it('counts and toggles services without mutating', () => {
    expect(activeCttServiceCount(SERVICES)).toBe(1);
    const next = withCttServiceActive(SERVICES, 'EM_2_DIAS_PONTO', true);
    expect(activeCttServiceCount(next)).toBe(2);
    expect(next.EM_2_DIAS).toBe(SERVICES.EM_2_DIAS);
    expect(SERVICES.EM_2_DIAS_PONTO.active).toBe(false);
    expect(activeCttServiceCount(withCttServiceActive(SERVICES, 'EM_2_DIAS', false))).toBe(0);
  });

  it('maps server errors to the form paths, first error wins', () => {
    expect(
      cttServicesErrorMap([
        { path: 'services.EM_2_DIAS.productCode', code: 'required' },
        { path: 'services.EM_2_DIAS.productCode', code: 'too_long' },
        { path: 'services.EMS_ECONOMY.rates.ES.0.price', code: 'invalid_number' },
        { path: 'services.PARA_AMANHA.tax', code: 'out_of_range' },
        { path: 'services', code: 'NO_ACTIVE_SERVICE' },
      ])
    ).toEqual({
      'EM_2_DIAS.productCode': 'required',
      'EMS_ECONOMY.rates.ES.0.price': 'invalid_number',
      'PARA_AMANHA.tax': 'out_of_range',
      services: 'NO_ACTIVE_SERVICE',
    });
  });

  it('product code errors have their own messages; others use the shared ones', () => {
    expect(cttServiceErrorMessageId('productCode', 'required')).toBe(
      'ecommerce.settings.cttServices.errors.productCode.required'
    );
    expect(cttServiceErrorMessageId('productCode', 'too_long')).toBe(
      'ecommerce.settings.cttServices.errors.productCode.too_long'
    );
    expect(cttServiceErrorMessageId('productCode', 'weird')).toBe('ecommerce.settings.errors.invalid');
    expect(cttServiceErrorMessageId('tax', 'out_of_range')).toBe('ecommerce.settings.errors.out_of_range');
  });

  it('NO_ACTIVE_SERVICE names the CTT services for CTT (DPD keeps its message)', () => {
    expect(cttModuleIssueMessageId('ctt-expresso', 'NO_ACTIVE_SERVICE')).toBe(
      'ecommerce.settings.cttServices.errors.NO_ACTIVE_SERVICE'
    );
    expect(cttModuleIssueMessageId('dpd-portugal', 'NO_ACTIVE_SERVICE')).toBe(
      'ecommerce.settings.errors.NO_ACTIVE_SERVICE'
    );
    expect(cttModuleIssueMessageId('store-pickup', 'NO_COUNTRY_WITH_STORES')).toBe(
      'ecommerce.settings.errors.NO_COUNTRY_WITH_STORES'
    );
  });
});

describe('ctt point types (configure form)', () => {
  it('offers Loja 8, Posto 9, Payshop 3, Cacifo 4', () => {
    expect(CTT_POINT_TYPES).toEqual(['8', '9', '3', '4']);
  });

  it('reads the stored list; blank or missing means every type (the server default)', () => {
    expect(parseCttPointTypes('8,9,3,4')).toEqual(['8', '9', '3', '4']);
    expect(parseCttPointTypes(' 4 , 8 ')).toEqual(['8', '4']);
    expect(parseCttPointTypes('8,2,x')).toEqual(['8']);
    expect(parseCttPointTypes('')).toEqual(['8', '9', '3', '4']);
    expect(parseCttPointTypes(undefined)).toEqual(['8', '9', '3', '4']);
  });

  it('writes the chosen types in the canonical order', () => {
    expect(formatCttPointTypes(['4', '8'])).toBe('8,4');
    expect(formatCttPointTypes(['3', '9', '8', '4', '9'])).toBe('8,9,3,4');
    expect(formatCttPointTypes([])).toBe('');
  });

  it('needs at least one type', () => {
    expect(validateCttConfigForm({ pointTypes: '' })).toEqual({ pointTypes: 'required' });
    expect(validateCttConfigForm({ pointTypes: '9' })).toEqual({});
  });

  it('the base URL must be https:// without user info (the credentials travel in it)', () => {
    for (const baseUrl of ['http://cttexpressows.qa.ctt.pt/CTTEWSPoolHTTPS/', 'https://u:p@ctt.test/', 'x']) {
      expect(validateCttConfigForm({ pointTypes: '9', baseUrl }), baseUrl).toEqual({ baseUrl: 'invalid' });
    }
    expect(validateCttConfigForm({ pointTypes: '9', baseUrl: 'https://cttexpressows.ctt.pt/CTTEWSPoolHTTPS/' })).toEqual({});
    // Blank is the required check's business.
    expect(validateCttConfigForm({ pointTypes: '9', baseUrl: '' })).toEqual({});
  });

  it('CTT field errors have their own texts (en and pt), others the generic ones', () => {
    expect(cttFieldErrorId('baseUrl', 'invalid')).toBe('ecommerce.settings.ctt.baseUrl.invalid');
    expect(cttFieldErrorId('pointTypes', 'required')).toBe('ecommerce.settings.ctt.pointTypes.required');
    expect(cttFieldErrorId('baseUrl', 'required')).toBe('ecommerce.settings.errors.required');
    expect(cttFieldErrorId('clientId', 'invalid')).toBe('ecommerce.settings.errors.invalid');
    const en = require('../../../admin/src/core/translations/en.json');
    const pt = require('../../../admin/src/core/translations/pt.json');
    const k = 'littlebox-strapi-suite.ecommerce.settings.ctt.baseUrl.invalid';
    expect(en[k]).toContain('https://');
    expect(pt[k]).toContain('https://');
  });
});

describe('ctt sandbox URL (validation examples)', () => {
  it.each([
    ['https://cttexpressows.qa.ctt.pt/CTTEWSPoolHTTPS/', true],
    ['https://other.qa.ctt.pt', true],
    ['https://cttexpressows.ctt.pt/CTTEWSPoolHTTPS/', false],
    ['https://qa.ctt.pt.evil.com/', false],
    ['http://cttexpressows.qa.ctt.pt/CTTEWSPoolHTTPS/', false],
    ['https://cttexpressows.qa.ctt.pt@evil.com/', false],
    ['https://user:pass@cttexpressows.qa.ctt.pt/', false],
    ['https://cttexpressows.qa.ctt.pt./', false],
    ['not a url', false],
    ['', false],
    [undefined, false],
  ])('%s → %s', (url, expected) => {
    expect(isCttSandboxUrl(url)).toBe(expected);
  });

  it('recognises the 409 { alreadyRunning } answer of the validation run', () => {
    const running = { response: { data: { error: { status: 409, details: { code: 'CTT_VALIDATION_RUNNING', alreadyRunning: true } } } } };
    expect(isCttValidationRunning(running)).toBe(true);
    expect(isCttValidationRunning({ response: { data: { error: { details: { code: 'CTT_SANDBOX_ONLY' } } } } })).toBe(false);
    expect(isCttValidationRunning(new Error('x'))).toBe(false);
    expect(isCttValidationRunning(undefined)).toBe(false);
  });

  it('names the zip with the date', () => {
    expect(cttValidationFilename(new Date('2026-12-18T10:00:00Z'))).toBe('comprovantes-ctt-2026-12-18.zip');
  });

  it('names the zip with the Lisbon date, not the UTC one', () => {
    // 00:30 WEST on 2 July is still 1 July in UTC.
    expect(cttValidationFilename(new Date('2026-07-01T23:30:00Z'))).toBe('comprovantes-ctt-2026-07-02.zip');
    expect(cttValidationFilename(new Date('2026-12-31T23:30:00Z'))).toBe('comprovantes-ctt-2026-12-31.zip');
  });
});

describe('ctt points copy status and sync', () => {
  it('status: never synchronised, or count and date', () => {
    expect(cttPointsStatusMessage({ count: 0, syncedAt: null })).toEqual({
      id: 'ecommerce.settings.ctt.points.never',
      values: {},
    });
    expect(cttPointsStatusMessage({ count: 1612, syncedAt: '2026-12-18T08:00:00.000Z' })).toEqual({
      id: 'ecommerce.settings.ctt.points.status',
      values: { count: 1612 },
      syncedAt: '2026-12-18T08:00:00.000Z',
    });
  });

  it('sync: success with the count, or a warning when a copy is already running', () => {
    expect(cttPointsSyncNotice({ count: 1612, syncedAt: '2026-12-18T08:00:00.000Z' })).toEqual({
      id: 'ecommerce.settings.ctt.points.synced',
      values: { count: 1612 },
      type: 'success',
    });
    expect(cttPointsSyncNotice({ alreadyRunning: true })).toEqual({
      id: 'ecommerce.settings.ctt.points.alreadyRunning',
      values: {},
      type: 'warning',
    });
  });

  it('errors: a CTT code message plus CTT’s own messages', () => {
    const err = (details: unknown) => ({ response: { data: { error: { details } } } });
    expect(cttSettingsError(err({ code: 'CTT_POINTS_SYNC_FAILED', details: ['ID inválido', ' '] }), 'fb')).toEqual({
      id: 'ecommerce.settings.ctt.errors.CTT_POINTS_SYNC_FAILED',
      detail: 'ID inválido',
    });
    expect(cttSettingsError(err({ code: 'CARRIER_NOT_CONFIGURED' }), 'fb')).toEqual({
      id: 'ecommerce.settings.ctt.errors.CARRIER_NOT_CONFIGURED',
      detail: null,
    });
    expect(cttSettingsError(err({ code: 'CTT_SANDBOX_ONLY' }), 'fb').id).toBe(
      'ecommerce.settings.ctt.errors.CTT_SANDBOX_ONLY'
    );
    expect(cttSettingsError(err({ code: 'CTT_REQUEST_FAILED', details: ['A', 'B'] }), 'fb')).toEqual({
      id: 'ecommerce.settings.ctt.errors.CTT_REQUEST_FAILED',
      detail: 'A; B',
    });
    expect(cttSettingsError(err({ code: 'SOMETHING_ELSE' }), 'fb')).toEqual({ id: 'fb', detail: null });
    expect(cttSettingsError(new Error('network'), 'fb')).toEqual({ id: 'fb', detail: null });
  });
});

describe('ctt settings gateway and usecases', () => {
  const http = { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() };
  const base = `/${PLUGIN_ID}/admin/ecommerce/settings/carriers/ctt-expresso`;

  beforeEach(() => {
    for (const fn of [...Object.values(http), ...Object.values(fetchClient)]) fn.mockReset();
    Registry.getInstance().provide('httpClient', http);
    Registry.getInstance().provide('ecommerceSettingsGateway', new EcommerceSettingsGatewayHttp());
  });

  it('reads and saves the services', async () => {
    http.get.mockResolvedValue(SERVICES);
    http.put.mockResolvedValue({ services: SERVICES, active: false });
    expect(await new FetchCttServices().execute()).toBe(SERVICES);
    expect(http.get).toHaveBeenCalledWith(`${base}/services`);
    expect(await new SaveCttServices().execute(SERVICES)).toEqual({ services: SERVICES, active: false });
    expect(http.put).toHaveBeenCalledWith(`${base}/services`, SERVICES);
  });

  it('reads the points status and asks for a sync', async () => {
    http.get.mockResolvedValue({ count: 3, syncedAt: null });
    http.post.mockResolvedValue({ alreadyRunning: true });
    expect(await new FetchCttPointsStatus().execute()).toEqual({ count: 3, syncedAt: null });
    expect(http.get).toHaveBeenCalledWith(`${base}/pickup-points/status`);
    expect(await new SyncCttPoints().execute()).toEqual({ alreadyRunning: true });
    expect(http.post).toHaveBeenCalledWith(`${base}/pickup-points/sync`, {});
  });

  it('downloads the validation examples as a blob, with the token in the header', async () => {
    const blob = new Blob(['PK']);
    fetchClient.post.mockResolvedValue({ status: 200, data: blob });
    expect(await new GenerateCttValidation().execute()).toBe(blob);
    const [url, body, options] = fetchClient.post.mock.calls[0];
    expect(url).toBe(`${base}/validation-examples`);
    expect(body).toEqual({});
    expect(options.responseType).toBe('blob');
    expect(options.validateStatus(401)).toBe(false);
    expect(options.validateStatus(400)).toBe(true);
  });

  it('a refused generation carries the API error (CTT_SANDBOX_ONLY)', async () => {
    const body = JSON.stringify({ error: { details: { code: 'CTT_SANDBOX_ONLY' } } });
    fetchClient.post.mockResolvedValue({ status: 400, data: new Blob([body]) });
    const err = await new GenerateCttValidation().execute().catch((e) => e);
    expect(cttSettingsError(err, 'fb').id).toBe('ecommerce.settings.ctt.errors.CTT_SANDBOX_ONLY');
  });
});

describe('ctt expresso translations', () => {
  const en = require('../../../admin/src/core/translations/en.json');
  const pt = require('../../../admin/src/core/translations/pt.json');
  const P = 'littlebox-strapi-suite.ecommerce.settings';
  const fields = [
    'baseUrl',
    'authenticationId',
    'userId',
    'clientId',
    'contractId',
    'distributionChannel',
    'senderName',
    'senderContact',
    'senderAddress',
    'senderPostalCode',
    'senderCity',
    'senderPhone',
    'senderEmail',
    'senderMobile',
    'atCode',
    'pointTypes',
    'exportType',
    'upuCode',
    'nonDeliveryCase',
  ];
  const options = [
    'exportType.options.Permanent',
    'exportType.options.TemporaryPassiveImprovement',
    'exportType.options.TemporaryExhibition',
    'upuCode.options.Goods',
    'upuCode.options.Gift',
    'upuCode.options.Samples',
    'upuCode.options.Documents',
    'upuCode.options.Others',
    'nonDeliveryCase.options.GiveBack',
    'nonDeliveryCase.options.ToAbandon',
  ];
  const codes = ['CTT_POINTS_SYNC_FAILED', 'CARRIER_NOT_CONFIGURED', 'CTT_SANDBOX_ONLY', 'CTT_REQUEST_FAILED'];
  it.each([
    ...fields.map((f) => `${P}.providers.ctt-expresso.fields.${f}`),
    ...options.map((o) => `${P}.providers.ctt-expresso.fields.${o}`),
    ...CTT_SERVICE_IDS.map((id) => `${P}.cttServices.services.${id}`),
    ...CTT_POINT_TYPES.map((type) => `${P}.ctt.pointTypes.${type}`),
    ...codes.map((code) => `${P}.ctt.errors.${code}`),
    `${P}.cttServices.errors.NO_ACTIVE_SERVICE`,
    `${P}.cttServices.errors.productCode.required`,
    `${P}.cttServices.errors.productCode.too_long`,
    `${P}.cttServices.fields.productCode`,
    `${P}.cttServices.deactivateConfirm.text`,
    `${P}.ctt.points.never`,
    `${P}.ctt.points.status`,
    `${P}.ctt.points.synced`,
    `${P}.ctt.points.alreadyRunning`,
    `${P}.ctt.points.sync`,
    `${P}.ctt.validation.generate`,
    `${P}.ctt.validation.sandboxOnly`,
    `${P}.ctt.testNote`,
  ])('%s is translated in en and pt', (key) => {
    expect(en[key]).toEqual(expect.any(String));
    expect(pt[key]).toEqual(expect.any(String));
  });

  it('drops the labels of the removed skeleton fields', () => {
    for (const f of ['countries', 'contractNumber', 'username', 'password']) {
      expect(en[`${P}.providers.ctt-expresso.fields.${f}`]).toBeUndefined();
      expect(pt[`${P}.providers.ctt-expresso.fields.${f}`]).toBeUndefined();
    }
  });

  it('uses the Portuguese service names and labels', () => {
    expect(pt[`${P}.cttServices.services.PARA_AMANHA`]).toBe('Para Amanhã');
    expect(pt[`${P}.cttServices.services.EM_2_DIAS_PONTO`]).toBe('Em 2 Dias – Ponto CTT');
    expect(pt[`${P}.ctt.points.sync`]).toBe('Atualizar pontos');
    expect(pt[`${P}.ctt.validation.generate`]).toBe('Gerar exemplos para validação');
  });
});
