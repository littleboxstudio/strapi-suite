import Registry from '../../../core/di/registry';
import EcommerceCttGateway from '../../gateways/ecommerceCttGateway';
import type { CttPickupInput } from '../../cttTypes';

export default class RequestCttPickup {
  gateway: EcommerceCttGateway;

  constructor() {
    this.gateway = Registry.getInstance().inject('ecommerceCttGateway');
  }

  async execute(shipmentIds: number[], input: CttPickupInput) {
    return this.gateway.requestPickup(shipmentIds, input);
  }
}
