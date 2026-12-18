import Registry from '../../../core/di/registry';
import EcommerceCttGateway from '../../gateways/ecommerceCttGateway';

export default class FetchCttStatus {
  gateway: EcommerceCttGateway;

  constructor() {
    this.gateway = Registry.getInstance().inject('ecommerceCttGateway');
  }

  async execute() {
    return this.gateway.fetchStatus();
  }
}
