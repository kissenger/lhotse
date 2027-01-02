
import { inject, Injectable, PLATFORM_ID, REQUEST_CONTEXT, TransferState, makeStateKey } from '@angular/core';
import { isPlatformBrowser } from '@angular/common';
import { HttpClient } from '@angular/common/http';
import { AuthUser, ArticlePost, CountyDescriptionAdminItem, CountyDescriptionUpsertPayload, CountryDescriptionAdminItem, CountryDescriptionUpsertPayload, CurrentTemperatureSummary, MapFeature, SeaTemperatureLookup, SstChartData, OrgCollectionKey, OrgDocument, OrgListResponse, OrgSettings, OrderStatus, OrderSummary, ShopOutOfOfficeAdminSettings, ShopOutOfOfficePublicSettings } from '@shared/types';
import { PayPalCreateOrder } from '@shared/types';
import { lastValueFrom} from 'rxjs';

/** Carries server-fetched post cards to the browser so it does not fetch them again. */
const PUBLISHED_POSTS_STATE = makeStateKey<ArticlePost[]>('publishedPosts');

@Injectable({providedIn: 'root'})

export class HttpService {

  private _http = inject(HttpClient);
  private _transferState = inject(TransferState);
  private _requestContext = inject(REQUEST_CONTEXT, { optional: true }) as { publishedPosts?: ArticlePost[] } | null;
  private _isBrowser = isPlatformBrowser(inject(PLATFORM_ID));

  async getCurrentTemperature(): Promise<CurrentTemperatureSummary> {
    const request = this._http.get<CurrentTemperatureSummary>('/api/copernicus/current-temperature');
    return await lastValueFrom(request);
  }

  async getSstChartData(): Promise<SstChartData> {
    return await lastValueFrom(this._http.get<SstChartData>('/api/copernicus/chart-data'));
  }

  async getSeaTemperatureAt(lat: number, lon: number): Promise<SeaTemperatureLookup> {
    const params = { lat: lat.toFixed(4), lon: lon.toFixed(4) };
    return await lastValueFrom(this._http.get<SeaTemperatureLookup>('/api/wetsuit-finder/sea-temperature', { params }));
  }

  /*
  MAP 
  */
  async getSites(siteVisibility: Array<string>) {
    const request =  this._http.get<Array<ArticlePost>>(`/api/sites/get-sites/${siteVisibility.join("/")}`)
    return await lastValueFrom(request);
  }

  async getAllSitesAdmin() {
    const request = this._http.get<Array<MapFeature>>(`/api/sites/get-all-sites-admin/`, { withCredentials: true });
    return await lastValueFrom(request);
  }

  async upsertSite(site: MapFeature) {
    const request = this._http.post<Array<MapFeature>>(`/api/sites/upsert-site/`, site, { withCredentials: true });
    return await lastValueFrom(request);
  }

  async deleteSite(siteId: string) {
    const request = this._http.delete<Array<MapFeature>>(`/api/sites/delete-site/${siteId}`, { withCredentials: true });
    return await lastValueFrom(request);
  }

  async getCountiesAdmin() {
    const request = this._http.get<Array<CountyDescriptionAdminItem>>('/api/sites/get-counties-admin/', { withCredentials: true });
    return await lastValueFrom(request);
  }

  async getCountyDescription(countySlug: string) {
    const request = this._http.get<{ countyName?: string; countySlug: string; description: string }>(`/api/sites/get-county-description/${countySlug}`);
    return await lastValueFrom(request);
  }

  async upsertCountyDescription(payload: CountyDescriptionUpsertPayload) {
    const request = this._http.post<CountyDescriptionAdminItem>('/api/sites/upsert-county-description/', payload, { withCredentials: true });
    return await lastValueFrom(request);
  }

  async deleteCountyDescription(id: string) {
    const request = this._http.delete<void>(`/api/sites/delete-county-description/${id}`, { withCredentials: true });
    return await lastValueFrom(request);
  }

  async getCountriesAdmin() {
    const request = this._http.get<Array<CountryDescriptionAdminItem>>('/api/sites/get-countries-admin/', { withCredentials: true });
    return await lastValueFrom(request);
  }

  async getCountryDescription(countrySlug: string) {
    const request = this._http.get<{ countryName?: string; countrySlug: string; description: string }>(`/api/sites/get-country-description/${countrySlug}`);
    return await lastValueFrom(request);
  }

  async upsertCountryDescription(payload: CountryDescriptionUpsertPayload) {
    const request = this._http.post<CountryDescriptionAdminItem>('/api/sites/upsert-country-description/', payload, { withCredentials: true });
    return await lastValueFrom(request);
  }

