import { afterEach, describe, expect, it } from 'vitest';
import { EcommerceValidationError } from '../../../../server/src/services/modules/ecommerce/errors';
import {
  __resetRegistryForTests,
  getProviderDefinition,
} from '../../../../server/src/services/modules/ecommerce/providers/registry';
import { CTT_SERVICE_DEFAULTS } from '../../../../server/src/services/modules/ecommerce/domain/cttServices';
import { makeStrapi } from '../helpers/settingsStrapi';

const ID = 'ctt-expresso';
const RATE = [{ upTo: null, price: 500 }];
const SECRETS = { authenticationId: 'ctt-auth-id-123456', userId: 'ctt-user-id-abcdef' };
const CONFIG = {
  clientId: 'client',
  contractId: 'contract',
  senderName: 'Loja',
  senderContact: 'Ana',
  senderAddress: 'Rua A 1',
  senderPostalCode: '1000-001',
  senderCity: 'Lisboa',
  senderPhone: '910000000',
  senderEmail: 'loja@example.test',
};

const configured = async () => {
  const ctx = makeStrapi();
  await ctx.service.updateStoreSettings({
    shippingCountries: [{ country: 'PT', active: true, zones: [] }, { country: 'ES', active: true, zones: [] }],
  } as any);
  await ctx.service.updateIntegration(ID, { config: CONFIG, secrets: SECRETS });
  return ctx;
};

afterEach(() => __resetRegistryForTests());

describe('CTT Expresso definition (Ruling 3)', () => {
  it('has the expected fields and no countries field', () => {
    const def = getProviderDefinition(ID)!;
    expect(def).toMatchObject({ id: ID, category: 'carrier', name: 'CTT Expresso', exclusive: false });
    expect(def.fields.map((f) => `${f.key}:${f.type}:${f.required ? '*' : ''}`)).toEqual([
      'baseUrl:string:*',
      'authenticationId:secret:*',
      'userId:secret:*',
      'clientId:string:*',
      'contractId:string:*',
      'distributionChannel:number:',
      'senderName:string:*',
      'senderContact:string:*',
      'senderAddress:string:*',
      'senderPostalCode:string:*',
      'senderCity:string:*',
      'senderPhone:string:*',
      'senderEmail:string:*',
      'senderMobile:string:',
      'atCode:string:',
      'exportType:select:',
      'upuCode:select:',
      'nonDeliveryCase:select:',
      'pointTypes:string:',
    ]);
    const f = (k: string) => def.fields.find((x) => x.key === k)!;
    expect(f('baseUrl').default).toBe('https://cttexpressows.qa.ctt.pt/CTTEWSPoolHTTPS/');
    expect(f('distributionChannel').default).toBe(99);
    expect(f('pointTypes').default).toBe('8,9,3,4');
    expect(f('exportType')).toMatchObject({ default: 'Permanent', options: ['Permanent', 'TemporaryPassiveImprovement', 'TemporaryExhibition'] });
    expect(f('upuCode')).toMatchObject({ default: 'Goods', options: ['Goods', 'Gift', 'Samples', 'Documents', 'Others'] });
    expect(f('nonDeliveryCase')).toMatchObject({ default: 'GiveBack', options: ['GiveBack', 'ToAbandon'] });
    for (const x of def.fields) expect(x.label).toBe(`ecommerce.settings.providers.ctt-expresso.fields.${x.key}`);
  });
});

describe('CTT Expresso base URL (the credentials travel in the envelope)', () => {
  const issuesOf = async (p: Promise<unknown>) => {
    try {
      await p;
    } catch (e) {
      if (e instanceof EcommerceValidationError) return e.errors;
      throw e;
    }
    return [];
  };

  it.each(['http://cttexpressows.qa.ctt.pt/CTTEWSPoolHTTPS/', 'https://u:p@cttexpressows.ctt.pt/', 'nonsense'])(
    'saving %s is refused: config.baseUrl invalid (inactive or not)',
    async (baseUrl) => {
      const { service } = await configured();
      expect(await issuesOf(service.updateIntegration(ID, { config: { baseUrl } }))).toEqual([
        { path: 'config.baseUrl', code: 'invalid' },
      ]);
      expect((await service.getRuntime(ID))!.config.baseUrl).not.toBe(baseUrl);
    }
  );

  it('an https:// URL is saved', async () => {
    const { service } = await configured();
    await service.updateIntegration(ID, { config: { baseUrl: 'https://cttexpressows.ctt.pt/CTTEWSPoolHTTPS/' } });
    expect((await service.getRuntime(ID))!.config.baseUrl).toBe('https://cttexpressows.ctt.pt/CTTEWSPoolHTTPS/');
  });
});

