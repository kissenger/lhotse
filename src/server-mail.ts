// The site's one way of sending email: nodemailer through the Google Workspace (Gmail) account.
// Used by the shop (order emails, PayPal alerts) and the newsletter.
//
// MAIL_TRANSPORT=fake swaps in nodemailer's JSON transport, which sends nothing, for tests.
import nodemailer from 'nodemailer';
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
