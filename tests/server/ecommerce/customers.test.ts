import { describe, it, expect, vi } from 'vitest';
import EcommerceCustomerService from '../../../server/src/services/modules/ecommerce/customers';
import {
  EcommerceAccountError,
  EcommerceNotFoundError,
  EcommerceValidationError,
} from '../../../server/src/services/modules/ecommerce/errors';
import { createFakeDb } from './helpers/fakeDb';

const P = 'plugin::littlebox-strapi-suite.ltb-st-module-ecommerce-';
const UIDS = { customer: `${P}customer`, order: `${P}order`, auditLog: `${P}audit-log` };

function setup() {
  const db = createFakeDb(Object.values(UIDS), {
    [UIDS.customer]: { orders: [UIDS.order, 'customer'] },
  });
  const log = vi.fn(async () => {});
  const strapi: any = {
    db: { query: db.query, transaction: db.transaction },
    config: { get: () => ({ uuid: { modules: { ecommerce: UIDS } } }) },
    plugin: (id: string) =>
      id === 'i18n'
        ? {
            service: () => ({
              getDefaultLocale: async () => 'en',
              find: async () => [{ code: 'en' }, { code: 'pt-PT' }],
            }),
          }
        : { service: () => ({ log }) },
  };
  return { service: EcommerceCustomerService({ strapi }), log, ...db };
}

const input = (email: string, extra = {}) => ({ firstName: 'Ana', lastName: 'Silva', email, ...extra });

const order = (customer: number, reference: number, extra = {}) => ({
  customer,
  reference,
  createdAt: `2026-01-0${reference % 9 || 1}T10:00:00.000Z`,
  total: 1000 + reference,
  orderStatus: 'OPEN',
  paymentStatus: 'PAID',
  fulfillmentStatus: 'UNFULFILLED',
  customerSnapshot: { email: 'ana@x.pt' },
  shippingAddress: { city: `S${reference}` },
  billingAddress: { city: `B${reference}` },
  ...extra,
});

