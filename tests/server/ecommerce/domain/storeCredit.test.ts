import { describe, it, expect } from 'vitest';
import {
  generateStoreCreditCode,
  toPublicStoreCreditError,
  storeCreditUsable,
} from '../../../../server/src/services/modules/ecommerce/domain/storeCredit';

describe('generateStoreCreditCode', () => {
  it('matches the format', () => {
    const random = (n: number) => Buffer.from(Array.from({ length: n }, (_, i) => i * 37 + 11));
    expect(generateStoreCreditCode(random)).toMatch(/^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
  });
  it('maps bytes with byte % 32', () => {
    const random = (n: number) => Buffer.alloc(n, 0);
    expect(generateStoreCreditCode(random)).toBe('AAAA-AAAA-AAAA');
    const r2 = (n: number) => Buffer.alloc(n, 255);
    expect(generateStoreCreditCode(r2)).toBe('9999-9999-9999');
  });
});

describe('storeCreditUsable', () => {
  const now = new Date('2026-06-01T00:00:00Z');
  const base = { status: 'ACTIVE', balance: 1000, expiresAt: null as any, emailNormalized: 'a@b.pt' };
  it('ok', () => {
    expect(storeCreditUsable(base, ' A@B.pt ', now)).toEqual({ ok: true });
  });
  it('currency: only usable in the currency it was issued in (EUR when unset)', () => {
    expect(storeCreditUsable({ ...base, currency: 'EUR' }, 'a@b.pt', now, 'USD')).toEqual({
      ok: false,
      code: 'STORE_CREDIT_CURRENCY_MISMATCH',
    });
    expect(storeCreditUsable(base, 'a@b.pt', now, 'GBP')).toEqual({
      ok: false,
      code: 'STORE_CREDIT_CURRENCY_MISMATCH',
    });
    expect(storeCreditUsable(base, 'a@b.pt', now, 'EUR')).toEqual({ ok: true });
    expect(storeCreditUsable({ ...base, currency: 'USD' }, 'a@b.pt', now, 'USD')).toEqual({ ok: true });
    // The e-mail is still checked first: a wrong e-mail never learns the currency.
    expect(storeCreditUsable({ ...base, currency: 'USD' }, 'x@b.pt', now, 'EUR')).toEqual({
      ok: false,
      code: 'STORE_CREDIT_EMAIL_MISMATCH',
    });
  });
  it('email mismatch', () => {
    expect(storeCreditUsable(base, 'x@b.pt', now)).toEqual({ ok: false, code: 'STORE_CREDIT_EMAIL_MISMATCH' });
  });
  it('expired', () => {
    expect(storeCreditUsable({ ...base, expiresAt: '2026-05-31T00:00:00Z' }, 'a@b.pt', now)).toEqual({
      ok: false,
      code: 'STORE_CREDIT_EXPIRED',
    });
    expect(storeCreditUsable({ ...base, expiresAt: '2026-07-01T00:00:00Z' }, 'a@b.pt', now)).toEqual({ ok: true });
  });
  it('empty', () => {
    expect(storeCreditUsable({ ...base, balance: 0 }, 'a@b.pt', now)).toEqual({
      ok: false,
      code: 'STORE_CREDIT_EMPTY',
    });
  });
  it('void', () => {
    expect(storeCreditUsable({ ...base, status: 'VOID' }, 'a@b.pt', now)).toEqual({
      ok: false,
      code: 'STORE_CREDIT_VOID',
    });
  });
  it('reports email mismatch before void, expired or empty', () => {
    const bad = [
      { ...base, status: 'VOID' },
      { ...base, expiresAt: '2026-01-01T00:00:00Z' },
      { ...base, balance: 0 },
    ];
    for (const c of bad) {
      expect(storeCreditUsable(c, 'x@b.pt', now)).toEqual({ ok: false, code: 'STORE_CREDIT_EMAIL_MISMATCH' });
    }
  });
  it('is expired at exactly now', () => {
    expect(storeCreditUsable({ ...base, expiresAt: now.toISOString() }, 'a@b.pt', now)).toEqual({
      ok: false,
      code: 'STORE_CREDIT_EXPIRED',
    });
  });
});

describe('toPublicStoreCreditError', () => {
  it('hides email mismatch as not found', () => {
    expect(toPublicStoreCreditError('STORE_CREDIT_EMAIL_MISMATCH')).toBe('STORE_CREDIT_NOT_FOUND');
    expect(toPublicStoreCreditError('STORE_CREDIT_VOID')).toBe('STORE_CREDIT_VOID');
  });
});
