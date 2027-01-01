// Pure helpers for the page-view stats endpoints (server-stats.ts), kept free of Express, Mongoose
// and Node built-ins so they can be unit tested in the browser test runner.

// Admin and login pages are never recorded (the browser skips them too).
export const PRIVATE_PATH_PREFIXES = [
  '/admin', '/dashboard', '/login', '/orders', '/shop-settings', '/articleeditor', '/siteseditor',
  '/adminmap', '/organisations', '/county-descriptions', '/newsletter-settings', '/site-stats',
];

const BOT_USER_AGENT = /bot|crawl|spider|slurp|headless|lighthouse|pagespeed|preview|monitor|python|curl|wget|axios|node-fetch|playwright|puppeteer|selenium/i;
const MAX_PATH_LENGTH = 300;
const MAX_SOURCE_LENGTH = 60;
// Longer than this in one page view is someone who left the tab open, not reading.
export const MAX_ENGAGED_MS = 30 * 60 * 1000;
// A gap longer than this between a visitor's page views starts a new session.
export const SESSION_GAP_MS = 30 * 60 * 1000;

export type Device = 'mobile' | 'tablet' | 'desktop';

export interface ViewHit {
  viewId: string;
  path: string;
  ref: string | null;
  source: string | null;
  country: string | null;
  device: Device;
}

export interface LeaveHit {
  viewId: string;
  engagedMs: number;
}

export function isBotUserAgent(userAgent: string | undefined): boolean {
  return !userAgent || BOT_USER_AGENT.test(userAgent);
}

export function deviceFromUserAgent(userAgent: string): Device {
  if (/ipad|tablet|kindle|silk|playbook|(android(?!.*mobile))/i.test(userAgent)) return 'tablet';
  if (/mobi|iphone|ipod|android|blackberry|opera mini|iemobile/i.test(userAgent)) return 'mobile';
  return 'desktop';
}

