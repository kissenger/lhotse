# Handoff: add the Story and Facebook versions to scheduled posting

Written 2 January 2027 for whoever works on `lhotse`: you, or Claude Code in this repo. This corrects the scheduled-posting server (`src/server-ig-queue.ts`, live since 20:24 on 2 January 2027). The section "Story and Facebook versions" of `IG_QUEUE_HANDOFF.md` wasn't built, so the studio currently can't send those versions to the server.

## Why

The owners want every Instagram post and Reel to go out as an **Instagram Story** and on the **Facebook Page** as well.

- **Posts the studio publishes itself** (Post now, or a studio-scheduled post) already do this.
- **Posts handed to the server** only go to the Instagram feed. To stay safe, the studio now leaves the Story and Facebook details out when it hands a post over. Sending the Story file today would make the server treat it as part of the post; for a carousel, it would be published as an extra last slide.

Once this is live, the owner sets `IG_QUEUE_CROSSPOST=1` in the studio's `.env`, and the studio starts sending them.

## What to change

### 1. Create (`POST /api/ig-queue/posts`): two new optional fields

```json
{
  "studio_id": 37, "kind": "carousel", "caption": "…", "publish_at": "2027-01-10T18:30:00Z",
  "media": [
    {"type": "image/jpeg", "bytes": 512000},
    {"type": "image/jpeg", "bytes": 498000},
    {"type": "image/jpeg", "bytes": 610000}
  ],
  "share_to_feed": true,
  "story": {"media": 2},
  "facebook": true
}
```

- `story`: `null` or missing (no Story), or `{"media": n}`.
  - `n` must be the **last** index in `media`. That item is the Story file, **not part of the feed post**.
  - The Story file must be `image/jpeg`, or a video of 3 to 60 seconds. Check video length when publishing, and record a Story failure if it's out of range.
  - All the existing kind and count rules (reel: exactly one video; carousel: 2 to 10; image: one JPEG) apply to the **other** items only.
  - Anything else in `story`: `400`.
- `facebook`: `true` or `false`; missing means `false`.
- **Old-style requests, with neither field, must behave exactly as now.**

Uploads (`PUT …/media/<n>`) and `/ready` stay as they are. The Story file is uploaded like any other item, at its index.

### 2. After the Instagram post is published (after step 6 of the publishing steps)

Run these only once `media_publish` has succeeded and the post's `status`, `media_id` and `permalink` are saved. **Neither may change the post's status, and neither is ever retried automatically.**

#### Story, if `story` was given

1. Expose the Story file the same way as the feed media: copy it into the media drop folder under a new random name.
2. `POST /{ig-user-id}/media` with `media_type=STORIES`, plus `image_url` or `video_url`, and the token in the body.
3. Poll `GET /{container-id}?fields=status_code,status` until `FINISHED`. Use the same limits as for feed media: 3 minutes for images, 15 for video.
4. `POST /{ig-user-id}/media_publish` with `creation_id`.
5. Delete the exposed copy, whatever happened.
6. Record `story_status`: `"posted: <story media id>"` or `"failed: <reason>"`.

#### Facebook, if `facebook` is true

1. **Page and Page token:** `GET /me/accounts?fields=id,access_token,instagram_business_account` with `IG_ACCESS_TOKEN`. Use the Page whose `instagram_business_account.id` equals `IG_ACCOUNT_ID`. It's the Snorkelology Page, id `626535467216724`. Cache it for an hour. **Never log or return the Page token.**
2. **Permission:** posting needs `pages_manage_posts` on the token. Check `GET /me/permissions` (cache it for an hour). If it's missing, record `fb_status = "skipped: the token needs the pages_manage_posts permission"` and stop. On 2 January 2027 the token didn't have it yet; the owner is adding it.
3. **A Reel** (the feed item is a video):
   1. `POST /{page-id}/video_reels` with `upload_phase=start`, which returns `video_id`.
   2. `POST https://rupload.facebook.com/video-upload/v23.0/{video_id}` with the headers `Authorization: OAuth <page token>` and `file_url: <the exposed feed video URL>`.
   3. `POST /{page-id}/video_reels` with `upload_phase=finish`, `video_id`, `video_state=PUBLISHED` and `description=<caption>`.
   4. Poll `GET /{video_id}?fields=status` every 5 seconds, for up to 5 minutes, until `status.uploading_phase.status` is `complete`. An `error` there means it failed.
   5. **Only then delete the exposed video.** Facebook fetches it in the background, so the Reel's exposed copy must stay until this point. That means holding it a little longer than for the Instagram post alone.
   6. Link: `https://www.facebook.com/reel/{video_id}`.
