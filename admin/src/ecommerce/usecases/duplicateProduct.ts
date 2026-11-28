import Registry from '../../core/di/registry';
import EcommerceProductGateway from '../gateways/ecommerceProductGateway';

/** Copies a saved product (inactive, "(copy)" in its name); resolves with the copy's id. */
export default class DuplicateProduct {
  gateway: EcommerceProductGateway;

  constructor() {
    this.gateway = Registry.getInstance().inject('ecommerceProductGateway');
  }

  async execute(id: number): Promise<{ id: number }> {
    return this.gateway.duplicateProduct(id);
  }
}
