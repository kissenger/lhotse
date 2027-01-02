// Checks for the media drop (server-media-drop.ts), kept free of Node APIs so the specs can run
// in the browser test runner.

export const MAX_BYTES = 300 * 1024 * 1024;
export const MAX_AGE_MS = 24 * 60 * 60 * 1000;

export type MediaExtension = 'jpg' | 'mp4' | 'mov';

const TYPES: Record<string, MediaExtension> = {
  'image/jpeg': 'jpg',
  'video/mp4': 'mp4',
  'video/quicktime': 'mov',
};

export const CONTENT_TYPE_BY_EXTENSION: Record<MediaExtension, string> = {
  jpg: 'image/jpeg',
  mp4: 'video/mp4',
  mov: 'video/quicktime',
};

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const FILE_NAME = new RegExp(`^(${UUID})\\.(jpg|mp4|mov)$`);
const ID_MAYBE_WITH_EXTENSION = new RegExp(`^(${UUID})(?:\\.(jpg|mp4|mov))?$`);

/** The extension to save an upload as, from its Content-Type (parameters ignored), or null. */
export function extensionForContentType(contentType: string | undefined): MediaExtension | null {
  const type = (contentType ?? '').split(';')[0].trim().toLowerCase();
  return TYPES[type] ?? null;
}

/** Whether a file's first bytes match what its extension says it is. */
export function hasExpectedSignature(head: Uint8Array, extension: MediaExtension): boolean {
  if (extension === 'jpg') {
    return head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff;
  }
  // MP4 and QuickTime: the first box is 'ftyp', its name at byte offset 4.
  return head.length >= 8 && head[4] === 0x66 && head[5] === 0x74 && head[6] === 0x79 && head[7] === 0x70;
}

/** A served file name, `<uuid>.<ext>`, split into its parts; null for anything else. */
export function parseFileName(name: string): { id: string; extension: MediaExtension } | null {
  const match = FILE_NAME.exec(name);
  return match ? { id: match[1], extension: match[2] as MediaExtension } : null;
}

/** An id as given to DELETE, with or without its extension; null if it is not a lower-case uuid. */
export function parseId(value: string): { id: string; extension: MediaExtension | null } | null {
  const match = ID_MAYBE_WITH_EXTENSION.exec(value);
  return match ? { id: match[1], extension: (match[2] as MediaExtension | undefined) ?? null } : null;
}

/** Content-Length as a number: null when absent, NaN when not a plain non-negative integer. */
export function parseContentLength(value: string | undefined): number | null {
  if (value === undefined || value === '') return null;
  return /^\d+$/.test(value) ? Number(value) : NaN;
}

export function isExpired(modifiedMs: number, nowMs: number): boolean {
  return nowMs - modifiedMs > MAX_AGE_MS;
}

/** The public URL of a stored file, from the configured base (never the request's Host). */
export function publicUrl(base: string, fileName: string): string {
  return `${base.replace(/\/+$/, '')}/media-drop/${fileName}`;
}
