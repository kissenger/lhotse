import {
  cleanCountry, cleanPath, cleanReferrer, cleanSource, deviceFromUserAgent, isBotUserAgent, MAX_ENGAGED_MS,
  parseHit, parseRange, SESSION_GAP_MS, summariseSessions, SessionView,
} from './server-stats-utils';

const CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';
const IPAD = 'Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';
const ID = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';

describe('server-stats-utils', () => {
  describe('cleanPath', () => {
    it('keeps the path only, lower-cased, without a trailing slash', () => {
      expect(cleanPath('/Articles/Octopus/?utm_source=ig#top')).toBe('/articles/octopus');
      expect(cleanPath('/')).toBe('/');
    });

    it('rejects private pages, protocol-relative URLs and odd characters', () => {
      expect(cleanPath('/dashboard')).toBeNull();
      expect(cleanPath('/orders/manual/123')).toBeNull();
      expect(cleanPath('//evil.example/x')).toBeNull();
      expect(cleanPath('/a<script>')).toBeNull();
      expect(cleanPath('articles')).toBeNull();
      expect(cleanPath(42)).toBeNull();
    });

    it('keeps public pages whose names start like private ones', () => {
      expect(cleanPath('/loginformation')).toBe('/loginformation');
    });
  });

  describe('cleanReferrer', () => {
    it('keeps the external host name only', () => {
      expect(cleanReferrer('https://l.instagram.com/?u=https%3A%2F%2Fsnorkelology.co.uk', 'snorkelology.co.uk')).toBe('l.instagram.com');
      expect(cleanReferrer('https://www.google.co.uk/search?q=x', 'snorkelology.co.uk')).toBe('google.co.uk');
    });

    it('drops our own domain, its subdomains, and junk', () => {
      expect(cleanReferrer('https://www.snorkelology.co.uk/shop', 'snorkelology.co.uk')).toBeNull();
      expect(cleanReferrer('https://beta.snorkelology.co.uk/', 'snorkelology.co.uk')).toBeNull();
      expect(cleanReferrer('javascript:alert(1)', 'snorkelology.co.uk')).toBeNull();
      expect(cleanReferrer('not a url', 'snorkelology.co.uk')).toBeNull();
      expect(cleanReferrer('', 'snorkelology.co.uk')).toBeNull();
    });
  });

  it('cleanSource reduces a utm_source to a safe token', () => {
    expect(cleanSource(' Instagram ')).toBe('instagram');
    expect(cleanSource('<b>')).toBe('b');
    expect(cleanSource('!!!')).toBeNull();
    expect(cleanSource(undefined)).toBeNull();
  });

  it('cleanCountry keeps real two-letter codes', () => {
    expect(cleanCountry('gb')).toBe('GB');
    expect(cleanCountry('XX')).toBeNull();
    expect(cleanCountry('T1')).toBeNull();
    expect(cleanCountry('GBR')).toBeNull();
  });

  it('recognises bots and devices', () => {
    expect(isBotUserAgent(undefined)).toBeTrue();
    expect(isBotUserAgent('Mozilla/5.0 (compatible; Googlebot/2.1)')).toBeTrue();
    expect(isBotUserAgent('Mozilla/5.0 HeadlessChrome/131.0')).toBeTrue();
    expect(isBotUserAgent(CHROME)).toBeFalse();
    expect(deviceFromUserAgent(CHROME)).toBe('desktop');
    expect(deviceFromUserAgent(IPHONE)).toBe('mobile');
    expect(deviceFromUserAgent(IPAD)).toBe('tablet');
  });

  describe('parseHit', () => {
    const headers = { userAgent: IPHONE, country: 'GB' };

    it('reads a page view', () => {
      const parsed = parseHit({ type: 'view', id: ID, path: '/shop?x=1', ref: 'https://l.instagram.com/', source: 'Instagram' },
        headers, 'snorkelology.co.uk');
      expect(parsed).toEqual({ kind: 'view', hit: { viewId: ID, path: '/shop', ref: 'l.instagram.com', source: 'instagram', country: 'GB', device: 'mobile' } });
    });

    it('reads a leave, capping the engaged time', () => {
      expect(parseHit({ type: 'leave', id: ID, engagedMs: 1234.6 }, headers, 'snorkelology.co.uk'))
        .toEqual({ kind: 'leave', hit: { viewId: ID, engagedMs: 1235 } });
      expect(parseHit({ type: 'leave', id: ID, engagedMs: 10 * MAX_ENGAGED_MS }, headers, 'snorkelology.co.uk'))
        .toEqual({ kind: 'leave', hit: { viewId: ID, engagedMs: MAX_ENGAGED_MS } });
    });

    it('drops bots, bad IDs, private pages and unknown types', () => {
      expect(parseHit({ type: 'view', id: ID, path: '/' }, { userAgent: 'curl/8.0' }, 'snorkelology.co.uk')).toBeNull();
      expect(parseHit({ type: 'view', id: 'short', path: '/' }, headers, 'snorkelology.co.uk')).toBeNull();
      expect(parseHit({ type: 'view', id: ID, path: '/login' }, headers, 'snorkelology.co.uk')).toBeNull();
      expect(parseHit({ type: 'leave', id: ID, engagedMs: -1 }, headers, 'snorkelology.co.uk')).toBeNull();
      expect(parseHit({ type: 'other', id: ID }, headers, 'snorkelology.co.uk')).toBeNull();
      expect(parseHit('nope', headers, 'snorkelology.co.uk')).toBeNull();
    });
  });

  describe('parseRange', () => {
    const now = new Date('2027-01-15T10:00:00Z');

    it('defaults to the 30 days up to today', () => {
      const range = parseRange(undefined, undefined, now) as { start: Date; end: Date };
      expect(range.end.toISOString()).toBe('2027-01-16T00:00:00.000Z');
      expect(range.start.toISOString()).toBe('2026-12-17T00:00:00.000Z');
    });

    it('includes both end dates', () => {
      const range = parseRange('2027-01-01', '2027-01-01', now) as { start: Date; end: Date };
      expect(range.start.toISOString()).toBe('2027-01-01T00:00:00.000Z');
      expect(range.end.toISOString()).toBe('2027-01-02T00:00:00.000Z');
    });

    it('rejects bad dates, reversed ranges and over-long ranges', () => {
      expect('error' in parseRange('2027-02-30', undefined, now)).toBeTrue();
      expect('error' in parseRange('01/01/2027', undefined, now)).toBeTrue();
      expect('error' in parseRange('2027-01-10', '2027-01-01', now)).toBeTrue();
      expect('error' in parseRange('2020-01-01', '2027-01-01', now)).toBeTrue();
    });
  });

  describe('summariseSessions', () => {
    const at = (minutes: number) => new Date(Date.UTC(2027, 0, 1, 9, 0) + minutes * 60_000);
    const view = (visitor: string, minutes: number, path: string, engagedMs: number | null = null): SessionView =>
      ({ visitor, ts: at(minutes), path, engagedMs });

    it('splits a visitor\'s views into sessions at long gaps', () => {
      const gap = SESSION_GAP_MS / 60_000 + 1;
      const summary = summariseSessions([
        view('a', 0, '/', 60_000),
        view('a', 2, '/shop', 30_000),
        view('a', 2 + gap, '/faq', 10_000),
        view('b', 5, '/articles/x', 90_000),
      ]);
      expect(summary.visitors).toBe(2);
      expect(summary.sessions).toBe(3);
      expect(summary.pageviews).toBe(4);
      expect(summary.pagesPerSession).toBe(1.33);
      expect(summary.bounceRate).toBe(0.667);
      // Sessions of 150 s (2 min + 30 s), 10 s and 90 s.
      expect(summary.avgSessionSeconds).toBe(83.3);
      expect(summary.medianSessionSeconds).toBe(90);
      expect(summary.avgEngagedSecondsPerView).toBe(47.5);
      expect(summary.entryPages[0]).toEqual({ path: '/', sessions: 1 });
    });

    it('handles no views', () => {
      const summary = summariseSessions([]);
      expect(summary.sessions).toBe(0);
      expect(summary.bounceRate).toBe(0);
    });
  });
});
