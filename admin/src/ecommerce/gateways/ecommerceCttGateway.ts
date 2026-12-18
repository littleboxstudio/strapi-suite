import { getFetchClient } from '@strapi/strapi/admin';
import HttpClient from '../../core/http/httpClient';
import Registry from '../../core/di/registry';
import config from '../../core/config';
import type { CttHandover, CttHandoverPage, CttHandoverResult, CttPending, CttPickupInput } from '../cttTypes';

/** CTT Expresso module page "Expedição CTT" (orders.manage). */
export default interface EcommerceCttGateway {
  /** Whether the CTT Expresso integration is active (the menu entry and the page). */
  fetchStatus(): Promise<{ active: boolean }>;
  fetchPending(locale?: string): Promise<CttPending>;
  fetchHandovers(page: number): Promise<CttHandoverPage>;
  closeAtStore(shipmentIds: number[]): Promise<CttHandoverResult>;
  requestPickup(shipmentIds: number[], input: CttPickupInput): Promise<CttHandoverResult>;
  /** Handovers to resolve: CTT did not answer (UNCERTAIN) or the request never finished. */
  fetchUnresolved(): Promise<CttHandover[]>;
  /** "Confirmar entrega": closed at CTT (seen on the portal). */
  confirmHandover(handoverId: number): Promise<CttHandover>;
  /** "Libertar envios": nothing closed at CTT; the shipments are pending again. */
  releaseHandover(handoverId: number): Promise<{ id: number; shipmentIds: number[] }>;
  /** The certificate PDF; an error carries the API body (`response.data`) like the JSON calls. */
  fetchCertificate(handoverId: number, documentId?: number | null): Promise<Blob>;
}

export const CTT_HANDOVER_PAGE_SIZE = 20;

export class EcommerceCttGatewayHttp implements EcommerceCttGateway {
  httpClient: HttpClient;

  constructor() {
    this.httpClient = Registry.getInstance().inject('httpClient');
  }

  private base = `/${config.pluginId}/admin/ecommerce/ctt/handovers`;

  async fetchStatus(): Promise<{ active: boolean }> {
    return this.httpClient.get(`${this.base}/status`);
  }

  async fetchPending(locale?: string): Promise<CttPending> {
    return this.httpClient.get(`${this.base}/pending${locale ? `?locale=${encodeURIComponent(locale)}` : ''}`);
  }

  async fetchHandovers(page: number): Promise<CttHandoverPage> {
    return this.httpClient.get(`${this.base}?page=${page}&pageSize=${CTT_HANDOVER_PAGE_SIZE}`);
  }

  async closeAtStore(shipmentIds: number[]): Promise<CttHandoverResult> {
    return this.httpClient.post(`${this.base}/close`, { shipmentIds });
  }

  async requestPickup(shipmentIds: number[], input: CttPickupInput): Promise<CttHandoverResult> {
    return this.httpClient.post(`${this.base}/pickup`, { shipmentIds, ...input });
  }

  async fetchUnresolved(): Promise<CttHandover[]> {
    return this.httpClient.get(`${this.base}/unresolved`);
  }

  async confirmHandover(handoverId: number): Promise<CttHandover> {
    return this.httpClient.post(`${this.base}/${handoverId}/confirm`, {});
  }

  async releaseHandover(handoverId: number): Promise<{ id: number; shipmentIds: number[] }> {
    return this.httpClient.post(`${this.base}/${handoverId}/release`, {});
  }

  /**
   * A binary download through the admin fetch client (the token goes in the Authorization header,
   * never in the URL). Error statuses come back as a blob too (401 still throws, so the session
   * can refresh): their JSON body is read so the caller sees the error code.
   */
  async fetchCertificate(handoverId: number, documentId?: number | null): Promise<Blob> {
    const { get } = getFetchClient();
    const query = documentId ? `?document=${encodeURIComponent(String(documentId))}` : '';
    const res = await get(`${this.base}/${handoverId}/certificate${query}`, {
      responseType: 'blob',
      validateStatus: (status: number) => status !== 401,
    });
    const status = res.status ?? 200;
    if (status >= 400) {
      let data: unknown = null;
      try {
        data = JSON.parse(await res.data.text());
      } catch {
        data = null;
      }
      throw Object.assign(new Error('Download failed'), { status, response: { data } });
    }
    return res.data;
  }
}
