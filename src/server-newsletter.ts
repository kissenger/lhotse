// Newsletter: double opt-in sign-up, confirmation, unsubscribe, the welcome emails, and the admin
// on/off switch. Emails go through the site's one mail module (server-mail.ts, Google Workspace).
//
// Privacy: no IP address is stored (the sign-up rate limit counts in memory only), no open or click
// tracking, and email addresses and tokens are never logged.
import express from 'express';
import rateLimit from 'express-rate-limit';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { NewsletterSettingsModel, SubscriberModel } from '../schema/subscriber';
import { requireAdmin, verifyToken } from './server-auth';
import { GMAIL_USER, isPermanentMailError, recordMailFailure, sendMail } from './server-mail';
import { MailFailureModel } from '../schema/mail-failure';
import { shopItems as shopItemsConfig } from './environments/environment._shopItems';
import {
  confirmationEmail, CONSENT_VERSION, contentTodos, EmailContent, guideAgainEmail, isNewsletterSource,
  MAX_WELCOME_FAILURES, nextWelcomeAt, normaliseEmail, requestEmailAllowance, WELCOME_STEPS, welcomeEmail,
} from './server-newsletter-utils';
import 'dotenv/config';

const newsletter = express();

const SETTINGS_FILTER = { __type: 'newsletter-settings' };
const LIVE_ORIGIN = 'https://snorkelology.co.uk';
// Sign-ups are accepted from these sites only; links in each subscriber's emails go back to theirs.
const ALLOWED_ORIGINS = new Set([LIVE_ORIGIN, 'https://beta.snorkelology.co.uk', 'http://localhost:4000']);
const CONFIRM_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const WELCOME_JOB_INTERVAL_MS = 60 * 60 * 1000;
const WELCOME_CLAIM_MS = 10 * 60 * 1000;
const FROM = process.env['NEWSLETTER_FROM'] || `Snorkelology <${GMAIL_USER}>`;

// --- Settings --------------------------------------------------------------------------------------

interface NewsletterSettings {
  enabled: boolean;
  guideUrl: string;
}

let settingsCache: { value: NewsletterSettings; at: number } | null = null;
const SETTINGS_CACHE_MS = 30 * 1000;

async function readSettings(fresh = false): Promise<NewsletterSettings> {
  if (!fresh && settingsCache && Date.now() - settingsCache.at < SETTINGS_CACHE_MS) return settingsCache.value;
  const doc: any = await NewsletterSettingsModel.findOne(SETTINGS_FILTER).lean();
  const value = { enabled: doc?.enabled === true, guideUrl: typeof doc?.guideUrl === 'string' ? doc.guideUrl : '' };
  settingsCache = { value, at: Date.now() };
  return value;
}

/** Everything that must be in place before the switch can be turned on. */
function launchBlockers(settings: NewsletterSettings): string[] {
  const blockers: string[] = [];
  if (!process.env['NEWSLETTER_TOKEN_SECRET']) blockers.push('NEWSLETTER_TOKEN_SECRET is not set on the server.');
  if (!settings.guideUrl) blockers.push('Add the link to the guide PDF.');
  blockers.push(...contentTodos().map((todo) => `Email text still marked TODO: ${todo}`));
  return blockers;
}

/** Whether the newsletter is switched on (for SSR: robots on /newsletter, and the footer). */
export async function isNewsletterEnabled(): Promise<boolean> {
  try {
    return (await readSettings()).enabled;
  } catch {
    return false;
  }
}

// --- Tokens ----------------------------------------------------------------------------------------

const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

function unsubscribeSignature(id: string): string {
  const secret = process.env['NEWSLETTER_TOKEN_SECRET'];
  if (!secret) throw new Error('NEWSLETTER_TOKEN_SECRET is not set');
  return createHmac('sha256', secret).update(`unsubscribe:${id}`).digest('base64url').slice(0, 32);
}

/** A never-expiring unsubscribe token: the subscriber ID signed with NEWSLETTER_TOKEN_SECRET. */
function unsubscribeToken(id: string): string {
  return `${id}.${unsubscribeSignature(id)}`;
}

