// Page-view stats: a cookie-free browser beacon writes one document per page view, and a read-only API
// serves summaries and raw rows. Analysis tools use the STATS_API_KEY bearer token; the admin Stats page
// uses the normal admin login cookie instead.
// See tools/stats-api.md for how to query it.
//
// Privacy: no IP address, cookie or lasting ID is stored. `visitor` is sha256(daily salt + IP + user
// agent); each UTC day gets a new random salt, which is deleted about two days later, so a visitor can
// be followed within one day (for sessions and visit length) but never across days or back to an IP.
import express from 'express';
import rateLimit from 'express-rate-limit';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { PageviewModel, StatsSaltModel } from '../schema/pageview';
import { GROUP_FIELDS, parseHit, parseRange, summariseSessions, SessionView } from './server-stats-utils';
import { requireAdmin, verifyToken } from './server-auth';
import 'dotenv/config';

const stats = express();

const OWN_DOMAIN = process.env['SITE_DOMAIN'] || 'snorkelology.co.uk';
const MAX_SESSION_ROWS = 300_000;

// --- Writing: the beacon ---------------------------------------------------------------------------

const hitRateLimit = rateLimit({ windowMs: 60 * 1000, limit: 120, standardHeaders: 'draft-7', legacyHeaders: false });

let saltCache: { day: string; salt: string } | null = null;

async function saltFor(day: string): Promise<string> {
  if (saltCache?.day === day) return saltCache.salt;
  let doc: any;
  try {
    doc = await StatsSaltModel.findOneAndUpdate(
      { day },
      { $setOnInsert: { day, salt: randomBytes(32).toString('hex'), createdAt: new Date() } },
      { upsert: true, new: true },
    ).lean();
  } catch (err: any) {
    if (err?.code !== 11000) throw err;  // another process created it first
    doc = await StatsSaltModel.findOne({ day }).lean();
  }
  saltCache = { day, salt: doc.salt };
  return doc.salt;
}

async function visitorHash(req: express.Request): Promise<string> {
  const day = new Date().toISOString().slice(0, 10);
  const salt = await saltFor(day);
  return createHash('sha256').update(`${salt}|${req.ip}|${req.get('user-agent') ?? ''}`).digest('hex').slice(0, 24);
}

// The browser sends text/plain (navigator.sendBeacon's simple type), so parse it here.
stats.post('/api/stats/hit', hitRateLimit, express.text({ type: ['text/plain', 'application/json'], limit: '2kb' }),
  async (req, res) => {
    // Always 204: the beacon ignores the answer, and callers learn nothing about what was kept.
    res.status(204).end();
    try {
      let body: unknown = req.body;
      if (typeof body === 'string') {
        try { body = JSON.parse(body); } catch { return; }
      }
      const parsed = parseHit(body, { userAgent: req.get('user-agent'), country: req.get('cf-ipcountry') }, OWN_DOMAIN);
      if (!parsed) return;
      const visitor = await visitorHash(req);
      if (parsed.kind === 'view') {
        await PageviewModel.create({ ...parsed.hit, ts: new Date(), visitor }).catch((err: any) => {
          if (err?.code !== 11000) throw err;  // a repeated view ID is ignored
        });
      } else {
        // Only the visitor who made the view can set its engaged time.
        await PageviewModel.updateOne({ viewId: parsed.hit.viewId, visitor }, { $max: { engagedMs: parsed.hit.engagedMs } });
      }
    } catch (err) {
      console.error('stats hit failed', err);
    }
  });

// --- Reading: the analysis API -----------------------------------------------------------------------

const readRateLimit = rateLimit({ windowMs: 60 * 1000, limit: 60, standardHeaders: 'draft-7', legacyHeaders: false });

function requireStatsKey(req: express.Request, res: express.Response, next: express.NextFunction) {
  res.setHeader('Cache-Control', 'private, no-store');
  const key = process.env['STATS_API_KEY'];
  if (!key) {
    res.status(404).json({ error: 'Not found' });  // inactive until a key is configured
    return;
  }
  const header = req.get('authorization') || '';
  const provided = header.startsWith('Bearer ') ? header.slice(7) : '';
  const a = createHash('sha256').update(provided).digest();
  const b = createHash('sha256').update(key).digest();
  if (!provided || !timingSafeEqual(a, b)) {
    res.status(401).json({ error: 'Unauthorized' });
    return;
  }
  next();
}

/** The bearer key when an Authorization header is sent, otherwise an admin login. */
function requireStatsAccess(req: express.Request, res: express.Response, next: express.NextFunction) {
  if (!req.get('authorization') && (req as any).cookies?.__sn_token) {
    verifyToken(req, res, () => requireAdmin(req, res, next));
    return;
  }
  requireStatsKey(req, res, next);
}

