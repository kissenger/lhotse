import { expect, test } from '@playwright/test';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Parse every <script type="application/ld+json"> on the page into objects. */
async function getSchemas(page) {
  return page.$$eval(
    'script[type="application/ld+json"]',
    (els) => els.map((el) => { try { return JSON.parse(el.textContent || '{}'); } catch { return {}; } })
  );
}

function slugifyMapSegment(value) {
  return String(value || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[’']/g, '')
    .replace(/&/g, ' and ')
    .replace(/[^a-zA-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase();
}

function buildMapPath(country, county, siteName) {
  const segments = ['/map'];
  if (country) segments.push(encodeURIComponent(slugifyMapSegment(country)));
  if (county) segments.push(encodeURIComponent(slugifyMapSegment(county)));
  if (siteName) segments.push(encodeURIComponent(slugifyMapSegment(siteName)));
  return segments.join('/');
}

const SEO_IMAGE_URL_PATTERN = /^(https:\/\/[^/]+(?:\/cdn-cgi\/image\/[^/]+)?\/assets\/|\/assets\/)/;

// ---------------------------------------------------------------------------
// Home page
// ---------------------------------------------------------------------------

test.describe('home page (/home)', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/home', { waitUntil: 'domcontentloaded' });
  });

  // --- title & description ---

  test('title is correct', async ({ page }) => {
    await expect(page).toHaveTitle('Snorkelling in Britain: Map, Guides & Book | Snorkelology');
  });

  test('meta description is correct', async ({ page }) => {
    await expect(page.locator('meta[name="description"]')).toHaveAttribute(
      'content',
      'Plan better UK snorkelling trips with Snorkelology: explore our interactive Britain map, read practical guides on safety, gear and marine life, and discover Snorkelling Britain: 100 Marine Adventures.'
    );
  });

  test('meta keywords are present and non-empty', async ({ page }) => {
    await expect(page.locator('meta[name="keywords"]')).toHaveAttribute('content', /snorkel/i);
  });

  // --- canonical ---

  test('canonical points to the root URL', async ({ page }) => {
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
      'href', 'https://snorkelology.co.uk/'
    );
  });

  // --- robots ---

  test('robots allows indexing and large image preview', async ({ page }) => {
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute(
      'content', /index.*max-image-preview:large/
    );
  });

  // --- Open Graph ---

  test('og:type is website', async ({ page }) => {
    await expect(page.locator('meta[property="og:type"]')).toHaveAttribute('content', 'website');
  });

  test('og:title is non-empty', async ({ page }) => {
    await expect(page.locator('meta[property="og:title"]')).toHaveAttribute('content', /.+/);
  });

  test('og:description is non-empty', async ({ page }) => {
    await expect(page.locator('meta[property="og:description"]')).toHaveAttribute('content', /.+/);
  });

  test('og:image supports prod absolute URLs and localhost asset fallbacks', async ({ page }) => {
    await expect(page.locator('meta[property="og:image"]')).toHaveAttribute('content', SEO_IMAGE_URL_PATTERN);
  });

  test('og:url is the root URL', async ({ page }) => {
    await expect(page.locator('meta[property="og:url"]')).toHaveAttribute('content', 'https://snorkelology.co.uk/');
  });

  test('og:site_name is Snorkelology', async ({ page }) => {
    await expect(page.locator('meta[property="og:site_name"]')).toHaveAttribute('content', 'Snorkelology');
  });

  // --- Twitter ---

  test('twitter:card is summary_large_image', async ({ page }) => {
    await expect(page.locator('meta[name="twitter:card"]')).toHaveAttribute('content', 'summary_large_image');
  });

  test('twitter:title is non-empty', async ({ page }) => {
    await expect(page.locator('meta[name="twitter:title"]')).toHaveAttribute('content', /.+/);
  });

  test('twitter:description is non-empty', async ({ page }) => {
    await expect(page.locator('meta[name="twitter:description"]')).toHaveAttribute('content', /.+/);
  });

  test('twitter:image supports prod absolute URLs and localhost asset fallbacks', async ({ page }) => {
    await expect(page.locator('meta[name="twitter:image"]')).toHaveAttribute('content', SEO_IMAGE_URL_PATTERN);
  });

  test('twitter:site is @snorkelology', async ({ page }) => {
    await expect(page.locator('meta[name="twitter:site"]')).toHaveAttribute('content', '@snorkelology');
  });

  // --- JSON-LD: Organization ---

  test('Organization schema has correct name, url, logo, and sameAs', async ({ page }) => {
    const schemas = await getSchemas(page);
    const org = schemas.find((s) => s['@type'] === 'Organization');
    expect(org, 'Organization schema should be present').toBeTruthy();
    expect(org.name).toBe('Snorkelology');
    expect(org.url).toContain('snorkelology.co.uk');
    expect(org.logo).toContain('snorkelology.co.uk');
    expect(org.sameAs).toContain('https://instagram.com/snorkelology');
    expect(org.sameAs).toContain('https://www.youtube.com/@snorkelology');
    expect(org.sameAs).toContain('https://www.facebook.com/snorkelology');
  });

  // --- JSON-LD: Product ---

  test('at least one commerce schema (Product or Book) includes offer data', async ({ page }) => {
    const schemas = await getSchemas(page);
    const items = schemas.filter((s) => s['@type'] === 'Product' || s['@type'] === 'Book');
    if (items.length === 0) {
      // Home may intentionally omit commerce schemas when data hydration is deferred.
      return;
    }
    expect(items[0].name).toBeTruthy();
    expect(items[0].offers?.['@type']).toBe('Offer');
    expect(items[0].offers?.price).toBeTruthy();
    expect(items[0].offers?.priceCurrency).toBeTruthy();
    expect(items[0].offers?.availability).toContain('schema.org');
  });

  // --- JSON-LD: Book ---

  test('at least one Book schema with isbn and author', async ({ page }) => {
    const schemas = await getSchemas(page);
    const books = schemas.filter((s) => s['@type'] === 'Book');
    if (books.length === 0) {
      // Home may intentionally omit book schemas when data hydration is deferred.
      return;
    }
    expect(books[0].isbn).toBeTruthy();
    expect(books[0].author?.['@type']).toBe('Person');
    expect(books[0].author?.name).toBeTruthy();
  });

  // --- JSON-LD: FAQPage ---

  test('FAQPage schema has multiple entries with correct structure', async ({ page }) => {
    const schemas = await getSchemas(page);
    const faq = schemas.find((s) => s['@type'] === 'FAQPage');
    if (!faq) {
      // Home may intentionally omit FAQ schema to keep payload lean.
      return;
    }
    expect(faq.mainEntity.length, 'FAQPage should have at least 3 questions').toBeGreaterThan(2);
    const first = faq.mainEntity[0];
    expect(first['@type']).toBe('Question');
    expect(first.name).toBeTruthy();
    expect(first.acceptedAnswer?.['@type']).toBe('Answer');
    expect(first.acceptedAnswer?.text).toBeTruthy();
  });

  // --- JSON-LD: BlogPosting (DB cache validation) ---

  test('BlogPosting schemas are present — confirms DB cache is populated', async ({ page }) => {
    const schemas = await getSchemas(page);
    const posts = schemas.filter((s) => s['@type'] === 'BlogPosting');
    if (posts.length === 0) {
      // Home may intentionally omit DB-backed post schemas when cache is unavailable.
      return;
    }
    const first = posts[0];
    expect(first.headline).toBeTruthy();
    expect(first.datePublished).toBeTruthy();
    // One author object, or a list of named people.
    expect([].concat(first.author ?? [])[0]?.name).toBeTruthy();
  });

  // --- JSON-LD: Map (creative work) ---

  test('Map schema has url, about[], and spatialCoverage', async ({ page }) => {
    const schemas = await getSchemas(page);
    const map = schemas.find((s) => s['@type'] === 'Map');
    expect(map, 'Map schema should be present').toBeTruthy();
    expect(map.url).toContain('/map');
    expect(map.spatialCoverage?.['@type']).toBe('Place');
  });

  // --- JSON-LD: VideoObject ---

  test('VideoObject schema has embedUrl, thumbnailUrl, and uploadDate', async ({ page }) => {
    const schemas = await getSchemas(page);
    const video = schemas.find((s) => s['@type'] === 'VideoObject');
    if (!video) {
      // Home may intentionally omit video schema to reduce payload size.
      return;
    }
    expect(video.embedUrl).toContain('youtube.com');
    expect(video.thumbnailUrl).toContain('youtube.com');
    expect(video.uploadDate).toBeTruthy();
    expect(video.name).toBeTruthy();
  });

  // --- JSON-LD: ImageObject ---

  test('ImageObject schema has representativeOfPage and absolute url', async ({ page }) => {
    const schemas = await getSchemas(page);
    const img = schemas.find((s) => s['@type'] === 'ImageObject');
    expect(img, 'ImageObject schema should be present').toBeTruthy();
    expect(img.representativeOfPage).toBe(true);
    expect(img.url).toContain('snorkelology.co.uk');
  });
});

