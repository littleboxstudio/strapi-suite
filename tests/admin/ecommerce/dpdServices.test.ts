import { describe, it, expect } from 'vitest';
import {
  DPD_SERVICE_IDS,
  activeServiceCount,
  dpdServiceMarkets,
  dpdServiceToDraft,
  dpdServicesErrorMap,
  draftToDpdService,
  withServiceActive,
} from '../../../admin/src/ecommerce/utils/dpdServicesForm';
import type { DpdServices } from '../../../admin/src/ecommerce/settingsTypes';

const SERVICES: DpdServices = {
  EXPRESS: {
    active: true,
    name: { pt: 'DPD Expresso', en: 'DPD Express' },
    tax: 23,
    rates: {
      PT: {
        base: [
          { upTo: 2, price: 495 },
          { upTo: null, price: 990 },
        ],
        zones: { 'PT-MADEIRA': { mode: 'CUSTOM', brackets: [{ upTo: null, price: 1500 }] } },
      },
    },
  },
  PICKUP: { active: false, name: { pt: 'DPD Pickup' }, tax: 6, rates: {} },
};

describe('dpd services form', () => {
  it('lists both services, Express first', () => {
    expect(DPD_SERVICE_IDS).toEqual(['EXPRESS', 'PICKUP']);
  });

  it('round-trips the stored services', () => {
    const markets = ['PT', 'ES'];
    const zonesOf = { PT: ['PT-MADEIRA'] };
    const express = dpdServiceToDraft(SERVICES.EXPRESS, ['pt', 'en'], 'pt', markets, zonesOf);
    const pickup = dpdServiceToDraft(SERVICES.PICKUP, ['pt', 'en'], 'pt', markets, zonesOf);
    expect(express).toMatchObject({
      names: { pt: 'DPD Expresso', en: 'DPD Express' },
      markets: ['PT'],
      zones: { PT: { 'PT-MADEIRA': { mode: 'CUSTOM', rows: [{ upTo: '', price: '15,00' }] } } },
      noBase: { PT: true },
      brackets: { PT: [] },
      taxChoice: '23',
      active: true,
    });
    expect(pickup).toMatchObject({
      names: { pt: 'DPD Pickup', en: '' },
      markets: [],
      active: false,
    });
    // Portugal has zones: priced per zone, the base is dropped.
    expect(draftToDpdService(express, 'pt')).toEqual({
      errors: {},
      service: { ...SERVICES.EXPRESS, rates: { PT: { base: null, zones: SERVICES.EXPRESS.rates.PT.zones } } },
    });
    expect(draftToDpdService(pickup, 'pt')).toEqual({ errors: {}, service: SERVICES.PICKUP });
  });

  it('drops zones that are no longer configured', () => {
    const draft = dpdServiceToDraft(SERVICES.EXPRESS, ['pt'], 'pt', ['PT']);
    expect(draft.markets).toEqual(['PT']);
    expect(draftToDpdService(draft, 'pt').service?.rates).toEqual({
      PT: { base: SERVICES.EXPRESS.rates.PT.base, zones: {} },
    });
  });

  it('allows a service without markets (it serves no market)', () => {
    const draft = dpdServiceToDraft(SERVICES.PICKUP, ['pt'], 'pt', ['PT']);
    draft.active = true;
    expect(draftToDpdService(draft, 'pt').service).toEqual({
      active: true,
      name: { pt: 'DPD Pickup' },
      tax: 6,
      rates: {},
    });
  });

  it('reports errors as a manual method does', () => {
    const express = dpdServiceToDraft(SERVICES.EXPRESS, ['pt'], 'pt', ['PT']);
    express.names.pt = ' ';
    expect(draftToDpdService(express, 'pt')).toEqual({ errors: { 'name.pt': 'required' } });
    const pickup = dpdServiceToDraft(SERVICES.PICKUP, ['pt'], 'pt', ['PT']);
    pickup.markets = ['PT'];
    pickup.brackets = { PT: [{ upTo: '', price: 'x' }] };
    expect(draftToDpdService(pickup, 'pt')).toEqual({ errors: { 'rates.PT.0.price': 'invalid_number' } });
  });

  it('counts the active services', () => {
    expect(activeServiceCount(SERVICES)).toBe(1);
    expect(activeServiceCount(withServiceActive(SERVICES, 'PICKUP', true))).toBe(2);
    expect(activeServiceCount(withServiceActive(SERVICES, 'EXPRESS', false))).toBe(0);
    const drafts = {
      EXPRESS: dpdServiceToDraft(SERVICES.EXPRESS, ['pt'], 'pt', ['PT']),
      PICKUP: dpdServiceToDraft(SERVICES.PICKUP, ['pt'], 'pt', ['PT']),
    };
    expect(activeServiceCount(drafts)).toBe(1);
  });

  it('withServiceActive changes one service only, without mutating', () => {
    const next = withServiceActive(SERVICES, 'EXPRESS', false);
    expect(next.EXPRESS).toEqual({ ...SERVICES.EXPRESS, active: false });
    expect(next.PICKUP).toBe(SERVICES.PICKUP);
    expect(SERVICES.EXPRESS.active).toBe(true);
  });

  it('maps server errors to the form paths, first error wins', () => {
    expect(
      dpdServicesErrorMap([
        { path: 'services.EXPRESS.rates.PT.0.price', code: 'invalid_number' },
        { path: 'services.EXPRESS.rates.PT.0.price', code: 'out_of_range' },
        { path: 'services.PICKUP.tax', code: 'out_of_range' },
        { path: 'services', code: 'NO_ACTIVE_SERVICE' },
        { path: 'config.accountHome', code: 'required' },
      ])
    ).toEqual({
      'EXPRESS.rates.PT.0.price': 'invalid_number',
      'PICKUP.tax': 'out_of_range',
      services: 'NO_ACTIVE_SERVICE',
      'config.accountHome': 'required',
    });
  });
});

