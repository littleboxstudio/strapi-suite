import { beforeEach, describe, expect, it, vi } from 'vitest';
import { IntlMessageFormat } from 'intl-messageformat';
import { getFetchClient } from '@strapi/strapi/admin';

// The gateway module imports the Strapi admin fetch client; the test injects its own HTTP client.
vi.mock('@strapi/strapi/admin', () => ({ getFetchClient: vi.fn() }));

import Registry from '../../../admin/src/core/di/registry';
import { PLUGIN_ID } from '../../../admin/src/pluginId';
import { EcommerceCttGatewayHttp } from '../../../admin/src/ecommerce/gateways/ecommerceCttGateway';
import CloseCttAtStore from '../../../admin/src/ecommerce/usecases/ctt/closeCttAtStore';
import RequestCttPickup from '../../../admin/src/ecommerce/usecases/ctt/requestCttPickup';
import ConfirmCttHandover from '../../../admin/src/ecommerce/usecases/ctt/confirmCttHandover';
import ReleaseCttHandover from '../../../admin/src/ecommerce/usecases/ctt/releaseCttHandover';
import FetchCttUnresolved from '../../../admin/src/ecommerce/usecases/ctt/fetchCttUnresolved';
import {
  certificateLinks,
  cttErrorDetail,
  cttErrorMessageId,
  handoverSuccessMessage,
  cttProposedDate,
  pickupDraftFor,
  pickupDraftToInput,
  selectableIds,
} from '../../../admin/src/ecommerce/utils/cttHandovers';
import type { CttPendingShipment } from '../../../admin/src/ecommerce/cttTypes';

const http = { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() };
const base = `/${PLUGIN_ID}/admin/ecommerce/ctt/handovers`;

beforeEach(() => {
  for (const fn of Object.values(http)) fn.mockReset();
  http.get.mockResolvedValue({});
  http.post.mockResolvedValue({});
  Registry.getInstance().provide('httpClient', http);
  Registry.getInstance().provide('ecommerceCttGateway', new EcommerceCttGatewayHttp());
});

describe('CTT handover gateway', () => {
  it('reads status, pending (with the locale) and the handover list', async () => {
    const gw = new EcommerceCttGatewayHttp();
    await gw.fetchStatus();
    await gw.fetchPending('pt');
    await gw.fetchHandovers(2);
    expect(http.get.mock.calls.map((c) => c[0])).toEqual([
      `${base}/status`,
      `${base}/pending?locale=pt`,
      `${base}?page=2&pageSize=20`,
    ]);
  });

  it('close and pickup post the selection', async () => {
    await new CloseCttAtStore().execute([3, 4]);
    expect(http.post).toHaveBeenCalledWith(`${base}/close`, { shipmentIds: [3, 4] });
    const form = {
      date: '2026-12-21',
      period: 'ALL_DAY' as const,
      contactName: 'Rita',
      phone: '220000000',
      email: '',
      heightCm: 30,
      lengthCm: 40,
      widthCm: 20,
    };
    await new RequestCttPickup().execute([3], form);
    expect(http.post).toHaveBeenCalledWith(`${base}/pickup`, { shipmentIds: [3], ...form });
  });
});

const pending = (over: Partial<CttPendingShipment>): CttPendingShipment => ({
  id: 1,
  orderId: 1,
  orderReference: '#1',
  customerName: 'Ana',
  serviceId: 'EM_2_DIAS',
  serviceName: 'Em 2 Dias',
  objectCode: 'DA1PT',
  createdAt: null,
  weightGrams: 0,
  heightCm: 0,
  lengthCm: 0,
  widthCm: 0,
  likelyHandedOver: false,
  ...over,
});

