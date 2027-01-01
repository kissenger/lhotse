#!/usr/bin/env node
// Nightly mail check (run by tools/run-mail-check.sh from the scheduled maintenance):
//   1. logs in to Gmail as the site's sending account without sending anything, so a revoked app
//      password or locked account is caught before a customer misses an email;
//   2. reports emails the site failed to send in the last 24 hours (the mail_failures collection).
// On a problem it prints the details, emails them to MAIL_TO through msmtp (the Pi's separate mail
// account, which still works when the site's Google login doesn't), and exits 1.
//
//   node tools/check-mail.mjs             check, alert on problems
//   node tools/check-mail.mjs --no-alert  check and print only
import 'dotenv/config';
import { spawn } from 'node:child_process';
import mongoose from 'mongoose';
import nodemailer from 'nodemailer';

const GMAIL_USER = 'hello@snorkelology.co.uk';
const WINDOW_HOURS = 24;
const sendAlerts = !process.argv.includes('--no-alert');

function alert(subject, body) {
  const to = process.env.MAIL_TO;
  if (!sendAlerts || !to) {
    if (sendAlerts) console.error('MAIL_TO is not set, so no alert email was sent');
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const child = spawn('msmtp', ['-a', 'default', to], { stdio: ['pipe', 'ignore', 'inherit'] });
    child.on('error', (err) => { console.error(`alert email failed: ${err.message}`); resolve(); });
    child.on('close', (code) => { if (code !== 0) console.error(`alert email failed: msmtp exited ${code}`); resolve(); });
    child.stdin.end(`To: ${to}\nSubject: [snorkelology] ${subject}\nContent-Type: text/plain; charset=utf-8\n\n${body}\n`);
  });
}

async function checkGmailLogin() {
  if (!process.env.GMAIL_APP_PASSWD) return 'GMAIL_APP_PASSWD is not set';
  const transport = nodemailer.createTransport({ service: 'gmail', auth: { user: GMAIL_USER, pass: process.env.GMAIL_APP_PASSWD } });
  try {
    await transport.verify();
    return null;
  } catch (err) {
    return String(err?.response ?? err?.message ?? err).slice(0, 500);
  } finally {
    transport.close();
  }
}

async function recentFailures() {
  if (!process.env.MONGO_URI) throw new Error('MONGO_URI is not set');
  await mongoose.connect(process.env.MONGO_URI, { serverSelectionTimeoutMS: 15000 });
  try {
    const since = new Date(Date.now() - WINDOW_HOURS * 60 * 60 * 1000);
    return await mongoose.connection.db.collection('mail_failures')
      .find({ at: { $gte: since } }, { projection: { _id: 0 } }).sort({ at: -1 }).limit(50).toArray();
  } finally {
    await mongoose.disconnect();
  }
}

const problems = [];
const loginError = await checkGmailLogin();
if (loginError) {
  problems.push(`The site cannot log in to Gmail as ${GMAIL_USER}, so NO site emails (orders, newsletter) can be sent.\nReason: ${loginError}\nFix: create a new app password for the Google Workspace account and update GMAIL_APP_PASSWD in ~/snorkelology/.env, then restart the app.`);
} else {
  console.log(`Gmail login OK for ${GMAIL_USER}`);
}

let failures = [];
try {
  failures = await recentFailures();
} catch (err) {
  problems.push(`Could not read recent mail failures: ${err?.message ?? err}`);
}
if (failures.length) {
  const lines = failures.map((f) => `- ${new Date(f.at).toISOString().slice(0, 16).replace('T', ' ')} UTC  ${f.kind}`
    + `${f.ref ? ` (${f.ref})` : ''}${f.permanent ? ' [permanent]' : ''}: ${f.message}`);
  problems.push(`${failures.length} site email(s) failed to send in the last ${WINDOW_HOURS} hours:\n${lines.join('\n')}\n\nOrder failures are also noted on each order. The admin Newsletter page lists recent failures.`);
} else if (!problems.some((p) => p.startsWith('Could not read'))) {
  console.log(`No failed emails in the last ${WINDOW_HOURS} hours`);
}

if (problems.length) {
  const body = problems.join('\n\n');
  console.error(body);
  await alert(loginError ? 'Site email is DOWN: Gmail login failed' : 'Site emails failed to send', body);
  process.exit(1);
}
