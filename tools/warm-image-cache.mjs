#!/usr/bin/env node
/*
  Requests every article image at the sizes the site uses, so Cloudflare has each resized copy
  cached before visitors ask for it (a first-time resize takes 1-2s).

  The URLs must match what the app requests character for character (see
  src/app/shared/utils/image-url.ts and the IMAGE_CONFIG breakpoints in src/app/app.config.ts):
  - hero:    NgOptimizedImage, fill + sizes="100vw": every breakpoint from 640 up, quality 70
  - section: NgOptimizedImage, sizes="(max-width: 820px) 100vw, 760px": quality 70
  - card:    article-card, width 560, quality 40

  Usage: node tools/warm-image-cache.mjs https://snorkelology.co.uk [--concurrency 4] [--dry-run]
  --dry-run lists the URLs without requesting them; --limit N requests only the first N.
*/

// Must match the IMAGE_CONFIG breakpoints in src/app/app.config.ts: heroes get those from 640 up,
// section images (whose sizes attribute mixes vw and px) get every breakpoint.
const HERO_WIDTHS = [640, 1080, 1600, 2560];
const SECTION_WIDTHS = [384, 640, 1080, 1600, 2560];
const CARD_WIDTH = 560;
const REQUEST_TIMEOUT_MS = 60_000;

const args = process.argv.slice(2);
const baseUrl = (args.find((arg) => /^https?:\/\//.test(arg)) || '').replace(/\/+$/, '');
const concurrencyIndex = args.indexOf('--concurrency');
const concurrency = concurrencyIndex >= 0 ? Number(args[concurrencyIndex + 1]) || 4 : 4;
const dryRun = args.includes('--dry-run');
const limitIndex = args.indexOf('--limit');
const limit = limitIndex >= 0 ? Number(args[limitIndex + 1]) || Infinity : Infinity;

if (!baseUrl) {
  console.error('Usage: node tools/warm-image-cache.mjs <base-url> [--concurrency N]');
  process.exit(2);
}

function log(message) {
  console.log(`[warm-image-cache] ${new Date().toISOString()} ${message}`);
}

/** Same rules as toAssetPath in image-url.ts. */
function assetPath(src) {
  const trimmed = String(src || '').trim().replace(/^\/+/, '');
  return trimmed.startsWith('assets/') ? `/${trimmed}` : `/assets/${trimmed}`;
}

function isResizable(src) {
  const value = String(src || '').trim();
  return value !== '' && !/^(https?:)?\/\//i.test(value) && !value.startsWith('/api/')
    && !value.startsWith('data:') && !value.startsWith('blob:') && !value.includes('cdn-cgi/image/');
}

/** Same parameter order as cloudflareAssetUrl in image-url.ts: width, height, quality, format, fit. */
function resizeUrl(src, width, quality) {
  return `${baseUrl}/cdn-cgi/image/width=${width},quality=${quality},format=webp,fit=scale-down${assetPath(src)}`;
}

async function getJson(path) {
  const response = await fetch(`${baseUrl}${path}`, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  if (!response.ok) {
    throw new Error(`${path} returned ${response.status}`);
  }
  return response.json();
}

async function collectUrls() {
  const cards = await getJson('/api/article/get-published-posts/');
  const urls = new Set();

  for (const card of cards) {
    if (!isResizable(card.imgFname)) continue;
    urls.add(resizeUrl(card.imgFname, CARD_WIDTH, 40));
    HERO_WIDTHS.forEach((width) => urls.add(resizeUrl(card.imgFname, width, 70)));
  }

  for (const card of cards) {
    try {
      const { article } = await getJson(`/api/article/get-post-by-slug/${encodeURIComponent(card.slug)}`);
      for (const section of article?.sections ?? []) {
        if (!isResizable(section.imgFname)) continue;
        SECTION_WIDTHS.forEach((width) => urls.add(resizeUrl(section.imgFname, width, 70)));
      }
    } catch (error) {
      log(`skipping sections of ${card.slug}: ${error.message}`);
    }
  }

  return [...urls];
}

async function warm(urls) {
  const counts = { cached: 0, resized: 0, failed: 0 };
  let next = 0;

  async function worker() {
    while (next < urls.length) {
      const url = urls[next++];
      try {
        const response = await fetch(url, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
        await response.arrayBuffer();
        if (!response.ok) {
          counts.failed++;
          log(`failed ${response.status}: ${url}`);
        } else if (response.headers.get('cf-cache-status') === 'HIT') {
          counts.cached++;
        } else {
          counts.resized++;
        }
      } catch (error) {
        counts.failed++;
        log(`failed (${error.message}): ${url}`);
      }
    }
  }

  await Promise.all(Array.from({ length: Math.max(1, concurrency) }, worker));
  return counts;
}

const started = Date.now();
try {
  const urls = (await collectUrls()).slice(0, limit);
  if (dryRun) {
    urls.forEach((url) => console.log(url));
    log(`dry run: ${urls.length} image URLs`);
    process.exit(0);
  }
  log(`warming ${urls.length} image URLs on ${baseUrl} (concurrency ${concurrency})`);
  const counts = await warm(urls);
  log(`done in ${Math.round((Date.now() - started) / 1000)}s: ${counts.resized} newly resized, ${counts.cached} already cached, ${counts.failed} failed`);
  process.exit(counts.failed > 0 ? 1 : 0);
} catch (error) {
  log(`aborted: ${error.message}`);
  process.exit(1);
}