/** The path alone: no query or fragment, no trailing slash, lower-case; null when unusable or private. */
export function cleanPath(value: unknown): string | null {
  if (typeof value !== 'string' || !value.startsWith('/') || value.startsWith('//')) return null;
  const path = (value.split(/[?#]/)[0].replace(/\/+$/, '') || '/').toLowerCase();
  if (path.length > MAX_PATH_LENGTH || !/^[a-z0-9/_\-.%~]*$/.test(path)) return null;
  if (PRIVATE_PATH_PREFIXES.some((prefix) => path === prefix || path.startsWith(prefix + '/'))) return null;
  return path;
}

/** The referring site's host name only; null for none, our own domain (or a subdomain), or anything unparseable. */
export function cleanReferrer(value: unknown, ownDomain: string): string | null {
  if (typeof value !== 'string' || !value) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    const host = url.hostname.toLowerCase().replace(/^www\./, '');
    const own = ownDomain.toLowerCase().replace(/^www\./, '');
    if (!host || host === own || host.endsWith('.' + own)) return null;
    return host.slice(0, 100);
  } catch {
    return null;
  }
}

/** A utm_source value reduced to a short safe token, or null. */
export function cleanSource(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const source = value.trim().toLowerCase().replace(/[^a-z0-9_.\-]/g, '').slice(0, MAX_SOURCE_LENGTH);
  return source || null;
}

/** Cloudflare's two-letter country code; XX (unknown) and T1 (Tor) become null. */
export function cleanCountry(value: unknown): string | null {
  if (typeof value !== 'string' || !/^[A-Za-z]{2}$/.test(value)) return null;
  const code = value.toUpperCase();
  return code === 'XX' || code === 'T1' ? null : code;
}

export function isViewId(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{16,40}$/.test(value);
}

/** Reads a beacon body: a page view, the engaged time for one when the visitor leaves it, or null to drop. */
export function parseHit(body: unknown, headers: { userAgent?: string; country?: string }, ownDomain: string):
    { kind: 'view'; hit: ViewHit } | { kind: 'leave'; hit: LeaveHit } | null {
  if (isBotUserAgent(headers.userAgent) || !body || typeof body !== 'object') return null;
  const data = body as Record<string, unknown>;
  if (!isViewId(data['id'])) return null;
  if (data['type'] === 'leave') {
    const engaged = Number(data['engagedMs']);
    if (!Number.isFinite(engaged) || engaged < 0) return null;
    return { kind: 'leave', hit: { viewId: data['id'], engagedMs: Math.min(Math.round(engaged), MAX_ENGAGED_MS) } };
  }
  if (data['type'] !== 'view') return null;
  const path = cleanPath(data['path']);
  if (!path) return null;
  return {
    kind: 'view',
    hit: {
      viewId: data['id'],
      path,
      ref: cleanReferrer(data['ref'], ownDomain),
      source: cleanSource(data['source']),
      country: cleanCountry(headers.country),
      device: deviceFromUserAgent(headers.userAgent as string),
    },
  };
}

const DAY_MS = 24 * 60 * 60 * 1000;
export const MAX_RANGE_DAYS = 400;

/** Parses from/to (YYYY-MM-DD, UTC, both inclusive) into [start, end); defaults to the last 30 days. */
export function parseRange(from: unknown, to: unknown, now = new Date()): { start: Date; end: Date } | { error: string } {
  const parse = (value: unknown): Date | null | undefined => {
    if (value === undefined || value === '') return undefined;
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
    const date = new Date(`${value}T00:00:00Z`);
    return Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value ? null : date;
  };
  const toDate = parse(to);
  const fromDate = parse(from);
  if (toDate === null || fromDate === null) return { error: 'from and to must be dates as YYYY-MM-DD' };
  const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const end = new Date((toDate ?? today).getTime() + DAY_MS);
  const start = fromDate ?? new Date(end.getTime() - 30 * DAY_MS);
  if (start >= end) return { error: 'from must not be after to' };
  if (end.getTime() - start.getTime() > MAX_RANGE_DAYS * DAY_MS) return { error: `the range may be at most ${MAX_RANGE_DAYS} days` };
  return { start, end };
}

/** The stored field behind each `by` value of the summary endpoint. */
export const GROUP_FIELDS: Record<string, string> = {
  day: 'day', path: 'path', referrer: 'ref', source: 'source', country: 'country', device: 'device',
};

export interface SessionView {
  visitor: string;
  ts: Date;
  path: string;
  engagedMs: number | null;
}

export interface SessionSummary {
  visitors: number;
  sessions: number;
  pageviews: number;
  pagesPerSession: number;
  bounceRate: number;
  avgSessionSeconds: number;
  medianSessionSeconds: number;
  avgEngagedSecondsPerView: number;
  entryPages: { path: string; sessions: number }[];
  exitPages: { path: string; sessions: number }[];
}

/**
 * Groups page views into sessions: one visitor-day's views, split wherever the gap between them is longer
 * than SESSION_GAP_MS. A session's length runs from its first view to the end of its last view's engaged
 * time, so a one-page session still has a length when the browser reported how long it was read.
 */
export function summariseSessions(views: SessionView[], top = 10): SessionSummary {
  const byVisitor = new Map<string, SessionView[]>();
  for (const view of views) {
    const list = byVisitor.get(view.visitor);
    if (list) list.push(view); else byVisitor.set(view.visitor, [view]);
  }
  const lengths: number[] = [];
  let sessions = 0;
  let bounces = 0;
  const entries = new Map<string, number>();
  const exits = new Map<string, number>();
  const count = (map: Map<string, number>, key: string) => map.set(key, (map.get(key) ?? 0) + 1);
  const close = (session: SessionView[]) => {
    sessions += 1;
    if (session.length === 1) bounces += 1;
    const first = session[0];
    const last = session[session.length - 1];
    lengths.push(last.ts.getTime() - first.ts.getTime() + (last.engagedMs ?? 0));
    count(entries, first.path);
    count(exits, last.path);
  };
  for (const list of byVisitor.values()) {
    list.sort((a, b) => a.ts.getTime() - b.ts.getTime());
    let session: SessionView[] = [];
    for (const view of list) {
      const previous = session[session.length - 1];
      if (previous && view.ts.getTime() - previous.ts.getTime() > SESSION_GAP_MS) {
        close(session);
        session = [];
      }
      session.push(view);
    }
    if (session.length) close(session);
  }
  const engaged = views.filter((v) => v.engagedMs !== null).map((v) => v.engagedMs as number);
  const sorted = [...lengths].sort((a, b) => a - b);
  const median = sorted.length ? sorted[Math.floor((sorted.length - 1) / 2)] : 0;
  const ranked = (map: Map<string, number>) => [...map.entries()]
    .sort((a, b) => b[1] - a[1]).slice(0, top).map(([path, n]) => ({ path, sessions: n }));
  const round = (value: number, places = 1) => Math.round(value * 10 ** places) / 10 ** places;
  return {
    visitors: byVisitor.size,
    sessions,
    pageviews: views.length,
    pagesPerSession: sessions ? round(views.length / sessions, 2) : 0,
    bounceRate: sessions ? round(bounces / sessions, 3) : 0,
    avgSessionSeconds: sessions ? round(lengths.reduce((a, b) => a + b, 0) / sessions / 1000) : 0,
    medianSessionSeconds: round(median / 1000),
    avgEngagedSecondsPerView: engaged.length ? round(engaged.reduce((a, b) => a + b, 0) / engaged.length / 1000) : 0,
    entryPages: ranked(entries),
    exitPages: ranked(exits),
  };
}