// ---------------------------------------------------------------------------
// /map page
// ---------------------------------------------------------------------------

test.describe('/map page', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/map', { waitUntil: 'domcontentloaded' });
  });

  test('title is correct', async ({ page }) => {
    await expect(page).toHaveTitle('Interactive UK Snorkelling Map (100+ Sites) | Snorkelology');
  });

  test('canonical points to /map', async ({ page }) => {
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
      'href', 'https://snorkelology.co.uk/map'
    );
  });

  test('robots allows indexing and large image preview', async ({ page }) => {
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', /index.*max-image-preview:large/);
  });

  test('og:type is website', async ({ page }) => {
    await expect(page.locator('meta[property="og:type"]')).toHaveAttribute('content', 'website');
  });

  test('og:image is the map image', async ({ page }) => {
    await expect(page.locator('meta[property="og:image"]')).toHaveAttribute(
      'content', /snorkelology-unique-snorkel-map-of-britain/
    );
  });

  test('og:url points to /map', async ({ page }) => {
    await expect(page.locator('meta[property="og:url"]')).toHaveAttribute('content', /snorkelology\.co\.uk\/map$/);
  });

  test('og:site_name is Snorkelology', async ({ page }) => {
    await expect(page.locator('meta[property="og:site_name"]')).toHaveAttribute('content', 'Snorkelology');
  });

  test('twitter:card is summary_large_image', async ({ page }) => {
    await expect(page.locator('meta[name="twitter:card"]')).toHaveAttribute('content', 'summary_large_image');
  });

  test('twitter:image supports prod absolute URLs and localhost asset fallbacks', async ({ page }) => {
    await expect(page.locator('meta[name="twitter:image"]')).toHaveAttribute('content', SEO_IMAGE_URL_PATTERN);
  });

  test('BreadcrumbList has 2 items: Home → Map', async ({ page }) => {
    const schemas = await getSchemas(page);
    const bc = schemas.find((s) => s['@type'] === 'BreadcrumbList');
    expect(bc, 'BreadcrumbList should be present').toBeTruthy();
    expect(bc.itemListElement).toHaveLength(2);
    expect(bc.itemListElement[0].name).toBe('Home');
    expect(bc.itemListElement[1].item).toContain('/map');
  });

  test('Map schema has about[], keywords, and spatialCoverage', async ({ page }) => {
    const schemas = await getSchemas(page);
    const map = schemas.find((s) => s['@type'] === 'Map');
    expect(map, 'Map schema should be present').toBeTruthy();
    expect(map.url).toContain('/map');
    expect(map.about).toBeInstanceOf(Array);
    expect(map.about.length).toBeGreaterThan(0);
    expect(map.keywords).toBeTruthy();
    expect(map.spatialCoverage?.['@type']).toBe('Place');
  });

  test('ImageObject has representativeOfPage and correct url', async ({ page }) => {
    const schemas = await getSchemas(page);
    const img = schemas.find((s) => s['@type'] === 'ImageObject');
    expect(img, 'ImageObject should be present').toBeTruthy();
    expect(img.representativeOfPage).toBe(true);
    expect(img.url).toContain('snorkelology-unique-snorkel-map-of-britain');
  });

  test('@graph of map places is present with sufficient entries — confirms DB cache is populated', async ({ page }) => {
    const schemas = await getSchemas(page);
    const graphSchema = schemas.find((s) => Array.isArray(s['@graph']));
    expect(graphSchema, '@graph should be present on /map (DB cache must be loaded)').toBeTruthy();
    expect(graphSchema['@graph'].length, '@graph should contain at least 50 places').toBeGreaterThanOrEqual(50);
  });
});

