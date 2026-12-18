import Registry from '../../../core/di/registry';
import EcommerceCttGateway from '../../gateways/ecommerceCttGateway';

export default class CloseCttAtStore {
  gateway: EcommerceCttGateway;

  constructor() {
    this.gateway = Registry.getInstance().inject('ecommerceCttGateway');
  }

  async execute(shipmentIds: number[]) {
    return this.gateway.closeAtStore(shipmentIds);
  }
}
