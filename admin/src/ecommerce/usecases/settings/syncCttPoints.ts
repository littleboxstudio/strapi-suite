import Registry from '../../../core/di/registry';
import EcommerceSettingsGateway from '../../gateways/ecommerceSettingsGateway';
import type { CttPointsSyncResult } from '../../settingsTypes';

/** "Atualizar pontos": `{ alreadyRunning: true }` while the daily job or the first copy runs. */
export default class SyncCttPoints {
  gateway: EcommerceSettingsGateway;

  constructor() {
    this.gateway = Registry.getInstance().inject('ecommerceSettingsGateway');
  }

  async execute(): Promise<CttPointsSyncResult> {
    return this.gateway.syncCttPoints();
  }
}
