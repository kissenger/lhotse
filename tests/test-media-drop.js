#!/usr/bin/env node
// Checks the media drop (src/server-media-drop.ts) against a running server:
//   TEST_APP_BASE_URL  default http://localhost:4000
//   MEDIA_DROP_KEY     the server's key (read from .env when not set in the shell)
//   MEDIA_DROP_TEST_BIG=true  also streams just over 300 MB without a Content-Length, to check the
//                      limit counted while streaming (slow; skip it through Cloudflare, which stops at 100 MB)
import 'dotenv/config';
import http from 'node:http';
import https from 'node:https';

const BASE = process.env.TEST_APP_BASE_URL || 'http://localhost:4000';
const KEY = process.env.MEDIA_DROP_KEY;
const RUN_BIG = process.env.MEDIA_DROP_TEST_BIG === 'true';

const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(2000, 7), Buffer.from([0xff, 0xd9])]);
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 0x20]), Buffer.from('ftypisom'), Buffer.alloc(4000, 1)]);
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

let failures = 0;
function check(condition, message) {
  console.log(`${condition ? 'ok  ' : 'FAIL'} ${message}`);
  if (!condition) failures += 1;
}

const auth = (key = KEY) => ({ Authorization: `Bearer ${key}` });

async function upload(body, type, key = KEY) {
  return fetch(`${BASE}/api/media-drop`, { method: 'POST', headers: { ...auth(key), 'Content-Type': type }, body });
}

/** A raw request, for headers fetch will not send (a Content-Length bigger than the body). */
function rawRequest({ method, path, headers, write }) {
  const url = new URL(path, BASE);
  const client = url.protocol === 'https:' ? https : http;
  return new Promise((resolve, reject) => {
    const req = client.request(url, { method, headers }, (res) => {
      res.resume();
      res.on('end', () => resolve(res.statusCode));
    });
    req.on('error', (error) => (error.code === 'ECONNRESET' || error.code === 'EPIPE' ? resolve('reset') : reject(error)));
    write(req);
  });
}

async function main() {
  if (!KEY) throw new Error('Set MEDIA_DROP_KEY (in the shell or .env) to the server\'s key');
  console.log(`Testing ${BASE}`);

  check((await upload(JPEG, 'image/jpeg', 'wrong-key')).status === 401, 'wrong key: 401');
  check((await fetch(`${BASE}/api/media-drop`, { method: 'POST', headers: { 'Content-Type': 'image/jpeg' }, body: JPEG })).status === 401, 'no key: 401');
  check((await upload(PNG, 'image/png')).status === 415, 'image/png: 415');
  check((await upload(PNG, 'image/jpeg')).status === 415, 'a PNG sent as image/jpeg: 415');
  check((await upload(JPEG, 'video/mp4')).status === 415, 'a JPEG sent as video/mp4: 415');

  const tooBig = await rawRequest({
    method: 'POST', path: '/api/media-drop',
    headers: { ...auth(), 'Content-Type': 'video/mp4', 'Content-Length': String(301 * 1024 * 1024) },
    write: (req) => req.write(MP4),   // sends a little, then waits for the answer
  });
  // Through Cloudflare (which stops bodies over 100 MB) the connection is dropped instead of a 413.
  check(tooBig === 413 || tooBig === 'reset', `Content-Length over 300 MB: refused (got ${tooBig})`);

  // A JPEG: upload, fetch, fetch part of it, delete.
  const response = await upload(JPEG, 'image/jpeg');
  const created = await response.json();
  check(response.status === 201, `JPEG upload: 201 (got ${response.status})`);
  check(created.bytes === JPEG.length, 'reports the bytes received');
  check(/^[0-9a-f-]{36}$/.test(created.id) && created.url.endsWith(`/media-drop/${created.id}.jpg`), `url ends /media-drop/<id>.jpg (${created.url})`);
  check(Date.parse(created.expires_at) - Date.now() > 23 * 3600 * 1000, 'expires about 24 hours from now');

  // Fetch from this server, whatever base the URL was built from.
  const path = `/media-drop/${created.id}.jpg`;
  const got = await fetch(`${BASE}${path}`);
  const bytes = Buffer.from(await got.arrayBuffer());
  check(got.status === 200 && bytes.equals(JPEG), 'GET returns the same bytes');
  check(got.headers.get('content-type') === 'image/jpeg', 'Content-Type image/jpeg');
  check(got.headers.get('cache-control') === 'no-store', 'Cache-Control: no-store');
  check((got.headers.get('x-robots-tag') ?? '').includes('noindex'), 'X-Robots-Tag includes noindex');
  const head = await fetch(`${BASE}${path}`, { method: 'HEAD' });
  check(head.status === 200 && head.headers.get('content-length') === String(JPEG.length), 'HEAD gives the length');
  const range = await fetch(`${BASE}${path}`, { headers: { Range: 'bytes=0-9' } });
  check(range.status === 206 && (await range.arrayBuffer()).byteLength === 10, 'Range request: 206 with 10 bytes');

  for (const bad of ['/media-drop/..%2F..%2F.env', '/media-drop/../../.env', `/media-drop/${created.id}.png`, `/media-drop/${created.id}.tmp`]) {
    // 404 from the app; nginx's honeypot (403) or Cloudflare (400) may refuse it first.
    const status = (await fetch(`${BASE}${bad}`)).status;
    check([400, 403, 404].includes(status), `${bad}: refused (got ${status})`);
  }

  check((await fetch(`${BASE}/api/media-drop/${created.id}`, { method: 'DELETE', headers: auth('wrong-key') })).status === 401, 'DELETE with wrong key: 401');
  check((await fetch(`${BASE}/api/media-drop/${created.id}`, { method: 'DELETE', headers: auth() })).status === 204, 'DELETE: 204');
  check((await fetch(`${BASE}${path}`)).status === 404, 'deleted file: 404');
  check((await fetch(`${BASE}/api/media-drop/${created.id}.jpg`, { method: 'DELETE', headers: auth() })).status === 404, 'DELETE again: 404');

  // An MP4, deleted by id with its extension.
  const video = await (await upload(MP4, 'video/mp4')).json();
  check(video.url?.endsWith('.mp4'), 'MP4 upload saved as .mp4');
  check((await fetch(`${BASE}/api/media-drop/${video.id}.mp4`, { method: 'DELETE', headers: auth() })).status === 204, 'DELETE <id>.mp4: 204');

  if (RUN_BIG) {
    const chunk = Buffer.alloc(1024 * 1024, 1);
    MP4.copy(chunk);
    const big = await rawRequest({
      method: 'POST', path: '/api/media-drop',
      headers: { ...auth(), 'Content-Type': 'video/mp4', 'Transfer-Encoding': 'chunked' },
      write: (req) => {
        let sent = 0;
        const more = () => {
          while (sent < 302) {
            sent += 1;
            if (!req.write(chunk)) { req.once('drain', more); return; }
          }
          req.end();
        };
        more();
      },
    });
    check(big === 413 || big === 'reset', `just over 300 MB without Content-Length: 413 (got ${big})`);
  }

  console.log(failures ? `${failures} check(s) failed` : 'All checks passed');
  process.exit(failures ? 1 : 0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
