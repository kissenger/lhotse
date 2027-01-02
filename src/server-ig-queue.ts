// Scheduled Instagram posting. The studio on the owners' PC hands over an approved post (caption,
// media, time); at that time this server publishes it through Instagram's API, so the PC can be off.
// The studio collects the result, and the owner is emailed if a post fails. Spec: IG_QUEUE_HANDOFF.md.
//
//   POST   /api/ig-queue/posts                 create (JSON), status incomplete
//   PUT    /api/ig-queue/posts/<id>/media/<n>  raw bytes of item n
//   POST   /api/ig-queue/posts/<id>/ready      all items present: status queued
//   GET    /api/ig-queue/posts[?since&status]  list (no captions)
//   GET    /api/ig-queue/posts/<id>            one post, with its caption
//   DELETE /api/ig-queue/posts/<id>            cancel
//
// A post can also ask for a Story version (its own file, the last media item) and a Facebook Page
// version (IG_QUEUE_CROSSPOST_HANDOFF.md). Both run after the feed post is out and recorded; neither
// changes the post's status, and neither is retried.
//
// Every call needs Bearer IG_QUEUE_KEY. The feature is off (404) without IG_QUEUE_KEY, IG_ACCESS_TOKEN
// and IG_ACCOUNT_ID. Posts are folders on disk (no database), in IG_QUEUE_DIR.
//
// Never publishing twice matters more than anything else here:
//   - Only the production server publishes. Beta gets the same .env (deploy.sh copies one file to both),
//     so it keeps its own queue folder and never calls Instagram; its API is for testing.
//   - Production runs two cluster processes: only instance 0 runs the timer, and a lock file on disk
//     lets one process publish at a time even so.
//   - Each status change happens under a per-post lock, so a cancel and a publish cannot overlap.
//   - A post found still 'publishing' by the process that holds the publisher lock was interrupted: it
//     is marked failed (it may or may not have gone out), never retried.
import express from 'express';
import rateLimit from 'express-rate-limit';
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { copyFile, link, mkdir, open, readdir, readFile, rename, rm, stat, unlink, utimes, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { hasExpectedSignature, parseContentLength, publicUrl } from './server-media-drop-utils';
import { mediaDropDir, mediaDropKey, publicBase } from './server-media-drop';
import { sendAlert } from './server-mail';
import {
  EXTENSION_BY_TYPE, INCOMPLETE_LIFETIME_MS, KEEP_FINAL_MS, PostStatus, QueuedPost, STATUSES, cancelOutcome,
  crosspostLines, describeDelay, dueState, feedIndexes, isFinal, isVideo, isoSeconds, mp4DurationSeconds, publicView,
  redact, validateNewPost, withDefaults,
} from './server-ig-queue-utils';
import 'dotenv/config';

// IG_GRAPH_URL and IG_RUPLOAD_URL are for local tests only (a fake Graph API); never set them on a server.
const GRAPH = process.env['IG_GRAPH_URL'] || 'https://graph.facebook.com/v23.0';
const RUPLOAD = process.env['IG_RUPLOAD_URL'] || 'https://rupload.facebook.com/video-upload/v23.0';
const HOUR_MS = 60 * 60 * 1000;
const TICK_MS = 60 * 1000;
const SWEEP_MS = 60 * 60 * 1000;
const POST_LOCK_STALE_MS = 60 * 1000;
const PUBLISHER_LOCK_STALE_MS = 30 * 60 * 1000;   // longer than the slowest publish (15 min video wait)
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

interface QueueOptions { stage: string }

let options: QueueOptions = { stage: 'dev' };

// --- Settings ------------------------------------------------------------------------------------

const key = () => process.env['IG_QUEUE_KEY'] ?? '';
const token = () => process.env['IG_ACCESS_TOKEN'] ?? '';
const accountId = () => process.env['IG_ACCOUNT_ID'] ?? '';
const isOn = () => !!(key() && token() && accountId());

/** Production publishes; other stages (beta, dev) only run the API, on their own folder, unless told to. */
function publishes(): boolean {
  return options.stage === 'prod' || process.env['IG_QUEUE_PUBLISH'] === 'true';
}

function queueDir(): string {
  const fallback = options.stage === 'prod' ? 'snorkelology-ig-queue' : `snorkelology-ig-queue-${options.stage}`;
  return resolve(process.env['IG_QUEUE_DIR'] || join(homedir(), fallback));
}

const postDir = (id: string) => join(queueDir(), id);
const mediaPath = (post: QueuedPost, n: number) => join(postDir(post.id), `${n}.${EXTENSION_BY_TYPE[post.media[n].type]}`);

// --- Storage -------------------------------------------------------------------------------------

async function readPost(id: string): Promise<QueuedPost | null> {
  if (!UUID.test(id)) return null;
  try {
    return withDefaults(JSON.parse(await readFile(join(postDir(id), 'post.json'), 'utf-8')) as QueuedPost);
  } catch {
    return null;
  }
}

/** Writes post.json atomically (temporary file, then rename), stamping updated_at. */
async function writePost(post: QueuedPost): Promise<QueuedPost> {
  post.updated_at = isoSeconds(Date.now());
  const temporary = join(postDir(post.id), `post.json.${randomUUID()}.tmp`);
  await writeFile(temporary, JSON.stringify(post, null, 2));
  await rename(temporary, join(postDir(post.id), 'post.json'));
  return post;
}

async function allPosts(): Promise<QueuedPost[]> {
  let names: string[];
  try {
    names = await readdir(queueDir());
  } catch {
    return [];
  }
  const posts = await Promise.all(names.filter((name) => UUID.test(name)).map((name) => readPost(name)));
  return posts.filter((post): post is QueuedPost => !!post);
}

async function deleteMediaFiles(post: QueuedPost): Promise<void> {
  let names: string[] = [];
  try {
    names = await readdir(postDir(post.id));
  } catch {
    return;
  }
  await Promise.all(names.filter((name) => name !== 'post.json' && name !== '.lock')
    .map((name) => unlink(join(postDir(post.id), name)).catch(() => undefined)));
}

// --- Locks (files created exclusively, so they work across processes) ----------------------------

async function tryLock(path: string, staleMs: number): Promise<boolean> {
  try {
    const handle = await open(path, 'wx');
    await handle.writeFile(`${process.pid} ${Date.now()}`);
    await handle.close();
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
  // Someone holds it. Take it over only if its process has gone (a restart mid-publish), or if it is
  // this process's own and far older than any use of it could be.
  try {
    const [pid, since] = (await readFile(path, 'utf-8')).split(' ').map(Number);
    let alive = true;
    try { process.kill(pid, 0); } catch (error) { alive = (error as NodeJS.ErrnoException).code === 'EPERM'; }
    if (!alive || (pid === process.pid && Date.now() - since > staleMs)) {
      await unlink(path).catch(() => undefined);
      return tryLock(path, staleMs);
    }
  } catch {
    // unreadable or removed meanwhile: not ours
  }
  return false;
}

/** Runs fn while holding the post's lock, waiting up to 5 s for it. */
async function withPostLock<T>(id: string, fn: () => Promise<T>): Promise<T> {
  const path = join(postDir(id), '.lock');
  for (let waited = 0; ; waited += 100) {
    if (await tryLock(path, POST_LOCK_STALE_MS)) break;
    if (waited >= 5000) throw new Error('post is busy');
    await new Promise((r) => setTimeout(r, 100));
  }
  try {
    return await fn();
  } finally {
    await unlink(path).catch(() => undefined);
  }
}

// --- HTTP helpers --------------------------------------------------------------------------------

function isAuthorised(req: express.Request): boolean {
  const match = /^Bearer (.+)$/.exec(req.get('authorization') ?? '');
  if (!match) return false;
  const digest = (value: string) => createHash('sha256').update(value).digest();
  return timingSafeEqual(digest(match[1]), digest(key()));
}

function requireKey(req: express.Request, res: express.Response, next: express.NextFunction): void {
  res.setHeader('Cache-Control', 'no-store');
  if (!isOn()) {
    res.status(404).json({ error: 'Not found' });
    return;
  }
  if (!isAuthorised(req)) {
    res.status(401).json({ error: 'Unauthorized' });
    return;
  }
  next();
}

function fail(res: express.Response, status: number, error: string): void {
  if (!res.headersSent) res.status(status).json({ error });
}

/** Sends the answer, then closes the connection so a client still sending does not hold it open. */
function rejectUpload(req: express.Request, res: express.Response, status: number, error: string): void {
  if (res.headersSent) return;
  res.setHeader('Connection', 'close');
  res.status(status).json({ error });
  res.on('finish', () => req.destroy());
}

class SizeError extends Error {}

/** Counts bytes, keeps the first eight, and stops once more than `limit` have come. */
class ByteCounter extends Transform {
  bytes = 0;
  head = Buffer.alloc(0);
  constructor(private readonly limit: number) { super(); }
  override _transform(chunk: Buffer, _encoding: BufferEncoding, callback: (error?: Error | null, data?: Buffer) => void): void {
    this.bytes += chunk.length;
    if (this.bytes > this.limit) {
      callback(new SizeError());
      return;
    }
    if (this.head.length < 8) this.head = Buffer.concat([this.head, chunk.subarray(0, 8 - this.head.length)]);
    callback(null, chunk);
  }
}

// --- Routes --------------------------------------------------------------------------------------

const igQueue = express();
const queueRateLimit = rateLimit({ windowMs: 60 * 1000, limit: 120, standardHeaders: 'draft-7', legacyHeaders: false });
igQueue.use('/api/ig-queue', queueRateLimit, requireKey);

igQueue.post('/api/ig-queue/posts', express.json({ limit: '64kb' }), async (req, res) => {
  const checked = validateNewPost(req.body, Date.now());
  if (typeof checked === 'string') {
    fail(res, 400, checked);
    return;
  }
  const now = isoSeconds(Date.now());
  const post: QueuedPost = {
    id: randomUUID(), ...checked, status: 'incomplete', created_at: now, updated_at: now,
    posted_at: null, media_id: null, permalink: null, error: null, attempts: 0,
    story_status: null, fb_status: null, fb_url: null,
  };
  try {
    await mkdir(postDir(post.id), { recursive: true });
    await writePost(post);
    res.status(201).json({ id: post.id, status: post.status });
  } catch {
    fail(res, 500, 'The post could not be saved');
  }
});

igQueue.put('/api/ig-queue/posts/:id/media/:n', async (req, res) => {
  const post = await readPost(String(req.params['id']));
  const n = /^\d{1,2}$/.test(String(req.params['n'])) ? Number(req.params['n']) : -1;
  if (!post || n < 0 || n >= post.media.length) {
    rejectUpload(req, res, 404, 'No such post or item');
    return;
  }
  if (post.status !== 'incomplete') {
    rejectUpload(req, res, 409, `the post is ${post.status}`);
    return;
  }
  const item = post.media[n];
  const type = (req.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
  if (type !== item.type) {
    rejectUpload(req, res, 415, `item ${n} was declared as ${item.type}`);
    return;
  }
  const length = parseContentLength(req.get('content-length'));
  if (length !== item.bytes) {
    rejectUpload(req, res, length !== null && !Number.isNaN(length) && length > item.bytes ? 413 : 400,
      `Content-Length must be the declared ${item.bytes} bytes`);
    return;
  }

  const temporary = join(postDir(post.id), `${n}.${randomUUID()}.tmp`);
  const counter = new ByteCounter(item.bytes);
  try {
    // Piped by hand rather than through pipeline(), which would destroy the socket (and the answer) on an error.
    const writing = pipeline(counter, createWriteStream(temporary, { flags: 'wx' }));
    req.on('close', () => { if (!req.complete) counter.destroy(new Error('The upload was cut off')); });
    req.on('error', (error) => counter.destroy(error));
    req.pipe(counter);
    try {
      await writing;
    } finally {
      req.unpipe(counter);
    }
    if (counter.bytes !== item.bytes) throw new SizeError();
    if (!hasExpectedSignature(counter.head, EXTENSION_BY_TYPE[item.type])) {
      await unlink(temporary).catch(() => undefined);
      rejectUpload(req, res, 415, `item ${n} does not look like ${item.type}`);
      return;
    }
    const outcome = await withPostLock(post.id, async () => {
      const current = await readPost(post.id);
      if (current?.status !== 'incomplete') return current?.status ?? 'gone';
      await rename(temporary, mediaPath(current, n));
      await writePost(current);
      return 'saved';
    });
    if (outcome !== 'saved') {
      await unlink(temporary).catch(() => undefined);
      rejectUpload(req, res, 409, `the post is ${outcome}`);
      return;
    }
    res.status(200).json({ n, bytes: counter.bytes });
  } catch (error) {
    await unlink(temporary).catch(() => undefined);
    if (error instanceof SizeError) rejectUpload(req, res, 413, `item ${n} must be exactly ${item.bytes} bytes`);
    else if (!req.destroyed) fail(res, 500, 'The upload could not be saved');
  }
});

igQueue.post('/api/ig-queue/posts/:id/ready', async (req, res) => {
  const id = String(req.params['id']);
  if (!(await readPost(id))) {
    fail(res, 404, 'No such post');
    return;
  }
  try {
    const result = await withPostLock(id, async () => {
      const post = (await readPost(id))!;
      if (post.status === 'queued') return { post };   // asking twice is fine
      if (post.status !== 'incomplete') return { status: 409, error: `the post is ${post.status}` };
      const missing: string[] = [];
      for (const [n, item] of post.media.entries()) {
        const size = await stat(mediaPath(post, n)).then((info) => info.size, () => -1);
        if (size !== item.bytes) missing.push(size < 0 ? `item ${n} missing` : `item ${n} has ${size} of ${item.bytes} bytes`);
      }
      if (missing.length) return { status: 409, error: `not ready: ${missing.join(', ')}` };
      post.status = 'queued';
      return { post: await writePost(post) };
    });
    if ('post' in result && result.post) res.status(200).json(publicView(result.post, true));
    else fail(res, result.status!, result.error!);
  } catch {
    fail(res, 503, 'The post is busy; try again');
  }
});

igQueue.get('/api/ig-queue/posts', async (req, res) => {
  const since = typeof req.query['since'] === 'string' ? Date.parse(req.query['since']) : NaN;
  if (req.query['since'] !== undefined && !Number.isFinite(since)) {
    fail(res, 400, 'since must be an ISO time');
    return;
  }
  const wanted = typeof req.query['status'] === 'string' ? req.query['status'].split(',') : null;
  if (wanted && wanted.some((status) => !STATUSES.includes(status as PostStatus))) {
    fail(res, 400, `status must be one of ${STATUSES.join(', ')}`);
    return;
  }
  const posts = (await allPosts())
    .filter((post) => !Number.isFinite(since) || Date.parse(post.updated_at) > since)
    .filter((post) => !wanted || wanted.includes(post.status))
    .sort((a, b) => a.publish_at.localeCompare(b.publish_at));
  res.status(200).json(posts.map((post) => publicView(post, false)));
});

igQueue.get('/api/ig-queue/posts/:id', async (req, res) => {
  const post = await readPost(String(req.params['id']));
  if (!post) fail(res, 404, 'No such post');
  else res.status(200).json(publicView(post, true));
});

igQueue.delete('/api/ig-queue/posts/:id', async (req, res) => {
  const id = String(req.params['id']);
  if (!(await readPost(id))) {
    fail(res, 404, 'No such post');
    return;
  }
  try {
    const result = await withPostLock(id, async () => {
      const post = (await readPost(id))!;
      const outcome = cancelOutcome(post.status);
      if (outcome === 'publishing') return { status: 409, error: 'already publishing' };
      if (outcome === 'posted') return { status: 409, error: 'already posted' };
      if (outcome === 'cancel') {
        post.status = 'cancelled';
        await writePost(post);
        await deleteMediaFiles(post);
      }
      return { post };
    });
    if ('post' in result && result.post) res.status(200).json(publicView(result.post, false));
    else fail(res, result.status!, result.error!);
  } catch {
    fail(res, 503, 'The post is busy; try again');
  }
});

igQueue.use('/api/ig-queue', (_req, res) => fail(res, 404, 'Not found'));

// --- Instagram -----------------------------------------------------------------------------------

class GraphError extends Error {}

interface GraphOptions {
  /** Defaults to IG_ACCESS_TOKEN; the Facebook Page token for Page calls. */
  accessToken?: string;
  /** Names the service in error messages. */
  label?: 'Instagram' | 'Facebook';
}

/** Removes both tokens (the Instagram one and any Page token) from text that might be logged or stored. */
function scrub(text: string, ...extra: string[]): string {
  return [token(), ...extra].reduce((out, secret) => redact(out, secret), text);
}

/** A Graph API call. The token goes in the POST body or the Authorization header, never in a URL. */
async function graph(method: 'GET' | 'POST', path: string, params: Record<string, string> = {}, opts: GraphOptions = {}): Promise<any> {
  const secret = opts.accessToken ?? token();
  const label = opts.label ?? 'Instagram';
  let url = `${GRAPH}/${path}`;
  const init: RequestInit = { method, signal: AbortSignal.timeout(60_000), headers: { 'User-Agent': 'snorkelology-server/1.0' } };
  if (method === 'POST') {
    init.body = new URLSearchParams({ ...params, access_token: secret });
  } else {
    if (Object.keys(params).length) url += `?${new URLSearchParams(params)}`;
    init.headers = { ...init.headers, Authorization: `Bearer ${secret}` };
  }
  let response: Response;
  try {
    response = await fetch(url, init);
  } catch (error) {
    throw new GraphError(scrub(`${label} could not be reached (${(error as Error).message})`, secret));
  }
  const body = await response.json().catch(() => ({}));
  if (!response.ok || body?.error) {
    const message = body?.error?.error_user_msg || body?.error?.message || `HTTP ${response.status}`;
    throw new GraphError(scrub(`${label}: ${message}`, secret));
  }
  return body;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Polls a container until FINISHED; throws on ERROR, EXPIRED or running out of time. */
async function waitFinished(containerId: string, video: boolean, label: string): Promise<void> {
  const every = video ? 6000 : 3000;
  const deadline = Date.now() + (video ? 15 : 3) * 60 * 1000;
  for (;;) {
    const state = await graph('GET', containerId, { fields: 'status_code,status' });
    if (state.status_code === 'FINISHED') return;
    if (state.status_code === 'ERROR' || state.status_code === 'EXPIRED') {
      throw new GraphError(`Instagram could not process ${label}: ${state.status || state.status_code}`);
    }
    if (Date.now() > deadline) throw new GraphError(`Instagram was still processing ${label} after ${video ? 15 : 3} minutes`);
    await sleep(every);
  }
}

/** Puts a copy of each listed queued file in the media drop folder under a new name; returns URL by index. */
async function exposeMedia(post: QueuedPost, indexes: number[], exposed: string[]): Promise<Map<number, string>> {
  const dir = mediaDropDir();
  await mkdir(dir, { recursive: true });
  const urls = new Map<number, string>();
  for (const n of indexes) {
    const name = `${randomUUID()}.${EXTENSION_BY_TYPE[post.media[n].type]}`;
    const target = join(dir, name);
    try {
      await link(mediaPath(post, n), target);
    } catch {
      await copyFile(mediaPath(post, n), target);
    }
    exposed.push(target);
    // The media drop serves files for 24 hours from their modification time: make it now.
    const now = new Date();
    await utimes(target, now, now);
    urls.set(n, publicUrl(publicBase(), name));
  }
  return urls;
}

/** The Instagram feed post: every item but the Story file. */
async function publishToInstagram(post: QueuedPost, urls: Map<number, string>): Promise<{ mediaId: string; permalink: string | null }> {
  const ig = accountId();
  const feed = feedIndexes(post);
  let creationId: string;
  if (post.kind === 'reel') {
    creationId = (await graph('POST', `${ig}/media`, {
      media_type: 'REELS', video_url: urls.get(feed[0])!, caption: post.caption, share_to_feed: String(post.share_to_feed),
    })).id;
    await waitFinished(creationId, true, 'the reel');
  } else if (post.kind === 'image') {
    creationId = (await graph('POST', `${ig}/media`, { image_url: urls.get(feed[0])!, caption: post.caption })).id;
    await waitFinished(creationId, false, 'the image');
  } else {
    const children: string[] = [];
    for (const n of feed) {
      const params: Record<string, string> = isVideo(post.media[n].type)
        ? { is_carousel_item: 'true', media_type: 'VIDEO', video_url: urls.get(n)! }
        : { is_carousel_item: 'true', image_url: urls.get(n)! };
      children.push((await graph('POST', `${ig}/media`, params)).id);
    }
    for (const [i, child] of children.entries()) await waitFinished(child, isVideo(post.media[feed[i]].type), `slide ${i + 1}`);
    creationId = (await graph('POST', `${ig}/media`, { media_type: 'CAROUSEL', children: children.join(','), caption: post.caption })).id;
    await waitFinished(creationId, false, 'the carousel');
  }
  const mediaId = (await graph('POST', `${ig}/media_publish`, { creation_id: creationId })).id as string;
  let permalink: string | null = null;
  try {
    permalink = (await graph('GET', mediaId, { fields: 'permalink' })).permalink ?? null;
  } catch {
    // posted; the link is a nice extra
  }
  return { mediaId, permalink };
}

async function quotaReached(): Promise<boolean> {
  const limit = await graph('GET', `${accountId()}/content_publishing_limit`, { fields: 'quota_usage,config' });
  const entry = limit?.data?.[0];
  const used = Number(entry?.quota_usage);
  const total = Number(entry?.config?.quota_total);
  return Number.isFinite(used) && Number.isFinite(total) && used >= total;
}

/** Reads a video file's 'moov' box (the movie header), wherever it is in the file; null if not found. */
async function readMoov(path: string): Promise<Uint8Array | null> {
  const handle = await open(path, 'r');
  try {
    const { size: fileSize } = await handle.stat();
    const header = Buffer.alloc(16);
    for (let at = 0; at + 8 <= fileSize;) {
      await handle.read(header, 0, 16, at);
      let size = header.readUInt32BE(0);
      const type = header.toString('latin1', 4, 8);
      if (size === 1) size = Number(header.readBigUInt64BE(8));
      else if (size === 0) size = fileSize - at;
      if (size < 8) return null;
      if (type === 'moov') {
        if (size > 64 * 1024 * 1024) return null;
        const moov = Buffer.alloc(size);
        await handle.read(moov, 0, size, at);
        return moov;
      }
      at += size;
    }
    return null;
  } finally {
    await handle.close();
  }
}

/** The Story version: its own file, after the feed post is out. Returns story_status; never throws. */
async function publishStory(post: QueuedPost, exposed: string[]): Promise<string> {
  try {
    const n = post.story!;
    const item = post.media[n];
    if (isVideo(item.type)) {
      const moov = await readMoov(mediaPath(post, n));
      const seconds = moov ? mp4DurationSeconds(moov) : null;
      if (seconds !== null && (seconds < 3 || seconds > 60)) {
        return `failed: the Story video is ${seconds.toFixed(1)} seconds long; Stories take 3 to 60 seconds`;
      }
    }
    const url = (await exposeMedia(post, [n], exposed)).get(n)!;
    const container = (await graph('POST', `${accountId()}/media`, isVideo(item.type)
      ? { media_type: 'STORIES', video_url: url }
      : { media_type: 'STORIES', image_url: url })).id;
    await waitFinished(container, isVideo(item.type), 'the Story');
    const storyId = (await graph('POST', `${accountId()}/media_publish`, { creation_id: container })).id;
    return `posted: ${storyId}`;
  } catch (error) {
    return `failed: ${scrub((error as Error).message || 'unknown error')}`;
  }
}

// --- Facebook Page -------------------------------------------------------------------------------

let pageCache: { id: string; accessToken: string; at: number } | null = null;
let permissionCache: { granted: boolean; at: number } | null = null;

/** The Facebook Page linked to the Instagram account, and its Page token (cached for an hour; never logged). */
async function facebookPage(): Promise<{ id: string; accessToken: string }> {
  if (pageCache && Date.now() - pageCache.at < HOUR_MS) return pageCache;
  const accounts = await graph('GET', 'me/accounts', { fields: 'id,access_token,instagram_business_account' }, { label: 'Facebook' });
  const page = (accounts?.data ?? []).find((p: any) => p?.instagram_business_account?.id === accountId());
  if (!page?.id || !page?.access_token) throw new GraphError('Facebook: no Page linked to the Instagram account was found for this token');
  pageCache = { id: String(page.id), accessToken: String(page.access_token), at: Date.now() };
  return pageCache;
}

async function canPostToPage(): Promise<boolean> {
  if (permissionCache && Date.now() - permissionCache.at < HOUR_MS) return permissionCache.granted;
  const permissions = await graph('GET', 'me/permissions', {}, { label: 'Facebook' });
  const granted = (permissions?.data ?? []).some((p: any) => p?.permission === 'pages_manage_posts' && p?.status === 'granted');
  permissionCache = { granted, at: Date.now() };
  return granted;
}

async function facebookPermalink(postId: string, pageToken: string): Promise<string | null> {
  try {
    return (await graph('GET', postId, { fields: 'permalink_url' }, { accessToken: pageToken, label: 'Facebook' })).permalink_url ?? null;
  } catch {
    return null;
  }
}

/** A Facebook Reel from the exposed feed video; returns once Facebook has finished fetching it. */
async function facebookReel(page: { id: string; accessToken: string }, videoUrl: string, caption: string): Promise<string> {
  const fb = { accessToken: page.accessToken, label: 'Facebook' as const };
  const videoId = String((await graph('POST', `${page.id}/video_reels`, { upload_phase: 'start' }, fb)).video_id);
  let response: Response;
  try {
    response = await fetch(`${RUPLOAD}/${videoId}`, {
      method: 'POST', signal: AbortSignal.timeout(120_000),
      headers: { Authorization: `OAuth ${page.accessToken}`, file_url: videoUrl, 'User-Agent': 'snorkelology-server/1.0' },
    });
  } catch (error) {
    throw new GraphError(scrub(`Facebook could not be reached for the video upload (${(error as Error).message})`, page.accessToken));
  }
  const uploaded = await response.json().catch(() => ({}));
  if (!response.ok || uploaded?.error) {
    throw new GraphError(scrub(`Facebook: ${uploaded?.error?.message || uploaded?.debug_info?.message || `video upload HTTP ${response.status}`}`, page.accessToken));
  }
  await graph('POST', `${page.id}/video_reels`, { upload_phase: 'finish', video_id: videoId, video_state: 'PUBLISHED', description: caption }, fb);
  // Facebook fetches the video in the background: the exposed copy must stay until this says complete.
  const deadline = Date.now() + 5 * 60 * 1000;
  for (;;) {
    const state = (await graph('GET', videoId, { fields: 'status' }, fb))?.status ?? {};
    const phase = state.uploading_phase ?? {};
    if (phase.status === 'complete') break;
    if (phase.status === 'error' || phase.errors?.length || state.video_status === 'error') {
      throw new GraphError(`Facebook could not take the video: ${phase.errors?.[0]?.message ?? 'upload error'}`);
    }
    if (Date.now() > deadline) throw new GraphError('Facebook was still fetching the video after 5 minutes');
    await sleep(5000);
  }
  return `https://www.facebook.com/reel/${videoId}`;
}

/** The Facebook Page version, after the Instagram post. Returns fb_status and fb_url; never throws. */
async function publishFacebook(post: QueuedPost, urls: Map<number, string>): Promise<{ status: string; url: string | null }> {
  let pageToken = '';
  try {
    if (!(await canPostToPage())) return { status: 'skipped: the token needs the pages_manage_posts permission', url: null };
    const page = await facebookPage();
    pageToken = page.accessToken;
    const fb = { accessToken: page.accessToken, label: 'Facebook' as const };
    const feed = feedIndexes(post);

    if (post.kind === 'reel') {
      return { status: 'posted', url: await facebookReel(page, urls.get(feed[0])!, post.caption) };
    }
    if (post.kind === 'image') {
      const photo = await graph('POST', `${page.id}/photos`, { url: urls.get(feed[0])!, message: post.caption }, fb);
      return { status: 'posted', url: await facebookPermalink(String(photo.post_id ?? photo.id), page.accessToken) };
    }
    // Carousel: photos only (a Facebook photo post can't hold videos).
    const photos = feed.filter((n) => !isVideo(post.media[n].type));
    const leftOut = feed.length - photos.length;
    if (!photos.length) return { status: "skipped: every slide is a video, and a Facebook photo post can't hold videos", url: null };
    const ids: string[] = [];
    for (const n of photos) {
      ids.push(String((await graph('POST', `${page.id}/photos`, { url: urls.get(n)!, published: 'false' }, fb)).id));
    }
    const created = await graph('POST', `${page.id}/feed`, {
      message: post.caption, attached_media: JSON.stringify(ids.map((id) => ({ media_fbid: id }))),
    }, fb);
    const note = leftOut ? ` (${leftOut} video slide${leftOut > 1 ? 's' : ''} left out: Facebook photo posts can't hold videos)` : '';
    return { status: `posted${note}`, url: await facebookPermalink(String(created.id), page.accessToken) };
  } catch (error) {
    return { status: `failed: ${scrub((error as Error).message || 'unknown error', pageToken)}`, url: null };
  }
}

// --- Recording results ---------------------------------------------------------------------------

function describe(post: QueuedPost): string {
  return `${post.kind} (studio post ${post.studio_id}) scheduled for ${post.publish_at}`;
}

/** Records a post that was not published, and emails the owner. */
async function recordFailure(post: QueuedPost, error: string): Promise<void> {
  try {
    await withPostLock(post.id, async () => {
      const current = (await readPost(post.id)) ?? post;
      current.status = 'failed';
      current.error = error;
      await writePost(current);
    });
  } catch (e) {
    console.error('ig-queue: could not record a failure:', (e as Error).message);
  }
  await sendAlert('Instagram post failed', `The scheduled ${describe(post)} was not posted.\n\n${error}\n\nIt is back as approved in the studio.`);
}

/** Changes a saved post under its lock; returns the saved version. */
async function updatePost(post: QueuedPost, change: (current: QueuedPost) => void): Promise<QueuedPost> {
  return withPostLock(post.id, async () => {
    const current = (await readPost(post.id)) ?? post;
    change(current);
    return writePost(current);
  });
}

/** Saves a write with a few retries (the post's lock can be briefly busy). Logs, never throws. */
async function saveWithRetries(post: QueuedPost, change: (current: QueuedPost) => void): Promise<QueuedPost> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await updatePost(post, change);
    } catch (error) {
      if (attempt >= 5) {
        console.error('ig-queue: could not save a result:', (error as Error).message);
        change(post);
        return post;
      }
      await sleep(1000 * attempt);
    }
  }
}

/** Publishes one due post, start to finish. */
async function publishOne(post: QueuedPost): Promise<void> {
  // Claim it: from here on it cannot be cancelled, and it is never picked up again.
  const claimed = await withPostLock(post.id, async () => {
    const current = await readPost(post.id);
    if (current?.status !== 'queued' || dueState(current.publish_at, Date.now()) === 'waiting') return null;
    current.status = 'publishing';
    current.attempts += 1;
    return writePost(current);
  }).catch(() => null);
  if (!claimed) return;

  const lateness = Date.now() - Date.parse(claimed.publish_at);
  if (dueState(claimed.publish_at, Date.now()) === 'too-late') {
    await recordFailure(claimed, `missed its time by ${describeDelay(lateness)}; not posted`);
    return;
  }
  if (!mediaDropKey()) {
    await recordFailure(claimed, 'the media drop is switched off on the server (MEDIA_DROP_KEY), so Instagram could not fetch the files');
    return;
  }

  const exposed: string[] = [];
  try {
    // 1. The Instagram feed post. Only a failure here makes the post 'failed'.
    let urls: Map<number, string>;
    let published: { mediaId: string; permalink: string | null };
    try {
      if (await quotaReached()) {
        await recordFailure(claimed, "Instagram's daily publishing limit is reached; not posted");
        return;
      }
      urls = await exposeMedia(claimed, feedIndexes(claimed), exposed);
      published = await publishToInstagram(claimed, urls);
    } catch (error) {
      await recordFailure(claimed, scrub((error as Error).message || 'unknown error'));
      return;
    }

    // 2. It's out: record that before anything else, so nothing later can make it look unposted.
    let saved = await saveWithRetries(claimed, (current) => {
      current.status = 'posted';
      current.media_id = published.mediaId;
      current.permalink = published.permalink;
      current.posted_at = isoSeconds(Date.now());
      current.error = null;
    });

    // 3. The Story, then the Facebook Page. Neither changes the status, and neither is retried.
    const storyStatus = saved.story !== null ? await publishStory(saved, exposed) : null;
    const facebook = saved.facebook ? await publishFacebook(saved, urls) : null;
    if (storyStatus !== null || facebook !== null) {
      saved = await saveWithRetries(saved, (current) => {
        current.story_status = storyStatus;
        current.fb_status = facebook?.status ?? null;
        current.fb_url = facebook?.url ?? null;
      });
    }
    await deleteMediaFiles(saved);

    // 4. Emails: one on success, with the Story and Facebook lines, and one more if either failed.
    const extra = crosspostLines(saved);
    await sendAlert('Instagram post published',
      [`The scheduled ${describe(saved)} is on Instagram: ${saved.permalink ?? saved.media_id}`, ...extra].join('\n'));
    const failed = [storyStatus?.startsWith('failed') ? `Story: ${storyStatus}` : null,
      facebook?.status.startsWith('failed') ? `Facebook: ${facebook.status}` : null].filter(Boolean);
    if (failed.length) {
      await sendAlert('Story or Facebook version failed',
        [`The scheduled ${describe(saved)} is on Instagram (${saved.permalink ?? saved.media_id}), but:`, ...failed,
          '', 'These are not retried. Post them by hand if you want them.'].join('\n'));
    }
  } finally {
    await Promise.all(exposed.map((path) => unlink(path).catch(() => undefined)));
  }
}

let ticking = false;

/** Every minute: publishes due posts one at a time, holding the publisher lock while it works. */
async function tick(): Promise<void> {
  if (ticking || !isOn() || !publishes()) return;
  ticking = true;
  const lockPath = join(queueDir(), '.publisher.lock');
  let locked = false;
  try {
    await mkdir(queueDir(), { recursive: true });
    locked = await tryLock(lockPath, PUBLISHER_LOCK_STALE_MS);
    if (!locked) return;
    const posts = await allPosts();
    // Holding the lock means no one else is publishing: anything still 'publishing' was interrupted.
    for (const post of posts.filter((p) => p.status === 'publishing')) {
      await recordFailure(post, 'interrupted while posting: check Instagram before scheduling it again');
    }
    const due = posts.filter((p) => p.status === 'queued' && dueState(p.publish_at, Date.now()) !== 'waiting')
      .sort((a, b) => a.publish_at.localeCompare(b.publish_at));
    for (const post of due) await publishOne(post);
  } catch (error) {
    console.error('ig-queue: publishing tick failed:', redact((error as Error).message, token()));
  } finally {
    if (locked) await unlink(lockPath).catch(() => undefined);
    ticking = false;
  }
}

/** Hourly: files of final posts, folders of final posts after 90 days, unfinished posts after 24 hours. */
async function sweep(): Promise<void> {
  if (!isOn()) return;
  const now = Date.now();
  for (const post of await allPosts()) {
    try {
      if (post.status === 'incomplete' && now - Date.parse(post.created_at) > INCOMPLETE_LIFETIME_MS) {
        await withPostLock(post.id, async () => {
          const current = await readPost(post.id);
          if (current?.status !== 'incomplete') return;
          current.status = 'cancelled';
          current.error = 'not finished within 24 hours';
          await writePost(current);
          await deleteMediaFiles(current);
        });
      } else if (isFinal(post.status)) {
        if (now - Date.parse(post.updated_at) > KEEP_FINAL_MS) await rm(postDir(post.id), { recursive: true, force: true });
        else await deleteMediaFiles(post);
      }
    } catch {
      // busy or unreadable: next hour
    }
  }
}

let timers: Array<ReturnType<typeof setInterval>> = [];

/**
 * Starts the publishing timer and the sweep in one process only: instance 0 of a PM2 cluster (or the
 * only process), on the production server unless IG_QUEUE_PUBLISH=true.
 */
function startIgQueue(): void {
  const instance = process.env['NODE_APP_INSTANCE'];
  if (timers.length || (instance !== undefined && instance !== '0')) return;
  if (publishes()) timers.push(setInterval(() => void tick(), TICK_MS));
  timers.push(setInterval(() => void sweep(), SWEEP_MS));
  timers.forEach((timer) => timer.unref());
  setTimeout(() => { void tick(); void sweep(); }, 5000).unref();
}

/** The routes; stage decides whether this server publishes and which folder it uses. */
function createIgQueue(opts: QueueOptions) {
  options = opts;
  return igQueue;
}

export { createIgQueue, startIgQueue, tick as igQueueTick, sweep as igQueueSweep };
