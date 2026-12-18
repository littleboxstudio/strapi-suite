import HttpClient from '../../core/http/httpClient';
import Registry from '../../core/di/registry';
import config from '../../core/config';
import { objectToQueryString } from '../../core/utils/objectToQueryString';
import type {
  EcommerceLocales,
  ImageRecord,
  ProductDetail,
  ProductInput,
  ProductListParams,
  ProductListResult,
  TranslateInput,
  TranslateOutput,
} from '../types';
import type { ImageOwner } from '../utils/imageUpload';

export default interface EcommerceProductGateway {
  fetchLocales(): Promise<EcommerceLocales>;
  fetchProducts(params: ProductListParams): Promise<ProductListResult>;
  fetchProduct(id: number): Promise<ProductDetail>;
  moveProduct(id: number, position: number): Promise<{ position: number }>;
  createProduct(input: ProductInput): Promise<{ id: number }>;
  updateProduct(id: number, input: ProductInput): Promise<void>;
  deleteProduct(id: number): Promise<void>;
  setProductActive(id: number, active: boolean): Promise<{ active: boolean }>;
  duplicateProduct(id: number): Promise<{ id: number }>;
  setVariantActive(id: number, active: boolean): Promise<{ active: boolean }>;
  uploadImage(form: FormData): Promise<ImageRecord>;
  deleteImage(id: number): Promise<void>;
  reorderImages(owner: ImageOwner, ids: number[]): Promise<{ coverId: number | null }>;
  setImageCover(id: number): Promise<void>;
  translate(input: TranslateInput): Promise<TranslateOutput>;
}

export class EcommerceProductGatewayHttp implements EcommerceProductGateway {
  httpClient: HttpClient;

  constructor() {
    this.httpClient = Registry.getInstance().inject('httpClient');
  }

  private base = `/${config.pluginId}/admin/ecommerce`;

  async fetchLocales(): Promise<EcommerceLocales> {
    return this.httpClient.get(`${this.base}/locales`);
  }

  async fetchProducts(params: ProductListParams): Promise<ProductListResult> {
    return this.httpClient.get(`${this.base}/products${objectToQueryString(params)}`);
  }

  async fetchProduct(id: number): Promise<ProductDetail> {
    return this.httpClient.get(`${this.base}/products/${id}`);
  }

  async moveProduct(id: number, position: number): Promise<{ position: number }> {
    return this.httpClient.put(`${this.base}/products/${id}/position`, { position });
  }

  async createProduct(input: ProductInput): Promise<{ id: number }> {
    return this.httpClient.post(`${this.base}/products`, input);
  }

  async updateProduct(id: number, input: ProductInput): Promise<void> {
    await this.httpClient.put(`${this.base}/products/${id}`, input);
  }

  async setProductActive(id: number, active: boolean): Promise<{ active: boolean }> {
    return this.httpClient.put(`${this.base}/products/${id}/active`, { active });
  }

  async duplicateProduct(id: number): Promise<{ id: number }> {
    return this.httpClient.post(`${this.base}/products/${id}/duplicate`, {});
  }

  async setVariantActive(id: number, active: boolean): Promise<{ active: boolean }> {
    return this.httpClient.put(`${this.base}/variants/${id}/active`, { active });
  }

  async deleteProduct(id: number): Promise<void> {
    await this.httpClient.delete(`${this.base}/products/${id}`);
  }

  async uploadImage(form: FormData): Promise<ImageRecord> {
    return this.httpClient.post(`${this.base}/images`, form);
  }

  async deleteImage(id: number): Promise<void> {
    await this.httpClient.delete(`${this.base}/images/${id}`);
  }

  async reorderImages(owner: ImageOwner, ids: number[]): Promise<{ coverId: number | null }> {
    return this.httpClient.put(`${this.base}/images/order`, { ...owner, ids });
  }

  async setImageCover(id: number): Promise<void> {
    await this.httpClient.put(`${this.base}/images/${id}/cover`, {});
  }

  async translate(input: TranslateInput): Promise<TranslateOutput> {
    return this.httpClient.post(`${this.base}/products/translate`, input);
  }
}