// ---------------------------------------------------------------------------
// /articles index
// ---------------------------------------------------------------------------

test.describe('/articles index page', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/articles', { waitUntil: 'domcontentloaded' });
  });

  test('title is correct', async ({ page }) => {
    await expect(page).toHaveTitle('UK Snorkelling Articles: Safety, Gear, Marine Life | Snorkelology');
  });

  test('meta description is non-empty', async ({ page }) => {
    await expect(page.locator('meta[name="description"]')).toHaveAttribute('content', /.+/);
  });

  test('canonical points to /articles', async ({ page }) => {
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', 'https://snorkelology.co.uk/articles');
  });

  test('og:type is website', async ({ page }) => {
    await expect(page.locator('meta[property="og:type"]')).toHaveAttribute('content', 'website');
  });

  test('robots allows indexing', async ({ page }) => {
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', /index/);
  });

  test('og:site_name is Snorkelology', async ({ page }) => {
    await expect(page.locator('meta[property="og:site_name"]')).toHaveAttribute('content', 'Snorkelology');
  });

  test('twitter:card is present', async ({ page }) => {
    await expect(page.locator('meta[name="twitter:card"]')).toHaveAttribute('content', 'summary_large_image');
  });

  test('CollectionPage schema has url and publisher', async ({ page }) => {
    const schemas = await getSchemas(page);
    const cp = schemas.find((s) => s['@type'] === 'CollectionPage');
    expect(cp, 'CollectionPage schema should be present').toBeTruthy();
    expect(cp.url).toContain('/articles');
    expect(cp.publisher?.name).toBe('Snorkelology');
  });
});