  async deleteCountryDescription(id: string) {
    const request = this._http.delete<void>(`/api/sites/delete-country-description/${id}`, { withCredentials: true });
    return await lastValueFrom(request);
  }

  /*
  ARTICLE
  */
  private _publishedPostsCache: Array<ArticlePost> | null = null;

  async getAllPosts() {
    const request =  this._http.get<Array<ArticlePost>>(`/api/article/get-all-posts/`, { withCredentials: true });
    return await lastValueFrom(request);
  }

  /*
    Published-post cards that are available without a request, or null:
    on the server, the ones server.ts fetched for this page (also handed to the browser);
    in the browser, the ones handed over in the page, or ones already fetched.
    Synchronous, so a page can render them before hydration and match the server's HTML.
  */
  getAvailablePublishedPosts(): ArticlePost[] | null {
    if (!this._isBrowser) {
      const posts = this._requestContext?.publishedPosts;
      if (!posts) {
        return null;
      }
      this._transferState.set(PUBLISHED_POSTS_STATE, posts);
      return posts;
    }

    const transferred = this._transferState.get(PUBLISHED_POSTS_STATE, null);
    if (transferred) {
      this._transferState.remove(PUBLISHED_POSTS_STATE);
      this._publishedPostsCache = transferred;
    }
    return this._publishedPostsCache ?? null;
  }

  async getPublishedPosts(bustCache = false) {
    if (!bustCache && this._publishedPostsCache) {
      return this._publishedPostsCache;
    }
    const request =  this._http.get<Array<ArticlePost>>(`/api/article/get-published-posts/`);
    this._publishedPostsCache = await lastValueFrom(request);
    return this._publishedPostsCache;
  }

  async getPostBySlug(slug: string, preview = false) {
    const path = preview
      ? `/api/article/get-post-preview-by-slug/${slug}`
      : `/api/article/get-post-by-slug/${slug}`;
    const request = this._http.get<{article: ArticlePost}>(path, { withCredentials: preview });
    return await lastValueFrom(request);
  }

  async getLastAndNextSlugs(slug: string) {
    const request =  this._http.get<{lastSlug: string, nextSlug: string}>(`/api/article/get-last-and-next-slugs/${slug}`);
    return await lastValueFrom(request);
  }

  async getAllSlugs() {
    const request =  this._http.get<Array<string>>(`/api/article/get-all-slugs/`);
    return await lastValueFrom(request);
  }

  async upsertPost(post: ArticlePost, options?: { preserveUpdatedAt?: boolean }) {
    const payload = options?.preserveUpdatedAt ? { ...post, preserveUpdatedAt: true } : post;
    const request = this._http.post<Array<ArticlePost>>(`/api/article/upsert-post/`, payload, { withCredentials: true });
    return await lastValueFrom(request);
  }
  
  async deletePost(postId: string) {
    const request =  this._http.delete<Array<ArticlePost>>(`/api/article/delete-post/${postId}`, { withCredentials: true });
    return await lastValueFrom(request);
  }

  async likePost(slug: string): Promise<{ likes: number, alreadyLiked: boolean }> {
    const request = this._http.post<{ likes: number, alreadyLiked: boolean }>(`/api/article/like/${slug}`, {});
    return await lastValueFrom(request);
  }

  async getLikes(slugs: string[]): Promise<Record<string, number>> {
    const request = this._http.post<Record<string, number>>(`/api/article/get-likes`, { slugs });
    return await lastValueFrom(request);
  }

  /* 
  PAYPAL
  */

  async getOrderByOrderNumber(orderNumber?: string) {
    const request = this._http.get<any>(`/api/shop/get-order-by-order-number/${orderNumber}`);
    return await lastValueFrom(request);
  }

  async createPaypalOrder(orderNumber: string | null, order: PayPalCreateOrder): Promise<any> {
    const request = this._http.post<any>(`/api/shop/create-paypal-order/`, {orderNumber, order});
    return await lastValueFrom(request);
  }

  async logPaypalError(orderNumber: string, error: object): Promise<any> {
    const request = this._http.post<any>(`/api/shop/log-paypal-error/`, {orderNumber, error});
    return await lastValueFrom(request);
  }

  async capturePaypalPayment(orderNumber: string, paypalOrderId: string): Promise<any> {
    const request = this._http.post<any>(`/api/shop/capture-paypal-payment/`, {orderNumber, paypalOrderId});
    return await lastValueFrom(request);
  }

  async patchPaypalOrder(orderNumber: string, paypalOrderId: string, path: string, patch: object): Promise<any> {
    const request = this._http.post<any>(`/api/shop/patch-paypal-order/`, {orderNumber, paypalOrderId, path, patch});
    return await lastValueFrom(request);
  }

