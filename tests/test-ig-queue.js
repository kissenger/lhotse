#!/usr/bin/env node
// Checks the Instagram queue API (src/server-ig-queue.ts) against a running server. Run it against beta,
// which keeps its own queue and never publishes:
//   TEST_APP_BASE_URL  default http://localhost:4000
//   IG_QUEUE_KEY       the server's key (read from .env when not set in the shell)
//   IG_QUEUE_TEST_DIR  optional, local runs only: the server's queue folder, so the script can set a post
//                      to 'publishing' on disk and check that cancelling it is refused
// It never schedules anything that could be published: every post it makes is cancelled, and beta
// doesn't publish anyway.
import 'dotenv/config';
import { readFileSync, writeFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const BASE = (process.env.TEST_APP_BASE_URL || 'http://localhost:4000').replace(/\/+$/, '');
const KEY = process.env.IG_QUEUE_KEY;
const TEST_DIR = process.env.IG_QUEUE_TEST_DIR;
const API = `${BASE}/api/ig-queue`;

const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(3000, 7), Buffer.from([0xff, 0xd9])]);
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 0x20]), Buffer.from('ftypisom'), Buffer.alloc(5000, 1)]);
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(3000 + 6 - 8, 0)]);

let failures = 0;
function check(condition, message) {
  console.log(`${condition ? 'ok  ' : 'FAIL'} ${message}`);
  if (!condition) failures += 1;
}

const headers = (key = KEY) => ({ Authorization: `Bearer ${key}`, 'User-Agent': 'snorkelology-test/1.0' });
const inDays = (days) => new Date(Date.now() + days * 86400000).toISOString().replace(/\.\d{3}Z$/, 'Z');

async function call(method, path, { json, body, type, key } = {}) {
  const init = { method, headers: headers(key) };
  if (json !== undefined) { init.body = JSON.stringify(json); init.headers['Content-Type'] = 'application/json'; }
  if (body !== undefined) { init.body = body; init.headers['Content-Type'] = type; }
  const res = await fetch(`${API}${path}`, init);
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data };
}

const create = (overrides = {}) => call('POST', '/posts', { json: {
  studio_id: 'test', kind: 'carousel', caption: 'Test post from tests/test-ig-queue.js: never published #test',
  publish_at: inDays(30), media: [{ type: 'image/jpeg', bytes: JPEG.length }, { type: 'video/mp4', bytes: MP4.length }],
  share_to_feed: true, ...overrides,
} });