describe('pending selection', () => {
  it('"select all" leaves out the shipments CTT already moved (likely closed on the portal)', () => {
    const list = [pending({ id: 1 }), pending({ id: 2, likelyHandedOver: true }), pending({ id: 3 })];
    expect(selectableIds(list)).toEqual([1, 3]);
    expect(selectableIds([pending({ id: 4, likelyHandedOver: true })])).toEqual([]);
  });

  it('the hint exists in both languages', () => {
    const en = require('../../../admin/src/core/translations/en.json');
    const pt = require('../../../admin/src/core/translations/pt.json');
    const k = 'littlebox-strapi-suite.ecommerce.ctt.pending.likelyHandedOver';
    expect(en[k]).toBeTruthy();
    expect(pt[k]).toBeTruthy();
  });
});

describe('unresolved handovers', () => {
  it('lists, confirms and releases through the module endpoints', async () => {
    await new FetchCttUnresolved().execute();
    await new ConfirmCttHandover().execute(7);
    await new ReleaseCttHandover().execute(7);
    expect(http.get).toHaveBeenCalledWith(`${base}/unresolved`);
    expect(http.post).toHaveBeenNthCalledWith(1, `${base}/7/confirm`, {});
    expect(http.post).toHaveBeenNthCalledWith(2, `${base}/7/release`, {});
  });
});

