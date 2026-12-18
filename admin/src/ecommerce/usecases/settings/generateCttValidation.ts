import Registry from '../../../core/di/registry';
import EcommerceSettingsGateway from '../../gateways/ecommerceSettingsGateway';

/** "Gerar exemplos para validação": the zip of the CTT requests and answers (sandbox only). */
export default class GenerateCttValidation {
  gateway: EcommerceSettingsGateway;

  constructor() {
    this.gateway = Registry.getInstance().inject('ecommerceSettingsGateway');
  }

  async execute(): Promise<Blob> {
    return this.gateway.generateCttValidation();
  }
}
