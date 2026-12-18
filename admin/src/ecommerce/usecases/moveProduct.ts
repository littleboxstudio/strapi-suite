import Registry from '../../core/di/registry';
import EcommerceProductGateway from '../gateways/ecommerceProductGateway';

/** Moves a product to a 1-based place in the catalog order; answers its final place. */
export default class MoveProduct {
  gateway: EcommerceProductGateway;

  constructor() {
    this.gateway = Registry.getInstance().inject('ecommerceProductGateway');
  }

  async execute(id: number, position: number): Promise<{ position: number }> {
    return this.gateway.moveProduct(id, position);
  }
}
