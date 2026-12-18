import Registry from '../../../core/di/registry';
import EcommerceCttGateway from '../../gateways/ecommerceCttGateway';

export default class FetchCttPending {
  gateway: EcommerceCttGateway;

  constructor() {
    this.gateway = Registry.getInstance().inject('ecommerceCttGateway');
  }

  async execute(locale?: string) {
    return this.gateway.fetchPending(locale);
  }
}
