import { describe, it, expect, vi, beforeEach } from 'vitest';

// The gateway module imports the Strapi admin fetch client; the test injects its own HTTP client.
vi.mock('@strapi/strapi/admin', () => ({ getFetchClient: vi.fn() }));

import Registry from '../../../admin/src/core/di/registry';
import { PLUGIN_ID } from '../../../admin/src/pluginId';
import { EcommerceOrdersGatewayHttp } from '../../../admin/src/ecommerce/gateways/ecommerceOrdersGateway';
import SearchPickupPoints from '../../../admin/src/ecommerce/usecases/orders/searchPickupPoints';

const http = { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() };
const orders = `/${PLUGIN_ID}/admin/ecommerce/orders`;

beforeEach(() => {
  for (const fn of Object.values(http)) fn.mockReset();
  http.get.mockResolvedValue({ points: [] });
  Registry.getInstance().provide('httpClient', http);
});

describe('admin pickup point search gateway (CTT Ruling 11)', () => {
  it('a CTT point service searches the CTT module endpoint', async () => {
    await new EcommerceOrdersGatewayHttp().searchPickupPoints('1000-001', 'ctt-expresso');
    expect(http.get).toHaveBeenCalledWith(`${orders}/ctt/pickup-points?postalCode=1000-001`);
  });

  it('DPD (and no provider) keep the old path', async () => {
    const gateway = new EcommerceOrdersGatewayHttp();
    await gateway.searchPickupPoints('1000-001', 'dpd-portugal');
    await gateway.searchPickupPoints('1000-001');
    expect(http.get).toHaveBeenNthCalledWith(1, `${orders}/pickup-points?postalCode=1000-001`);
    expect(http.get).toHaveBeenNthCalledWith(2, `${orders}/pickup-points?postalCode=1000-001`);
  });

  it('the picker usecase passes the provider through', async () => {
    Registry.getInstance().provide('ecommerceOrdersGateway', new EcommerceOrdersGatewayHttp());
    await new SearchPickupPoints().execute('3200-999', 'ctt-expresso');
    expect(http.get).toHaveBeenCalledWith(`${orders}/ctt/pickup-points?postalCode=3200-999`);
  });
});
