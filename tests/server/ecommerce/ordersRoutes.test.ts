import { describe, it, expect } from 'vitest';
import customerRoutes from '../../../server/src/routes/ecommerce/admin-customers';
import orderRoutes from '../../../server/src/routes/ecommerce/admin-orders';
import adminRoutes from '../../../server/src/routes/admin-api';
import { ECOMMERCE_PERMISSIONS as P } from '../../../server/src/services/modules/ecommerce/permissions';

const C = '/admin/ecommerce/customers';
const O = '/admin/ecommerce/orders';
const customers: [string, string, string, string][] = [
  ['GET', C, 'list', P.customersRead],
  ['GET', `${C}/:id`, 'get', P.customersRead],
  ['PUT', `${C}/:id`, 'update', P.customersManage],
  ['POST', `${C}/:id/block`, 'block', P.customersBlock],
  ['POST', `${C}/:id/unblock`, 'unblock', P.customersBlock],
  ['PUT', `${C}/:id/password`, 'setPassword', P.customersPassword],
  ['GET', `${C}/:id/orders`, 'listOrders', P.customersRead],
  ['GET', `${C}/:id/events`, 'listEvents', P.customersRead],
  ['GET', `${C}/:id/last-addresses`, 'lastAddresses', P.ordersManage],
];
const orders: [string, string, string, string][] = [
  ['GET', O, 'list', P.ordersRead],
  ['POST', O, 'create', P.ordersManage],
  ['GET', `${O}/locales`, 'getLocales', P.ordersRead],
  ['POST', `${O}/shipping-quote`, 'shippingQuote', P.ordersManage],
  ['POST', `${O}/quote`, 'quote', P.ordersManage],
  ['POST', `${O}/applicable-promotions`, 'applicablePromotions', P.ordersManage],
  ['GET', `${O}/variant-search`, 'variantSearch', P.ordersManage],
  ['GET', `${O}/pickup-points`, 'pickupPoints', P.ordersManage],
  ['GET', `${O}/ctt/pickup-points`, 'cttPickupPoints', P.ordersManage],
  ['GET', `${O}/:id`, 'get', P.ordersRead],
  ['POST', `${O}/:id/payments`, 'addPayment', P.ordersManage],
  ['POST', `${O}/:id/payment-instructions`, 'sendPaymentInstructions', P.paymentsManage],
  ['POST', `${O}/:id/store-credit-payment`, 'addStoreCreditPayment', P.ordersManage],
  ['POST', `${O}/:id/cancel`, 'cancel', P.ordersManage],
  ['POST', `${O}/:id/archive`, 'archive', P.ordersManage],
  ['GET', '/admin/ecommerce/payment-methods/suggestions', 'paymentMethodSuggestions', P.ordersManage],
  ['DELETE', '/admin/ecommerce/payment-methods/suggestions/:key', 'removePaymentMethodSuggestion', P.ordersManage],
  ['GET', '/admin/ecommerce/promotion-codes/search', 'promotionCodeSearch', P.ordersManage],
];
const editing: [string, string, string, string][] = [
  ['GET', `${O}/:id/shipping-address/countries`, 'shippingAddressCountries', P.ordersManage],
  ['PUT', `${O}/:id/shipping-address`, 'updateShippingAddress', P.ordersManage],
  ['PUT', `${O}/:id/billing-address`, 'updateBillingAddress', P.ordersManage],
  ['POST', `${O}/:id/lines/preview`, 'previewLines', P.ordersManage],
  ['POST', `${O}/:id/lines`, 'applyLines', P.ordersManage],
  ['GET', `${O}/:id/shipping-options`, 'shippingOptions', P.ordersManage],
  ['POST', `${O}/:id/shipping-options/units`, 'shippingOptionsForUnits', P.ordersManage],
  ['GET', `${O}/:id/shipping/review`, 'shippingReview', P.ordersManage],
  ['PUT', `${O}/:id/shipping-lines/:lineId`, 'editShippingLine', P.ordersManage],
  ['POST', `${O}/:id/shipping-lines/:lineId/remove`, 'removeShippingLine', P.ordersManage],
  ['POST', `${O}/:id/shipping-lines`, 'addShippingLine', P.ordersManage],
  ['POST', `${O}/:id/discounts/preview`, 'previewDiscounts', P.ordersManage],
  ['POST', `${O}/:id/discounts`, 'applyDiscounts', P.ordersManage],
  ['POST', `${O}/:id/manual-discounts`, 'addManualDiscount', P.ordersManage],
  ['POST', `${O}/:id/manual-discounts/:discountId/remove`, 'removeManualDiscount', P.ordersManage],
  ['POST', `${O}/:id/promotions/:promotionId/remove`, 'removePromotion', P.ordersManage],
  ['POST', `${O}/:id/review-flags/:code/dismiss`, 'dismissReviewFlag', P.ordersManage],
];

const check = (
  routes: any[],
  ctrl: string,
  expected: [string, string, string, string][],
  total = expected.length
) => {
  it.each(expected)('%s %s is guarded', (method, path, handler, action) => {
    const r = routes.find((x) => x.method === method && x.path === path);
    expect(r).toBeDefined();
    expect(r.handler).toBe(`${ctrl}.${handler}`);
    expect(r.config.middlewares).toEqual(['plugin::littlebox-strapi-suite.check-module-is-active']);
    expect(r.config.policies).toContainEqual({ name: 'admin::hasPermissions', config: { actions: [action] } });
    expect(r.config.policies).toContain('admin::isAuthenticatedAdmin');
  });
  it('declares exactly the expected routes', () => expect(routes).toHaveLength(total));
  it('are included in the admin routes', () =>
    expect(adminRoutes).toEqual(expect.arrayContaining(routes)));
};

describe('ecommerce customer routes', () => check(customerRoutes, 'EcommerceCustomerController', customers));
describe('ecommerce order routes', () => {
  check(orderRoutes, 'EcommerceOrderController', orders, orders.length + editing.length);
  check(orderRoutes, 'EcommerceOrderEditingController', editing, orders.length + editing.length);
  it('has no modification route', () =>
    expect(orderRoutes.filter((r) => r.path.includes('modification')).length).toBe(0));
  it('registers static paths before /:id', () => {
    const idx = (m: string, p: string) => orderRoutes.findIndex((r) => r.method === m && r.path === p);
    const id = idx('GET', `${O}/:id`);
    expect(idx('GET', `${O}/locales`)).toBeLessThan(id);
    expect(idx('GET', `${O}/variant-search`)).toBeLessThan(id);
    expect(idx('GET', `${O}/pickup-points`)).toBeLessThan(id);
    expect(idx('GET', `${O}/ctt/pickup-points`)).toBeLessThan(id);
    expect(idx('POST', `${O}/shipping-quote`)).toBeLessThan(idx('POST', `${O}/:id/cancel`));
    expect(idx('POST', `${O}/quote`)).toBeLessThan(idx('POST', `${O}/:id/payments`));
  });
});
