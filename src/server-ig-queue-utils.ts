// Checks and rules for the Instagram queue (server-ig-queue.ts), kept free of Node APIs so the specs
// can run in the browser test runner.

export const MAX_ITEM_BYTES = 95 * 1024 * 1024;   // Cloudflare drops request bodies over 100 MB
export const MAX_CAPTION_CHARS = 2200;
export const MAX_HASHTAGS = 30;
export const MAX_AHEAD_MS = 60 * 24 * 60 * 60 * 1000;
export const MAX_LATE_MS = 2 * 60 * 60 * 1000;
export const KEEP_FINAL_MS = 90 * 24 * 60 * 60 * 1000;
export const INCOMPLETE_LIFETIME_MS = 24 * 60 * 60 * 1000;

export type PostKind = 'reel' | 'carousel' | 'image';
export type PostStatus = 'incomplete' | 'queued' | 'publishing' | 'posted' | 'failed' | 'cancelled';
export type MediaType = 'image/jpeg' | 'video/mp4' | 'video/quicktime';

export const FINAL_STATUSES: readonly PostStatus[] = ['posted', 'failed', 'cancelled'];
export const STATUSES: readonly PostStatus[] = ['incomplete', 'queued', 'publishing', 'posted', 'failed', 'cancelled'];
export const EXTENSION_BY_TYPE: Record<MediaType, 'jpg' | 'mp4' | 'mov'> = {
  'image/jpeg': 'jpg', 'video/mp4': 'mp4', 'video/quicktime': 'mov',
};

export interface MediaItem { type: MediaType; bytes: number }

/** Everything kept in post.json. */
export interface QueuedPost {
  id: string;
  studio_id: number | string;
  kind: PostKind;
  status: PostStatus;
  caption: string;
  share_to_feed: boolean;
  media: MediaItem[];
  publish_at: string;
  created_at: string;
  updated_at: string;
  posted_at: string | null;
  media_id: string | null;
  permalink: string | null;
  error: string | null;
  attempts: number;
  /** Index of the Story file in media (always the last item), or null for no Story. */
  story: number | null;
  facebook: boolean;
  /** "posted: <id>" or "failed: <reason>"; null until published, or if not asked for. */
  story_status: string | null;
  /** "posted", "skipped: ..." or "failed: ..."; null until published, or if not asked for. */
  fb_status: string | null;
  fb_url: string | null;
}

export interface NewPost {
  studio_id: number | string;
  kind: PostKind;
  caption: string;
  publish_at: string;
  media: MediaItem[];
  share_to_feed: boolean;
  story: number | null;
  facebook: boolean;
}

export function isVideo(type: MediaType): boolean {
  return type !== 'image/jpeg';
}