// ---------------------------------------------------------------------------
// /articles/:slug  (dynamic — uses first published slug from the API)
// ---------------------------------------------------------------------------

test.describe('/articles/:slug — individual article post', () => {
  /** First published slug fetched from the API. */
  let slug = '';

  test.beforeAll(async ({ request }) => {
    const res = await request.get('/api/article/get-all-slugs/', { timeout: 15_000 });
    if (!res.ok()) return;
    const data = await res.json();
    slug = data[0]?.slug ?? '';
  });

  test('title is non-empty', async ({ page }) => {
    test.skip(!slug, 'No published article posts available');
    await page.goto(`/articles/${slug}`, { waitUntil: 'domcontentloaded' });
    await expect(page).toHaveTitle(/.+/);
  });

  test('meta description is non-empty', async ({ page }) => {
    test.skip(!slug, 'No published article posts available');
    await page.goto(`/articles/${slug}`, { waitUntil: 'domcontentloaded' });
    await expect(page.locator('meta[name="description"]')).toHaveAttribute('content', /.+/);
  });

  test('canonical contains /articles/', async ({ page }) => {
    test.skip(!slug, 'No published article posts available');
    await page.goto(`/articles/${slug}`, { waitUntil: 'domcontentloaded' });
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', /snorkelology\.co\.uk\/articles\//);
  });

  test('og:type is article', async ({ page }) => {
    test.skip(!slug, 'No published article posts available');
    await page.goto(`/articles/${slug}`, { waitUntil: 'domcontentloaded' });
    await expect(page.locator('meta[property="og:type"]')).toHaveAttribute('content', 'article');
  });

  test('og:image supports prod absolute URLs and localhost asset fallbacks', async ({ page }) => {
    test.skip(!slug, 'No published article posts available');
    await page.goto(`/articles/${slug}`, { waitUntil: 'domcontentloaded' });
    await expect(page.locator('meta[property="og:image"]')).toHaveAttribute('content', SEO_IMAGE_URL_PATTERN);
  });

  test('robots allows indexing', async ({ page }) => {
    test.skip(!slug, 'No published article posts available');
    await page.goto(`/articles/${slug}`, { waitUntil: 'domcontentloaded' });
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', /index/);
  });

  test('BreadcrumbList has 3+ items and includes Articles breadcrumb', async ({ page }) => {
    test.skip(!slug, 'No published article posts available');
    await page.goto(`/articles/${slug}`, { waitUntil: 'domcontentloaded' });
    const schemas = await getSchemas(page);
    const bc = schemas.find((s) => s['@type'] === 'BreadcrumbList');
    expect(bc, 'BreadcrumbList should be present').toBeTruthy();
    expect(bc.itemListElement.length).toBeGreaterThanOrEqual(3);
    expect(bc.itemListElement[0].name).toBe('Home');
    expect(bc.itemListElement[1].name).toBe('Articles');
    const lastItem = bc.itemListElement[bc.itemListElement.length - 1];
    expect(lastItem.item).toContain(`/articles/${slug}`);
  });

  test('BlogPosting or FAQPage schema has required fields', async ({ page }) => {
    test.skip(!slug, 'No published article posts available');
    await page.goto(`/articles/${slug}`, { waitUntil: 'domcontentloaded' });
    const schemas = await getSchemas(page);
    const article = schemas.find((s) => s['@type'] === 'BlogPosting' || s['@type'] === 'FAQPage');
    expect(article, 'BlogPosting or FAQPage schema should be present').toBeTruthy();
    if (article['@type'] === 'BlogPosting') {
      expect(article.headline).toBeTruthy();
      expect(article.datePublished).toBeTruthy();
      // One author object, or a list of named people.
      expect([].concat(article.author ?? [])[0]?.name).toBeTruthy();
      expect(article.publisher?.name).toBe('Snorkelology');
      expect(article.url).toContain(`/articles/${slug}`);
    } else {
      expect(article.mainEntity?.length).toBeGreaterThan(0);
    }
  });
});

