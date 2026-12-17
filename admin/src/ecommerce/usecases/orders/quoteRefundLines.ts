import Registry from '../../../core/di/registry';
import EcommerceOrdersGateway from '../../gateways/ecommerceOrdersGateway';
import type { RefundLinesQuote } from '../../orderTypes';

/** The value of units not invoiced a refund would give back (2026-12-17), as the server stores it. */
export default class QuoteRefundLines {
  gateway: EcommerceOrdersGateway;

  constructor() {
    this.gateway = Registry.getInstance().inject('ecommerceOrdersGateway');
  }

  async execute(orderId: number, lines: { orderLineId: number; quantity: number }[]): Promise<RefundLinesQuote> {
    return this.gateway.quoteRefundLines(orderId, lines);
  }
}
