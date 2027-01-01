// Pure helpers and email content for the newsletter (server-newsletter.ts). No Express, Mongoose or
// Node built-ins, so this is unit tested in the browser test runner and shared with the Angular form.

// --- Consent -------------------------------------------------------------------------------------

/**
 * The small print under the form, by version. Each subscriber records the version they agreed to, so
 * when the wording changes, add a new entry (never edit an old one) and point CONSENT_VERSION at it.
 */
export const CONSENT_TEXTS: Record<string, string> = {
  '2027-01-01': 'By signing up you agree to get our monthly email, which sometimes mentions our book and shop. '
    + 'Unsubscribe any time. See our privacy policy.',
};
export const CONSENT_VERSION = '2027-01-01';

// --- Sign-up input -------------------------------------------------------------------------------

/** Where the form was, one value per placement. */
export const NEWSLETTER_SOURCES = ['newsletter', 'map', 'article', 'shop', 'home'] as const;
export type NewsletterSource = typeof NEWSLETTER_SOURCES[number];

export function isNewsletterSource(value: unknown): value is NewsletterSource {
  return typeof value === 'string' && (NEWSLETTER_SOURCES as readonly string[]).includes(value);
}

/** Trimmed and lower-cased, or null when it isn't a plausible address (at most 254 characters). */
export function normaliseEmail(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const email = value.trim().toLowerCase();
  if (!email || email.length > 254) return null;
  // One @, no spaces, a dot in the domain, and nothing that would break an email header.
  if (!/^[^\s@<>()[\]\\,;:"]+@[^\s@<>()[\]\\,;:"]+\.[a-z]{2,}$/.test(email)) return null;
  const [local, domain] = email.split('@');
  if (local.length > 64 || domain.startsWith('.') || domain.includes('..') || local.startsWith('.') || local.endsWith('.')) return null;
  return email;
}

// --- Limits on repeat emails to one address ------------------------------------------------------

export const REQUEST_EMAIL_GAP_MS = 10 * 60 * 1000;
export const REQUEST_EMAILS_PER_DAY = 3;

export interface RequestEmailState {
  lastRequestEmailAt: Date | null;
  requestEmailDay: string | null;
  requestEmailCount: number;
}

/**
 * Whether one more confirmation or guide email may go to this address now: at most one every ten
 * minutes and three a UTC day, so the form can't be used to flood someone's inbox. Returns the
 * counters to store if it does.
 */
export function requestEmailAllowance(state: RequestEmailState, now: Date):
    { allowed: false } | { allowed: true; requestEmailDay: string; requestEmailCount: number } {
  const today = now.toISOString().slice(0, 10);
  if (state.lastRequestEmailAt && now.getTime() - state.lastRequestEmailAt.getTime() < REQUEST_EMAIL_GAP_MS) {
    return { allowed: false };
  }
  const countToday = state.requestEmailDay === today ? state.requestEmailCount : 0;
  if (countToday >= REQUEST_EMAILS_PER_DAY) return { allowed: false };
  return { allowed: true, requestEmailDay: today, requestEmailCount: countToday + 1 };
}

// --- Welcome emails --------------------------------------------------------------------------------

export const WELCOME_STEPS = 3;
const DAY_MS = 24 * 60 * 60 * 1000;
/** Days after confirmation that each welcome email is due (email 1 goes straight away). */
export const WELCOME_DAYS = [0, 3, 7];
export const MAX_WELCOME_FAILURES = 3;

/** When the email after `step` is due, or null once the last one has gone. */
export function nextWelcomeAt(confirmedAt: Date, step: number): Date | null {
  if (step >= WELCOME_STEPS) return null;
  return new Date(confirmedAt.getTime() + WELCOME_DAYS[step] * DAY_MS);
}

// --- Email content -------------------------------------------------------------------------------

export interface EmailContent {
  subject: string;
  html: string;
  text: string;
}

export interface EmailLinks {
  /** e.g. https://snorkelology.co.uk: every link in the email is built from it. */
  origin: string;
  /** Page link for unsubscribing (token after #); not used in the confirmation email. */
  unsubscribeUrl?: string;
}

const CONTACT = 'hello@snorkelology.co.uk';

function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function withSource(origin: string, path: string, source = 'email'): string {
  const url = new URL(path, origin);
  url.searchParams.set('utm_source', source);
  return url.toString();
}

type Block = { p: string } | { button: [string, string] } | { link: [string, string, string?] };

