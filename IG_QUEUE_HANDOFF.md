# Handoff: scheduled Instagram posting from the server

Written 2 January 2027 for whoever builds this in `lhotse`: you, or Claude Code working in this repo. The studio side (`D:\Files\Coding\Claude\Asimov\ig_queue.py`) is already built to this contract.

## Why

The Snorkelology studio on the owners' PC can post approved posts to Instagram, but Instagram's API can't schedule. So a scheduled post currently needs the PC on at posting time.

This feature moves the waiting to the server, which is always on:
1. When the owner schedules an approved post, the studio sends it here: the media, the caption and the time.
2. At that time, the server publishes it, with the PC off.
3. The server keeps the result for the studio to collect, and emails the owner if a post fails.

There's still no Instagram "draft". The owner's approval happens in the studio before anything is sent here.

## Status flow

```
incomplete ──(all media uploaded, then /ready)──► queued ──(time comes)──► publishing ──► posted
     │                                              │                          └────────► failed
     └──(DELETE, or 24 h unfinished)──► cancelled ◄─┘ (DELETE)
```

- `incomplete`: created, with media still arriving.
- `queued`: waiting for its time.
- `publishing`: the server is posting it. It can't be cancelled now.
- `posted`, `failed` and `cancelled` are final. Keep them for 90 days so the studio can read the result.

## The API

Base `https://snorkelology.co.uk/api/ig-queue`. Every call needs `Authorization: Bearer <IG_QUEUE_KEY>`, a key used only by this feature, and a `User-Agent`.

| Response | When |
|---|---|
| `401` | Missing or wrong key |
| `404` | The feature is off: no `IG_QUEUE_KEY`, or no Instagram settings |

Like the media drop, it must not depend on MongoDB, so mount it **before** the `/api` middleware that waits for the database (around line 463 of `server.ts`). Store each post as a folder on disk (below).

### 1. Create: `POST /api/ig-queue/posts`

JSON body:

```json
{
  "studio_id": 37,
  "kind": "reel",
  "caption": "…",
  "publish_at": "2027-01-10T18:30:00Z",
  "media": [{"type": "video/mp4", "bytes": 48213344}],
  "share_to_feed": true
}
```

- `kind`: `reel` (exactly one `video/mp4` or `video/quicktime`), `carousel` (2 to 10 items, each `image/jpeg` or a video), or `image` (one `image/jpeg`).
- `caption`: at most 2,200 characters and at most 30 hashtags.
- `publish_at`: UTC, in the future, and no more than 60 days ahead.
- Each item: at most 95 MB, since Cloudflare drops anything over 100 MB.
- If anything is wrong, reply `400` with `{"error": "…"}`.

Reply `201`: `{"id": "<uuid>", "status": "incomplete"}`.

### 2. Upload each item: `PUT /api/ig-queue/posts/<id>/media/<n>`

- `n` counts from 0, in slide order.
- The body is the raw bytes, with the same `Content-Type` as declared, and `Content-Length` equal to the declared `bytes`.
- Check the first bytes as the media drop does: `FF D8 FF` for JPEG, `ftyp` at offset 4 for MP4 or MOV. Mismatch: `415`.
- Stream to a temporary file, then rename.
- Only while the post is `incomplete`. Otherwise `409`.
- Reply `200`: `{"n": 0, "bytes": 48213344}`.

### 3. Mark ready: `POST /api/ig-queue/posts/<id>/ready`

- Every declared item must be present, with the right size. Otherwise `409`, listing what's missing.
- Then the status becomes `queued`.
- Reply `200` with the post (as in 4).

### 4. Read: `GET /api/ig-queue/posts` and `GET /api/ig-queue/posts/<id>`

The list takes `?since=<ISO>` (posts changed since then) and `?status=…`.

```json
{
  "id": "…", "studio_id": 37, "kind": "reel", "status": "posted",
  "publish_at": "2027-01-10T18:30:00Z", "created_at": "…", "updated_at": "…",
  "posted_at": "2027-01-10T18:31:12Z", "media_id": "17912345678901234",
  "permalink": "https://www.instagram.com/reel/…/",
  "error": null, "attempts": 1
}
```

Never include the caption or files in the list; the single read may include the caption.

### 5. Cancel: `DELETE /api/ig-queue/posts/<id>`