/** The subscriber ID from a valid unsubscribe token, or null. */
function verifyUnsubscribeToken(token: unknown): string | null {
  if (typeof token !== 'string') return null;
  const match = /^([a-f0-9]{24})\.([A-Za-z0-9_-]{32})$/.exec(token);
  if (!match) return null;
  let expected: string;
  try {
    expected = unsubscribeSignature(match[1]);
  } catch {
    return null;
  }
  const a = Buffer.from(match[2]);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b) ? match[1] : null;
}

// --- Sending ---------------------------------------------------------------------------------------

const signedBookPrice = (() => {
  const item = shopItemsConfig.SHOP_ITEMS.find((i: any) => /signed/i.test(i.name));
  return item ? `£${Number(item.unit_amount.value).toFixed(2)}` : 'a signed copy';
})();

function originFor(subscriber: any): string {
  return ALLOWED_ORIGINS.has(subscriber.siteOrigin) ? subscriber.siteOrigin : LIVE_ORIGIN;
}

/** Sends a marketing email (welcome, guide again) with the unsubscribe link and one-click headers. */
async function sendListEmail(subscriber: any, build: (unsubscribeUrl: string) => EmailContent): Promise<void> {
  const origin = originFor(subscriber);
  const token = unsubscribeToken(String(subscriber._id));
  const unsubscribeUrl = `${origin}/newsletter/unsubscribe#${token}`;
  const content = build(unsubscribeUrl);
  await sendMail({
    from: FROM,
    to: subscriber.email,
    subject: content.subject,
    html: content.html,
    text: content.text,
    headers: {
      // Mail apps post straight to this; the signed token in the query is what authorises it.
      'List-Unsubscribe': `<${origin}/api/newsletter/unsubscribe?t=${token}>, <mailto:${GMAIL_USER}?subject=unsubscribe>`,
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
    },
  });
}

async function sendConfirmation(subscriber: any, token: string): Promise<void> {
  const origin = originFor(subscriber);
  const content = confirmationEmail(`${origin}/newsletter/confirm?utm_source=email_confirm#${token}`, { origin });
  await sendMail({ from: FROM, to: subscriber.email, subject: content.subject, html: content.html, text: content.text });
}

function welcomeContext(subscriber: any, guideUrl: string, unsubscribeUrl: string) {
  return { origin: originFor(subscriber), guideUrl, signedBookPrice, unsubscribeUrl };
}

// --- Sign-up ---------------------------------------------------------------------------------------

const signupRateLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 5,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  handler: (_req, res) => { res.status(429).json({ error: 'rate_limited' }); },
});

function noStore(res: express.Response): void {
  res.setHeader('Cache-Control', 'private, no-store');
}

/** Requests must come from our own pages: the Origin header is one of ALLOWED_ORIGINS. */
function siteOrigin(req: express.Request): string | null {
  const origin = req.get('origin');
  return origin && ALLOWED_ORIGINS.has(origin) ? origin : null;
}

newsletter.get('/api/newsletter/status', async (_req, res) => {
  noStore(res);
  try {
    const settings = await readSettings();
    res.json({ enabled: settings.enabled, guideUrl: settings.enabled ? settings.guideUrl : '' });
  } catch {
    res.json({ enabled: false, guideUrl: '' });
  }
});

newsletter.post('/api/newsletter', signupRateLimit, async (req, res) => {
  noStore(res);
  try {
    if (!(await readSettings()).enabled) {
      res.status(404).json({ error: 'not_found' });
      return;
    }
    const origin = siteOrigin(req);
    if (!origin) {
      res.status(403).json({ error: 'forbidden' });
      return;
    }
    if (!req.is('application/json')) {
      res.status(415).json({ error: 'unsupported_media_type' });
      return;
    }
    const body = req.body ?? {};
    // The hidden trap field: people never see it, form-filling bots do.
    if (typeof body.website === 'string' && body.website.trim()) {
      res.status(202).json({ status: 'check_email' });
      return;
    }
    const email = normaliseEmail(body.email);
    if (!email) {
      res.status(400).json({ error: 'invalid_email' });
      return;
    }
    if (!isNewsletterSource(body.source)) {
      res.status(400).json({ error: 'invalid_source' });
      return;
    }
    await handleSignup(email, body.source, origin);
    // The same answer whoever the address belongs to, so the list can't be probed.
    res.status(202).json({ status: 'check_email' });
  } catch (err) {
    console.error('newsletter sign-up failed:', (err as Error)?.message);
    res.status(503).json({ error: 'unavailable' });
  }
});

