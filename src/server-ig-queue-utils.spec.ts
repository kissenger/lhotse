import {
  MAX_ITEM_BYTES, MAX_LATE_MS, QueuedPost, cancelOutcome, countHashtags, describeDelay, dueState, publicView, redact,
  validateNewPost,
} from './server-ig-queue-utils';

const NOW = Date.UTC(2027, 0, 3, 12, 0, 0);
const IN_A_WEEK = '2027-01-10T18:30:00Z';

function body(overrides: Record<string, unknown> = {}) {
  return {
    studio_id: 37, kind: 'reel', caption: 'Spider crabs at Newquay #snorkelling', publish_at: IN_A_WEEK,
    media: [{ type: 'video/mp4', bytes: 48213344 }], share_to_feed: true, ...overrides,
  };
}

const jpeg = { type: 'image/jpeg', bytes: 1000 };

describe('server-ig-queue-utils', () => {
  describe('validateNewPost', () => {
    it('accepts a reel, an image and a carousel', () => {
      const reel = validateNewPost(body(), NOW);
      expect(typeof reel).toBe('object');
      expect((reel as any).publish_at).toBe(IN_A_WEEK);
      expect(typeof validateNewPost(body({ kind: 'image', media: [jpeg] }), NOW)).toBe('object');
      expect(typeof validateNewPost(body({ kind: 'carousel', media: [jpeg, { type: 'video/quicktime', bytes: 5 }] }), NOW)).toBe('object');
    });

    it('normalises the time to UTC and defaults share_to_feed', () => {
      const post = validateNewPost(body({ publish_at: '2027-01-10T18:30:00+01:00', share_to_feed: undefined }), NOW) as any;
      expect(post.publish_at).toBe('2027-01-10T17:30:00Z');
      expect(post.share_to_feed).toBeTrue();
    });

    it('checks each kind has the right media', () => {
      expect(validateNewPost(body({ media: [jpeg] }), NOW)).toContain('reel');
      expect(validateNewPost(body({ media: [{ type: 'video/mp4', bytes: 1 }, { type: 'video/mp4', bytes: 1 }] }), NOW)).toContain('reel');
      expect(validateNewPost(body({ kind: 'image', media: [{ type: 'video/mp4', bytes: 1 }] }), NOW)).toContain('JPEG');
      expect(validateNewPost(body({ kind: 'carousel', media: [jpeg] }), NOW)).toContain('2 to 10');
      expect(validateNewPost(body({ kind: 'carousel', media: Array(11).fill(jpeg) }), NOW)).toContain('2 to 10');
      expect(validateNewPost(body({ kind: 'story' }), NOW)).toContain('kind');
    });

    it('checks media types and sizes', () => {
      expect(validateNewPost(body({ kind: 'image', media: [{ type: 'image/png', bytes: 1 }] }), NOW)).toContain('type');
      expect(validateNewPost(body({ media: [{ type: 'video/mp4', bytes: MAX_ITEM_BYTES + 1 }] }), NOW)).toContain('95 MB');
      expect(validateNewPost(body({ media: [{ type: 'video/mp4', bytes: 0 }] }), NOW)).toContain('bytes');
      expect(validateNewPost(body({ media: [{ type: 'video/mp4', bytes: 1.5 }] }), NOW)).toContain('bytes');
    });

    it('limits the caption to 2,200 characters and 30 hashtags', () => {
      expect(typeof validateNewPost(body({ caption: 'x'.repeat(2200) }), NOW)).toBe('object');
      expect(validateNewPost(body({ caption: 'x'.repeat(2201) }), NOW)).toContain('2200');
      const tags = (n: number) => Array.from({ length: n }, (_, i) => `#tag${i}`).join(' ');
      expect(typeof validateNewPost(body({ caption: tags(30) }), NOW)).toBe('object');
      expect(validateNewPost(body({ caption: tags(31) }), NOW)).toContain('hashtags');
    });

    it('needs a future time, with a time zone, no more than 60 days ahead', () => {
      expect(validateNewPost(body({ publish_at: '2027-01-03T11:59:00Z' }), NOW)).toContain('future');
      expect(validateNewPost(body({ publish_at: '2027-01-10T18:30:00' }), NOW)).toContain('time zone');
      expect(validateNewPost(body({ publish_at: '2027-03-05T12:00:00Z' }), NOW)).toContain('60 days');
      expect(typeof validateNewPost(body({ publish_at: '2027-03-04T11:00:00Z' }), NOW)).toBe('object');
    });

    it('rejects a missing or odd studio_id and a non-object body', () => {
      expect(validateNewPost(body({ studio_id: undefined }), NOW)).toContain('studio_id');
      expect(validateNewPost(body({ studio_id: 1.5 }), NOW)).toContain('studio_id');
      expect(validateNewPost([], NOW)).toContain('JSON object');
      expect(validateNewPost(null, NOW)).toContain('JSON object');
    });
  });

  it('counts hashtags', () => {
    expect(countHashtags('#SeaTemperature #WildSwimming and #Snorkelling #UKCoast')).toBe(4);
    expect(countHashtags('no tags, just a # sign')).toBe(0);
  });

  it('cancels only incomplete and queued posts', () => {
    expect(cancelOutcome('incomplete')).toBe('cancel');
    expect(cancelOutcome('queued')).toBe('cancel');
    expect(cancelOutcome('publishing')).toBe('publishing');
    expect(cancelOutcome('posted')).toBe('posted');
    expect(cancelOutcome('cancelled')).toBe('already-final');
    expect(cancelOutcome('failed')).toBe('already-final');
  });

  it('publishes on time, and never more than 2 hours late', () => {
    const at = '2027-01-03T12:00:00Z';
    expect(dueState(at, NOW - 1000)).toBe('waiting');
    expect(dueState(at, NOW)).toBe('due');
    expect(dueState(at, NOW + MAX_LATE_MS)).toBe('due');
    expect(dueState(at, NOW + MAX_LATE_MS + 1000)).toBe('too-late');
    expect(describeDelay(125 * 60 * 1000)).toBe('2 h 5 min');
    expect(describeDelay(45 * 60 * 1000)).toBe('45 min');
  });

  it('leaves the caption and files out of lists', () => {
    const post = { id: 'x', caption: 'secret plans', media: [jpeg], share_to_feed: true, status: 'queued' } as unknown as QueuedPost;
    expect(publicView(post, false)).toEqual({ id: 'x', status: 'queued' });
    expect(publicView(post, true)['caption']).toBe('secret plans');
  });

  it('keeps the token out of error messages', () => {
    expect(redact('bad token EAAB123 in request', 'EAAB123')).toBe('bad token [token] in request');
    expect(redact('nothing here', '')).toBe('nothing here');
  });
});
