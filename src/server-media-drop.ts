// Media drop: somewhere for the Snorkelology studio to put a file for a few minutes, so that
// Instagram can fetch it from a public URL while a post is made. The studio uploads the file,
// Instagram fetches it, and the studio deletes it. A sweep removes anything left after 24 hours.
//
//   POST   /api/media-drop         raw JPEG, MP4 or QuickTime bytes; Bearer MEDIA_DROP_KEY
//   GET    /media-drop/<id>.<ext>  public (what Instagram calls); also HEAD and Range
//   DELETE /api/media-drop/<id>    Bearer MEDIA_DROP_KEY
//
// Settings: MEDIA_DROP_KEY (unset: the feature is off and every route is 404), MEDIA_DROP_DIR
// (default ~/snorkelology-media-drop, outside the repo so a deploy never removes a file) and
// MEDIA_DROP_PUBLIC_BASE (default https://snorkelology.co.uk). No database, so this is mounted
// before the middleware that waits for MongoDB.
import express from 'express';
import rateLimit from 'express-rate-limit';
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, readdir, rename, stat, unlink } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import {
  CONTENT_TYPE_BY_EXTENSION, MAX_AGE_MS, MAX_BYTES, MediaExtension, extensionForContentType, hasExpectedSignature,
  isExpired, parseContentLength, parseFileName, parseId, publicUrl,
} from './server-media-drop-utils';
import 'dotenv/config';

const SWEEP_INTERVAL_MS = 60 * 60 * 1000;
const EXTENSIONS: MediaExtension[] = ['jpg', 'mp4', 'mov'];

const mediaDrop = express();

function mediaDropKey(): string {
  return process.env['MEDIA_DROP_KEY'] ?? '';
}

function mediaDropDir(): string {
  return resolve(process.env['MEDIA_DROP_DIR'] || join(homedir(), 'snorkelology-media-drop'));
}

function publicBase(): string {
  return process.env['MEDIA_DROP_PUBLIC_BASE'] || 'https://snorkelology.co.uk';
}

/** Compares the Bearer token with the key in constant time (both hashed, so lengths always match). */
function isAuthorised(req: express.Request): boolean {
  const key = mediaDropKey();
  const match = /^Bearer (.+)$/.exec(req.get('authorization') ?? '');
  if (!key || !match) return false;
  const digest = (value: string) => createHash('sha256').update(value).digest();
  return timingSafeEqual(digest(match[1]), digest(key));
}

/** 404 while the feature is off, 401 without the right key; otherwise carries on. */
function requireKey(req: express.Request, res: express.Response, next: express.NextFunction): void {
  res.setHeader('Cache-Control', 'no-store');
  if (!mediaDropKey()) {
    res.status(404).json({ error: 'Not found' });
    return;
  }
  if (!isAuthorised(req)) {
    res.status(401).json({ error: 'Unauthorized' });
    return;
  }
  next();
}

class TooLargeError extends Error {}

/** Passes bytes through, keeping the first eight and stopping once more than MAX_BYTES have come. */
class ByteCounter extends Transform {
  bytes = 0;
  head = Buffer.alloc(0);

  override _transform(chunk: Buffer, _encoding: BufferEncoding, callback: (error?: Error | null, data?: Buffer) => void): void {
    this.bytes += chunk.length;
    if (this.bytes > MAX_BYTES) {
      callback(new TooLargeError());
      return;
    }
    if (this.head.length < 8) this.head = Buffer.concat([this.head, chunk.subarray(0, 8 - this.head.length)]);
    callback(null, chunk);
  }
}

/** Sends the answer, then closes the connection so a client still sending does not hold it open. */
function rejectUpload(req: express.Request, res: express.Response, status: number, error: string): void {
  if (res.headersSent) return;
  res.setHeader('Connection', 'close');
  res.status(status).json({ error });
  res.on('finish', () => req.destroy());
}

// Bad keys are the thing to slow down; real use is a handful of requests per post.
const keyedRateLimit = rateLimit({ windowMs: 60 * 1000, limit: 30, standardHeaders: 'draft-7', legacyHeaders: false });