async function handleSignup(email: string, source: string, origin: string): Promise<void> {
  const now = new Date();
  const existing: any = await SubscriberModel.findOne({ email }).lean();
  const allowance = requestEmailAllowance({
    lastRequestEmailAt: existing?.lastRequestEmailAt ?? null,
    requestEmailDay: existing?.requestEmailDay ?? null,
    requestEmailCount: existing?.requestEmailCount ?? 0,
  }, now);
  if (!allowance.allowed) return;  // over the per-address limit: answer as normal, send nothing
  const counters = { lastRequestEmailAt: now, requestEmailDay: allowance.requestEmailDay, requestEmailCount: allowance.requestEmailCount };
  // If the email can't be sent, give the allowance back so the visitor's retry isn't silently dropped.
  const previousCounters = {
    lastRequestEmailAt: existing?.lastRequestEmailAt ?? null,
    requestEmailDay: existing?.requestEmailDay ?? null,
    requestEmailCount: existing?.requestEmailCount ?? 0,
  };
  const failed = (kind: string, ref: unknown) => async (err: unknown) => {
    await recordMailFailure(kind, ref ? String(ref) : null, err);
    await SubscriberModel.updateOne({ email }, { $set: previousCounters }).catch(() => {});
    throw err;
  };

  if (existing?.status === 'active') {
    const settings = await readSettings();
    await SubscriberModel.updateOne({ _id: existing._id }, { $set: counters });
    await sendListEmail(existing, (unsubscribeUrl) => guideAgainEmail(settings.guideUrl, { origin: originFor(existing), unsubscribeUrl }))
      .catch(failed('newsletter-guide-again', existing._id));
    return;
  }

  // New, pending, unsubscribed or bounced: (re)start as pending with a fresh confirmation link.
  const token = randomBytes(32).toString('base64url');
  const subscriber: any = await SubscriberModel.findOneAndUpdate(
    { email },
    {
      $set: {
        email, status: 'pending', source, consentVersion: CONSENT_VERSION, requestedAt: now, siteOrigin: origin,
        confirmTokenHash: hashToken(token), confirmExpiresAt: new Date(now.getTime() + CONFIRM_TTL_MS),
        pendingExpiresAt: new Date(now.getTime() + CONFIRM_TTL_MS),
        confirmedAt: null, unsubscribedAt: null, welcomeStep: 0, nextEmailAt: null, welcomeClaimedUntil: null, welcomeFailures: 0,
        ...counters,
      },
    },
    { upsert: true, new: true },
  ).lean();
  await sendConfirmation(subscriber, token).catch(failed('newsletter-confirmation', subscriber?._id));
}

// --- Confirm ---------------------------------------------------------------------------------------

newsletter.post('/api/newsletter/confirm', async (req, res) => {
  noStore(res);
  try {
    if (!siteOrigin(req)) {
      res.status(403).json({ error: 'forbidden' });
      return;
    }
    const token = req.body?.token;
    if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{40,60}$/.test(token)) {
      res.status(400).json({ error: 'invalid_token' });
      return;
    }
    const tokenHash = hashToken(token);
    const subscriber: any = await SubscriberModel.findOne({ confirmTokenHash: tokenHash }).lean();
    if (!subscriber) {
      res.status(400).json({ error: 'invalid_token' });
      return;
    }
    // Confirming twice gives the same answer: the hash stays on the record for a day after use.
    if (subscriber.status === 'active') {
      res.json({ status: 'confirmed' });
      return;
    }
    if (subscriber.status !== 'pending' || !subscriber.confirmExpiresAt || subscriber.confirmExpiresAt < new Date()) {
      res.status(400).json({ error: 'expired_token' });
      return;
    }
    const now = new Date();
    const confirmed: any = await SubscriberModel.findOneAndUpdate(
      { _id: subscriber._id, status: 'pending', confirmTokenHash: tokenHash },
      { $set: { status: 'active', confirmedAt: now, confirmExpiresAt: null, pendingExpiresAt: null,
                welcomeStep: 0, nextEmailAt: now, welcomeFailures: 0,
                // Claimed while welcome email 1 is sent below, so the hourly job can't send it too.
                welcomeClaimedUntil: new Date(now.getTime() + WELCOME_CLAIM_MS) } },
      { new: true },
    ).lean();
    if (confirmed) {
      // Welcome email 1 straight away; if it fails, the hourly job retries it.
      await sendWelcome(confirmed).catch(() => {});
    }
    res.json({ status: 'confirmed' });
  } catch (err) {
    console.error('newsletter confirm failed:', (err as Error)?.message);
    res.status(503).json({ error: 'unavailable' });
  }
});

