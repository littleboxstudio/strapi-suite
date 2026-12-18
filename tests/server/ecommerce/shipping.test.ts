import { describe, it, expect, vi, beforeEach } from 'vitest';
import EcommerceShippingService, {
  __resetCarrierQuotersForTests,
  getCarrierAdapter,
  registerCarrierAdapter,
  registerCarrierQuoter,
} from '../../../server/src/services/modules/ecommerce/shipping';

const method = (id: number, rates: Record<string, { upTo: number; price: number }[]>, extra = {}) => ({
  id, name: { pt: `M${id}`, en: `M${id}en` }, rates, tax: 23, active: true, position: id, ...extra,
});

const FLAT = (price: number) => [{ upTo: 1000, price }];
/** The runtime of a carrier serving PT. */
const RUNTIME = { config: { countries: ['PT'] }, secrets: {}, active: true };
type Country = { country: string; active: boolean; zones: string[] };
const toCountries = (list: (string | Country)[]): Country[] =>
  list.map((c) => (typeof c === 'string' ? { country: c, active: true, zones: [] } : c));

let lastWarn: ReturnType<typeof vi.fn>;
function setup(
  opts: {
    carriers?: string[];
    methods?: any[];
    countries?: (string | Country)[];
    currency?: string;
    runtime?: (id: string) => any;
  } = {}
) {
  const settings = {
    listManualMethods: async () => opts.methods ?? [],
    getStoreSettings: async () => ({ shippingCountries: toCountries(opts.countries ?? ['PT', 'ES', 'FR']), currency: opts.currency }),
    getActiveProviders: async () => opts.carriers ?? ['manual'],
    getRuntime: async (id: string) => (opts.runtime ? opts.runtime(id) : RUNTIME),
  };
  const warn = vi.fn();
  lastWarn = warn;
  const strapi: any = {
    log: { warn },
    plugin: (id: string) =>
      id === 'i18n'
        ? { service: () => ({ getDefaultLocale: async () => 'pt' }) }
        : { service: () => settings },
  };
  return EcommerceShippingService({ strapi });
}

const item = (weight: number, quantity = 1) => ({ variantId: 1, quantity, weight, width: 0, height: 0, depth: 0 });
const req = (country = 'PT', items: any[] = []) => ({ country, items, subtotal: 1000, locale: 'en' });

beforeEach(() => __resetCarrierQuotersForTests());