  async upsertManualOrder(order: OrderSummary) {
    const request = this._http.post<any>(`/api/shop/upsert-manual-order/`, {order});
    return await lastValueFrom(request);
  }
  
  async getOrders(online: boolean, manual: boolean, test: boolean, status: string, text: string) {
    const request = this._http.get<any>(`/api/shop/get-orders/${online}/${manual}/${test}/${status||'null'}/${text||'null'}`);
    return await lastValueFrom(request);
  }    

  async setTimestamp(orderNumber: string, set: OrderStatus) {
    const request = this._http.post(`/api/shop/set-order-status`, {orderNumber, set});
    return await lastValueFrom(request);
  }    

  async unsetTimestamp(orderNumber: string, unset: OrderStatus) {
    const request = this._http.post(`/api/shop/unset-order-status`, {orderNumber, unset});
    return await lastValueFrom(request);
  }   

  async addNote(orderNumber: string, note: string) {
    const request = this._http.post(`/api/shop/add-note`, {orderNumber, note});
    return await lastValueFrom(request);
  } 

  async sendPostedEmail(orderNumber?: string) {
    const request = this._http.post(`/api/shop/send-posted-email`, {orderNumber});
    return await lastValueFrom(request);
  }    

  async deactivateOrder(orderNumber: string) {
    const request = this._http.post<any>(`/api/shop/deactivate-order/`, {orderNumber});
    return await lastValueFrom(request);
  }

  async getPublicShopSettings(): Promise<ShopOutOfOfficePublicSettings> {
    const request = this._http.get<ShopOutOfOfficePublicSettings>(`/api/shop/settings/public`, {
      headers: { 'Cache-Control': 'no-cache', Pragma: 'no-cache' }
    });
    return await lastValueFrom(request);
  }

  async getAdminShopSettings(): Promise<ShopOutOfOfficeAdminSettings> {
    const request = this._http.get<ShopOutOfOfficeAdminSettings>(`/api/shop/settings`, { withCredentials: true });
    return await lastValueFrom(request);
  }

  async saveAdminShopSettings(settings: { rawMessage: string; rawEndDate: string | null }): Promise<ShopOutOfOfficeAdminSettings> {
    const request = this._http.post<ShopOutOfOfficeAdminSettings>(`/api/shop/settings`, settings, { withCredentials: true });
    return await lastValueFrom(request);
  }

  // Auth

  async login(user: AuthUser) {
    const request = this._http.post<{success: boolean}>(`/api/auth/login/`, {user}, { withCredentials: true });
    return await lastValueFrom(request);
  }

  async logout() {
    const request = this._http.post<{success: boolean}>(`/api/auth/logout/`, {}, { withCredentials: true });
    return await lastValueFrom(request);
  }

  async register(user: AuthUser) {
    const request = this._http.post<any>(`/api/auth/register/`, {user});
    return await lastValueFrom(request);
  }

  // Organisations

  async listOrgDocs(collection: OrgCollectionKey, search = '', skip = 0, limit = 100): Promise<OrgListResponse> {
    const params = new URLSearchParams({ search, skip: String(skip), limit: String(limit) });
    const request = this._http.get<OrgListResponse>(`/api/organisations/${collection}?${params}`, { withCredentials: true });
    return await lastValueFrom(request);
  }

  async getOrgDoc(collection: OrgCollectionKey, id: string): Promise<OrgDocument> {
    const request = this._http.get<OrgDocument>(`/api/organisations/${collection}/${id}`, { withCredentials: true });
    return await lastValueFrom(request);
  }

  async saveOrgDoc(collection: OrgCollectionKey, id: string, data: OrgDocument): Promise<OrgDocument> {
    const request = this._http.post<OrgDocument>(`/api/organisations/${collection}/${id}`, data, { withCredentials: true });
    return await lastValueFrom(request);
  }

  async deleteOrgDoc(collection: OrgCollectionKey, id: string): Promise<void> {
    const request = this._http.delete<void>(`/api/organisations/${collection}/${id}`, { withCredentials: true });
    return await lastValueFrom(request);
  }

  async getOrgSettings(): Promise<OrgSettings> {
    const request = this._http.get<OrgSettings>('/api/organisations/settings', { withCredentials: true });
    return await lastValueFrom(request);
  }

  async saveOrgSettings(settings: OrgSettings): Promise<OrgSettings> {
    const request = this._http.post<OrgSettings>('/api/organisations/settings', settings, { withCredentials: true });
    return await lastValueFrom(request);
  }
}

