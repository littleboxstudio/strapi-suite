import { getFetchClient } from '@strapi/strapi/admin';
import HttpClient from '../../core/http/httpClient';
import Registry from '../../core/di/registry';
import config from '../../core/config';
import type {
  ConnectionResult,
  CronRun,
  EmailPreview,
  EmailTemplateSummary,
  EmailTemplateType,
  EmailTemplateVersionView,
  EmailTemplateView,
  IntegrationInput,
  IntegrationView,
  LookupResult,
  ManualMethod,
  ManualMethodInput,
  StoreSettings,
  StoreSettingsInput,
  GeneratedStorefrontToken,
  StorefrontTokenState,
  StripeWebhookInfo,
  TemplateContent,
  DpdServices,
  DpdServicesSaveResult,
  CttServices,
  CttServicesSaveResult,
  CttPointsStatus,
  CttPointsSyncResult,
  StorePickupConfig,
  StorePickupInput,
  StorePickupSaveResult,
} from '../settingsTypes';
import type { EcommerceLocales, TranslateInput, TranslateOutput } from '../types';

export default interface EcommerceSettingsGateway {
  fetchLocales(): Promise<EcommerceLocales>;
  fetchStore(): Promise<StoreSettings>;
  /** The store currency alone (any admin may read it). */
  fetchCurrency(): Promise<{ currency: string }>;
  updateStore(input: Partial<StoreSettingsInput>): Promise<StoreSettings>;
  uploadStoreLogo(form: FormData): Promise<StoreSettings>;
  removeStoreLogo(): Promise<StoreSettings>;
  fetchStripeWebhook(): Promise<StripeWebhookInfo>;
  fetchStorefrontToken(): Promise<StorefrontTokenState>;
  generateStorefrontToken(): Promise<GeneratedStorefrontToken>;
  regenerateStorefrontToken(): Promise<GeneratedStorefrontToken>;

  fetchIntegrations(): Promise<IntegrationView[]>;
  updateIntegration(id: string, input: IntegrationInput): Promise<IntegrationView>;
  setIntegrationActive(id: string, active: boolean): Promise<IntegrationView>;
  testIntegration(id: string): Promise<ConnectionResult>;
  fetchIntegrationLookups(id: string, companyId?: string): Promise<LookupResult>;

  fetchShippingMethods(): Promise<ManualMethod[]>;
  createShippingMethod(input: ManualMethodInput): Promise<ManualMethod>;
  updateShippingMethod(id: number, input: ManualMethodInput): Promise<ManualMethod>;
  deleteShippingMethod(id: number): Promise<void>;
  fetchDpdServices(): Promise<DpdServices>;
  /** Replaces both services; the integration is turned off when none is active. */
  saveDpdServices(services: DpdServices): Promise<DpdServicesSaveResult>;
  fetchCttServices(): Promise<CttServices>;
  /** Saves all six services; the integration is turned off when none is active. */
  saveCttServices(services: CttServices): Promise<CttServicesSaveResult>;
  fetchCttPointsStatus(): Promise<CttPointsStatus>;
  /** "Atualizar pontos" (spec 5.1). */
  syncCttPoints(): Promise<CttPointsSyncResult>;
  /** The validation examples zip (sandbox only); an error carries the API body like the JSON calls. */
  generateCttValidation(): Promise<Blob>;
  fetchStorePickup(): Promise<StorePickupConfig>;
  /** Replaces the Store pickup config; the integration is turned off when no market is served. */
  saveStorePickup(config: StorePickupInput): Promise<StorePickupSaveResult>;

  fetchCronRuns(): Promise<CronRun[]>;
  fetchEmailTemplates(): Promise<EmailTemplateSummary[]>;
  fetchEmailTemplate(type: EmailTemplateType, locale: string): Promise<EmailTemplateView>;
  saveEmailTemplate(
    type: EmailTemplateType,
    locale: string,
    content: TemplateContent
  ): Promise<EmailTemplateView>;
  previewEmailTemplate(type: EmailTemplateType, content: TemplateContent): Promise<EmailPreview>;
  translateEmailTemplate(input: TranslateInput): Promise<TranslateOutput>;
  sendTestEmail(type: EmailTemplateType, locale: string, to: string): Promise<{ id: string }>;
  restoreDefaultEmailTemplate(type: EmailTemplateType, locale: string): Promise<EmailTemplateView>;
  fetchEmailTemplateVersions(
    type: EmailTemplateType,
    locale: string
  ): Promise<EmailTemplateVersionView[]>;
  restoreEmailTemplateVersion(
    type: EmailTemplateType,
    locale: string,
    versionId: number
  ): Promise<EmailTemplateView>;
}