- While `incomplete` or `queued`: status `cancelled`, delete its files, reply `200` with the post.
- While `publishing`: `409` with `{"error": "already publishing"}`.
- Already `posted`: `409`.
- Already `cancelled` or `failed`: `200`. Cancelling twice is fine.

The studio changes a post by cancelling it and creating it again. There's no edit call.

## Story and Facebook versions (added 2 January 2027)

Each post can also go out as an Instagram Story and on the Facebook Page, straight after the Instagram post. The
owner's approval in the studio covers all three. The create body (1) gains two fields:

```json
{ "...": "as before", "story": {"media": 1}, "facebook": true }
```

- `story`: `null`, or the index (in `media`) of a ready-made 1080×1920 Story file, which the studio puts last. It
  must be a JPEG, or a video of 3 to 60 seconds. It isn't part of the feed post.
- `facebook`: also post to the Facebook Page linked to the Instagram account.

After step 6 below succeeds (the Instagram post is live):

- **Story:** expose the Story file the same way, then `POST /{ig-user-id}/media` with `media_type=STORIES`
  plus `image_url` or `video_url`. Wait for `FINISHED`, then `media_publish`.
- **Facebook:**
  1. Get the Page and its token: `GET /me/accounts?fields=id,access_token,instagram_business_account` and
     pick the Page whose `instagram_business_account.id` is `IG_ACCOUNT_ID`. Cache this for an hour, and never
     log the Page token.
  2. Reel: `POST /{page-id}/video_reels` with `upload_phase=start`, which gives a `video_id`. Then
     `POST https://rupload.facebook.com/video-upload/v23.0/{video_id}` with the headers
     `Authorization: OAuth <page token>` and `file_url: <the exposed media URL>`. Then
     `POST /{page-id}/video_reels` with `upload_phase=finish`, `video_id`, `video_state=PUBLISHED` and
     `description=<caption>`. Poll `GET /{video_id}?fields=status` until `status.uploading_phase.status` is
     `complete`, **before** deleting the exposed file: Facebook fetches it in the background.
  3. One photo: `POST /{page-id}/photos` with `url` and `message`.
  4. Carousel: `POST /{page-id}/photos` with `url` and `published=false` for each image, then
     `POST /{page-id}/feed` with `message` and `attached_media=[{"media_fbid": "<id>"}, …]`. Facebook photo posts
     can't hold videos, so skip video items.
  5. Keep the link: `GET /{post-id}?fields=permalink_url`, or `https://www.facebook.com/reel/{video_id}`.
- **Either failing never turns the post into `failed`.** The Instagram post is live. Record each outcome instead,
  and include it in the read (4):
  - `"story_status": "posted: <id>"`, `"skipped: <why>"` or `"failed: <error>"`
  - `"fb_status"` in the same form
  - `"fb_url": "<link or null>"`
- **Email the owner** if either fails.
- **Permission:** posting to the Page needs the `pages_manage_posts` permission on the token. Without it, skip
  Facebook with `"skipped: no pages_manage_posts permission"`.

## Publishing (a timer in the server, every minute)

For each `queued` post whose `publish_at` has passed:

1. **Too late?**
   - If it's more than **2 hours** overdue (say the server was down), set it `failed` with `"missed its time by …; not posted"` and email the owner. Never post badly late.
   - If Instagram's daily limit is reached (`GET /{ig-user-id}/content_publishing_limit?fields=quota_usage,config`), set it `failed` and say so.
2. **Before calling Instagram,** set `status: publishing` and save it to disk.
3. **Expose the media briefly.** Copy or hard-link each file into the media drop folder (`MEDIA_DROP_DIR`) under a new random name, so it's served at `https://snorkelology.co.uk/media-drop/<uuid>.<ext>` with all the existing Cloudflare rules. Queue files are never public until now.
4. **Create containers** on `https://graph.facebook.com/v23.0`, always with the token in the POST body, never in a URL:
   - Reel: `POST /{ig-user-id}/media` with `media_type=REELS`, `video_url`, `caption`, `share_to_feed`.
   - Image: `POST /{ig-user-id}/media` with `image_url` and `caption`.
   - Carousel:
     - first, one child per item: `is_carousel_item=true` plus `image_url`, or `media_type=VIDEO` with `video_url`
     - then `POST /{ig-user-id}/media` with `media_type=CAROUSEL`, `children=<id,id,…>` and `caption`