describe('CTT Expresso services settings', () => {
  it('returns the default services before any save', async () => {
    const { service } = makeStrapi();
    expect(await service.getCttServices()).toEqual(CTT_SERVICE_DEFAULTS);
  });

  it('saves services and keeps them across a generic integration save; the runtime has them', async () => {
    const { service } = await configured();
    const res = await service.saveCttServices({ EM_2_DIAS: { active: true, rates: { PT: RATE } } }, '1');
    expect(res.active).toBe(false);
    await service.updateIntegration(ID, { config: { clientId: 'other' } });
    expect((await service.getCttServices()).EM_2_DIAS.rates).toEqual({ PT: { base: RATE, zones: {} } });
    const rt = await service.getRuntime(ID);
    expect((rt!.config.services as any).EM_2_DIAS.rates).toEqual({ PT: { base: RATE, zones: {} } });
  });

  it('point service rates for ES fail with the manual-method code', async () => {
    const { service } = await configured();
    const err: any = await service.saveCttServices({ PARA_AMANHA_PONTO: { rates: { ES: RATE } } }).catch((e) => e);
    expect(err).toBeInstanceOf(EcommerceValidationError);
    expect(err.errors).toEqual([{ path: 'services.PARA_AMANHA_PONTO.rates.ES', code: 'invalid_country' }]);
  });

  it('saves and reads back a custom product code; a blank one is required', async () => {
    const { service } = await configured();
    await service.saveCttServices({ EMS_ECONOMY: { productCode: 'ENCF008.09' } });
    expect((await service.getCttServices()).EMS_ECONOMY.productCode).toBe('ENCF008.09');
    const err: any = await service.saveCttServices({ EMS_ECONOMY: { productCode: '' } }).catch((e) => e);
    expect(err.errors).toEqual([{ path: 'services.EMS_ECONOMY.productCode', code: 'required' }]);
  });

  it('saving with none active turns an active integration inactive', async () => {
    const { service } = await configured();
    await service.saveCttServices({ EM_2_DIAS: { active: true, rates: { PT: RATE } } });
    await service.setActive(ID, true);
    const res = await service.saveCttServices({ EM_2_DIAS: { active: false } }, '1');
    expect(res.active).toBe(false);
    expect((await service.listIntegrations()).find((i) => i.id === ID)!.active).toBe(false);
  });

  it('a row active without an active service (old CTT skeleton) reads inactive and saves its config', async () => {
    const ctx = await configured();
    const { service, tables } = ctx as any;
    // An integration activated before the services existed: active, no services stored.
    const row = Object.values(tables).flat().find((r: any) => r?.providerId === ID) as any;
    row.active = true;
    delete row.config.services;
    expect((await service.listIntegrations()).find((i: any) => i.id === ID)!.active).toBe(false);
    expect((await service.getRuntime(ID))!.active).toBe(false);
    expect(await service.getActiveProviders('carrier')).not.toContain(ID);

    const view = await service.updateIntegration(ID, { config: { clientId: 'other' }, secrets: SECRETS });
    expect(view.active).toBe(false);
    expect(row.active).toBe(false);
    expect((await service.getRuntime(ID))!.config.clientId).toBe('other');
  });

  it('activating with none active fails with NO_ACTIVE_SERVICE', async () => {
    const { service } = await configured();
    const err: any = await service.setActive(ID, true).catch((e) => e);
    expect(err).toBeInstanceOf(EcommerceValidationError);
    expect(err.errors).toEqual([{ path: 'services', code: 'NO_ACTIVE_SERVICE' }]);
  });

  it('activates with an active service and its configuration', async () => {
    const { service } = await configured();
    await service.saveCttServices({ EMS_ECONOMY: { active: true, rates: { ES: RATE } } });
    expect((await service.setActive(ID, true)).active).toBe(true);
  });

  it('removing a country used by a CTT rate fails naming CTT Expresso', async () => {
    const { service } = await configured();
    await service.saveCttServices({ EMS_ECONOMY: { rates: { ES: RATE } } });
    const err: any = await service
      .updateStoreSettings({ shippingCountries: [{ country: 'PT', zones: [] }] } as any)
      .catch((e) => e);
    expect(err.errors).toEqual([{ path: 'shippingCountries.ES', code: 'COUNTRY_IN_USE', detail: 'CTT Expresso' }]);
  });

  it('GET never returns the secret values', async () => {
    const { service } = await configured();
    await service.saveCttServices({ EM_2_DIAS: { active: true, rates: { PT: RATE } } });
    const payload = JSON.stringify([await service.listIntegrations(), await service.getCttServices()]);
    for (const v of Object.values(SECRETS)) expect(payload).not.toContain(v);
    const view = (await service.listIntegrations()).find((i) => i.id === ID)!;
    expect(Object.keys(view.secrets).sort()).toEqual(['authenticationId', 'userId']);
  });
});
