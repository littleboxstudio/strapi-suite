import Registry from '../../../core/di/registry';
import EcommerceCttGateway from '../../gateways/ecommerceCttGateway';

export default class ConfirmCttHandover {
  gateway: EcommerceCttGateway;

  constructor() {
    this.gateway = Registry.getInstance().inject('ecommerceCttGateway');
  }

  async execute(handoverId: number) {
    return this.gateway.confirmHandover(handoverId);
  }
}
