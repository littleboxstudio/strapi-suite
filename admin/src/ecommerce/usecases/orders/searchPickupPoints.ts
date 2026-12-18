import Registry from '../../../core/di/registry';
import EcommerceOrdersGateway from '../../gateways/ecommerceOrdersGateway';
import type { PickupPoint } from '../../orderTypes';

export default class SearchPickupPoints {
  gateway: EcommerceOrdersGateway;

  constructor() {
    this.gateway = Registry.getInstance().inject('ecommerceOrdersGateway');
  }

  /** `providerId`: the method's carrier (CTT points have their own search). */
  async execute(postalCode: string, providerId?: string | null): Promise<PickupPoint[]> {
    return (await this.gateway.searchPickupPoints(postalCode, providerId)).points;
  }
}