// --- Unsubscribe -----------------------------------------------------------------------------------

// No Origin or JSON check here: mail apps post a small form from elsewhere (one-click unsubscribe),
// with the token in the query string. The signed token is what protects it.
newsletter.post('/api/newsletter/unsubscribe', express.urlencoded({ extended: false, limit: '1kb' }), async (req, res) => {
  noStore(res);
  const token = typeof req.query['t'] === 'string' ? req.query['t'] : req.body?.token;
  const id = verifyUnsubscribeToken(token);
  if (!id) {
    res.status(400).json({ error: 'invalid_token' });
    return;
  }
  try {
    await SubscriberModel.updateOne(
      { _id: id, status: { $ne: 'unsubscribed' } },
      {
        // Keep the address, status and dates so they are never emailed again; clear the rest.
        $set: { status: 'unsubscribed', unsubscribedAt: new Date(), source: null, consentVersion: null, siteOrigin: null,
                confirmTokenHash: null, confirmExpiresAt: null, pendingExpiresAt: null, nextEmailAt: null,
                welcomeClaimedUntil: null },
      },
    );
    res.json({ status: 'unsubscribed' });
  } catch (err) {
    console.error('newsletter unsubscribe failed:', (err as Error)?.message);
    res.status(503).json({ error: 'unavailable' });
  }
});

// --- Admin -----------------------------------------------------------------------------------------

async function adminView() {
  const settings = await readSettings(true);
  const [byStatus, bySource, recentFailures] = await Promise.all([
    SubscriberModel.aggregate([{ $group: { _id: '$status', n: { $sum: 1 } } }]),
    SubscriberModel.aggregate([{ $match: { status: 'active' } }, { $group: { _id: '$source', n: { $sum: 1 } } }, { $sort: { n: -1 } }]),
    MailFailureModel.find({}, { _id: 0 }).sort({ at: -1 }).limit(20).lean(),
  ]);
  return {
    enabled: settings.enabled,
    guideUrl: settings.guideUrl,
    blockers: launchBlockers(settings),
    counts: Object.fromEntries(byStatus.map((r: any) => [r._id, r.n])),
    activeBySource: bySource.map((r: any) => ({ source: r._id ?? 'unknown', count: r.n })),
    recentFailures,
  };
}

newsletter.get('/api/newsletter/admin', verifyToken, requireAdmin, async (_req, res) => {
  noStore(res);
  res.json(await adminView());
});