describe('success message', () => {
  it('mentions the shipments left out, and a date CTT proposed', () => {
    expect(handoverSuccessMessage({ skipped: [], proposedDate: null, certificateIds: [7] }, 'store')).toEqual({
      id: 'ecommerce.ctt.store.success',
      values: { certificates: 1 },
      type: 'success',
    });
    expect(handoverSuccessMessage({ skipped: [4, 5], proposedDate: null, certificateIds: [7] }, 'store')).toEqual({
      id: 'ecommerce.ctt.store.successSkipped',
      values: { skipped: 2, certificates: 1 },
      type: 'warning',
    });
    expect(handoverSuccessMessage({ skipped: [4], proposedDate: '2026-12-22', certificateIds: [] }, 'pickup')).toEqual({
      id: 'ecommerce.ctt.pickup.proposedSkipped',
      values: { skipped: 1, date: '2026-12-22', certificates: 0 },
      type: 'warning',
    });
    expect(handoverSuccessMessage({ skipped: [], proposedDate: '2026-12-22' }, 'pickup')).toEqual({
      id: 'ecommerce.ctt.pickup.proposed',
      values: { date: '2026-12-22', certificates: 0 },
      type: 'warning',
    });
    expect(handoverSuccessMessage({ skipped: [], proposedDate: null, certificateIds: [7, 8, 9, 10] }, 'store').values).toEqual({
      certificates: 4,
    });
  });

  it('the success texts say how many certificates when there are several (en and pt)', () => {
    const en = require('../../../admin/src/core/translations/en.json');
    const pt = require('../../../admin/src/core/translations/pt.json');
    const P = 'littlebox-strapi-suite.';
    const say = (dict: any, locale: string, action: 'store' | 'pickup', r: any) => {
      const m = handoverSuccessMessage(r, action);
      return String(new IntlMessageFormat(dict[`${P}${m.id}`], locale).format(m.values));
    };
    const cases = [
      { skipped: [], proposedDate: null },
      { skipped: [3], proposedDate: null },
      { skipped: [], proposedDate: '2026-12-22' },
      { skipped: [3], proposedDate: '2026-12-22' },
    ];
    for (const action of ['store', 'pickup'] as const) {
      for (const c of cases) {
        if (action === 'store' && c.proposedDate) continue;
        for (const [dict, locale] of [[en, 'en'], [pt, 'pt']] as const) {
          const many = say(dict, locale, action, { ...c, certificateIds: [1, 2, 3, 4] });
          expect(many, `${action} ${locale} ${JSON.stringify(c)}`).toContain('4');
          expect(many).toMatch(locale === 'en' ? /4 certificates/ : /4 certificados/);
          const one = say(dict, locale, action, { ...c, certificateIds: [1] });
          expect(one).not.toMatch(/\d+ certificad?o?s|\d+ certificates/);
          expect(say(dict, locale, action, { ...c, certificateIds: [] })).not.toMatch(/\d+ certifica/);
        }
      }
    }
    expect(say(pt, 'pt', 'store', { skipped: [], proposedDate: null, certificateIds: [1, 2] })).toBe(
      'Envios fechados na CTT. Imprima os 2 certificados (um por produto) em “Entregas anteriores” e leve-os com os volumes a uma loja CTT.'
    );
  });

  it('certificates CTT issued but not stored → a warning with both counts (en and pt), whatever the action', () => {
    const en = require('../../../admin/src/core/translations/en.json');
    const pt = require('../../../admin/src/core/translations/pt.json');
    const P = 'littlebox-strapi-suite.';
    const r = { skipped: [3], proposedDate: null, certificateIds: [7, 8, 9], certificatesIssued: 4, certificatesMissing: 1 };
    for (const action of ['store', 'pickup'] as const) {
      expect(handoverSuccessMessage(r, action)).toEqual({
        id: 'ecommerce.ctt.certificate.missing',
        values: { issued: 4, missing: 1 },
        type: 'warning',
      });
    }
    const fmt = (dict: any, locale: string, values: any) =>
      String(new IntlMessageFormat(dict[`${P}ecommerce.ctt.certificate.missing`], locale).format(values));
    expect(fmt(pt, 'pt', { issued: 4, missing: 2 })).toBe(
      'A CTT emitiu 4 certificados; 2 não foram guardados — descarregue-os no portal da CTT.'
    );
    expect(fmt(pt, 'pt', { issued: 4, missing: 1 })).toBe(
      'A CTT emitiu 4 certificados; 1 não foi guardado — descarregue-o no portal da CTT.'
    );
    expect(fmt(en, 'en', { issued: 4, missing: 2 })).toBe(
      'CTT issued 4 certificates; 2 were not saved — download them from the CTT portal.'
    );
    expect(fmt(en, 'en', { issued: 1, missing: 1 })).toBe(
      'CTT issued 1 certificate; 1 was not saved — download it from the CTT portal.'
    );
    // Nothing missing: the usual message.
    expect(handoverSuccessMessage({ ...r, skipped: [], certificatesMissing: 0 }, 'store').id).toBe('ecommerce.ctt.store.success');
  });

  it('one download per certificate: a single one keeps the plain label, several are numbered', () => {
    expect(certificateLinks({ id: 5, certificateIds: [] })).toEqual([]);
    expect(certificateLinks({ id: 5, certificateIds: [11] })).toEqual([
      { documentId: 11, serviceIds: [], label: { id: 'ecommerce.ctt.certificate.download', values: {} }, filename: 'ctt-certificado-5.pdf' },
    ]);
    expect(certificateLinks({ id: 5, certificateIds: [11, 12] })).toEqual([
      // The fallback download name follows the server: the 1-based index, never the document id.
      { documentId: 11, serviceIds: [], label: { id: 'ecommerce.ctt.certificate.downloadNumbered', values: { n: 1 } }, filename: 'ctt-certificado-5-1.pdf' },
      { documentId: 12, serviceIds: [], label: { id: 'ecommerce.ctt.certificate.downloadNumbered', values: { n: 2 } }, filename: 'ctt-certificado-5-2.pdf' },
    ]);
    // An older view without the list: the flag alone still offers the (first) certificate.
    expect(certificateLinks({ id: 5, certificateAvailable: true } as any)).toEqual([
      { documentId: null, serviceIds: [], label: { id: 'ecommerce.ctt.certificate.download', values: {} }, filename: 'ctt-certificado-5.pdf' },
    ]);
  });

  it('a certificate with known services is named by them; the button stays "Certificate"', () => {
    const links = certificateLinks({
      id: 2,
      certificateIds: [6, 7],
      certificates: [
        { id: 6, serviceIds: ['PARA_AMANHA'] },
        { id: 7, serviceIds: ['EM_2_DIAS', 'EM_2_DIAS_PONTO'] },
      ],
    });
    expect(links.map((l) => l.serviceIds)).toEqual([['PARA_AMANHA'], ['EM_2_DIAS', 'EM_2_DIAS_PONTO']]);
    expect(links.map((l) => l.label.id)).toEqual(['ecommerce.ctt.certificate.download', 'ecommerce.ctt.certificate.download']);
    expect(links.map((l) => l.filename)).toEqual(['ctt-certificado-2-1.pdf', 'ctt-certificado-2-2.pdf']);
  });

  it('fetchCertificate asks for one document of the handover', async () => {
    const get = vi.fn(async () => ({ status: 200, data: new Blob(['%PDF']) }));
    vi.mocked(getFetchClient).mockReturnValue({ get } as any);
    const gw = new EcommerceCttGatewayHttp();
    await gw.fetchCertificate(3, 17);
    await gw.fetchCertificate(3);
    expect(get.mock.calls.map((c: any[]) => c[0])).toEqual([`${base}/3/certificate?document=17`, `${base}/3/certificate`]);
  });
});