const seg = encodeURIComponent;

export class EcommerceSettingsGatewayHttp implements EcommerceSettingsGateway {
  httpClient: HttpClient;

  constructor() {
    this.httpClient = Registry.getInstance().inject('httpClient');
  }

  private base = `/${config.pluginId}/admin/ecommerce/settings`;

  private template(type: EmailTemplateType, locale: string): string {
    return `${this.base}/email-templates/${seg(type)}/${seg(locale)}`;
  }

  async fetchLocales(): Promise<EcommerceLocales> {
    return this.httpClient.get(`${this.base}/locales`);
  }

  async fetchStore(): Promise<StoreSettings> {
    return this.httpClient.get(`${this.base}/store`);
  }

  async fetchCurrency(): Promise<{ currency: string }> {
    return this.httpClient.get(`${this.base}/currency`);
  }

  async fetchStripeWebhook(): Promise<StripeWebhookInfo> {
    return this.httpClient.get(`${this.base}/stripe-webhook`);
  }

  async fetchStorefrontToken(): Promise<StorefrontTokenState> {
    return this.httpClient.get(`${this.base}/storefront/token`);
  }

  async generateStorefrontToken(): Promise<GeneratedStorefrontToken> {
    return this.httpClient.post(`${this.base}/storefront/token/generate`, {});
  }

  async regenerateStorefrontToken(): Promise<GeneratedStorefrontToken> {
    return this.httpClient.post(`${this.base}/storefront/token/regenerate`, {});
  }

  async updateStore(input: Partial<StoreSettingsInput>): Promise<StoreSettings> {
    return this.httpClient.put(`${this.base}/store`, input);
  }

  async uploadStoreLogo(form: FormData): Promise<StoreSettings> {
    return this.httpClient.post(`${this.base}/store/logo`, form);
  }

  async removeStoreLogo(): Promise<StoreSettings> {
    return this.httpClient.delete(`${this.base}/store/logo`);
  }

  async fetchIntegrations(): Promise<IntegrationView[]> {
    return this.httpClient.get(`${this.base}/integrations`);
  }

  async updateIntegration(id: string, input: IntegrationInput): Promise<IntegrationView> {
    return this.httpClient.put(`${this.base}/integrations/${seg(id)}`, input);
  }

  async setIntegrationActive(id: string, active: boolean): Promise<IntegrationView> {
    return this.httpClient.post(`${this.base}/integrations/${seg(id)}/activate`, { active });
  }

  async testIntegration(id: string): Promise<ConnectionResult> {
    return this.httpClient.post(`${this.base}/integrations/${seg(id)}/test`, {});
  }

  async fetchIntegrationLookups(id: string, companyId?: string): Promise<LookupResult> {
    const query = companyId ? `?companyId=${encodeURIComponent(companyId)}` : '';
    return this.httpClient.get(`${this.base}/integrations/${seg(id)}/lookups${query}`);
  }

  async fetchShippingMethods(): Promise<ManualMethod[]> {
    return this.httpClient.get(`${this.base}/shipping-methods`);
  }

  async createShippingMethod(input: ManualMethodInput): Promise<ManualMethod> {
    return this.httpClient.post(`${this.base}/shipping-methods`, input);
  }

  async updateShippingMethod(id: number, input: ManualMethodInput): Promise<ManualMethod> {
    return this.httpClient.put(`${this.base}/shipping-methods/${id}`, input);
  }

  async deleteShippingMethod(id: number): Promise<void> {
    await this.httpClient.delete(`${this.base}/shipping-methods/${id}`);
  }