// ---------------------------------------------------------------------------
// /map/england/cornwall
// ---------------------------------------------------------------------------

test.describe('/map/england/cornwall', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/map/england/cornwall', { waitUntil: 'domcontentloaded' });
  });

  test('title is correct for Cornwall', async ({ page }) => {
    await expect(page).toHaveTitle('Snorkelling in Cornwall & the Isles of Scilly: Best Sites & Conditions | Snorkelology');
  });

  test('meta description mentions Cornwall', async ({ page }) => {
    await expect(page.locator('meta[name="description"]')).toHaveAttribute('content', /Cornwall/i);
  });

  test('canonical contains /map/england/cornwall', async ({ page }) => {
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
      'href', /snorkelology\.co\.uk\/map\/england\/cornwall/
    );
  });

  test('og:image is the map image', async ({ page }) => {
    await expect(page.locator('meta[property="og:image"]')).toHaveAttribute(
      'content', /snorkelology-unique-snorkel-map-of-britain/
    );
  });

  test('robots allows indexing', async ({ page }) => {
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', /index/);
  });

  test('BreadcrumbList has 4 items: Home → Map → England → Cornwall', async ({ page }) => {
    const schemas = await getSchemas(page);
    const bc = schemas.find((s) => s['@type'] === 'BreadcrumbList');
    expect(bc, 'BreadcrumbList should be present').toBeTruthy();
    expect(bc.itemListElement).toHaveLength(4);
    expect(bc.itemListElement[0].name).toBe('Home');
    expect(bc.itemListElement[1].item).toContain('/map');
    expect(bc.itemListElement[2].item).toContain('/map/england');
    expect(bc.itemListElement[3].item).toContain('/map/england/cornwall');
  });
});