export function countHashtags(caption: string): number {
  return (caption.match(/#[\p{L}\p{N}_]+/gu) ?? []).length;
}

/** UTC time without milliseconds, e.g. 2027-01-10T18:30:00Z. */
export function isoSeconds(ms: number): string {
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

/** Checks a create request; returns the post to store, or an error message for a 400. */
export function validateNewPost(body: unknown, nowMs: number): NewPost | string {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return 'Send a JSON object';
  const b = body as Record<string, unknown>;

  const studioId = b['studio_id'];
  const studioIdOk = (typeof studioId === 'number' && Number.isInteger(studioId))
    || (typeof studioId === 'string' && studioId.length > 0 && studioId.length <= 100);
  if (!studioIdOk) return 'studio_id must be an integer or a short string';

  const kind = b['kind'];
  if (kind !== 'reel' && kind !== 'carousel' && kind !== 'image') return 'kind must be reel, carousel or image';

  const caption = b['caption'];
  if (typeof caption !== 'string') return 'caption must be a string';
  if ([...caption].length > MAX_CAPTION_CHARS) return `caption is over ${MAX_CAPTION_CHARS} characters`;
  if (countHashtags(caption) > MAX_HASHTAGS) return `caption has more than ${MAX_HASHTAGS} hashtags`;

  const publishAt = b['publish_at'];
  if (typeof publishAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/.test(publishAt)) {
    return 'publish_at must be an ISO time with a time zone, e.g. 2027-01-10T18:30:00Z';
  }
  const publishMs = Date.parse(publishAt);
  if (!Number.isFinite(publishMs)) return 'publish_at is not a real time';
  if (publishMs <= nowMs) return 'publish_at must be in the future';
  if (publishMs > nowMs + MAX_AHEAD_MS) return 'publish_at must be no more than 60 days ahead';

  const shareToFeed = b['share_to_feed'] ?? true;
  if (typeof shareToFeed !== 'boolean') return 'share_to_feed must be true or false';

  const media = b['media'];
  if (!Array.isArray(media) || media.length === 0) return 'media must list the files';
  const items: MediaItem[] = [];
  for (const [n, item] of media.entries()) {
    const type = (item as Record<string, unknown> | null)?.['type'];
    const bytes = (item as Record<string, unknown> | null)?.['bytes'];
    if (type !== 'image/jpeg' && type !== 'video/mp4' && type !== 'video/quicktime') {
      return `media ${n}: type must be image/jpeg, video/mp4 or video/quicktime`;
    }
    if (typeof bytes !== 'number' || !Number.isInteger(bytes) || bytes < 1) return `media ${n}: bytes must be a positive integer`;
    if (bytes > MAX_ITEM_BYTES) return `media ${n}: over 95 MB`;
    items.push({ type, bytes });
  }
  // The Story file, if any, is the last item and not part of the feed post.
  const storyField = b['story'] ?? null;
  let story: number | null = null;
  if (storyField !== null) {
    if (typeof storyField !== 'object' || Array.isArray(storyField)) return 'story must be null or {"media": n}';
    const keys = Object.keys(storyField as object);
    const n = (storyField as Record<string, unknown>)['media'];
    if (keys.length !== 1 || keys[0] !== 'media' || typeof n !== 'number' || !Number.isInteger(n)) {
      return 'story must be null or {"media": n}';
    }
    if (n !== items.length - 1) return 'story.media must be the last item in media';
    if (items.length < 2) return 'the Story file comes after the post\'s own media';
    story = n;
  }
  const facebook = b['facebook'] ?? false;
  if (typeof facebook !== 'boolean') return 'facebook must be true or false';

  const feed = story === null ? items : items.slice(0, -1);
  if (kind === 'reel' && (feed.length !== 1 || !isVideo(feed[0].type))) return 'a reel needs exactly one video';
  if (kind === 'image' && (feed.length !== 1 || feed[0].type !== 'image/jpeg')) return 'an image post needs exactly one JPEG';
  if (kind === 'carousel' && (feed.length < 2 || feed.length > 10)) return 'a carousel needs 2 to 10 items';

  return {
    studio_id: studioId as number | string, kind, caption, publish_at: isoSeconds(publishMs), media: items,
    share_to_feed: shareToFeed, story, facebook,
  };
}

export function isFinal(status: PostStatus): boolean {
  return FINAL_STATUSES.includes(status);
}

/** What DELETE does for a post in each status. */
export function cancelOutcome(status: PostStatus): 'cancel' | 'already-final' | 'publishing' | 'posted' {
  if (status === 'incomplete' || status === 'queued') return 'cancel';
  if (status === 'publishing') return 'publishing';
  if (status === 'posted') return 'posted';
  return 'already-final';
}

/** Fills in fields that posts saved before the Story and Facebook versions existed don't have. */
export function withDefaults(post: QueuedPost): QueuedPost {
  return {
    ...post,
    story: post.story ?? null,
    facebook: post.facebook ?? false,
    story_status: post.story_status ?? null,
    fb_status: post.fb_status ?? null,
    fb_url: post.fb_url ?? null,
  };
}

/** Indexes of the feed post's own media: everything but the Story file. */
export function feedIndexes(post: QueuedPost): number[] {
  return post.media.map((_, n) => n).filter((n) => n !== post.story);
}

/** The post as the API shows it: without the caption and files in lists. */
export function publicView(post: QueuedPost, withCaption: boolean): Record<string, unknown> {
  const { caption, media, share_to_feed, ...rest } = withDefaults(post);
  return withCaption ? { ...rest, caption, share_to_feed, media } : rest;
}

/**
 * The length of an MP4 or QuickTime video in seconds, from its movie header ('mvhd' inside 'moov');
 * null if it can't be read. Takes the bytes of the moov box, header included.
 */
export function mp4DurationSeconds(moov: Uint8Array): number | null {
  const view = new DataView(moov.buffer, moov.byteOffset, moov.byteLength);
  const type = (at: number) => String.fromCharCode(moov[at], moov[at + 1], moov[at + 2], moov[at + 3]);
  if (moov.length < 16 || type(4) !== 'moov') return null;
  for (let at = 8; at + 8 <= moov.length;) {
    let size = view.getUint32(at);
    let header = 8;
    if (size === 1 && at + 16 <= moov.length) { size = Number(view.getBigUint64(at + 8)); header = 16; }
    if (size < header || at + size > moov.length) return null;
    if (type(at + 4) === 'mvhd') {
      const body = at + header;
      const version = moov[body];
      const timescale = version === 1 ? view.getUint32(body + 20) : view.getUint32(body + 12);
      const duration = version === 1 ? Number(view.getBigUint64(body + 24)) : view.getUint32(body + 16);
      return timescale ? duration / timescale : null;
    }
    at += size;
  }
  return null;
}

/** The lines the success email adds for the Story and Facebook versions. */
export function crosspostLines(post: QueuedPost): string[] {
  const lines: string[] = [];
  if (post.story_status) lines.push(`Story: ${post.story_status}`);
  if (post.fb_status) lines.push(`Facebook: ${post.fb_status}${post.fb_url ? ` (${post.fb_url})` : ''}`);
  return lines;
}

/** Whether a queued post is due, and if so whether it is too late to post. */
export function dueState(publishAt: string, nowMs: number): 'waiting' | 'due' | 'too-late' {
  const at = Date.parse(publishAt);
  if (at > nowMs) return 'waiting';
  return nowMs - at > MAX_LATE_MS ? 'too-late' : 'due';
}

/** "2 h 5 min", for the too-late error. */
export function describeDelay(ms: number): string {
  const minutes = Math.round(ms / 60000);
  const hours = Math.floor(minutes / 60);
  return hours ? `${hours} h ${minutes % 60} min` : `${minutes} min`;
}

/** Removes a secret from text that might be logged, stored or returned. */
export function redact(text: string, secret: string): string {
  return secret ? text.split(secret).join('[token]') : text;
}