describe('EcommerceCustomerService', () => {
  it('findOrCreate normalizes the e-mail and reuses the customer', async () => {
    const { service, tables } = setup();
    const a = await service.findOrCreate(input('Ana@X.pt '));
    const b = await service.findOrCreate(input('ana@x.pt', { firstName: 'Other' }));
    expect(a).toEqual({ id: 1, created: true });
    expect(b).toEqual({ id: 1, created: false });
    expect(tables[UIDS.customer]).toHaveLength(1);
    expect(tables[UIDS.customer][0]).toMatchObject({ email: 'Ana@X.pt', emailNormalized: 'ana@x.pt', firstName: 'Ana' });
  });

  it('findOrCreate saves the order locale on a new customer', async () => {
    const { service, tables } = setup();
    await service.findOrCreate(input('a@x.pt'), { locale: 'pt-PT' });
    expect(tables[UIDS.customer][0].locale).toBe('pt-PT');
  });

  it('findOrCreate matches the locale case-insensitively and keeps the stored case', async () => {
    const { service, tables } = setup();
    await service.findOrCreate(input('a@x.pt'), { locale: ' PT-pt ' });
    expect(tables[UIDS.customer][0].locale).toBe('pt-PT');
  });

  it('findOrCreate saves the default locale for an unknown or missing locale', async () => {
    const { service, tables } = setup();
    await service.findOrCreate(input('a@x.pt'), { locale: 'xx' });
    await service.findOrCreate(input('b@x.pt'));
    expect(tables[UIDS.customer].map((c) => c.locale)).toEqual(['en', 'en']);
  });

  it('findOrCreate never changes an existing customer, but fills a missing locale once', async () => {
    const { service, tables } = setup();
    tables[UIDS.customer].push(
      { id: 1, firstName: 'A', lastName: 'A', email: 'a@x.pt', emailNormalized: 'a@x.pt', locale: 'en' },
      { id: 2, firstName: 'B', lastName: 'B', email: 'b@x.pt', emailNormalized: 'b@x.pt', locale: null }
    );
    await service.findOrCreate(input('a@x.pt'), { locale: 'pt-PT' });
    expect(tables[UIDS.customer][0]).toMatchObject({ firstName: 'A', locale: 'en' });
    expect(await service.findOrCreate(input('b@x.pt'), { locale: 'pt-pt' })).toEqual({ id: 2, created: false });
    expect(tables[UIDS.customer][1]).toMatchObject({ firstName: 'B', locale: 'pt-PT' });
    await service.findOrCreate(input('b@x.pt'), { locale: 'en' });
    expect(tables[UIDS.customer][1].locale).toBe('pt-PT');
  });

  it('findOrCreate refuses a blocked customer by normalized e-mail (CUSTOMER_BLOCKED, 403)', async () => {
    const { service, tables } = setup();
    tables[UIDS.customer].push({
      id: 1, firstName: 'F', lastName: 'B', email: 'foo@bar.com', emailNormalized: 'foo@bar.com', locale: 'en', blocked: true,
    });
    const err: any = await service.findOrCreate(input('  Foo@Bar.com ')).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(EcommerceAccountError);
    expect({ code: err.code, status: err.status }).toEqual({ code: 'CUSTOMER_BLOCKED', status: 403 });
    expect(tables[UIDS.customer]).toHaveLength(1);
  });

  it('findOrCreate creates a GUEST, unverified customer with the precomputed guest hash', async () => {
    const { service, tables } = setup();
    await service.findOrCreate(input('a@x.pt'), { guestPassword: { hash: 'GUEST-HASH', pepperVersion: 3 } });
    expect(tables[UIDS.customer][0]).toMatchObject({
      accountType: 'GUEST',
      emailVerified: false,
      blocked: false,
      passwordHash: 'GUEST-HASH',
      passwordPepperVersion: 3,
    });
  });

  it('findOrCreate without a guest hash creates the GUEST customer without one', async () => {
    const { service, tables } = setup();
    await service.findOrCreate(input('a@x.pt'), { guestPassword: null });
    expect(tables[UIDS.customer][0]).toMatchObject({ accountType: 'GUEST', emailVerified: false });
    expect(tables[UIDS.customer][0].passwordHash ?? null).toBeNull();
  });

  it('findOrCreate leaves an existing customer as is (the guest hash is unused)', async () => {
    const { service, tables } = setup();
    tables[UIDS.customer].push({
      id: 1, firstName: 'A', lastName: 'A', email: 'a@x.pt', emailNormalized: 'a@x.pt', locale: 'en',
      accountType: 'REGISTERED', passwordHash: 'REAL',
    });
    await service.findOrCreate(input('a@x.pt'), { guestPassword: { hash: 'GUEST-HASH', pepperVersion: 3 } });
    expect(tables[UIDS.customer][0]).toMatchObject({ accountType: 'REGISTERED', passwordHash: 'REAL' });
  });

  it('findOrCreate refuses an unverified storefront e-mail on a registered account (EMAIL_VERIFICATION_REQUIRED, 409)', async () => {
    const { service, tables } = setup();
    tables[UIDS.customer].push({
      id: 1, firstName: 'A', lastName: 'A', email: 'a@x.pt', emailNormalized: 'a@x.pt', locale: 'en',
      accountType: 'REGISTERED', emailVerified: true, passwordHash: 'REAL',
    });
    const err: any = await service.findOrCreate(input(' A@x.pt'), { emailVerified: false }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(EcommerceAccountError);
    expect({ code: err.code, status: err.status }).toEqual({ code: 'EMAIL_VERIFICATION_REQUIRED', status: 409 });
    // Verified by the session, or trusted (admin, undefined): the account is used.
    expect(await service.findOrCreate(input('a@x.pt'), { emailVerified: true })).toEqual({ id: 1, created: false });
    expect(await service.findOrCreate(input('a@x.pt'))).toEqual({ id: 1, created: false });
    expect(tables[UIDS.customer]).toHaveLength(1);
  });

  it('findOrCreate keeps guest behaviour for an unverified storefront e-mail (GUEST row or new)', async () => {
    const { service, tables } = setup();
    tables[UIDS.customer].push({
      id: 1, firstName: 'G', lastName: 'G', email: 'g@x.pt', emailNormalized: 'g@x.pt', locale: 'en', accountType: 'GUEST',
    });
    expect(await service.findOrCreate(input('g@x.pt'), { emailVerified: false })).toEqual({ id: 1, created: false });
    expect(await service.findOrCreate(input('new@x.pt'), { emailVerified: false })).toMatchObject({ created: true });
  });

  it('findOrCreate refuses when any duplicate row is blocked, even if only the newer one is', async () => {
    const { service, tables } = setup();
    tables[UIDS.customer].push(
      { id: 1, firstName: 'A', lastName: 'A', email: 'a@x.pt', emailNormalized: 'a@x.pt', locale: 'en', blocked: false },
      { id: 2, firstName: 'A', lastName: 'A', email: 'A@x.pt', emailNormalized: 'a@x.pt', locale: 'en', blocked: true }
    );
    const err: any = await service.findOrCreate(input('a@x.pt')).catch((e: unknown) => e);
    expect(err).toMatchObject({ code: 'CUSTOMER_BLOCKED', status: 403 });
  });

  it('isBlockedEmail matches by normalized e-mail', async () => {
    const { service, tables } = setup();
    tables[UIDS.customer].push(
      { id: 1, firstName: 'F', lastName: 'B', email: 'Foo@Bar.com', emailNormalized: 'foo@bar.com', blocked: true },
      { id: 2, firstName: 'A', lastName: 'A', email: 'a@x.pt', emailNormalized: 'a@x.pt', blocked: false }
    );
    expect(await service.isBlockedEmail('  FOO@bar.com ')).toBe(true);
    expect(await service.isBlockedEmail('a@x.pt')).toBe(false);
    expect(await service.isBlockedEmail('nobody@x.pt')).toBe(false);
  });

  it('get and list expose the customer locale', async () => {
    const { service } = setup();
    const c = await service.findOrCreate(input('a@x.pt'), { locale: 'pt-PT' });
    expect((await service.get(c.id)).locale).toBe('pt-PT');
    expect((await service.list()).results[0].locale).toBe('pt-PT');
  });

  it('findOrCreate picks the oldest of duplicates', async () => {
    const { service, tables } = setup();
    tables[UIDS.customer].push(
      { id: 5, firstName: 'B', lastName: 'B', email: 'a@x.pt', emailNormalized: 'a@x.pt' },
      { id: 2, firstName: 'A', lastName: 'A', email: 'a@x.pt', emailNormalized: 'a@x.pt' }
    );
    expect((await service.findOrCreate(input('a@x.pt'))).id).toBe(2);
  });

  it('rejects invalid input', async () => {
    const { service } = setup();
    await expect(service.findOrCreate(input('nope'))).rejects.toBeInstanceOf(EcommerceValidationError);
  });

  it('update rejects another customer\'s e-mail and audits changes', async () => {
    const { service, log } = setup();
    const a = await service.findOrCreate(input('a@x.pt'));
    const b = await service.findOrCreate(input('b@x.pt'));
    await expect(service.update(b.id, input(' A@x.pt'), 'user:1')).rejects.toMatchObject({
      errors: [{ path: 'email', code: 'duplicate_email' }],
    });
    // own e-mail (different case) is fine
    const res = await service.update(a.id, input('A@X.pt', { lastName: 'Costa' }), 'user:1');
    expect(res).toMatchObject({ lastName: 'Costa', email: 'A@X.pt' });
    expect(log).toHaveBeenCalledWith(
      expect.objectContaining({ area: 'customers', userId: 'user:1', details: { changedFields: ['lastName', 'email'] } })
    );
    await expect(service.update(a.id, input('', { firstName: '' }))).rejects.toMatchObject({
      errors: expect.arrayContaining([{ path: 'firstName', code: 'required' }, { path: 'email', code: 'required' }]),
    });
    await expect(service.update(99, input('z@x.pt'))).rejects.toBeInstanceOf(EcommerceNotFoundError);
  });

  it('update changes the language to a configured locale (stored with its case) and audits it', async () => {
    const { service, log } = setup();
    const { id } = await service.findOrCreate(input('l@x.pt'), { locale: 'en' });
    const res: any = await service.update(id, input('l@x.pt', { locale: 'PT-pt' }), 'user:1');
    expect(res.locale).toBe('pt-PT');
    expect(log).toHaveBeenLastCalledWith(
      expect.objectContaining({ action: 'customer.update', details: { changedFields: ['locale'] } })
    );
  });

  it('update refuses a language the backend does not have, and keeps it when absent', async () => {
    const { service } = setup();
    const { id } = await service.findOrCreate(input('m@x.pt'), { locale: 'pt-PT' });
    await expect(service.update(id, input('m@x.pt', { locale: 'xx' }))).rejects.toMatchObject({
      errors: [{ path: 'locale', code: 'invalid_locale' }],
    });
    const res: any = await service.update(id, input('m@x.pt', { lastName: 'Lima' }));
    expect(res.locale).toBe('pt-PT');
  });

  it('Review Focus 5: update keeps order snapshots and search finds the new e-mail', async () => {
    const { service, tables } = setup();
    const c = await service.findOrCreate(input('old@x.pt'));
    tables[UIDS.order].push({ id: 1, ...order(c.id, 1001, { customerSnapshot: { email: 'old@x.pt' } }) });
    await service.update(c.id, input('new@x.pt'), 'user:1');
    expect(tables[UIDS.order][0].customerSnapshot).toEqual({ email: 'old@x.pt' });
    expect((await service.list({ search: 'NEW@' })).results.map((r) => r.id)).toEqual([c.id]);
    expect((await service.list({ search: 'old@' })).results).toHaveLength(0);
  });

  it('list paginates 60 customers, newest first, with orders count', async () => {
    const { service, tables } = setup();
    for (let i = 1; i <= 60; i++) await service.findOrCreate({ firstName: 'N', lastName: 'L', email: `u${i}@x.pt` });
    tables[UIDS.order].push({ id: 1, ...order(60, 1001) }, { id: 2, ...order(60, 1002) });
    const p1 = await service.list({ page: 1 });
    expect(p1.results).toHaveLength(50);
    expect(p1.results[0]).toMatchObject({ id: 60, ordersCount: 2 });
    expect(p1.results[1].ordersCount).toBe(0);
    expect(p1.pagination).toEqual({ page: 1, pageSize: 50, total: 60, pageCount: 2 });
    const p2 = await service.list({ page: 2 });
    expect(p2.results.map((r) => r.id)).toEqual([10, 9, 8, 7, 6, 5, 4, 3, 2, 1]);
  });

  it('get returns the customer or throws', async () => {
    const { service } = setup();
    const c = await service.findOrCreate(input('a@x.pt', { phone: '123' }));
    expect(await service.get(c.id)).toMatchObject({ email: 'a@x.pt', phone: '123' });
    await expect(service.get(9)).rejects.toBeInstanceOf(EcommerceNotFoundError);
  });

  it('listOrders searches by reference with or without #', async () => {
    const { service, tables } = setup();
    tables[UIDS.order].push(
      { id: 1, ...order(1, 1001) },
      { id: 2, ...order(1, 1002) },
      { id: 3, ...order(2, 1003) }
    );
    const all = await service.listOrders(1, {});
    expect(all.results.map((r) => r.reference)).toEqual([1002, 1001]);
    expect(all.results[0]).toEqual({
      id: 2, reference: 1002, createdAt: expect.any(String), total: 2002, currency: 'EUR',
      orderStatus: 'OPEN', paymentStatus: 'PAID', fulfillmentStatus: 'UNFULFILLED',
    });
    tables[UIDS.order][1].currency = 'USD';
    expect((await service.listOrders(1, {})).results[0].currency).toBe('USD');
    expect((await service.listOrders(1, { search: '#1001' })).results.map((r) => r.id)).toEqual([1]);
    expect((await service.listOrders(1, { search: '1001' })).results.map((r) => r.id)).toEqual([1]);
    expect((await service.listOrders(1, { search: '1003' })).results).toHaveLength(0);
    expect((await service.listOrders(1, { search: 'abc' })).results).toHaveLength(0);
  });

  it('lastOrderAddresses returns the latest order addresses or null', async () => {
    const { service, tables } = setup();
    expect(await service.lastOrderAddresses(1)).toBeNull();
    tables[UIDS.order].push({ id: 1, ...order(1, 1001) }, { id: 2, ...order(1, 1002) });
    expect(await service.lastOrderAddresses(1)).toEqual({
      shippingAddress: { city: 'S1002' },
      billingAddress: { city: 'B1002' },
    });
  });

  it('lastOrderAddresses gives the customer address, not the pickup point, for a pickup order', async () => {
    const { service, tables } = setup();
    tables[UIDS.order].push({
      id: 1,
      ...order(1, 1001),
      pickupPoint: { id: 'P1', name: 'Loja', customerAddress: { city: 'Casa' } },
    });
    expect(await service.lastOrderAddresses(1)).toEqual({
      shippingAddress: { city: 'Casa' },
      billingAddress: { city: 'B1001' },
    });
  });
});