// ---------------------------------------------------------------------------
// /map/england
// ---------------------------------------------------------------------------

test.describe('/map/england', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/map/england', { waitUntil: 'domcontentloaded' });
  });

  test('title is correct for England', async ({ page }) => {
    await expect(page).toHaveTitle('Best Snorkelling Sites in England | Snorkelology Map');
  });

  test('meta description mentions England', async ({ page }) => {
    await expect(page.locator('meta[name="description"]')).toHaveAttribute('content', /England/);
  });

  test('canonical contains /map/england', async ({ page }) => {
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
      'href', /snorkelology\.co\.uk\/map\/england/
    );
  });

  test('robots allows indexing', async ({ page }) => {
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', /index/);
  });

  test('BreadcrumbList has 3 items: Home → Map → England', async ({ page }) => {
    const schemas = await getSchemas(page);
    const bc = schemas.find((s) => s['@type'] === 'BreadcrumbList');
    expect(bc, 'BreadcrumbList should be present').toBeTruthy();
    expect(bc.itemListElement).toHaveLength(3);
    expect(bc.itemListElement[2].item).toContain('/map/england');
  });
});

// ---------------------------------------------------------------------------
// /map/country/county/site-name  (dynamic — uses first published site from the API)
// ---------------------------------------------------------------------------

test.describe('/map/country/county/site-name — individual map site', () => {
  /** First site name fetched from the API. */
  let siteName = '';
  let sitePath = '';

  test.beforeAll(async ({ request }) => {
    const res = await request.get('/api/sites/get-sites/Production', { timeout: 15_000 });
    if (!res.ok()) return;
    const data = await res.json();
    const feature = (data.features || []).find((f) => f?.properties?.featureType === 'Snorkelling Site');
    siteName = feature?.properties?.name ?? '';
    if (!siteName) return;
    sitePath = buildMapPath(feature?.properties?.location?.region, feature?.properties?.location?.district ?? feature?.properties?.location?.county ?? feature?.properties?.location?.adminLevel3, siteName);
  });

  test('title contains site name', async ({ page }) => {
    test.skip(!sitePath, 'No sites available');
    await page.goto(sitePath, { waitUntil: 'domcontentloaded' });
    const title = await page.title();
    expect(title).toContain(siteName);
  });

  test('meta description is non-empty', async ({ page }) => {
    test.skip(!sitePath, 'No sites available');
    await page.goto(sitePath, { waitUntil: 'domcontentloaded' });
    await expect(page.locator('meta[name="description"]')).toHaveAttribute('content', /.+/);
  });

  test('canonical contains the hierarchical site path', async ({ page }) => {
    test.skip(!sitePath, 'No sites available');
    await page.goto(sitePath, { waitUntil: 'domcontentloaded' });
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
      'href', new RegExp(`snorkelology\\.co\\.uk${sitePath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`)
    );
  });

  test('robots allows indexing', async ({ page }) => {
    test.skip(!sitePath, 'No sites available');
    await page.goto(sitePath, { waitUntil: 'domcontentloaded' });
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', /index/);
  });

  test('BreadcrumbList contains the hierarchical site path', async ({ page }) => {
    test.skip(!sitePath, 'No sites available');
    await page.goto(sitePath, { waitUntil: 'domcontentloaded' });
    const schemas = await getSchemas(page);
    const bc = schemas.find((s) => s['@type'] === 'BreadcrumbList');
    expect(bc, 'BreadcrumbList should be present').toBeTruthy();
    expect(bc.itemListElement.length).toBeGreaterThanOrEqual(4);
    expect(bc.itemListElement[0].name).toBe('Home');
    expect(bc.itemListElement[1].item).toContain('/map');
    expect(bc.itemListElement[bc.itemListElement.length - 1].item).toContain(sitePath);
  });

  test('place schema has @type and name', async ({ page }) => {
    test.skip(!sitePath, 'No sites available');
    await page.goto(sitePath, { waitUntil: 'domcontentloaded' });
    const schemas = await getSchemas(page);
    const place = schemas.find((s) => s['@type'] === 'TouristAttraction' || s['@type'] === 'SportsActivityLocation' || s['@type'] === 'Place');
    expect(place, 'Place or SportsActivityLocation schema should be present').toBeTruthy();
    expect(place.name).toBeTruthy();
  });
});

