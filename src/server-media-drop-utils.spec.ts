import {
  MAX_AGE_MS, extensionForContentType, hasExpectedSignature, isExpired, parseContentLength, parseFileName, parseId,
  publicUrl,
} from './server-media-drop-utils';

const ID = '3f0c9a2e-1b4d-4c8e-9f7a-0123456789ab';

describe('server-media-drop-utils', () => {
  it('accepts only JPEG, MP4 and QuickTime uploads', () => {
    expect(extensionForContentType('image/jpeg')).toBe('jpg');
    expect(extensionForContentType('video/mp4')).toBe('mp4');
    expect(extensionForContentType('Video/QuickTime; charset=binary')).toBe('mov');
    expect(extensionForContentType('image/png')).toBeNull();
    expect(extensionForContentType('application/octet-stream')).toBeNull();
    expect(extensionForContentType(undefined)).toBeNull();
  });

  it('checks the first bytes against the type', () => {
    expect(hasExpectedSignature(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]), 'jpg')).toBeTrue();
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    expect(hasExpectedSignature(png, 'jpg')).toBeFalse();
    const mp4 = new Uint8Array([0, 0, 0, 0x20, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]);
    expect(hasExpectedSignature(mp4, 'mp4')).toBeTrue();
    expect(hasExpectedSignature(mp4, 'mov')).toBeTrue();
    expect(hasExpectedSignature(mp4.slice(0, 6), 'mp4')).toBeFalse();
    expect(hasExpectedSignature(png, 'mp4')).toBeFalse();
  });

  it('serves only <uuid>.<ext> names', () => {
    expect(parseFileName(`${ID}.mp4`)).toEqual({ id: ID, extension: 'mp4' });
    expect(parseFileName(`${ID}.png`)).toBeNull();
    expect(parseFileName(`${ID.toUpperCase()}.jpg`)).toBeNull();
    expect(parseFileName('../../.env')).toBeNull();
    expect(parseFileName(`${ID}.mp4/../x`)).toBeNull();
    expect(parseFileName(`${ID}.tmp`)).toBeNull();
    expect(parseFileName(`x${ID}.jpg`)).toBeNull();
  });

  it('takes a DELETE id with or without its extension', () => {
    expect(parseId(ID)).toEqual({ id: ID, extension: null });
    expect(parseId(`${ID}.jpg`)).toEqual({ id: ID, extension: 'jpg' });
    expect(parseId('..')).toBeNull();
    expect(parseId(`${ID}.exe`)).toBeNull();
  });

  it('reads Content-Length strictly', () => {
    expect(parseContentLength(undefined)).toBeNull();
    expect(parseContentLength('48213344')).toBe(48213344);
    expect(parseContentLength('-1')).toBeNaN();
    expect(parseContentLength('1e9')).toBeNaN();
  });

  it('expires files after 24 hours', () => {
    const now = Date.UTC(2027, 0, 3);
    expect(isExpired(now - MAX_AGE_MS + 1000, now)).toBeFalse();
    expect(isExpired(now - MAX_AGE_MS - 1000, now)).toBeTrue();
  });

  it('builds the public URL from the configured base', () => {
    expect(publicUrl('https://snorkelology.co.uk/', `${ID}.mp4`)).toBe(`https://snorkelology.co.uk/media-drop/${ID}.mp4`);
  });
});
