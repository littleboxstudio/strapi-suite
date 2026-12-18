import { ECOMMERCE_PERMISSIONS } from '../../services/modules/ecommerce/permissions';

const MIDDLEWARE = 'plugin::littlebox-strapi-suite.check-module-is-active';

/** CTT Expresso module page "Expedição CTT" (spec 7.3): every route needs orders.manage. */
const route = (method: string, path: string, handler: string) => ({
  method,
  path: `/admin/ecommerce/ctt/handovers${path}`,
  handler: `EcommerceCttHandoverController.${handler}`,
  config: {
    policies: [
      'admin::isAuthenticatedAdmin',
      { name: 'admin::hasPermissions', config: { actions: [ECOMMERCE_PERMISSIONS.ordersManage] } },
    ],
    middlewares: [MIDDLEWARE],
  },
});

export default [
  // Static paths come before '/:id'.
  route('GET', '/status', 'status'),
  route('GET', '/pending', 'pending'),
  route('GET', '', 'list'),
  route('POST', '/close', 'close'),
  route('POST', '/pickup', 'pickup'),
  route('GET', '/unresolved', 'unresolved'),
  route('POST', '/:id/confirm', 'confirm'),
  route('POST', '/:id/release', 'release'),
  route('GET', '/:id/certificate', 'certificate'),
];