4. **One photo:** `POST /{page-id}/photos` with `url` (the exposed JPEG) and `message=<caption>`. Link: `GET /{post_id}?fields=permalink_url`.
5. **A carousel:**
   1. For each JPEG, `POST /{page-id}/photos` with `url` and `published=false`, collecting the ids.
   2. `POST /{page-id}/feed` with `message=<caption>` and `attached_media=[{"media_fbid":"<id>"},…]`.
   3. Skip video items: Facebook photo posts can't hold them. Mention it in `fb_status` if any were skipped.
   4. Link: `permalink_url` as above.
6. Record `fb_status` (`"posted"`, `"skipped: …"` or `"failed: <Facebook's message>"`) and `fb_url` (the link, or `null`).

**Order:** do the Story first, then Facebook, then delete the remaining exposed feed copies. Everything must still be cleaned up if anything fails.

### 3. Read (`GET /posts` and `GET /posts/<id>`): three new fields

```json
{ "...": "as now", "story_status": "posted: 1789…", "fb_status": "posted", "fb_url": "https://www.facebook.com/reel/…" }
```

- All three are `null` until the post is published, and stay `null` if not asked for.
- Include them in the list as well as the single read.
- The studio already reads these, in `queue_sync_once` in `app.py`.

### 4. Emails

- Add a line to the success email: `Story: posted` and `Facebook: posted (<link>)`, or `skipped` / `failed` with the reason.
- **Send a separate failure email** if the Story or Facebook failed, even though the Instagram post worked. Skipped means it was never attempted; that doesn't need its own email.

### 5. Storage and the sweep

- Keep `story_status`, `fb_status` and `fb_url` in `post.json`.
- The Story file is deleted with the post's other files.
- Nothing else changes.

## Settings

Nothing new on the server. `IG_ACCESS_TOKEN` and `IG_ACCOUNT_ID` are all it needs.

**When the owner adds `pages_manage_posts`, the token changes:** a new system-user token replaces the old one. It must then be updated in **both** the server's `.env` (`IG_ACCESS_TOKEN`) and the studio's `.env` (`INSTAGRAM_ACCESS_TOKEN`). Restart the live server after changing it.

## Tests

- **Unit:**
  - the `story` index rules (must be last, must be the right type, kind and count rules on the rest)
  - old-style bodies unchanged
  - `facebook` defaulting to `false`
- **The fake-Instagram end-to-end run** (the one already used):
  - a Reel with a Story and Facebook
  - a carousel with a Story (the Story image mustn't appear as a slide)
  - a Story failure that leaves the post `posted`
  - Facebook skipped for a missing permission
  - the Reel's exposed file not deleted before `uploading_phase` is `complete`
- **Live, safe:** `npm run test:ig-queue`, extended with a far-future post that has `story` and `facebook`. Create, upload, ready, read (the new fields are `null`), cancel.
- **One real post** when the owner is ready: a post they're happy to publish, scheduled about 10 minutes ahead, with the PC off. Check:
  - the feed post, the Story and the Facebook post all appear
  - the success email lists all three
  - the studio shows them when it next runs

## When it's done

Tell the owner, who sets `IG_QUEUE_CROSSPOST=1` in the studio's `.env`. Leave a short note in `D:\Files\Coding\Claude\Asimov`, like `IG_QUEUE_SERVER.md`, saying what's live and any differences from this handoff.

## What the studio already does (no change needed there)

- **With `IG_QUEUE_CROSSPOST=1`:** when it hands a post over, the studio renders the Story file and appends it as the last media item with `story: {"media": n}`. It sends `facebook: true` when the post's "to the Facebook Page" box is ticked and the token has the permission.
  - A Reel's Story is the Reel itself, or a copy without the footer if the post was made in the post creator.
  - A carousel's Story is a 1080×1920 image of the first slide on a blurred fill, with no footer.
- **Without it (now):** it hands over the Instagram post only, and marks the Story and Facebook as "skipped: the website server doesn't post … yet" on the planner post.
- **After the server posts:** the studio copies `story_status`, `fb_status` and `fb_url` into the planner.