  async fetchDpdServices(): Promise<DpdServices> {
    return this.httpClient.get(`${this.base}/carriers/dpd-portugal/services`);
  }

  async saveDpdServices(services: DpdServices): Promise<DpdServicesSaveResult> {
    return this.httpClient.put(`${this.base}/carriers/dpd-portugal/services`, services);
  }

  private ctt = `${this.base}/carriers/ctt-expresso`;

  async fetchCttServices(): Promise<CttServices> {
    return this.httpClient.get(`${this.ctt}/services`);
  }

  async saveCttServices(services: CttServices): Promise<CttServicesSaveResult> {
    return this.httpClient.put(`${this.ctt}/services`, services);
  }

  async fetchCttPointsStatus(): Promise<CttPointsStatus> {
    return this.httpClient.get(`${this.ctt}/pickup-points/status`);
  }

  async syncCttPoints(): Promise<CttPointsSyncResult> {
    return this.httpClient.post(`${this.ctt}/pickup-points/sync`, {});
  }

  /**
   * A binary download through the admin fetch client (the token goes in the Authorization header).
   * Error statuses come back as a blob too (401 still throws, so the session can refresh): their
   * JSON body is read so the caller sees the error code.
   */
  async generateCttValidation(): Promise<Blob> {
    const { post } = getFetchClient();
    const res = await post(
      `${this.ctt}/validation-examples`,
      {},
      { responseType: 'blob', validateStatus: (status: number) => status !== 401 } as any
    );
    const status = res.status ?? 200;
    if (status >= 400) {
      let data: unknown = null;
      try {
        data = JSON.parse(await (res.data as Blob).text());
      } catch {
        data = null;
      }
      throw Object.assign(new Error('Download failed'), { status, response: { data } });
    }
    return res.data as Blob;
  }

  async fetchStorePickup(): Promise<StorePickupConfig> {
    return this.httpClient.get(`${this.base}/carriers/store-pickup/config`);
  }

  async saveStorePickup(config: StorePickupInput): Promise<StorePickupSaveResult> {
    return this.httpClient.put(`${this.base}/carriers/store-pickup/config`, config);
  }

  async fetchCronRuns(): Promise<CronRun[]> {
    return this.httpClient.get(`${this.base}/cron-runs`);
  }

  async fetchEmailTemplates(): Promise<EmailTemplateSummary[]> {
    return this.httpClient.get(`${this.base}/email-templates`);
  }

  async fetchEmailTemplate(type: EmailTemplateType, locale: string): Promise<EmailTemplateView> {
    return this.httpClient.get(this.template(type, locale));
  }

  async saveEmailTemplate(
    type: EmailTemplateType,
    locale: string,
    content: TemplateContent
  ): Promise<EmailTemplateView> {
    return this.httpClient.put(this.template(type, locale), content);
  }

  async translateEmailTemplate(input: TranslateInput): Promise<TranslateOutput> {
    return this.httpClient.post(`${this.base}/email-templates/translate`, input);
  }

  async previewEmailTemplate(
    type: EmailTemplateType,
    content: TemplateContent
  ): Promise<EmailPreview> {
    return this.httpClient.post(`${this.base}/email-templates/${seg(type)}/preview`, content);
  }

  async sendTestEmail(
    type: EmailTemplateType,
    locale: string,
    to: string
  ): Promise<{ id: string }> {
    return this.httpClient.post(`${this.template(type, locale)}/test`, { to });
  }

  async restoreDefaultEmailTemplate(
    type: EmailTemplateType,
    locale: string
  ): Promise<EmailTemplateView> {
    return this.httpClient.post(`${this.template(type, locale)}/restore-default`, {});
  }

  async fetchEmailTemplateVersions(
    type: EmailTemplateType,
    locale: string
  ): Promise<EmailTemplateVersionView[]> {
    return this.httpClient.get(`${this.template(type, locale)}/versions`);
  }

  async restoreEmailTemplateVersion(
    type: EmailTemplateType,
    locale: string,
    versionId: number
  ): Promise<EmailTemplateView> {
    return this.httpClient.post(`${this.template(type, locale)}/versions/${versionId}/restore`, {});
  }
}
