import Registry from '../../../core/di/registry';
import EcommerceSettingsGateway from '../../gateways/ecommerceSettingsGateway';
import type { CttPointsStatus } from '../../settingsTypes';

export default class FetchCttPointsStatus {
  gateway: EcommerceSettingsGateway;

  constructor() {
    this.gateway = Registry.getInstance().inject('ecommerceSettingsGateway');
  }

  async execute(): Promise<CttPointsStatus> {
    return this.gateway.fetchCttPointsStatus();
  }
}
