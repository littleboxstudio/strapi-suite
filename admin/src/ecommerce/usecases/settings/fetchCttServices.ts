import Registry from '../../../core/di/registry';
import EcommerceSettingsGateway from '../../gateways/ecommerceSettingsGateway';
import type { CttServices } from '../../settingsTypes';

export default class FetchCttServices {
  gateway: EcommerceSettingsGateway;

  constructor() {
    this.gateway = Registry.getInstance().inject('ecommerceSettingsGateway');
  }

  async execute(): Promise<CttServices> {
    return this.gateway.fetchCttServices();
  }
}
