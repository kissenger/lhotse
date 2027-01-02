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
  EXTENSION_BY_TYPE, INCOMPLETE_LIFETIME_MS, KEEP_FINAL_MS, MediaType, PostStatus, QueuedPost, STATUSES, cancelOutcome,
  describeDelay, dueState, isFinal, isVideo, isoSeconds, publicView, redact, validateNewPost,
} from './server-ig-queue-utils';
import 'dotenv/config';

// IG_GRAPH_URL is for local tests only (a fake Graph API); never set it on a server.
const GRAPH = process.env['IG_GRAPH_URL'] || 'https://graph.facebook.com/v23.0';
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
    return JSON.parse(await readFile(join(postDir(id), 'post.json'), 'utf-8')) as QueuedPost;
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

/** A Graph API call. The token goes in the POST body or the Authorization header, never in a URL. */
async function graph(method: 'GET' | 'POST', path: string, params: Record<string, string> = {}): Promise<any> {
  const secret = token();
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
    throw new GraphError(redact(`Instagram could not be reached (${(error as Error).message})`, secret));
  }
  const body = await response.json().catch(() => ({}));
  if (!response.ok || body?.error) {
    const message = body?.error?.error_user_msg || body?.error?.message || `HTTP ${response.status}`;
    throw new GraphError(redact(`Instagram: ${message}`, secret));
  }
  return body;
}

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
    await new Promise((r) => setTimeout(r, every));
  }
}

/** Puts a copy of each queued file in the media drop folder under a new name; returns their URLs. */
async function exposeMedia(post: QueuedPost, exposed: string[]): Promise<string[]> {
  const dir = mediaDropDir();
  await mkdir(dir, { recursive: true });
  const urls: string[] = [];
  for (const [n, item] of post.media.entries()) {
    const name = `${randomUUID()}.${EXTENSION_BY_TYPE[item.type]}`;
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
    urls.push(publicUrl(publicBase(), name));
  }
  return urls;
}

async function publishToInstagram(post: QueuedPost, urls: string[]): Promise<{ mediaId: string; permalink: string | null }> {
  const ig = accountId();
  let creationId: string;
  if (post.kind === 'reel') {
    creationId = (await graph('POST', `${ig}/media`, {
      media_type: 'REELS', video_url: urls[0], caption: post.caption, share_to_feed: String(post.share_to_feed),
    })).id;
    await waitFinished(creationId, true, 'the reel');
  } else if (post.kind === 'image') {
    creationId = (await graph('POST', `${ig}/media`, { image_url: urls[0], caption: post.caption })).id;
    await waitFinished(creationId, false, 'the image');
  } else {
    const children: string[] = [];
    for (const [n, item] of post.media.entries()) {
      const params: Record<string, string> = isVideo(item.type)
        ? { is_carousel_item: 'true', media_type: 'VIDEO', video_url: urls[n] }
        : { is_carousel_item: 'true', image_url: urls[n] };
      children.push((await graph('POST', `${ig}/media`, params)).id);
    }
    for (const [n, child] of children.entries()) await waitFinished(child, isVideo(post.media[n].type), `slide ${n + 1}`);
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

function describe(post: QueuedPost): string {
  return `${post.kind} (studio post ${post.studio_id}) scheduled for ${post.publish_at}`;
}

async function finish(post: QueuedPost, outcome: { mediaId: string; permalink: string | null } | { error: string }): Promise<void> {
  await withPostLock(post.id, async () => {
    const current = (await readPost(post.id)) ?? post;
    if ('error' in outcome) {
      current.status = 'failed';
      current.error = outcome.error;
    } else {
      current.status = 'posted';
      current.media_id = outcome.mediaId;
      current.permalink = outcome.permalink;
      current.posted_at = isoSeconds(Date.now());
      current.error = null;
    }
    await writePost(current);
    if (current.status === 'posted') await deleteMediaFiles(current);
  });
  if ('error' in outcome) {
    await sendAlert('Instagram post failed', `The scheduled ${describe(post)} was not posted.\n\n${outcome.error}\n\nIt is back as approved in the studio.`);
  } else {
    await sendAlert('Instagram post published', `The scheduled ${describe(post)} is on Instagram: ${outcome.permalink ?? outcome.mediaId}`);
  }
}

async function failQuietly(post: QueuedPost, error: string): Promise<void> {
  await finish(post, { error }).catch((e) => console.error('ig-queue: could not record a failure:', (e as Error).message));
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
    await failQuietly(claimed, `missed its time by ${describeDelay(lateness)}; not posted`);
    return;
  }
  if (!mediaDropKey()) {
    await failQuietly(claimed, 'the media drop is switched off on the server (MEDIA_DROP_KEY), so Instagram could not fetch the files');
    return;
  }

  const exposed: string[] = [];
  try {
    if (await quotaReached()) {
      await failQuietly(claimed, "Instagram's daily publishing limit is reached; not posted");
      return;
    }
    const urls = await exposeMedia(claimed, exposed);
    const result = await publishToInstagram(claimed, urls);
    await finish(claimed, result);
  } catch (error) {
    await failQuietly(claimed, redact((error as Error).message || 'unknown error', token()));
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
      await failQuietly(post, 'interrupted while posting: check Instagram before scheduling it again');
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
