# Handoff: media drop API for Instagram posting

Written 2 January 2027 for whoever builds this in `lhotse`: you, or Claude Code working in this repo.

## Why this exists

The Snorkelology studio runs on the owners' PC (`D:\Files\Coding\Claude\Asimov`). It's being set up to post approved Reels and carousels to Instagram through Meta's API. The API can't accept an uploaded file. Instead, Instagram fetches the media from a **public URL** while the post is being made.

This feature gives the studio somewhere to put a file for a few minutes:

1. The studio uploads a file and gets back a public URL.
2. Instagram fetches the file from that URL.
3. The studio deletes it.

There's nothing for visitors to see, no page, no database, and no admin screen.

## What to build

A new router, `src/server-media-drop.ts`, following the pattern of `server-shop.ts` and `server-article.ts`, with three routes.

### 1. Upload: `POST /api/media-drop`

- **Auth:** `Authorization: Bearer <MEDIA_DROP_KEY>`. Compare with `timingSafeEqual`, which `server.ts` already imports. Missing or wrong key: `401`. If `MEDIA_DROP_KEY` isn't set, the feature is off: return `404`.
- **Body:** the raw file bytes, not multipart. `Content-Type` says what it is:

  | Content-Type | Saved as | First bytes must be |
  |---|---|---|
  | `image/jpeg` | `.jpg` | `FF D8 FF` |
  | `video/mp4` | `.mp4` | `ftyp` at byte offset 4 |
  | `video/quicktime` | `.mov` | `ftyp` at byte offset 4 |

  Reject anything else with `415`. Instagram's API accepts **only JPEG** for images, so no PNG. The studio converts before uploading.
- **Size:** at most 300 MB.
  - If `Content-Length` is larger, reject with `413` before reading.
  - Count bytes while streaming too, and stop with `413` if the limit is passed.
- **Storage:**
  - Stream to a temporary file in `MEDIA_DROP_DIR`, check the first bytes, then rename to `<uuid>.<ext>`, using `crypto.randomUUID()`.
  - Never use a name supplied by the client.
  - On any error, delete the temporary file.
- **Reply `201`:**
  ```json
  {"id": "3f0c…", "url": "https://snorkelology.co.uk/media-drop/3f0c….mp4", "bytes": 48213344, "expires_at": "2027-01-03T18:30:00Z"}
  ```
  Build `url` from a configured base (`MEDIA_DROP_PUBLIC_BASE`, defaulting to `https://snorkelology.co.uk`), not from the request's Host header.

### 2. Fetch: `GET /media-drop/<id>.<ext>` (and `HEAD`)

- Public, no auth: this is what Instagram calls.
- Validate the name strictly, e.g. `^[0-9a-f-]{36}\.(jpg|mp4|mov)$`. Anything else: `404`. This also blocks path traversal.
- Serve with `res.sendFile`, which handles `Content-Length` and `Range` requests. Use the right `Content-Type`.
- Headers: `Cache-Control: no-store` and `X-Robots-Tag: noindex`.
- If the file is older than 24 hours, return `404`, even if the sweep hasn't run yet.
- No redirects and no login wall.

### 3. Delete: `DELETE /api/media-drop/<id>`

- Same auth as upload. Same name check; the id may be given with or without the extension.
- `204` when deleted, `404` if it isn't there.

### Expiry sweep

When the server starts, and hourly after that (`setInterval`), delete files in `MEDIA_DROP_DIR` older than 24 hours. This includes leftover temporary files. It's a safety net for posts that fail partway.

## Fitting it into `server.ts`

- **Mount order matters.** The `app.use('/api', …)` middleware near line 463 waits for MongoDB and returns `503` while it's down. This feature doesn't use the database, so mount the router **before** that middleware, or it will fail whenever the database is slow.
- `GET /media-drop/…` must also come before the static files and the Angular SSR catch-all handlers. Otherwise Angular will try to render it as a page.
- `express.json()` only parses `application/json`, so it won't touch the raw uploads. Don't put `express.raw()` on the whole app; stream the request yourself, or use `express.raw` on this route only.
- The `/api` cache middleware already sets `private, no-store` on API GETs. The `/media-drop/` GET needs its own `no-store` header.

## Settings (`.env` on the server)