5. **Wait:** poll `GET /{container-id}?fields=status_code,status` until `FINISHED`. Poll every 3 s for images and every 6 s for videos. Give up after 15 minutes for video and 3 minutes for images. `ERROR` or `EXPIRED` means it failed; keep Instagram's `status` text as the error.
6. **Publish:** `POST /{ig-user-id}/media_publish` with `creation_id`. Then `GET /{media-id}?fields=permalink`.
7. **Finally, whatever happened,** delete the exposed copies from the media drop folder. After `posted`, also delete the queued files.
8. **Record** `posted` (with `media_id`, `permalink`, `posted_at`) or `failed` (with `error`). Email the owner (`MAIL_TO`, using the site's existing mail code) on failure. A one-line email on success is a nice extra.

**Never publish twice.** When the server starts:
- A post still `publishing` is marked `failed`, with the error `"interrupted while posting: check Instagram before scheduling it again"`. It may or may not have gone out.
- Don't retry automatically.

Only one post publishes at a time.

## Storage

- One folder per post in `IG_QUEUE_DIR`, default `~/snorkelology-ig-queue`, outside the repo, so deploys never touch it.
- Each folder holds `post.json` (everything in 4, plus `caption`, `share_to_feed` and the declared media) and `0.mp4`, `1.jpg`, and so on.
- Write `post.json` atomically: write a temporary file, then rename it.
- Sweep hourly:
  - delete files of final posts
  - delete whole folders of final posts older than 90 days
  - cancel `incomplete` posts older than 24 hours

## Settings (server `.env`)

| Name | Value |
|---|---|
| `IG_QUEUE_KEY` | A new random secret (`openssl rand -hex 32`). Shared with the studio's `.env` only. |
| `IG_ACCESS_TOKEN` | The Instagram system-user token: the same as `INSTAGRAM_ACCESS_TOKEN` in the studio's `.env`. It never expires, so it must never be logged, returned by any endpoint or committed. |
| `IG_ACCOUNT_ID` | `17841407485943402` (@snorkelology) |
| `IG_QUEUE_DIR` | Optional. Default `~/snorkelology-ig-queue`. |

If `IG_ACCESS_TOKEN` or `IG_ACCOUNT_ID` is missing, the feature is off: every route returns `404`.

In the studio's `.env`:

```
IG_QUEUE_KEY=<the same secret>
# IG_QUEUE_URL=https://snorkelology.co.uk   (optional: defaults to MEDIA_DROP_URL)
```

**Never paste keys or the token into chats or commits.** If `IG_ACCESS_TOKEN` ever leaks, delete the token under Meta Business settings → System users.

## nginx and Cloudflare

For `/api/ig-queue/posts/*/media/*` only:
- `client_max_body_size 100m`, `proxy_request_buffering off` and `proxy_read_timeout 300s`, as for the media drop.

Nothing new is needed in Cloudflare: Meta fetches through `/media-drop/*`, which already works. I tested it live on 2 January 2027.

## Tests

- **Unit tests:** validation (kinds, counts, sizes, caption limits, time window) and the status transitions.
- **A script under `tests/`,** against beta. It should:
  1. create a post
  2. upload the media
  3. mark it ready
  4. read it
  5. cancel it
  6. check the files are gone

  Also check: wrong key → `401`; a PNG sent as `image/jpeg` → `415`; `/ready` with an item missing → `409`; cancelling while `publishing` → `409`.
- **One real end-to-end post on the live site:** a post the owners are happy to publish, scheduled 10 minutes ahead with the PC off. Check it appears, the studio then shows it as posted, and an email arrived if you add success emails.

## What the studio does (already built)

- **Schedule to post:** an approved post goes through create, uploads and ready. The studio stores the server's `id` and shows "the website server will post this at 18:30 on 10 January, even if this PC is off".
- **Edit, Back to draft, Cancel auto-post or Delete:** the studio sends `DELETE` straight away. If the server can't be reached, the studio warns the owner that the post may still go out, and keeps retrying the cancel every minute while it runs.
- **Every few minutes while the studio runs:** it reads `GET /posts?since=…` and updates the planner: `posted` gets its link, `failed` goes back to approved with the error, and `cancelled` goes back to approved.
- **Post now** still publishes from the studio directly. It doesn't use the queue.
- **If `IG_QUEUE_KEY` isn't set,** the studio keeps its own local scheduling (PC on at the time).
