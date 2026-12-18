import Registry from '../../../core/di/registry';
import EcommerceSettingsGateway from '../../gateways/ecommerceSettingsGateway';
import type { CttServices, CttServicesSaveResult } from '../../settingsTypes';

export default class SaveCttServices {
  gateway: EcommerceSettingsGateway;

  constructor() {
    this.gateway = Registry.getInstance().inject('ecommerceSettingsGateway');
  }

  async execute(services: CttServices): Promise<CttServicesSaveResult> {
    return this.gateway.saveCttServices(services);
  }
}
