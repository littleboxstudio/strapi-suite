import { describe, it, expect } from 'vitest';
import {
  buildProductInput,
  emptyOrganization,
  emptyProductForm,
  productFormFromDetail,
  validateProductForm,
  type ProductForm,
} from '../../../admin/src/ecommerce/utils/productForm';
import { apiErrorDetail, apiErrorMessageId } from '../../../admin/src/ecommerce/utils/orderDetail';
import type { ProductDetail } from '../../../admin/src/ecommerce/types';

const en = require('../../../admin/src/core/translations/en.json');
const pt = require('../../../admin/src/core/translations/pt.json');
const P = 'littlebox-strapi-suite.';

const form = (over: Partial<ProductForm> = {}): ProductForm => ({
  active: true,
  translations: { en: { name: 'Shirt', shortDescription: '', description: '<p>Nice</p>' } },
  options: [],
  variants: [
    {
      key: 'k1',
      images: [],
      sku: 'A',
      price: 100,
      tax: 23,
      stock: 1,
      weight: 0,
      width: 0,
      height: 0,
      depth: 0,
      active: true,
      translations: { en: { option: 'M' } },
    },
  ],
  organization: emptyOrganization(),
  ...over,
});

const detail = (over: Partial<ProductDetail> = {}): ProductDetail => ({
  id: 7,
  active: true,
  deletable: true,
  images: [],
  options: [],
  translations: { en: { name: 'Shirt', slug: 'shirt', description: '<p>x</p>' } },
  categoryId: null,
  categoryPath: [],
  tags: [],
  collections: [],
  variants: [],
  ...over,
});

describe('product customs fields in the admin form', () => {
  it('a new product has none and sends none (the server stores nulls)', () => {
    const input = buildProductInput({ ...emptyProductForm(['en']), variants: form().variants });
    expect(input).not.toHaveProperty('hsCode');
    expect(input).not.toHaveProperty('originCountry');
  });

  it('round trip: detail → form → input', () => {
    const f = productFormFromDetail(detail({ hsCode: '61091000', originCountry: 'PT' }), ['en']);
    expect(f.customs).toEqual({ hsCode: '61091000', originCountry: 'PT' });
    expect(buildProductInput(f)).toMatchObject({ hsCode: '61091000', originCountry: 'PT' });

    const none = productFormFromDetail(detail({ hsCode: null, originCountry: null }), ['en']);
    expect(none.customs).toEqual({ hsCode: '', originCountry: '' });
    expect(buildProductInput(none)).toMatchObject({ hsCode: null, originCountry: null });
  });

  it('trims the HS code and drops its spaces and dots', () => {
    const input = buildProductInput(form({ customs: { hsCode: ' 6109.10 00 ', originCountry: 'PT' } }));
    expect(input.hsCode).toBe('61091000');
  });

  it.each(['12ab', '12345', '12345678901'])('HS code %s is invalid before saving', (hsCode) => {
    expect(validateProductForm(form({ customs: { hsCode, originCountry: '' } }), 'en')).toEqual([
      { path: 'hsCode', code: 'invalid' },
    ]);
  });

  it('a valid or empty HS code passes', () => {
    expect(validateProductForm(form({ customs: { hsCode: '610910', originCountry: 'PT' } }), 'en')).toEqual([]);
    expect(validateProductForm(form({ customs: { hsCode: '', originCountry: '' } }), 'en')).toEqual([]);
  });

  it('has the customs texts in en and pt', () => {
    for (const key of [
      'ecommerce.product.customs',
      'ecommerce.product.customs.hint',
      'ecommerce.product.customs.hsCode',
      'ecommerce.product.customs.hsCode.hint',
      'ecommerce.product.customs.originCountry',
      'ecommerce.product.customs.originCountry.placeholder',
      'ecommerce.product.errors.invalid',
    ]) {
      expect(en[`${P}${key}`], key).toEqual(expect.any(String));
      expect(pt[`${P}${key}`], key).toEqual(expect.any(String));
    }
    expect(pt[`${P}ecommerce.product.customs`]).toBe('Alfândega');
    // Generic: `invalid` is also the country's error; the HS rule lives in the hint.
    expect(en[`${P}ecommerce.product.errors.invalid`]).toBe('Enter a valid value.');
    expect(pt[`${P}ecommerce.product.errors.invalid`]).toBe('Introduza um valor válido.');
    expect(en[`${P}ecommerce.product.customs.hsCode.hint`]).toContain('6 to 10 digits');
  });
});

describe('CTT shipment errors in the admin', () => {
  const answer = (code: string, message: string, details?: unknown[]) => ({
    response: { data: { error: { message, details: { code, ...(details ? { details } : {}) } } } },
  });

  it.each(['CUSTOMS_DATA_MISSING', 'CTT_SHIPMENT_CLOSED', 'CTT_REQUEST_FAILED'])('%s has its own en + pt text', (code) => {
    expect(apiErrorMessageId(answer(code, code), 'fallback')).toBe(`ecommerce.orders.errors.${code}`);
    expect(en[`${P}ecommerce.orders.errors.${code}`]).toEqual(expect.any(String));
    expect(pt[`${P}ecommerce.orders.errors.${code}`]).toEqual(expect.any(String));
  });

  it('CUSTOMS_DATA_MISSING names the products', () => {
    const err = answer('CUSTOMS_DATA_MISSING', 'Some products…', [
      { productId: 1, name: 'Shirt' },
      { productId: 2, name: 'Cap' },
    ]);
    expect(apiErrorDetail(err)).toBe('Shirt, Cap');
  });

  it("CTT_REQUEST_FAILED shows CTT's messages, else its own message", () => {
    expect(apiErrorDetail(answer('CTT_REQUEST_FAILED', 'CTT refused the request.', ['Invalid ZipCode', 'Bad weight']))).toBe(
      'Invalid ZipCode; Bad weight'
    );
    expect(apiErrorDetail(answer('CTT_REQUEST_FAILED', 'Could not reach CTT (CreateShipment).'))).toBe(
      'Could not reach CTT (CreateShipment).'
    );
  });
});
