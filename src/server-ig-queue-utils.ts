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
}

export interface NewPost {
  studio_id: number | string;
  kind: PostKind;
  caption: string;
  publish_at: string;
  media: MediaItem[];
  share_to_feed: boolean;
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
  if (kind === 'reel' && (items.length !== 1 || !isVideo(items[0].type))) return 'a reel needs exactly one video';
  if (kind === 'image' && (items.length !== 1 || items[0].type !== 'image/jpeg')) return 'an image post needs exactly one JPEG';
  if (kind === 'carousel' && (items.length < 2 || items.length > 10)) return 'a carousel needs 2 to 10 items';

  return { studio_id: studioId as number | string, kind, caption, publish_at: isoSeconds(publishMs), media: items, share_to_feed: shareToFeed };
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

/** The post as the API shows it: without the caption and files in lists. */
export function publicView(post: QueuedPost, withCaption: boolean): Record<string, unknown> {
  const { caption, media, share_to_feed, ...rest } = post;
  return withCaption ? { ...rest, caption, share_to_feed, media } : rest;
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