async function main() {
  if (!KEY) throw new Error("Set IG_QUEUE_KEY (in the shell or .env) to the server's key");
  console.log(`Testing ${API}`);

  check((await call('GET', '/posts', { key: 'wrong-key' })).status === 401, 'wrong key: 401');
  check((await create({ kind: 'reel' })).status === 400, 'a reel with a JPEG in it: 400');
  check((await create({ publish_at: inDays(-1) })).status === 400, 'a time in the past: 400');
  check((await create({ publish_at: inDays(61) })).status === 400, 'more than 60 days ahead: 400');

  // 1. Create.
  const made = await create();
  check(made.status === 201 && made.data.status === 'incomplete', `create: 201 incomplete (got ${made.status})`);
  const id = made.data.id;

  // 2. Upload, with the checks along the way.
  check((await call('PUT', `/posts/${id}/media/0`, { body: PNG, type: 'image/jpeg' })).status === 415, 'a PNG sent as image/jpeg: 415');
  check((await call('PUT', `/posts/${id}/media/0`, { body: JPEG, type: 'video/mp4' })).status === 415, 'the wrong Content-Type for the item: 415');
  check((await call('PUT', `/posts/${id}/media/0`, { body: JPEG.subarray(10), type: 'image/jpeg' })).status === 400, 'the wrong size: 400');
  check((await call('PUT', `/posts/${id}/media/5`, { body: JPEG, type: 'image/jpeg' })).status === 404, 'an item that was not declared: 404');
  const up0 = await call('PUT', `/posts/${id}/media/0`, { body: JPEG, type: 'image/jpeg' });
  check(up0.status === 200 && up0.data.bytes === JPEG.length && up0.data.n === 0, 'upload item 0: 200 with its size');

  // 3. Ready with an item missing, then with everything.
  const early = await call('POST', `/posts/${id}/ready`, { json: {} });
  check(early.status === 409 && /item 1 missing/.test(early.data.error), `ready with item 1 missing: 409 (${early.data.error})`);
  check((await call('PUT', `/posts/${id}/media/1`, { body: MP4, type: 'video/mp4' })).status === 200, 'upload item 1: 200');
  const ready = await call('POST', `/posts/${id}/ready`, { json: {} });
  check(ready.status === 200 && ready.data.status === 'queued', `ready: 200 queued (got ${ready.status} ${ready.data.status})`);
  check((await call('PUT', `/posts/${id}/media/0`, { body: JPEG, type: 'image/jpeg' })).status === 409, 'upload after ready: 409');

  // 4. Read.
  const one = await call('GET', `/posts/${id}`);
  check(one.status === 200 && one.data.caption?.includes('never published') && one.data.status === 'queued', 'read one: includes the caption');
  const list = await call('GET', `/posts?status=queued&since=${encodeURIComponent(inDays(-1))}`);
  const listed = Array.isArray(list.data) && list.data.find((p) => p.id === id);
  check(!!listed && listed.caption === undefined && listed.media === undefined, 'list: has the post, without caption or files');
  check((await call('GET', '/posts?status=nonsense')).status === 400, 'list with an unknown status: 400');

  // Cancelling while publishing (local runs only: set it on disk).
  if (TEST_DIR) {
    const file = join(TEST_DIR, id, 'post.json');
    const post = JSON.parse(readFileSync(file, 'utf-8'));
    writeFileSync(file, JSON.stringify({ ...post, status: 'publishing' }));
    const busy = await call('DELETE', `/posts/${id}`);
    check(busy.status === 409 && busy.data.error === 'already publishing', 'cancel while publishing: 409 already publishing');
    writeFileSync(file, JSON.stringify(post));
  } else {
    console.log('skip cancel while publishing (set IG_QUEUE_TEST_DIR on a local run)');
  }

  // 5. Cancel, twice.
  const cancelled = await call('DELETE', `/posts/${id}`);
  check(cancelled.status === 200 && cancelled.data.status === 'cancelled', 'cancel: 200 cancelled');
  check((await call('DELETE', `/posts/${id}`)).status === 200, 'cancel again: 200');
  check((await call('POST', `/posts/${id}/ready`, { json: {} })).status === 409, 'ready after cancel: 409');

  // 6. Files gone (local runs can look on disk).
  if (TEST_DIR) {
    const left = existsSync(join(TEST_DIR, id)) ? readdirSync(join(TEST_DIR, id)).filter((n) => n !== 'post.json') : [];
    check(left.length === 0, `files deleted on cancel (left: ${left.join(', ') || 'none'})`);
  }
  check((await call('GET', `/posts/${id}`)).data.status === 'cancelled', 'read after cancel: cancelled');

  // Story and Facebook versions: a far-future carousel with its Story image last. Create, upload, ready,
  // read (the new fields are null until published), cancel.
  check((await create({ story: { media: 0 } })).status === 400, 'a Story that is not the last item: 400');
  check((await create({ story: { media: 1, extra: 1 } })).status === 400, 'anything else in story: 400');
  const withStory = await create({
    media: [{ type: 'image/jpeg', bytes: JPEG.length }, { type: 'image/jpeg', bytes: JPEG.length }, { type: 'image/jpeg', bytes: JPEG.length }],
    story: { media: 2 }, facebook: true,
  });
  check(withStory.status === 201, `create with story and facebook: 201 (got ${withStory.status} ${JSON.stringify(withStory.data)})`);
  const sid = withStory.data.id;
  for (const n of [0, 1, 2]) await call('PUT', `/posts/${sid}/media/${n}`, { body: JPEG, type: 'image/jpeg' });
  const storyReady = await call('POST', `/posts/${sid}/ready`, { json: {} });
  check(storyReady.status === 200 && storyReady.data.status === 'queued', 'ready with the Story file: 200 queued');
  const storyRead = await call('GET', `/posts/${sid}`);
  check(storyRead.data.story === 2 && storyRead.data.facebook === true, 'read: story 2, facebook true');
  check(storyRead.data.story_status === null && storyRead.data.fb_status === null && storyRead.data.fb_url === null, 'read: story_status, fb_status and fb_url are null');
  const storyListed = (await call('GET', '/posts?status=queued')).data.find((p) => p.id === sid);
  check(!!storyListed && 'story_status' in storyListed && 'fb_status' in storyListed && 'fb_url' in storyListed, 'list: has the three new fields');
  check((await call('DELETE', `/posts/${sid}`)).data.status === 'cancelled', 'cancel the Story post: cancelled');

  console.log(failures ? `${failures} check(s) failed` : 'All checks passed');
  process.exit(failures ? 1 : 0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
