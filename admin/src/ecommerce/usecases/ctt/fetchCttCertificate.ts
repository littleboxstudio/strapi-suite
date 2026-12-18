import Registry from '../../../core/di/registry';
import EcommerceCttGateway from '../../gateways/ecommerceCttGateway';

export default class FetchCttCertificate {
  gateway: EcommerceCttGateway;

  constructor() {
    this.gateway = Registry.getInstance().inject('ecommerceCttGateway');
  }

  /** `documentId`: one of the handover's `certificateIds`; none → the first. */
  async execute(handoverId: number, documentId?: number | null) {
    return this.gateway.fetchCertificate(handoverId, documentId);
  }
}
