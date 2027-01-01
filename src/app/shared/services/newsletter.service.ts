import { Injectable, PLATFORM_ID, inject } from '@angular/core';
import { isPlatformBrowser } from '@angular/common';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { lastValueFrom } from 'rxjs';

export interface NewsletterStatus {
  enabled: boolean;
  guideUrl: string;
}

export interface NewsletterAdminView {
  enabled: boolean;
  guideUrl: string;
  blockers: string[];
  counts: Record<string, number>;
  activeBySource: { source: string; count: number }[];
  /** The latest failed sends of any site email (orders too), newest first. */
  recentFailures: { at: string; kind: string; ref: string | null; permanent: boolean; code: string | null; message: string }[];
}

/** What went wrong, as the sign-up form words it. */
export type NewsletterError = 'invalid_email' | 'rate_limited' | 'unavailable' | 'invalid_token' | 'expired_token';

const DISABLED: NewsletterStatus = { enabled: false, guideUrl: '' };

/** Talks to src/server-newsletter.ts. */
@Injectable({ providedIn: 'root' })
export class NewsletterService {
  // Optional so components that merely include the form still work where no HttpClient is provided.
  private _http = inject(HttpClient, { optional: true });
  private _platformId = inject(PLATFORM_ID);
  private _status: Promise<NewsletterStatus> | null = null;

  /** Whether the newsletter is switched on; checked once per page load, in the browser only. */
  status(): Promise<NewsletterStatus> {
    if (!isPlatformBrowser(this._platformId) || !this._http) return Promise.resolve(DISABLED);
    this._status ??= lastValueFrom(this._http.get<NewsletterStatus>('/api/newsletter/status'))
      .catch(() => DISABLED);
    return this._status;
  }

  async signup(email: string, source: string, website: string): Promise<void> {
    await this.post('/api/newsletter', { email, source, website });
  }

  async confirm(token: string): Promise<void> {
    await this.post('/api/newsletter/confirm', { token });
  }

  async unsubscribe(token: string): Promise<void> {
    await this.post('/api/newsletter/unsubscribe', { token });
  }

  async adminView(): Promise<NewsletterAdminView> {
    return await lastValueFrom(this.http().get<NewsletterAdminView>('/api/newsletter/admin', { withCredentials: true }));
  }

  async saveAdmin(settings: { enabled: boolean; guideUrl: string }): Promise<NewsletterAdminView> {
    return await lastValueFrom(this.http().post<NewsletterAdminView>('/api/newsletter/admin', settings, { withCredentials: true }));
  }

  private http(): HttpClient {
    if (!this._http) throw new Error('HttpClient is not available');
    return this._http;
  }

  /** Posts JSON; rejects with a NewsletterError. */
  private async post(url: string, body: unknown): Promise<void> {
    try {
      await lastValueFrom(this.http().post(url, body));
    } catch (error) {
      const code = (error as HttpErrorResponse)?.error?.error;
      const status = (error as HttpErrorResponse)?.status;
      if (status === 429) throw 'rate_limited' as NewsletterError;
      if (code === 'invalid_email' || code === 'invalid_token' || code === 'expired_token') throw code as NewsletterError;
      throw 'unavailable' as NewsletterError;
    }
  }
}