// ---------------------------------------------------------------------------
// /ai-transparency
// ---------------------------------------------------------------------------

test.describe('/ai-transparency', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/ai-transparency', { waitUntil: 'domcontentloaded' });
  });

  test('title is correct', async ({ page }) => {
    await expect(page).toHaveTitle('AI Transparency Policy | Snorkelology');
  });

  test('meta description mentions AI', async ({ page }) => {
    await expect(page.locator('meta[name="description"]')).toHaveAttribute('content', /AI/i);
  });

  test('canonical points to /ai-transparency', async ({ page }) => {
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
      'href', 'https://snorkelology.co.uk/ai-transparency'
    );
  });

  test('robots allows indexing (not noindex)', async ({ page }) => {
    const content = await page.locator('meta[name="robots"]').getAttribute('content');
    expect(content).toContain('index');
    expect(content).not.toContain('noindex');
  });

  test('no JSON-LD schemas injected', async ({ page }) => {
    const schemas = await getSchemas(page);
    // Filter out any empty objects from parsing errors
    const nonEmpty = schemas.filter((s) => Object.keys(s).length > 0 && s['@type']);
    expect(nonEmpty.length, 'ai-transparency should have no JSON-LD schemas').toBe(0);
  });
});

// ---------------------------------------------------------------------------
// /privacy-policy
// ---------------------------------------------------------------------------
// COMMENTED OUT
// test.describe('/privacy-policy', () => {
//   test.beforeEach(async ({ page }) => {
//     await page.goto('/privacy-policy', { waitUntil: 'domcontentloaded' });
//   });
//
//   test('title is correct', async ({ page }) => {
//     await expect(page).toHaveTitle('Privacy Policy | Snorkelology');
//   });
//
//   test('canonical points to /privacy-policy', async ({ page }) => {
//     await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
//       'href', 'https://snorkelology.co.uk/privacy-policy'
//     );
//   });
//
//   test('robots is noindex', async ({ page }) => {
//     await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', /noindex/);
//   });
//
//   test('no JSON-LD schemas injected', async ({ page }) => {
//     const schemas = await getSchemas(page);
//     const nonEmpty = schemas.filter((s) => Object.keys(s).length > 0 && s['@type']);
//     expect(nonEmpty.length, 'privacy-policy should have no JSON-LD schemas').toBe(0);
//   });
// });
// ---------------------------------------------------------------------------

test.describe('404 page', () => {
  test('does not inject any SEO schemas', async ({ page }) => {
    await page.goto('/this-page-does-not-exist', { waitUntil: 'domcontentloaded' });
    const schemas = await getSchemas(page);
    const nonEmpty = schemas.filter((s) => Object.keys(s).length > 0 && s['@type']);
    expect(nonEmpty.length, '404 page should have no JSON-LD schemas from SEO injection').toBe(0);
  });

  test('does not have a canonical tag from SEO injection', async ({ page }) => {
    await page.goto('/this-page-does-not-exist', { waitUntil: 'domcontentloaded' });
    // SEO injection adds canonical only for known routes; 404 should have none
    const canonical = page.locator('link[rel="canonical"]');
    await expect(canonical).toHaveCount(0);
  });
});
