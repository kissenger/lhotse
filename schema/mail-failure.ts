import mongoose, { model } from 'mongoose';

// Emails the site failed to send (src/server-mail.ts), for the admin list, the nightly mail check and
// alerts. No email addresses are stored: `ref` is an order number or subscriber ID.
const RETENTION_DAYS = 90;

const mailFailureSchema = new mongoose.Schema({
  at: { type: Date, required: true, default: Date.now },
  kind: { type: String, required: true },  // e.g. order-confirmation, newsletter-welcome-2
  ref: { type: String, default: null },
  permanent: { type: Boolean, default: false },
  code: { type: String, default: null },
  message: { type: String, default: '' },
}, { versionKey: false });

mailFailureSchema.index({ at: 1 }, { expireAfterSeconds: RETENTION_DAYS * 24 * 60 * 60 });

export const MailFailureModel = model('mail_failure', mailFailureSchema);