newsletter.post('/api/newsletter/admin', verifyToken, requireAdmin, async (req, res) => {
  noStore(res);
  const enabled = req.body?.enabled === true;
  const rawGuideUrl = typeof req.body?.guideUrl === 'string' ? req.body.guideUrl.trim() : '';
  if (rawGuideUrl && !/^(https:\/\/|\/)[^\s<>"]+$/.test(rawGuideUrl)) {
    res.status(400).json({ message: 'The guide link must start with https:// or /.' });
    return;
  }
  const blockers = launchBlockers({ enabled, guideUrl: rawGuideUrl });
  if (enabled && blockers.length) {
    res.status(400).json({ message: 'The newsletter can\'t be switched on yet.', blockers });
    return;
  }
  await NewsletterSettingsModel.findOneAndUpdate(
    SETTINGS_FILTER,
    { __type: 'newsletter-settings', enabled, guideUrl: rawGuideUrl },
    { upsert: true },
  );
  settingsCache = null;
  res.json(await adminView());
});

// --- Welcome emails --------------------------------------------------------------------------------

/**
 * Sends the subscriber's next welcome email, if they are still active, then schedules the one after.
 * Permanent rejections mark the address bounced; other failures are retried up to MAX_WELCOME_FAILURES.
 */
async function sendWelcome(subscriber: any): Promise<void> {
  const step = (subscriber.welcomeStep ?? 0) + 1;
  const current: any = await SubscriberModel.findById(subscriber._id).lean();
  if (!current || current.status !== 'active' || current.welcomeStep >= step) return;
  const settings = await readSettings();
  try {
    await sendListEmail(current, (unsubscribeUrl) => welcomeEmail(step, welcomeContext(current, settings.guideUrl, unsubscribeUrl)));
  } catch (err) {
    await recordMailFailure(`newsletter-welcome-${step}`, String(current._id), err);
    if (isPermanentMailError(err)) {
      await SubscriberModel.updateOne({ _id: current._id }, { $set: { status: 'bounced', bouncedAt: new Date(), nextEmailAt: null, welcomeClaimedUntil: null } });
    } else {
      const failures = (current.welcomeFailures ?? 0) + 1;
      await SubscriberModel.updateOne({ _id: current._id }, {
        $set: { welcomeFailures: failures, welcomeClaimedUntil: null, ...(failures >= MAX_WELCOME_FAILURES ? { nextEmailAt: null } : {}) },
      });
    }
    throw err;
  }
  await SubscriberModel.updateOne({ _id: current._id, welcomeStep: current.welcomeStep }, {
    $set: { welcomeStep: step, nextEmailAt: nextWelcomeAt(current.confirmedAt, step), welcomeFailures: 0, welcomeClaimedUntil: null },
  });
}

async function runWelcomeJob(): Promise<void> {
  const settings = await readSettings(true);
  if (!settings.enabled) return;
  const now = new Date();
  // Confirmation token hashes are kept a day after use, so a second click still says "confirmed".
  await SubscriberModel.updateMany(
    { status: 'active', confirmTokenHash: { $ne: null }, confirmedAt: { $lt: new Date(now.getTime() - 24 * 60 * 60 * 1000) } },
    { $set: { confirmTokenHash: null } },
  );
  for (let i = 0; i < 200; i += 1) {
    // Claim one due subscriber at a time, so two processes can never send the same email.
    const claimed: any = await SubscriberModel.findOneAndUpdate(
      {
        status: 'active', welcomeStep: { $lt: WELCOME_STEPS }, nextEmailAt: { $ne: null, $lte: now },
        $or: [{ welcomeClaimedUntil: null }, { welcomeClaimedUntil: { $lt: now } }],
      },
      { $set: { welcomeClaimedUntil: new Date(now.getTime() + WELCOME_CLAIM_MS) } },
      { new: true, sort: { nextEmailAt: 1 } },
    ).lean();
    if (!claimed) return;
    await sendWelcome(claimed).catch((err) => console.error('newsletter welcome email failed:', (err as Error)?.message));
    await new Promise((resolve) => setTimeout(resolve, 3000));  // stay well inside Gmail's sending limits
  }
}

/**
 * Starts the hourly welcome-email job. In PM2 cluster mode only instance 0 runs it; claims in the
 * database stop duplicates even if beta's process runs it against the same data.
 */
export function startNewsletterJobs(): void {
  const instance = process.env['NODE_APP_INSTANCE'];
  if (instance !== undefined && instance !== '0') return;
  if (process.env['NEWSLETTER_JOBS'] === 'off') return;
  const run = () => { runWelcomeJob().catch((err) => console.error('newsletter welcome job failed:', (err as Error)?.message)); };
  setTimeout(run, 60 * 1000).unref();
  setInterval(run, WELCOME_JOB_INTERVAL_MS).unref();
}

export { newsletter };