describe('pickup form', () => {
  it('pre-fills the biggest sizes of the selection and the sender contact (no weight: CTT refuses it)', () => {
    const draft = pickupDraftFor(
      [
        pending({ id: 1, weightGrams: 500, heightCm: 10, lengthCm: 40, widthCm: 20 }),
        pending({ id: 2, weightGrams: 1250, heightCm: 30, lengthCm: 25, widthCm: 15 }),
      ],
      { contactName: 'Rita', phone: '220000000', email: 'loja@example.com' },
      '2026-12-21'
    );
    expect(draft).toEqual({
      date: '2026-12-21',
      period: 'ALL_DAY',
      contactName: 'Rita',
      phone: '220000000',
      email: 'loja@example.com',
      heightCm: '30',
      lengthCm: '40',
      widthCm: '20',
    });
  });

  it('unknown sizes start empty (the admin fills them)', () => {
    const draft = pickupDraftFor([pending({})], { contactName: '', phone: '', email: '' }, '2026-12-21');
    expect(draft).toMatchObject({ heightCm: '', lengthCm: '', widthCm: '' });
    expect(draft).not.toHaveProperty('heaviestGrams');
  });

  it('turns the draft into the request, or lists the invalid fields', () => {
    const ok = pickupDraftToInput({
      date: '2026-12-21',
      period: 'ALL_DAY',
      contactName: ' Rita ',
      phone: '220000000',
      email: '',
      heightCm: '30',
      lengthCm: '40',
      widthCm: '20',
    });
    expect(ok).toEqual({
      input: {
        date: '2026-12-21',
        period: 'ALL_DAY',
        contactName: 'Rita',
        phone: '220000000',
        email: '',
        heightCm: 30,
        lengthCm: 40,
        widthCm: 20,
      },
      errors: [],
    });
    const bad = pickupDraftToInput({
      date: '',
      period: 'ALL_DAY',
      contactName: '',
      phone: '',
      email: 'x',
      heightCm: '0',
      lengthCm: '2.5',
      widthCm: 'a',
    });
    expect(bad.input).toBeNull();
    expect(bad.errors.sort()).toEqual(
      ['contactName', 'date', 'email', 'heightCm', 'lengthCm', 'phone', 'widthCm'].sort()
    );
  });
});

