import {
  confirmationEmail, CONSENT_TEXTS, CONSENT_VERSION, contentTodos, guideAgainEmail, isNewsletterSource, nextWelcomeAt,
  normaliseEmail, REQUEST_EMAILS_PER_DAY, requestEmailAllowance, welcomeEmail,
} from './server-newsletter-utils';

const ORIGIN = 'https://snorkelology.co.uk';

describe('server-newsletter-utils', () => {
  it('has the current consent wording on record', () => {
    expect(CONSENT_TEXTS[CONSENT_VERSION]).toContain('monthly email');
    expect(CONSENT_TEXTS[CONSENT_VERSION]).toContain('Unsubscribe any time');
  });

  describe('normaliseEmail', () => {
    it('trims and lower-cases plausible addresses', () => {
      expect(normaliseEmail('  Emma.Taylor+snorkel@Example.CO.UK ')).toBe('emma.taylor+snorkel@example.co.uk');
    });

    it('rejects anything that isn\'t a plausible address', () => {
      for (const bad of ['', 'no-at-sign', 'a@b', 'a@@b.com', 'a b@c.com', 'a@b..com', '.a@b.com', 'a.@b.com',
        'a@b.com\r\nBcc: x@y.com', '<a@b.com>', `${'a'.repeat(65)}@b.com`, `a@${'b'.repeat(250)}.com`, 42, null]) {
        expect(normaliseEmail(bad)).withContext(String(bad)).toBeNull();
      }
    });
  });

  it('isNewsletterSource accepts only the placements', () => {
    expect(isNewsletterSource('map')).toBeTrue();
    expect(isNewsletterSource('newsletter')).toBeTrue();
    expect(isNewsletterSource('footer')).toBeFalse();
    expect(isNewsletterSource(undefined)).toBeFalse();
  });

  describe('requestEmailAllowance', () => {
    const now = new Date('2027-01-05T12:00:00Z');
    const fresh = { lastRequestEmailAt: null, requestEmailDay: null, requestEmailCount: 0 };

    it('allows the first email and counts it', () => {
      expect(requestEmailAllowance(fresh, now)).toEqual({ allowed: true, requestEmailDay: '2027-01-05', requestEmailCount: 1 });
    });

    it('allows one email per ten minutes', () => {
      const recent = { lastRequestEmailAt: new Date(now.getTime() - 9 * 60_000), requestEmailDay: '2027-01-05', requestEmailCount: 1 };
      expect(requestEmailAllowance(recent, now).allowed).toBeFalse();
      const older = { ...recent, lastRequestEmailAt: new Date(now.getTime() - 11 * 60_000) };
      expect(requestEmailAllowance(older, now)).toEqual({ allowed: true, requestEmailDay: '2027-01-05', requestEmailCount: 2 });
    });

    it('allows three a day, and starts again the next day', () => {
      const full = { lastRequestEmailAt: new Date(now.getTime() - 60 * 60_000), requestEmailDay: '2027-01-05', requestEmailCount: REQUEST_EMAILS_PER_DAY };
      expect(requestEmailAllowance(full, now).allowed).toBeFalse();
      const yesterday = { ...full, requestEmailDay: '2027-01-04' };
      expect(requestEmailAllowance(yesterday, now)).toEqual({ allowed: true, requestEmailDay: '2027-01-05', requestEmailCount: 1 });
    });
  });

  it('schedules welcome emails 3 and 7 days after confirmation', () => {
    const confirmed = new Date('2027-01-01T10:00:00Z');
    expect(nextWelcomeAt(confirmed, 1)?.toISOString()).toBe('2027-01-04T10:00:00.000Z');
    expect(nextWelcomeAt(confirmed, 2)?.toISOString()).toBe('2027-01-08T10:00:00.000Z');
    expect(nextWelcomeAt(confirmed, 3)).toBeNull();
  });

  describe('emails', () => {
    const context = { origin: ORIGIN, guideUrl: 'https://snorkelology.co.uk/guide.pdf', signedBookPrice: '£15.99',
      unsubscribeUrl: 'https://snorkelology.co.uk/newsletter/unsubscribe#abc' };

    it('confirmation has the link in both versions and no unsubscribe link', () => {
      const email = confirmationEmail('https://snorkelology.co.uk/newsletter/confirm?utm_source=email_confirm#tok', { origin: ORIGIN });
      expect(email.subject).toBe('Confirm your email to get your snorkelling guide');
      expect(email.html).toContain('href="https://snorkelology.co.uk/newsletter/confirm?utm_source=email_confirm#tok"');
      expect(email.text).toContain('https://snorkelology.co.uk/newsletter/confirm?utm_source=email_confirm#tok');
      expect(email.text).not.toContain('Unsubscribe');
      expect(email.text).toContain('hello@snorkelology.co.uk');
    });

    it('list emails name us, give a contact and an unsubscribe link, in HTML and text', () => {
      for (const email of [welcomeEmail(1, context), welcomeEmail(3, context), guideAgainEmail(context.guideUrl, context)]) {
        expect(email.html).toContain('Snorkelology');
        expect(email.html).toContain('mailto:hello@snorkelology.co.uk');
        expect(email.html).toContain(context.unsubscribeUrl);
        expect(email.text).toContain(`Unsubscribe: ${context.unsubscribeUrl}`);
      }
    });

    it('tags site links with utm_source=email and escapes HTML', () => {
      expect(welcomeEmail(1, context).html).toContain('https://snorkelology.co.uk/map?utm_source=email');
      expect(welcomeEmail(3, context).text).toContain('https://snorkelology.co.uk/shop?utm_source=email');
      expect(welcomeEmail(3, context).text).toContain('£15.99');
      const tricky = welcomeEmail(1, { ...context, guideUrl: 'https://x.test/a"><script>' });
      expect(tricky.html).not.toContain('<script>');
    });

    it('reports email copy still marked TODO', () => {
      const todos = contentTodos();
      expect(todos.length).toBeGreaterThan(0);
      expect(todos.every((t) => t.includes('TODO'))).toBeTrue();
      expect(todos.some((t) => t.startsWith('"What we\'ve learned'))).toBeTrue();
    });
  });
});