type Handler = (req: express.Request, res: express.Response) => Promise<void>;
const guarded = (handler: Handler) => [readRateLimit, requireStatsAccess, (req: express.Request, res: express.Response) => {
  handler(req, res).catch((err) => {
    console.error('stats read failed', err);
    res.status(500).json({ error: 'Stats query failed' });
  });
}];

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** The Mongo filter for a request's from/to range and optional path prefix, or an error response. */
function matchFor(req: express.Request, res: express.Response): { filter: Record<string, unknown>; start: Date; end: Date } | null {
  const range = parseRange(req.query['from'], req.query['to']);
  if ('error' in range) {
    res.status(400).json({ error: range.error });
    return null;
  }
  const filter: Record<string, unknown> = { ts: { $gte: range.start, $lt: range.end } };
  const path = req.query['path'];
  if (typeof path === 'string' && path) filter['path'] = { $regex: '^' + escapeRegex(path.toLowerCase()) };
  return { filter, start: range.start, end: range.end };
}

const dateOnly = (date: Date) => date.toISOString().slice(0, 10);
const lastDay = (end: Date) => dateOnly(new Date(end.getTime() - 1));

stats.get('/api/stats', ...guarded(async (_req, res) => {
  res.json({
    about: 'Snorkelology page-view stats. Dates are UTC, YYYY-MM-DD, both ends inclusive; the default range is the last 30 days.',
    endpoints: {
      'GET /api/stats/summary': 'Counts grouped by=day|path|referrer|source|country|device. Params: from, to, by, path (prefix), limit (max 500).',
      'GET /api/stats/sessions': 'Visitors, sessions, pages per session, bounce rate, session length, entry/exit pages, and the same per day. Params: from, to, path (prefix).',
      'GET /api/stats/pageviews': 'Raw page views, oldest first. Params: from, to, path (prefix), limit (max 5000), after (the previous response\'s next).',
    },
  });
}));

stats.get('/api/stats/summary', ...guarded(async (req, res) => {
  const match = matchFor(req, res);
  if (!match) return;
  const by = typeof req.query['by'] === 'string' ? req.query['by'] : 'day';
  const field = GROUP_FIELDS[by];
  if (!field) {
    res.status(400).json({ error: `by must be one of ${Object.keys(GROUP_FIELDS).join(', ')}` });
    return;
  }
  const limit = Math.min(Math.max(Number(req.query['limit']) || 50, 1), 500);
  const key = field === 'day' ? { $dateToString: { format: '%Y-%m-%d', date: '$ts' } } : `$${field}`;
  const rows = await PageviewModel.aggregate([
    { $match: match.filter },
    { $group: { _id: key, views: { $sum: 1 }, visitors: { $addToSet: '$visitor' }, engaged: { $avg: '$engagedMs' } } },
    { $project: { _id: 0, key: '$_id', views: 1, visitors: { $size: '$visitors' },
                  avgEngagedSeconds: { $round: [{ $divide: [{ $ifNull: ['$engaged', 0] }, 1000] }, 1] } } },
    { $sort: field === 'day' ? { key: 1 } : { views: -1 } },
    { $limit: limit },
  ]);
  const total = await PageviewModel.countDocuments(match.filter);
  res.json({ from: dateOnly(match.start), to: lastDay(match.end), by, totalViews: total, rows });
}));

stats.get('/api/stats/sessions', ...guarded(async (req, res) => {
  const match = matchFor(req, res);
  if (!match) return;
  const views = await PageviewModel.find(match.filter, { _id: 0, visitor: 1, ts: 1, path: 1, engagedMs: 1 })
    .limit(MAX_SESSION_ROWS + 1).lean<SessionView[]>();
  if (views.length > MAX_SESSION_ROWS) {
    res.status(413).json({ error: 'Too many page views in this range; ask for a shorter one' });
    return;
  }
  const byDay = new Map<string, SessionView[]>();
  for (const view of views) {
    const day = dateOnly(view.ts);
    const list = byDay.get(day);
    if (list) list.push(view); else byDay.set(day, [view]);
  }
  const days = [...byDay.keys()].sort().map((day) => {
    const { entryPages, exitPages, ...summary } = summariseSessions(byDay.get(day) as SessionView[], 0);
    return { day, ...summary };
  });
  res.json({
    from: dateOnly(match.start),
    to: lastDay(match.end),
    note: 'Visitors are counted per UTC day: the same person on two days counts twice.',
    ...summariseSessions(views),
    days,
  });
}));

stats.get('/api/stats/pageviews', ...guarded(async (req, res) => {
  const match = matchFor(req, res);
  if (!match) return;
  const limit = Math.min(Math.max(Number(req.query['limit']) || 1000, 1), 5000);
  const after = req.query['after'];
  if (after !== undefined) {
    if (typeof after !== 'string' || !/^[a-f0-9]{24}$/.test(after)) {
      res.status(400).json({ error: 'after must be the next value from a previous response' });
      return;
    }
    match.filter['_id'] = { $gt: after };
  }
  const docs = await PageviewModel.find(match.filter, { viewId: 0 }).sort({ _id: 1 }).limit(limit).lean();
  const rows = docs.map(({ _id, ...rest }: any) => rest);
  const next = docs.length === limit ? String((docs[docs.length - 1] as any)._id) : null;
  res.json({ from: dateOnly(match.start), to: lastDay(match.end), count: rows.length, next, rows });
}));

export { stats };