/** Builds the HTML and plain-text versions from the same blocks, with the standard footer. */
function render(subject: string, blocks: Block[], links: EmailLinks, signOff = true): EmailContent {
  const htmlParts: string[] = [];
  const textParts: string[] = [];
  for (const block of blocks) {
    if ('p' in block) {
      htmlParts.push(`<p style="margin:0 0 16px">${escapeHtml(block.p)}</p>`);
      textParts.push(block.p);
    } else if ('button' in block) {
      const [label, url] = block.button;
      htmlParts.push(`<p style="margin:24px 0"><a href="${escapeHtml(url)}" style="background:#1d3d59;color:#ffffff;padding:12px 20px;border-radius:6px;text-decoration:none;font-weight:bold;display:inline-block">${escapeHtml(label)}</a></p>`);
      textParts.push(`${label}: ${url}`);
    } else {
      const [before, url, after = ''] = block.link;
      htmlParts.push(`<p style="margin:0 0 16px">${escapeHtml(before)} <a href="${escapeHtml(url)}" style="color:#1d3d59">${escapeHtml(url.replace(/\?utm_source=[^&]*$/, ''))}</a>${escapeHtml(after)}</p>`);
      textParts.push(`${before} ${url}${after}`);
    }
  }
  if (signOff) {
    htmlParts.push('<p style="margin:0 0 16px">Emma and Gordon</p>');
    textParts.push('Emma and Gordon');
  }
  const footerText = [`Snorkelology, ${CONTACT}`, links.unsubscribeUrl ? `Unsubscribe: ${links.unsubscribeUrl}` : ''].filter(Boolean);
  const footerHtml = `<p style="margin:32px 0 0;font-size:12px;color:#666">Snorkelology &middot; <a href="mailto:${CONTACT}" style="color:#666">${CONTACT}</a>`
    + (links.unsubscribeUrl ? ` &middot; <a href="${escapeHtml(links.unsubscribeUrl)}" style="color:#666">Unsubscribe</a>` : '') + '</p>';
  const html = `<!DOCTYPE html><html><body style="margin:0;padding:24px;background:#ffffff">`
    + `<div style="max-width:560px;margin:0 auto;font-family:Arial,Helvetica,sans-serif;font-size:16px;line-height:1.5;color:#1a1a1a">`
    + htmlParts.join('') + footerHtml + '</div></body></html>';
  const text = `${textParts.join('\n\n')}\n\n--\n${footerText.join('\n')}\n`;
  return { subject, html, text };
}

export function confirmationEmail(confirmUrl: string, links: EmailLinks): EmailContent {
  return render('Confirm your email to get your snorkelling guide', [
    { p: 'Thanks for signing up to Snorkelology.' },
    { p: 'Click below to confirm your address. You\'ll get our guide to 10 easy first snorkels in Britain, then one email a month from us.' },
    { button: ['Confirm and get the guide', confirmUrl] },
    { p: 'If you didn\'t ask for this, ignore this email and we won\'t contact you again.' },
  ], { origin: links.origin }, false);
}

/** Sent when someone already subscribed signs up again: the guide link, nothing else. */
export function guideAgainEmail(guideUrl: string, links: EmailLinks): EmailContent {
  return render('Your guide: 10 easy first snorkels', [
    { p: 'You\'re already on our list, so here\'s the guide again.' },
    { button: ['Download the guide', guideUrl] },
  ], links);
}

export interface WelcomeContext extends EmailLinks {
  guideUrl: string;
  signedBookPrice: string;  // e.g. "£15.99"
}

/**
 * Welcome email `step` (1 to 3). Text marked TODO still needs writing by Emma and Gordon; the admin
 * switch can't be turned on while any remains (see contentTodos).
 */
export function welcomeEmail(step: number, context: WelcomeContext): EmailContent {
  const { origin } = context;
  if (step === 1) {
    return render('Your guide: 10 easy first snorkels', [
      { p: 'Welcome! Here\'s your guide to 10 easy first snorkels in Britain.' },
      { button: ['Download the guide', context.guideUrl] },
      { p: 'Before you go, check the tide and the forecast, start somewhere sheltered and shallow, and go with someone else.' },
      { link: ['Our free map has many more sites when you\'re ready:', withSource(origin, '/map')] },
      { p: 'Where do you usually get in the sea? Hit reply and tell us.' },
    ], context);
  }
  if (step === 2) {
    return render('What we\'ve learned from 20 years of British snorkelling', [
      { p: 'We\'ve spent more than 20 years exploring Britain\'s coast, and it still surprises us. TODO: one short story, such as the tuna at Porthkerris.' },
      { p: 'Three things we wish we\'d known at the start: TODO: three tips.' },
      { p: 'TODO: a line about what to wear, with a link once the wetsuit finder exists (or remove this paragraph).' },
    ], context);
  }
  return render('100 places to snorkel, signed by us', [
    { p: 'If you\'ve enjoyed the guide, our book has 100 sites across England, Scotland and Wales, with maps, photos and honest notes on each.' },
    { link: [`Buy it from us and we'll sign it for ${context.signedBookPrice}:`, withSource(origin, '/shop')] },
    { p: 'After this you\'ll hear from us once a month.' },
  ], context);
}

/** Lines of email copy still marked TODO, which must be written before the newsletter is switched on. */
export function contentTodos(): string[] {
  const sample: WelcomeContext = { origin: 'https://snorkelology.co.uk', guideUrl: 'https://x', signedBookPrice: '£0', unsubscribeUrl: 'https://x' };
  const emails = [confirmationEmail('https://x', sample), guideAgainEmail('https://x', sample),
    ...Array.from({ length: WELCOME_STEPS }, (_, i) => welcomeEmail(i + 1, sample))];
  const todos: string[] = [];
  emails.forEach((email) => {
    for (const line of email.text.split('\n')) {
      if (line.includes('TODO')) todos.push(`"${email.subject}": ${line.trim()}`);
    }
  });
  return todos;
}

/** The link for a site page with utm_source, for emails. */
export function emailLink(origin: string, path: string, source = 'email'): string {
  return withSource(origin, path, source);
}