describe('EcommerceShippingService', () => {
  it('a manual method is priced by the order weight in the country brackets', async () => {
    const s = setup({
      methods: [method(1, { PT: [{ upTo: 1, price: 300 }, { upTo: 5, price: 1000 }] }), method(3, { PT: FLAT(100) }, { active: false })],
    });
    const light = await s.quote(req('PT', [item(0.4, 2)]));
    expect(light.options.map((o) => o.serviceId)).toEqual(['1']);
    expect(light.options[0]).toMatchObject({ providerId: 'manual', name: 'M1en', price: 300, tax: 23 });
    expect((await s.quote(req('PT', [item(3)]))).options[0].price).toBe(1000);
    expect(await s.quote(req('PT', [item(6)]))).toEqual({ options: [], failures: [], hint: null });
  });

  it('a manual method without brackets for the country is not offered', async () => {
    const s = setup({ methods: [method(1, { PT: FLAT(500) })] });
    expect(await s.quote(req('ES', [item(0.5)]))).toEqual({ options: [], failures: [], hint: null });
  });

  it('ignores stored rates that are not brackets (old zone shape)', async () => {
    const s = setup({ methods: [{ ...method(1, {}), rates: { PT: 500, '1': 300 } }] });
    expect(await s.quote(req('PT', [item(0.5)]))).toEqual({ options: [], failures: [], hint: null });
  });

  it('a country outside the shipping countries has no options, even with a carrier serving it', async () => {
    const s = setup({
      carriers: ['manual', 'ctt'],
      methods: [method(1, { DE: FLAT(500) })],
      runtime: () => ({ config: { countries: ['DE'] }, secrets: {}, active: true }),
    });
    const quoter = vi.fn(async () => []);
    s.registerCarrierQuoter('ctt', quoter);
    expect(await s.quote(req('DE'))).toEqual({ options: [], failures: [], hint: null });
    expect(quoter).not.toHaveBeenCalled();
  });

  it('a carrier is only asked for the countries in its configuration', async () => {
    const s = setup({ carriers: ['ctt'], runtime: () => ({ config: { countries: ['ES'] }, secrets: {}, active: true }) });
    const quoter = vi.fn(async () => []);
    s.registerCarrierQuoter('ctt', quoter);
    expect(await s.quote(req('PT'))).toEqual({ options: [], failures: [], hint: null });
    expect(quoter).not.toHaveBeenCalled();
    await s.quote(req('ES'));
    expect(quoter).toHaveBeenCalledTimes(1);
    expect((quoter.mock.calls[0] as any)[0]).toMatchObject({ country: 'ES' });
    expect((quoter.mock.calls[0] as any)[0]).not.toHaveProperty('zoneId');
  });

  it('a carrier without countries in its configuration is never asked and does not fail', async () => {
    const s = setup({ carriers: ['ctt'], runtime: () => ({ config: {}, secrets: {}, active: true }) });
    const quoter = vi.fn(async () => []);
    s.registerCarrierQuoter('ctt', quoter);
    expect(await s.quote(req('PT'))).toEqual({ options: [], failures: [], hint: null });
    expect(quoter).not.toHaveBeenCalled();
  });

  it('falls back to the default locale and ignores manual when inactive', async () => {
    const s = setup({ methods: [method(1, { PT: FLAT(1) }, { name: { pt: 'Só PT' } })] });
    expect((await s.quote(req())).options[0].name).toBe('Só PT');
    const off = setup({ carriers: [], methods: [method(1, { PT: FLAT(1) })] });
    expect((await off.quote(req())).options).toEqual([]);
  });

  it('a failing carrier does not hide manual methods', async () => {
    const s = setup({ carriers: ['manual', 'ctt'], methods: [method(1, { PT: FLAT(500) })] });
    s.registerCarrierQuoter('ctt', async () => {
      throw Object.assign(new Error('x'), { code: 'UNREACHABLE' });
    });
    const r = await s.quote(req());
    expect(r.options).toHaveLength(1);
    expect(r.failures).toEqual([{ providerId: 'ctt', code: 'UNREACHABLE' }]);
  });

  it('merges carrier options and sorts by price then name', async () => {
    const s = setup({ carriers: ['manual', 'ctt'], methods: [method(1, { PT: FLAT(500) }), method(2, { PT: FLAT(500) }, { name: { pt: 'A', en: 'A' } })] });
    s.registerCarrierQuoter('ctt', async () => [{ providerId: 'ctt', serviceId: 'e', name: 'Exp', price: 300, tax: 23 }]);
    const { options } = await s.quote(req());
    expect(options.map((o) => `${o.providerId}:${o.serviceId}`)).toEqual(['ctt:e', 'manual:2', 'manual:1']);
  });

  it('hands the adapter an explicit 8 s timeout', async () => {
    const s = setup({ carriers: ['ctt'] });
    const quoter = vi.fn(async () => []);
    s.registerCarrierQuoter('ctt', quoter);
    await s.quote(req());
    expect(quoter).toHaveBeenCalledWith(
      expect.objectContaining({ ...req(), defaultLocale: 'pt', countries: toCountries(['PT', 'ES', 'FR']) }),
      { config: { countries: ['PT'] }, secrets: {} },
      { timeoutMs: 8000 }
    );
  });

  it('findOption returns the option or null', async () => {
    const s = setup({ methods: [method(1, { PT: FLAT(500) })] });
    expect(await s.findOption(req(), 'manual', '1')).toMatchObject({ price: 500 });
    expect(await s.findOption(req(), 'manual', '99')).toBeNull();
    expect(await s.findOption(req('ES'), 'manual', '1')).toBeNull();
  });

  describe('hardened quotes', () => {
    const good = (over = {}) => ({ providerId: 'ctt', serviceId: 'e', name: 'Exp', price: 300, tax: 23, ...over });

    it('times out a never-resolving quoter after 8 s and keeps manual methods', async () => {
      vi.useFakeTimers();
      try {
        const s = setup({ carriers: ['manual', 'ctt'], methods: [method(1, { PT: FLAT(500) })] });
        s.registerCarrierQuoter('ctt', () => new Promise(() => undefined));
        const p = s.quote(req());
        await vi.advanceTimersByTimeAsync(8000);
        const r = await p;
        expect(r.failures).toEqual([{ providerId: 'ctt', code: 'TIMEOUT' }]);
        expect(r.options.map((o) => o.providerId)).toEqual(['manual']);
      } finally {
        vi.useRealTimers();
      }
    });

    it('discards invalid options with INVALID_QUOTE and keeps valid ones', async () => {
      const s = setup({ carriers: ['ctt'] });
      s.registerCarrierQuoter('ctt', async () => [
        good({ serviceId: 'ok' }),
        good({ serviceId: 'a', price: 12.5 }),
        good({ serviceId: 'b', price: -1 }),
        good({ serviceId: 'c', name: '' }),
        good({ serviceId: '' }),
        good({ serviceId: 'd', tax: 101 }),
      ]);
      const r = await s.quote(req());
      expect(r.options.map((o) => o.serviceId)).toEqual(['ok']);
      expect(r.failures).toEqual([{ providerId: 'ctt', code: 'INVALID_QUOTE' }]);
    });

    it('non-array result gives INVALID_QUOTE', async () => {
      const s = setup({ carriers: ['ctt'] });
      s.registerCarrierQuoter('ctt', (async () => ({ nope: true })) as any);
      expect(await s.quote(req())).toEqual({ options: [], failures: [{ providerId: 'ctt', code: 'INVALID_QUOTE' }], hint: null });
    });

    it('rejects NaN and Infinity prices', async () => {
      const s = setup({ carriers: ['ctt'] });
      s.registerCarrierQuoter('ctt', async () => [good({ price: NaN }), good({ serviceId: 'i', price: Infinity }), good({ serviceId: 'ok' })]);
      const r = await s.quote(req());
      expect(r.options.map((o) => o.serviceId)).toEqual(['ok']);
      expect(r.failures).toEqual([{ providerId: 'ctt', code: 'INVALID_QUOTE' }]);
    });

    it('sanitises adapter error codes', async () => {
      const s = setup({ carriers: ['ctt', 'dpd'] });
      s.registerCarrierQuoter('ctt', async () => { throw Object.assign(new Error('x'), { code: 'bad code https://x' }); });
      s.registerCarrierQuoter('dpd', async () => { throw Object.assign(new Error('x'), { code: 'RATE_LIMITED' }); });
      expect((await s.quote(req())).failures).toEqual([
        { providerId: 'ctt', code: 'QUOTE_FAILED' },
        { providerId: 'dpd', code: 'RATE_LIMITED' },
      ]);
    });

    it('getRuntime is bounded by the timeout and failure order follows carrier order', async () => {
      vi.useFakeTimers();
      try {
        const s = setup({
          carriers: ['a', 'b'],
          runtime: (id) => (id === 'a' ? new Promise(() => undefined) : RUNTIME),
        });
        s.registerCarrierQuoter('a', async () => []);
        s.registerCarrierQuoter('b', async () => { throw Object.assign(new Error('x'), { code: 'UNREACHABLE' }); });
        const p = s.quote(req());
        await vi.advanceTimersByTimeAsync(8000);
        expect((await p).failures).toEqual([
          { providerId: 'a', code: 'TIMEOUT' },
          { providerId: 'b', code: 'UNREACHABLE' },
        ]);
      } finally {
        vi.useRealTimers();
      }
    });

    it('keeps only known fields and validates estimatedDays', async () => {
      const s = setup({ carriers: ['ctt'] });
      s.registerCarrierQuoter('ctt', async () => [
        good({ serviceId: 'a', estimatedDays: 2, extra: 'x' }),
        good({ serviceId: 'b', estimatedDays: -1 }),
        good({ serviceId: 'c', estimatedDays: 1.5 }),
      ]);
      const r = await s.quote(req());
      expect(r.options).toEqual([{ providerId: 'ctt', serviceId: 'a', name: 'Exp', price: 300, tax: 23, estimatedDays: 2 }]);
      expect(r.failures).toEqual([{ providerId: 'ctt', code: 'INVALID_QUOTE' }]);
    });

    it('forces providerId to the real id', async () => {
      const s = setup({ carriers: ['ctt'] });
      s.registerCarrierQuoter('ctt', async () => [good({ providerId: 'other' })]);
      expect((await s.quote(req())).options[0].providerId).toBe('ctt');
    });

    it('active carrier without adapter or runtime fails NOT_CONFIGURED', async () => {
      const s = setup({ carriers: ['manual', 'nope', 'ctt'], runtime: (id) => (id === 'ctt' ? null : RUNTIME) });
      registerCarrierAdapter('ctt', { quote: async () => [] });
      const r = await s.quote(req());
      expect(r.failures).toEqual([
        { providerId: 'nope', code: 'NOT_CONFIGURED' },
        { providerId: 'ctt', code: 'NOT_CONFIGURED' },
      ]);
    });

    it('an adapter without quote is ignored', async () => {
      const s = setup({ carriers: ['x'] });
      registerCarrierAdapter('x', { track: async () => [] });
      expect(await s.quote(req())).toEqual({ options: [], failures: [], hint: null });
    });

    it('CTT without any service rate adds no option and no failure; manual methods remain', async () => {
      const s = setup({ carriers: ['manual', 'ctt-expresso'], methods: [method(1, { PT: FLAT(500) })] });
      const r = await s.quote(req());
      expect(r.failures).toEqual([]);
      expect(r.options).toHaveLength(1);
    });

    it('logs only id and code, never the error message', async () => {
      const s = setup({ carriers: ['ctt'] });
      s.registerCarrierQuoter('ctt', async () => {
        throw Object.assign(new Error('SECRET-MESSAGE https://x'), { code: 'UNREACHABLE' });
      });
      await s.quote(req());
      const logged = JSON.stringify(lastWarn.mock.calls);
      expect(logged).toContain('ctt');
      expect(logged).toContain('UNREACHABLE');
      expect(logged).not.toContain('SECRET-MESSAGE');
    });
  });

  describe('carrierFor and registry', () => {
    it('rejects inactive, runtime-less and adapter-less carriers', async () => {
      registerCarrierAdapter('a', { quote: async () => [] });
      const inactive = setup({ runtime: () => ({ config: {}, secrets: {}, active: false }) });
      await expect(inactive.carrierFor('a')).rejects.toMatchObject({ code: 'CARRIER_NOT_CONFIGURED' });
      const noRt = setup({ runtime: () => null });
      await expect(noRt.carrierFor('a')).rejects.toMatchObject({ code: 'CARRIER_NOT_CONFIGURED' });
      await expect(setup().carrierFor('zzz')).rejects.toMatchObject({ code: 'CARRIER_NOT_CONFIGURED' });
    });

    it('returns adapter and runtime for an active carrier; missing method is the caller concern', async () => {
      const adapter = { quote: async () => [] };
      registerCarrierAdapter('a', adapter);
      const r = await setup().carrierFor('a');
      expect(r.adapter).toMatchObject(adapter);
      expect(r.runtime).toEqual({ config: { countries: ['PT'] }, secrets: {} });
    });

    it('registerCarrierAdapter merges; registerCarrierQuoter is a quote shortcut', () => {
      const track = async () => [];
      const quote = async () => [];
      registerCarrierAdapter('m', { track });
      registerCarrierAdapter('m', { quote });
      expect(getCarrierAdapter('m')).toEqual({ track, quote });
      registerCarrierQuoter('q', quote);
      expect(getCarrierAdapter('q')).toEqual({ quote });
    });

    it('reset restores only the origin CTT adapter', async () => {
      registerCarrierAdapter('m', { quote: async () => [] });
      __resetCarrierQuotersForTests();
      expect(getCarrierAdapter('m')).toBeUndefined();
      const ctt = getCarrierAdapter('ctt-expresso')!;
      expect(ctt.deduplicatesByReference).toBe(false);
      expect(ctt.cancelShipment).toBeUndefined();
      // Tracking is implemented (Task 7): without credentials it refuses before any call.
      await expect(ctt.track!({ externalId: '1', trackingCode: null }, { config: {}, secrets: {} })).rejects.toMatchObject({ code: 'CARRIER_NOT_CONFIGURED' });
    });
  });
  describe('zones', () => {
    const PT_ISL: Country = { country: 'PT', active: true, zones: ['PT-MADEIRA', 'PT-AZORES'] };
    const flat = (price: number) => [{ upTo: null, price }];
    // The owner's example: CTT Standard and DHL Express, each resolved on its own.
    const standard = method(1, {
      PT: { base: flat(590), zones: { 'PT-MADEIRA': { mode: 'CUSTOM', brackets: flat(990) }, 'PT-AZORES': { mode: 'CUSTOM', brackets: flat(1290) } } },
      ES: flat(890),
    } as any);
    const express = method(2, {
      PT: { base: flat(990), zones: { 'PT-MADEIRA': { mode: 'CUSTOM', brackets: flat(1990) }, 'PT-AZORES': { mode: 'OFF' } } },
    } as any);
    const at = (postalCode: string | undefined, country = 'PT') => ({ ...req(country, [item(0.5)]), postalCode });
    const prices = async (s: ReturnType<typeof setup>, postal: string | undefined, country = 'PT') =>
      (await s.quote(at(postal, country))).options.map((o) => [o.serviceId, o.price]);

    it('the mainland gets the base, Madeira and the Azores their own rates; an unavailable zone drops the method', async () => {
      const s = setup({ countries: [PT_ISL, 'ES'], methods: [standard, express] });
      expect(await prices(s, '1000-001')).toEqual([['1', 590], ['2', 990]]);
      expect(await prices(s, '9000-001')).toEqual([['1', 990], ['2', 1990]]);
      expect(await prices(s, '9500-001')).toEqual([['1', 1290]]);
      expect(await prices(s, '28001', 'ES')).toEqual([['1', 890]]);
    });

    it('without the zones configured, an island postcode gets the base', async () => {
      const s = setup({ countries: ['PT'], methods: [standard, express] });
      expect(await prices(s, '9000-001')).toEqual([['1', 590], ['2', 990]]);
    });

    it('a zone-dependent method needs the postal code: the quote says so and lists the others', async () => {
      const plain = method(3, { PT: flat(450) });
      const s = setup({ countries: [PT_ISL], methods: [standard, plain] });
      const missing = await s.quote(at(undefined));
      expect(missing.options.map((o) => o.serviceId)).toEqual(['3']);
      expect(missing.hint).toBe('POSTAL_CODE_REQUIRED');
      const invalid = await s.quote(at('9000'));
      expect(invalid.options.map((o) => o.serviceId)).toEqual(['3']);
      expect(invalid.hint).toBe('POSTAL_CODE_INVALID');
      expect((await s.quote(at('9000-001'))).hint).toBeNull();
    });

    it('no hint from a carrier that could not serve the address anyway (store pickup without stores there)', async () => {
      const storePickup = {
        rates: { PT: { base: null, zones: { 'PT-MADEIRA': { mode: 'CUSTOM', brackets: flat(0) } } } },
        stores: {},
      };
      const s = setup({
        carriers: ['store-pickup'],
        countries: [PT_ISL],
        runtime: () => ({ config: { storePickup }, secrets: {}, active: true }),
      });
      expect((await s.quote(at(undefined))).hint).toBeNull();
    });

    it('an inactive country has no options', async () => {
      const s = setup({ countries: [{ ...PT_ISL, active: false }], methods: [standard] });
      expect(await s.quote(at('1000-001'))).toEqual({ options: [], failures: [], hint: null });
    });

    it('the carrier request carries the destination (country, effective zone) and the shipping countries', async () => {
      const s = setup({ carriers: ['ctt'], countries: [PT_ISL] });
      const quoter = vi.fn(async () => []);
      s.registerCarrierQuoter('ctt', quoter);
      await s.quote(at('9000-001'));
      const sent = (quoter.mock.calls[0] as any)[0];
      expect(sent).toMatchObject({ country: 'PT', postalCode: '9000-001', destination: { country: 'PT', effectiveZone: 'PT-MADEIRA' } });
      expect(sent.countries).toEqual([PT_ISL]);
      expect(sent).not.toHaveProperty('market');
    });

    it('servesDestination: a rate for the address zone, whatever the weight', async () => {
      const s = setup({ countries: [PT_ISL, 'ES'], methods: [standard, express] });
      expect(await s.servesDestination('manual', '2', 'PT', '9000-001')).toBe(true);
      expect(await s.servesDestination('manual', '2', 'PT', '9500-001')).toBe(false);
      expect(await s.servesDestination('manual', '2', 'ES', '28001')).toBe(false);
      expect(await s.servesDestination('manual', '1', 'ES', '28001')).toBe(true);
      expect(await s.servesDestination('manual', '99', 'PT', '1000-001')).toBe(false);
      expect(await s.servesDestination('manual', '1', 'DE', '10115')).toBe(false);
    });

    it('servedCountries returns the countries a method has rates for, inside the shipping countries', async () => {
      const s = setup({ countries: [PT_ISL], methods: [standard] });
      expect(await s.servedCountries('manual', '1')).toEqual(['PT']);
    });
  });

  describe('store pickup', () => {
    const point = (id: string, over: Record<string, unknown> = {}) => ({
      id, name: 'Loja', address: 'Rua A 1', address2: null, postalCode: '1000-001', city: 'Lisboa', country: 'PT', ...over,
    });
    const quoteWith = async (providerId: string, pickupPoints: unknown) => {
      registerCarrierAdapter(providerId, {
        quote: async () => [{ serviceId: 'STORE', name: 'S', price: 0, tax: 23, requiresPickupPoint: true, pickupPoints }] as any,
      });
      const served = {
        countries: ['PT'],
        storePickup: {
          rates: { PT: FLAT(0) },
          stores: { PT: [{ id: 'st_aaaaaaaaaa', name: 'L', address: 'A', postalCode: '1000-001', city: 'Lisboa' }] },
        },
      };
      const runtime = () => ({ config: served, secrets: {}, active: true });
      return setup({ carriers: [providerId], runtime }).quote(req('PT', [item(0.5)]));
    };

    it('pickOption keeps pickupPoints only for store-pickup and only public fields, at most 100', async () => {
      const many = Array.from({ length: 120 }, (_, i) => point(`st_${i}`, { secret: 'x', openingHours: [] }));
      const valid = [point('a'), point('b', { address2: 'Loja 2' }), { ...point('c'), name: 5 }, { ...point('d'), address2: undefined }, null];
      const { options } = await quoteWith('store-pickup', valid);
      expect(options[0].pickupPoints).toEqual([point('a'), point('b', { address2: 'Loja 2' })]);
      const capped = (await quoteWith('store-pickup', many)).options[0].pickupPoints!;
      expect(capped).toHaveLength(100);
      expect(Object.keys(capped[0]).sort()).toEqual(
        ['address', 'address2', 'city', 'country', 'id', 'name', 'postalCode']
      );
      expect((await quoteWith('other', [point('a')])).options[0].pickupPoints).toBeUndefined();
    });

    it('a store-pickup option without valid pickup points is dropped', async () => {
      for (const bad of [undefined, 'x', [], [null, { ...point('a'), name: 5 }]]) {
        expect((await quoteWith('store-pickup', bad)).options).toEqual([]);
      }
    });

    it('served countries of store-pickup come from storePickupServedCountries', async () => {
      const stores = { PT: [{ id: 'st_aaaaaaaaaa', name: 'L', address: 'A', postalCode: '1000-001', city: 'Lisboa' }], ES: [] };
      const runtime = () => ({
        config: { storePickup: { rates: { PT: FLAT(0), ES: FLAT(0), FR: FLAT(0) }, stores } },
        secrets: {},
        active: true,
      });
      const s = setup({ carriers: ['store-pickup'], runtime });
      expect(await s.servedCountries('store-pickup', 'STORE')).toEqual(['PT']);
      expect((await s.quote(req('ES', [item(0.5)]))).options).toEqual([]);
      expect((await s.quote(req('PT', [item(0.5)]))).options).toHaveLength(1);
    });

    it('carrierFor forShipment returns store-pickup while inactive', async () => {
      const runtime = () => ({ config: {}, secrets: {}, active: false });
      const s = setup({ runtime });
      await expect(s.carrierFor('store-pickup')).rejects.toMatchObject({ code: 'CARRIER_NOT_CONFIGURED' });
      const r = await s.carrierFor('store-pickup', { forShipment: true });
      expect(r.adapter.createShipment).toBeUndefined();
      await expect(s.carrierFor('ctt-expresso', { forShipment: true })).rejects.toMatchObject({ code: 'CARRIER_NOT_CONFIGURED' });
    });
  });

  describe('servedCountries', () => {
    it('a manual method serves the countries of its rates (active or not) inside the shipping countries', async () => {
      const s = setup({
        countries: ['PT'],
        methods: [method(1, { PT: FLAT(300), ES: FLAT(300) }, { active: false })],
      });
      expect(await s.servedCountries('manual', '1')).toEqual(['PT']);
      expect(await s.servedCountries('manual', '99')).toEqual([]);
    });

    it('a carrier serves its configured countries inside the shipping countries', async () => {
      const runtime = () => ({ config: { countries: ['PT', 'ES', 'DE'] }, secrets: {}, active: true });
      const both = setup({ carriers: ['ctt'], runtime, countries: ['PT', 'ES'] });
      expect((await both.servedCountries('ctt', 'x')).sort()).toEqual(['ES', 'PT']);
      const one = setup({ carriers: ['ctt'], runtime, countries: ['PT'] });
      expect(await one.servedCountries('ctt', 'x')).toEqual(['PT']);
      const none = setup({ carriers: ['ctt'], runtime: () => null });
      expect(await none.servedCountries('ctt', 'x')).toEqual([]);
    });
  });
});

