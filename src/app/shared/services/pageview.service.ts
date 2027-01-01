import { Injectable, PLATFORM_ID, inject } from '@angular/core';
import { DOCUMENT, isPlatformBrowser } from '@angular/common';
import { NavigationEnd, Router } from '@angular/router';
import { filter } from 'rxjs/operators';
import { PRIVATE_PATH_PREFIXES } from '../../../server-stats-utils';

const HIT_URL = '/api/stats/hit';

/**
 * Cookie-free page-view beacon (see src/server-stats.ts). Sends one hit per page view, including
 * in-app navigation, and when the visitor leaves a page, how long it was visible. Nothing is stored in
 * the browser. Skipped for admin pages, automated browsers, and visitors who send Do Not Track or
 * Global Privacy Control.
 */
@Injectable({ providedIn: 'root' })
export class PageviewService {
  private _router = inject(Router);
  private _platformId = inject(PLATFORM_ID);
  private _document = inject(DOCUMENT);

  private _started = false;
  private _first = true;
  private _path: string | null = null;
  private _viewId: string | null = null;
  private _engagedMs = 0;
  private _visibleSince: number | null = null;

  start(): void {
    if (this._started || !isPlatformBrowser(this._platformId) || !this.allowed()) return;
    this._started = true;
    this._router.events
      .pipe(filter((e): e is NavigationEnd => e instanceof NavigationEnd))
      .subscribe((e) => this.onNavigation(e.urlAfterRedirects));
    this._document.addEventListener('visibilitychange', () => {
      if (this._document.visibilityState === 'hidden') {
        this.pause();
        this.sendLeave();
      } else {
        this.resume();
      }
    });
    // pagehide also covers tabs closed while visible and pages put into the back/forward cache.
    this._document.defaultView?.addEventListener('pagehide', () => {
      this.pause();
      this.sendLeave();
    });
  }

  private allowed(): boolean {
    const nav = this._document.defaultView?.navigator as (Navigator & { globalPrivacyControl?: boolean }) | undefined;
    if (!nav) return false;
    if (nav.webdriver) return false;  // Playwright, Puppeteer, Lighthouse and the nightly checks
    if (nav.globalPrivacyControl === true || nav.doNotTrack === '1') return false;
    return true;
  }

  private onNavigation(url: string): void {
    const path = url.split(/[?#]/)[0] || '/';
    if (path === this._path) return;  // only the query or fragment changed
    this.pause();
    this.sendLeave();
    this._path = path;
    this._viewId = null;
    if (PRIVATE_PATH_PREFIXES.some((prefix) => path === prefix || path.startsWith(prefix + '/'))) return;

    this._viewId = randomId();
    this._engagedMs = 0;
    this.resume();
    // The referrer and campaign source belong to the landing page only.
    const ref = this._first ? this._document.referrer : '';
    const source = this._first ? new URL(url, 'https://x').searchParams.get('utm_source') : null;
    this._first = false;
    this.send({ type: 'view', id: this._viewId, path, ref, source });
  }

  private resume(): void {
    if (this._viewId && this._visibleSince === null && this._document.visibilityState !== 'hidden') {
      this._visibleSince = Date.now();
    }
  }

  private pause(): void {
    if (this._visibleSince !== null) {
      this._engagedMs += Date.now() - this._visibleSince;
      this._visibleSince = null;
    }
  }

  private sendLeave(): void {
    if (this._viewId) this.send({ type: 'leave', id: this._viewId, engagedMs: this._engagedMs });
  }

  private send(data: Record<string, unknown>): void {
    const body = JSON.stringify(data);
    const nav = this._document.defaultView?.navigator;
    try {
      // text/plain keeps the beacon a simple request; the server parses it as JSON.
      if (nav?.sendBeacon && nav.sendBeacon(HIT_URL, new Blob([body], { type: 'text/plain' }))) return;
      void fetch(HIT_URL, { method: 'POST', body, keepalive: true, headers: { 'Content-Type': 'text/plain' } }).catch(() => {});
    } catch {
      // Stats must never break the page.
    }
  }
}

function randomId(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}
