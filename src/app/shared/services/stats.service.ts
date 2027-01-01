import { Injectable, inject } from '@angular/core';
import { HttpClient, HttpParams } from '@angular/common/http';
import { lastValueFrom } from 'rxjs';

export type StatsGroup = 'day' | 'path' | 'referrer' | 'source' | 'country' | 'device';

export interface StatsRow {
  key: string | null;
  views: number;
  visitors: number;
  avgEngagedSeconds: number;
}

export interface StatsSummary {
  from: string;
  to: string;
  by: StatsGroup;
  totalViews: number;
  rows: StatsRow[];
}

export interface StatsSessionDay {
  day: string;
  visitors: number;
  sessions: number;
  pageviews: number;
  pagesPerSession: number;
  bounceRate: number;
  avgSessionSeconds: number;
  medianSessionSeconds: number;
  avgEngagedSecondsPerView: number;
}

export interface StatsSessions extends Omit<StatsSessionDay, 'day'> {
  from: string;
  to: string;
  entryPages: { path: string; sessions: number }[];
  exitPages: { path: string; sessions: number }[];
  days: StatsSessionDay[];
}

/** Reads src/server-stats.ts with the admin login cookie (the admin Stats page). */
@Injectable({ providedIn: 'root' })
export class StatsService {
  private _http = inject(HttpClient);

  summary(by: StatsGroup, from: string, to: string, limit = 20): Promise<StatsSummary> {
    const params = new HttpParams({ fromObject: { by, from, to, limit } });
    return lastValueFrom(this._http.get<StatsSummary>('/api/stats/summary', { params, withCredentials: true }));
  }

  sessions(from: string, to: string): Promise<StatsSessions> {
    const params = new HttpParams({ fromObject: { from, to } });
    return lastValueFrom(this._http.get<StatsSessions>('/api/stats/sessions', { params, withCredentials: true }));
  }
}