describe('dpd portugal translations', () => {
  const en = require('../../../admin/src/core/translations/en.json');
  const pt = require('../../../admin/src/core/translations/pt.json');
  const P = 'littlebox-strapi-suite.ecommerce.settings';
  const fields = [
    'authEndpoint',
    'expeditionEndpoint',
    'clientId',
    'username',
    'clientSecret',
    'password',
    'accountHome',
    'accountShop',
    'pickupEndpoint',
    'pickupKey',
    'senderName',
    'senderAddress',
    'senderPostalCode',
    'senderCity',
    'senderPhone',
    'senderEmail',
  ];
  it.each([
    ...fields.map((f) => `${P}.providers.dpd-portugal.fields.${f}`),
    `${P}.providers.dpd-portugal.name`,
    `${P}.providers.dpd-portugal.description`,
    `${P}.errors.NO_ACTIVE_SERVICE`,
    `${P}.dpdServices.services.EXPRESS`,
    `${P}.dpdServices.services.PICKUP`,
    `${P}.dpdServices.deactivateConfirm.text`,
  ])('%s is translated in en and pt', (key) => {
    expect(en[key]).toEqual(expect.any(String));
    expect(pt[key]).toEqual(expect.any(String));
  });

  it('uses the Portuguese labels', () => {
    expect(pt[`${P}.providers.dpd-portugal.fields.authEndpoint`]).toBe('Endpoint de autenticação');
    expect(pt[`${P}.providers.dpd-portugal.fields.senderPhone`]).toBe('Remetente: telemóvel');
  });
});

describe('dpdServiceMarkets', () => {
  it('PICKUP: only Portugal', () => {
    expect(dpdServiceMarkets('PICKUP', ['ES', 'FR', 'PT'])).toEqual(['PT']);
    expect(dpdServiceMarkets('PICKUP', ['ES'])).toEqual([]);
  });

  it('EXPRESS: every shipping country', () => {
    expect(dpdServiceMarkets('EXPRESS', ['ES', 'PT'])).toEqual(['ES', 'PT']);
  });
});