describe('shippableCountries', () => {
  it('a country is shippable with an active manual method that has a rate for it', async () => {
    const s = setup({
      countries: ['PT', 'ES', 'FR'],
      methods: [method(1, { PT: FLAT(300) }), method(2, { ES: FLAT(300) }, { active: false }), { ...method(3, {}), rates: { FR: 500 } }],
    });
    expect(await s.shippableCountries()).toEqual(['PT']);
  });

  it('a method that only marks zones unavailable ships nowhere; one with a specific zone rate ships', async () => {
    const PT_ISL = { country: 'PT', active: true, zones: ['PT-MADEIRA'] };
    const off = setup({ countries: [PT_ISL], methods: [method(1, { PT: { base: null, zones: { 'PT-MADEIRA': { mode: 'OFF' } } } } as any)] });
    expect(await off.shippableCountries()).toEqual([]);
    const only = setup({
      countries: [PT_ISL],
      methods: [method(1, { PT: { base: null, zones: { 'PT-MADEIRA': { mode: 'CUSTOM', brackets: FLAT(1) } } } } as any)],
    });
    expect(await only.shippableCountries()).toEqual(['PT']);
  });

  it('manual methods count only while the manual provider is active', async () => {
    const s = setup({ carriers: [], methods: [method(1, { PT: FLAT(300) })] });
    expect(await s.shippableCountries()).toEqual([]);
  });

  it('an active carrier makes its served countries shippable, inside the shipping countries', async () => {
    const s = setup({
      carriers: ['ctt'],
      countries: ['PT', 'ES'],
      runtime: () => ({ config: { countries: ['ES', 'DE'] }, secrets: {}, active: true }),
    });
    s.registerCarrierQuoter('ctt', vi.fn(async () => []));
    expect(await s.shippableCountries()).toEqual(['ES']);
  });

  it('an inactive carrier, or one that cannot quote, ships nowhere', async () => {
    const inactive = setup({
      carriers: ['ctt'],
      runtime: () => ({ config: { countries: ['PT'] }, secrets: {}, active: false }),
    });
    inactive.registerCarrierQuoter('ctt', vi.fn(async () => []));
    expect(await inactive.shippableCountries()).toEqual([]);

    const noQuote = setup({ carriers: ['x'] });
    noQuote.registerCarrierAdapter('x', { track: async () => [] } as any);
    expect(await noQuote.shippableCountries()).toEqual([]);
  });

  it('keeps the order of the shipping countries and skips inactive ones', async () => {
    const s = setup({
      countries: ['FR', 'PT', { country: 'ES', active: false, zones: [] }],
      methods: [method(1, { PT: FLAT(1), FR: FLAT(1), ES: FLAT(1) })],
    });
    expect(await s.shippableCountries()).toEqual(['FR', 'PT']);
  });
});

describe('storefrontCountries', () => {
  it('answers the active countries with their shipping flag, in the locale, and the currency', async () => {
    const s = setup({
      countries: ['PT', 'ES', { country: 'FR', active: false, zones: [] }],
      methods: [method(1, { PT: FLAT(300) })],
    });
    expect(await s.storefrontCountries('en')).toEqual({
      countries: [
        { code: 'PT', name: 'Portugal', shipping: true },
        { code: 'ES', name: 'Spain', shipping: false },
      ],
      currency: 'EUR',
    });
  });

  it('says the store currency, the one the storefront prices are in', async () => {
    const s = setup({ countries: ['PT'], currency: 'GBP' });
    expect((await s.storefrontCountries('en')).currency).toBe('GBP');
  });
});
