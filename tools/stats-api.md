# Snorkelology page-view stats API

Read-only access to the site's page-view statistics, for analysis tools (for example Claude on
another machine). The data comes from a cookie-free browser beacon (`src/server-stats.ts`,
`src/app/shared/services/pageview.service.ts`).

## Access

- Base URL: `https://snorkelology.co.uk`
- Every request needs the API key as a Bearer token: `Authorization: Bearer <STATS_API_KEY>`.
- The admin Stats page (`/site-stats` on the admin site) reads the same endpoints with the admin login cookie instead of the key. A request that sends an Authorization header is always checked against the key.
- The key is set on the server as the `STATS_API_KEY` environment variable. Without it the
  endpoints answer 404. A wrong key gets 401.
- Limit: 60 requests a minute. Responses are never cached.
- Dates are UTC, `YYYY-MM-DD`, and both ends are inclusive. The default range is the last 30 days;
  the longest is 400 days.

```bash
export STATS_KEY=...   # keep it out of scripts and repos
curl -s -H "Authorization: Bearer $STATS_KEY" https://snorkelology.co.uk/api/stats
```

## What is recorded

One row per page view, including in-app navigation:

| Field | Meaning |
|---|---|
| `ts` | Time of the page view (UTC) |
| `path` | Page path, lower-case, no query string (`/articles/live-britain-and-ireland-coastal-sea-temperatures`) |
| `ref` | Host name of the referring site on the landing page only (`l.instagram.com`, `google.com`), else null |
| `source` | `utm_source` of the landing page, else null |
| `country` | Two-letter country code from Cloudflare, or null |
| `device` | `mobile`, `tablet` or `desktop` |
| `engagedMs` | How long the page was visible, reported when the visitor left it (capped at 30 minutes); null if never reported |
| `visitor` | Pseudonymous ID that is the same for one browser for one UTC day only |

Not recorded: admin pages, bots and automated browsers (including the nightly tests), visitors who
send Do Not Track or Global Privacy Control, and visitors without JavaScript. No IP address or cookie
is stored. Because `visitor` changes every day, "visitors" over a range means visitor-days, and
nothing links visits on different days.

A session is a visitor's page views in one day with no gap longer than 30 minutes. Session length
runs from the first page view to the end of the last page's engaged time.

## Endpoints

### `GET /api/stats/summary`

Counts grouped by one dimension.

Parameters: `from`, `to`, `by` (`day`, `path`, `referrer`, `source`, `country`, `device`; default
`day`), `path` (only paths starting with this), `limit` (default 50, at most 500).

```bash
curl -s -H "Authorization: Bearer $STATS_KEY" \
  "https://snorkelology.co.uk/api/stats/summary?from=2027-01-01&to=2027-01-31&by=path&limit=20"
```

```json
{ "from": "2027-01-01", "to": "2027-01-31", "by": "path", "totalViews": 1234,
  "rows": [ { "key": "/", "views": 310, "visitors": 250, "avgEngagedSeconds": 41.2 } ] }
```

Days sort by date; every other grouping sorts by views, most first. `avgEngagedSeconds` only
averages views whose engaged time was reported.

### `GET /api/stats/sessions`

Visitor and session figures for the range, then the same per day.

Parameters: `from`, `to`, `path` (only page views on paths starting with this).

```json
{ "from": "...", "to": "...", "visitors": 900, "sessions": 1010, "pageviews": 1500,
  "pagesPerSession": 1.49, "bounceRate": 0.62, "avgSessionSeconds": 95.3, "medianSessionSeconds": 38,
  "avgEngagedSecondsPerView": 44.1,
  "entryPages": [ { "path": "/", "sessions": 300 } ], "exitPages": [ ... ],
  "days": [ { "day": "2027-01-01", "visitors": 30, "sessions": 33, ... } ] }
```

`bounceRate` is the share of sessions with a single page view. Filtering by `path` drops the other
pages, so sessions are then built from those pages only.

### `GET /api/stats/pageviews`

Raw rows, oldest first, for your own analysis.

Parameters: `from`, `to`, `path`, `limit` (default 1000, at most 5000), `after` (the `next` value of
the previous response). Keep requesting with `after` until `next` is null.

```bash
curl -s -H "Authorization: Bearer $STATS_KEY" \
  "https://snorkelology.co.uk/api/stats/pageviews?from=2027-01-01&limit=5000"
```

```json
{ "from": "...", "to": "...", "count": 5000, "next": "65a1...", "rows": [ { "ts": "...", "path": "/", ... } ] }
```

## Errors

- 400: a bad parameter; the body's `error` says which.
- 401: missing or wrong key. 404: the API is switched off (no key on the server).
- 413: too many page views for `/sessions` in one go; ask for a shorter range.
- 429: over the rate limit. 503: the database is briefly unavailable; retry shortly.
