// The site's one way of sending email: nodemailer through the Google Workspace (Gmail) account.
// Used by the shop (order emails, PayPal alerts) and the newsletter.
//
// MAIL_TRANSPORT=fake swaps in nodemailer's JSON transport, which sends nothing, for tests.
//
// Failures are never silent: callers record them (recordMailFailure), the admin Newsletter page lists
// recent ones, order-email failures alert straight away (sendAlert), and the nightly maintenance run
// (tools/run-mail-check.sh) checks the Gmail login and reports the last day's failures.
import nodemailer from 'nodemailer';
import { spawn } from 'node:child_process';
import { MailFailureModel } from '../schema/mail-failure';
import 'dotenv/config';

export const GMAIL_USER = 'hello@snorkelology.co.uk';

export interface MailMessage {
  to: string;
  subject: string;
  html: string;
  text?: string;
  from?: string;
  bcc?: string;
  replyTo?: string;
  headers?: Record<string, string>;
}

type Transporter = ReturnType<typeof nodemailer.createTransport>;
let transporter: Transporter | null = null;

function getTransporter(): Transporter {
  if (!transporter) {
    transporter = process.env['MAIL_TRANSPORT'] === 'fake'
      ? nodemailer.createTransport({ jsonTransport: true })
      : nodemailer.createTransport({
          service: 'gmail',
          // One reused connection: gentler on Gmail than a new login for every message.
          pool: true,
          maxConnections: 1,
          auth: {
            user: GMAIL_USER,
            pass: process.env['GMAIL_APP_PASSWD'], // app password for the Google Workspace account
          },
        });
  }
  return transporter;
}

/** Sends one message. Rejects on failure, with the SMTP error (see isPermanentMailError). */
export async function sendMail(message: MailMessage, timeoutMs = 20000): Promise<void> {
  const send = getTransporter().sendMail({
    from: message.from ?? 'noreply@snorkelology.co.uk',
    to: message.to,
    bcc: message.bcc,
    replyTo: message.replyTo,
    subject: message.subject,
    html: message.html,
    text: message.text,
    headers: message.headers,
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(Object.assign(new Error('Mail send timed out'), { code: 'ETIMEDOUT' })), timeoutMs);
  });
  try {
    await Promise.race([send, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/** True when the mail server refused the message for good (a 5xx reply), e.g. an address that doesn't exist. */
export function isPermanentMailError(error: unknown): boolean {
  const code = (error as { responseCode?: unknown })?.responseCode;
  return typeof code === 'number' && code >= 500 && code < 600;
}

/** The mail server's reason, with any email addresses removed, short enough to store and email. */
export function mailErrorText(error: unknown): string {
  const e = error as { response?: unknown; message?: unknown };
  const text = String(e?.response ?? e?.message ?? error ?? 'unknown error');
  return text.replace(/[^\s<>()"',;:@]+@[^\s<>()"',;:@]+/g, '<address>').slice(0, 500);
}

function mailErrorCode(error: unknown): string | null {
  const e = error as { responseCode?: unknown; code?: unknown };
  const code = e?.responseCode ?? e?.code;
  return code === undefined || code === null ? null : String(code);
}

/**
 * Records a failed send in mail_failures (shown in admin and reported by the nightly mail check).
 * `ref` is an order number or subscriber ID, never an email address. Never throws.
 */
export async function recordMailFailure(kind: string, ref: string | null, error: unknown): Promise<void> {
  try {
    await MailFailureModel.create({
      at: new Date(), kind, ref, permanent: isPermanentMailError(error), code: mailErrorCode(error), message: mailErrorText(error),
    });
  } catch (err) {
    console.error('could not record mail failure:', (err as Error)?.message);
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Sends, retrying temporary failures (`attempts` in all, `delayMs` apart). A permanent refusal isn't
 * retried. Rejects with the last error.
 */
export async function sendMailWithRetries(message: MailMessage, attempts = 3, delayMs = 60 * 1000): Promise<void> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      await sendMail(message);
      return;
    } catch (err) {
      lastError = err;
      if (isPermanentMailError(err) || attempt === attempts) break;
      await sleep(delayMs);
    }
  }
  throw lastError;
}

/**
 * Emails an alert to MAIL_TO through msmtp, the Pi's separate mail account (the one the nightly
 * maintenance report uses), so alerts still arrive when the site's Google Workspace login is the
 * problem. Never throws; logs if it can't send.
 */
export function sendAlert(subject: string, body: string): Promise<void> {
  const to = process.env['MAIL_TO'];
  if (!to || process.env['MAIL_TRANSPORT'] === 'fake') {
    console.error(`mail alert not sent (${to ? 'fake transport' : 'MAIL_TO not set'}): ${subject}`);
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    try {
      const child = spawn('msmtp', ['-a', 'default', to], { stdio: ['pipe', 'ignore', 'pipe'] });
      let stderr = '';
      child.stderr.on('data', (chunk) => { stderr += String(chunk); });
      child.on('error', (err) => { console.error('mail alert failed:', err.message); resolve(); });
      child.on('close', (code) => {
        if (code !== 0) console.error(`mail alert failed: msmtp exited ${code} ${stderr.slice(0, 300)}`);
        resolve();
      });
      child.stdin.end(`To: ${to}\nSubject: [snorkelology] ${subject.replace(/[\r\n]+/g, ' ')}\nContent-Type: text/plain; charset=utf-8\n\n${body}\n`);
    } catch (err) {
      console.error('mail alert failed:', (err as Error)?.message);
      resolve();
    }
  });
}