mediaDrop.post('/api/media-drop', keyedRateLimit, requireKey, async (req, res) => {
  const extension = extensionForContentType(req.get('content-type'));
  if (!extension) {
    rejectUpload(req, res, 415, 'Send image/jpeg, video/mp4 or video/quicktime');
    return;
  }
  const declared = parseContentLength(req.get('content-length'));
  if (declared !== null && (Number.isNaN(declared) || declared > MAX_BYTES)) {
    rejectUpload(req, res, Number.isNaN(declared) ? 400 : 413, Number.isNaN(declared) ? 'Bad Content-Length' : 'The file is over 300 MB');
    return;
  }

  const dir = mediaDropDir();
  const id = randomUUID();
  const temporary = join(dir, `${id}.tmp`);
  const counter = new ByteCounter();
  try {
    await mkdir(dir, { recursive: true });
    // The request is piped in by hand rather than through pipeline(), which would destroy its socket
    // on an error and so lose the 413 answer to an upload that runs over the limit.
    const writing = pipeline(counter, createWriteStream(temporary, { flags: 'wx' }));
    req.on('close', () => { if (!req.complete) counter.destroy(new Error('The upload was cut off')); });
    req.on('error', (error) => counter.destroy(error));
    req.pipe(counter);
    try {
      await writing;
    } finally {
      req.unpipe(counter);
    }
    if (counter.bytes === 0 || !hasExpectedSignature(counter.head, extension)) {
      await unlink(temporary).catch(() => undefined);
      rejectUpload(req, res, 415, `The file does not look like ${CONTENT_TYPE_BY_EXTENSION[extension]}`);
      return;
    }
    const fileName = `${id}.${extension}`;
    await rename(temporary, join(dir, fileName));
    const expiresAt = new Date(Date.now() + MAX_AGE_MS).toISOString().replace(/\.\d{3}Z$/, 'Z');
    res.status(201).json({ id, url: publicUrl(publicBase(), fileName), bytes: counter.bytes, expires_at: expiresAt });
  } catch (error) {
    await unlink(temporary).catch(() => undefined);
    if (error instanceof TooLargeError) {
      rejectUpload(req, res, 413, 'The file is over 300 MB');
    } else if (!res.headersSent && !req.destroyed) {
      res.status(500).json({ error: 'The upload could not be saved' });
    }
  }
});

mediaDrop.delete('/api/media-drop/:id', keyedRateLimit, requireKey, async (req, res) => {
  const parsed = parseId(String(req.params['id']));
  if (!parsed) {
    res.status(404).json({ error: 'Not found' });
    return;
  }
  const dir = mediaDropDir();
  let deleted = false;
  for (const extension of parsed.extension ? [parsed.extension] : EXTENSIONS) {
    try {
      await unlink(join(dir, `${parsed.id}.${extension}`));
      deleted = true;
    } catch {
      // not there with this extension
    }
  }
  if (deleted) res.status(204).end();
  else res.status(404).json({ error: 'Not found' });
});

// Public: Instagram's fetcher. Express answers HEAD from this GET route; sendFile handles Range.
mediaDrop.get('/media-drop/:name', async (req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Robots-Tag', 'noindex');
  const parsed = parseFileName(String(req.params['name']));
  if (!mediaDropKey() || !parsed) {
    res.status(404).type('text/plain').send('Not found');
    return;
  }
  const path = join(mediaDropDir(), `${parsed.id}.${parsed.extension}`);
  try {
    const info = await stat(path);
    if (!info.isFile() || isExpired(info.mtimeMs, Date.now())) throw new Error('gone');
  } catch {
    res.status(404).type('text/plain').send('Not found');
    return;
  }
  res.type(CONTENT_TYPE_BY_EXTENSION[parsed.extension]);
  res.sendFile(path, { dotfiles: 'deny', cacheControl: false, lastModified: true }, (error) => {
    if (error && !res.headersSent) next(error);
  });
});

/** Deletes files (leftover temporary ones included) older than 24 hours. */
async function sweepMediaDrop(): Promise<void> {
  const dir = mediaDropDir();
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return;   // no folder yet: nothing to sweep
  }
  const now = Date.now();
  for (const name of names) {
    const path = join(dir, name);
    try {
      const info = await stat(path);
      if (info.isFile() && isExpired(info.mtimeMs, now)) await unlink(path);
    } catch {
      // removed meanwhile, or unreadable: try again next hour
    }
  }
}

let sweepTimer: ReturnType<typeof setInterval> | null = null;

/** Sweeps once now and then hourly. Does nothing while the feature is off. */
function startMediaDropSweep(): void {
  if (sweepTimer || !mediaDropKey()) return;
  void sweepMediaDrop();
  sweepTimer = setInterval(() => void sweepMediaDrop(), SWEEP_INTERVAL_MS);
  sweepTimer.unref();
}

export { mediaDrop, mediaDropDir, mediaDropKey, publicBase, startMediaDropSweep, sweepMediaDrop };