| Name | Value |
|---|---|
| `MEDIA_DROP_KEY` | A long random secret, e.g. from `openssl rand -hex 32`. Used only by this feature. |
| `MEDIA_DROP_DIR` | Optional. Default `~/snorkelology-media-drop`. |
| `MEDIA_DROP_PUBLIC_BASE` | Optional. Default `https://snorkelology.co.uk`. |

Keep `MEDIA_DROP_DIR` **outside the repo**. `tools/deploy.sh` hard-resets to `origin/<branch>`, and a deploy must never wipe a file while Instagram is fetching it.

`deploy.sh` copies `.env` from its source folder, so add the new settings where that copy comes from.

The same key, plus the base URL, goes into the studio's own `.env` on the PC:

```
MEDIA_DROP_URL=https://snorkelology.co.uk
MEDIA_DROP_KEY=<the same secret>
```

Don't paste the key into chats, commits or issue trackers.

## Server and Cloudflare settings

These live outside this repo. Use the ops repo workflow in README.md for the nginx change.

1. **nginx:** its default upload limit is 1 MB. For `/api/media-drop` only, add:
   ```nginx
   client_max_body_size 300m;
   proxy_request_buffering off;
   proxy_read_timeout 300s;
   ```
   Put these alongside the same `proxy_pass` the site's other `/api` locations use.
2. **Cloudflare upload size:** the free plan rejects request bodies over **100 MB**. The studio's Reels are 30–60 MB, and it will refuse to upload anything over 95 MB. If bigger files are ever needed, add an upload-only hostname that isn't proxied through Cloudflare (the grey cloud).
3. **Cloudflare bot protection:** if Bot Fight Mode or a WAF or security rule is on, add a skip rule for path `/media-drop/*`. Otherwise Instagram's fetcher (user agents containing `facebookexternalhit` or `meta-externalagent`) may be challenged. Posting then fails with a vague "media could not be fetched" error.
4. **Cloudflare caching:** add a cache rule to **bypass** the cache for `/media-drop/*`. Then a deleted file really is gone.

## Tests

Follow the repo's usual pattern: a `*.spec.ts` for the name and size checks, plus a script under `tests/`. Then try it by hand from a PC, with the key in a shell variable rather than typed into the command:

```bash
KEY=...   # from .env
# upload
curl -s -X POST https://snorkelology.co.uk/api/media-drop \
  -H "Authorization: Bearer $KEY" -H "Content-Type: video/mp4" --data-binary @test.mp4
# open the returned url in a private browser window: it should play
# wrong key -> 401; a .png sent as image/jpeg -> 415; a 120 MB file -> 413 (Cloudflare) or 413 (app)
curl -s -o /dev/null -w "%{http_code}\n" -X DELETE https://snorkelology.co.uk/api/media-drop/<id> -H "Authorization: Bearer $KEY"   # 204
# the url now returns 404
```

Also check:
- [ ] A name like `/media-drop/../../.env` returns `404`.
- [ ] Uploads still work while MongoDB is stopped.
- [ ] A file older than 24 hours returns `404` and is removed by the sweep.
- [ ] A deploy doesn't remove files in `MEDIA_DROP_DIR`.
- [ ] Meta's [Sharing Debugger](https://developers.facebook.com/tools/debug/) can fetch an uploaded JPEG's URL. This shows Cloudflare isn't blocking Meta.

## Out of scope

- No listing endpoint, no browsing, and no visitor-facing page.
- No use of the admin login or the database.
- No image processing. The studio sends files ready to post: JPEG slides at 1080×1350, and MP4 Reels at 1080×1920 in H.264.

## What the studio does with it (for context)

Only after the owner has approved a post, for each file:

1. Upload it and get back the URL.
2. Ask Instagram to create a media container from that URL.
3. Poll until Instagram reports `FINISHED`. For carousels, do this for each slide, then create the carousel container.
4. Publish.
5. Delete the files and mark the post as posted in the planner.

If anything fails, the studio deletes what it uploaded and leaves the post as approved, so it can be retried.

## When it's done

Put `MEDIA_DROP_URL` and `MEDIA_DROP_KEY` in the studio's `.env` and tell the studio's Claude session. It will test an upload and a delete, then build the posting side.