describe('errors', () => {
  const apiError = (code: string, details?: unknown[]) => ({
    response: { data: { error: { message: 'x', details: { code, ...(details ? { details } : {}) } } } },
  });

  it('maps the handover codes to their texts, anything else to the fallback', () => {
    expect(cttErrorMessageId(apiError('CTT_NOTHING_TO_HAND_OVER'), 'f')).toBe('ecommerce.ctt.errors.CTT_NOTHING_TO_HAND_OVER');
    expect(cttErrorMessageId(apiError('CARRIER_RETRY_UNSAFE'), 'f')).toBe('ecommerce.ctt.errors.CARRIER_RETRY_UNSAFE');
    expect(cttErrorMessageId(apiError('CTT_REQUEST_FAILED'), 'f')).toBe('ecommerce.ctt.errors.CTT_REQUEST_FAILED');
    expect(cttErrorMessageId(apiError('CARRIER_NOT_CONFIGURED'), 'f')).toBe('ecommerce.ctt.errors.CARRIER_NOT_CONFIGURED');
    expect(cttErrorMessageId(apiError('CTT_MULTI_PARCEL_PICKUP'), 'f')).toBe('ecommerce.ctt.errors.CTT_MULTI_PARCEL_PICKUP');
    expect(cttErrorMessageId(apiError('CTT_HANDOVER_STATE_CHANGED'), 'f')).toBe('ecommerce.ctt.errors.CTT_HANDOVER_STATE_CHANGED');
    expect(cttErrorMessageId(apiError('WHATEVER'), 'f')).toBe('f');
    expect(cttErrorMessageId(new Error('x'), 'f')).toBe('f');
  });

  it('names the multi-parcel shipments by object code', () => {
    const err = apiError('CTT_MULTI_PARCEL_PICKUP', [{ shipmentId: 3, objectCode: 'DA3PT', lastObjectCode: 'DA4PT' }]);
    expect(cttErrorDetail(err)).toBe('DA3PT');
    expect(cttErrorDetail(apiError('CTT_REQUEST_FAILED', ['Erro', { proposedDate: 'x' }]))).toBe('Erro');
  });

  it('reads the date CTT proposes from a refused pickup', () => {
    expect(cttProposedDate(apiError('CTT_REQUEST_FAILED', ['Hora de corte', { proposedDate: '2026-12-22' }]))).toBe('2026-12-22');
    expect(cttProposedDate(apiError('CTT_REQUEST_FAILED', ['Hora de corte']))).toBeNull();
  });
});

describe('translations', () => {
  const en = require('../../../admin/src/core/translations/en.json');
  const pt = require('../../../admin/src/core/translations/pt.json');
  const P = 'littlebox-strapi-suite.';

  it('every ecommerce.ctt key and the menu entry exist in both languages', () => {
    const keys = Object.keys(en).filter((k) => k.startsWith(`${P}ecommerce.ctt.`));
    expect(keys.length).toBeGreaterThan(30);
    for (const k of [...keys, `${P}ecommerce.menu.ctt`]) {
      expect(en[k], k).toBeTruthy();
      expect(pt[k], k).toBeTruthy();
    }
    expect(Object.keys(pt).filter((k) => k.startsWith(`${P}ecommerce.ctt.`)).sort()).toEqual(keys.sort());
    expect(pt[`${P}ecommerce.menu.ctt`]).toBe('Expedição CTT');
    // One pickup period: the whole day (time windows are a paid CTT service).
    expect(pt[`${P}ecommerce.ctt.periods.ALL_DAY`]).toBe('Todo o dia (09:00–19:00)');
    expect(Object.keys(en).filter((k) => k.startsWith(`${P}ecommerce.ctt.periods.`))).toEqual([`${P}ecommerce.ctt.periods.ALL_DAY`]);
    // CTT refuses the heaviest-parcel weight: the field is gone.
    expect(Object.keys(en).filter((k) => k.includes('heaviestGrams'))).toEqual([]);
    expect(Object.keys(pt).filter((k) => k.includes('heaviestGrams'))).toEqual([]);
    // Ids the page and `handoverSuccessMessage` build at run time.
    const built = [
      ...['UNCERTAIN', 'IN_PROGRESS'].map((st) => `unresolved.status.${st}`),
      ...['confirm', 'release'].flatMap((a) => ['action', 'title', 'text', 'success', 'error'].map((k) => `unresolved.${a}.${k}`)),
      'store.success',
      'store.successSkipped',
      'certificate.download',
      'certificate.downloadNumbered',
      'certificate.missing',
      'pickup.success',
      'pickup.successSkipped',
      'pickup.proposed',
      'pickup.proposedSkipped',
      'errors.CTT_MULTI_PARCEL_PICKUP',
      'errors.CTT_HANDOVER_STATE_CHANGED',
    ];
    for (const k of built) {
      expect(en[`${P}ecommerce.ctt.${k}`], k).toBeTruthy();
      expect(pt[`${P}ecommerce.ctt.${k}`], k).toBeTruthy();
    }
  });
});
