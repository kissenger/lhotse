import mongoose, { model } from 'mongoose';

// Newsletter subscribers (src/server-newsletter.ts). Only people who confirmed their address
// (status 'active') ever get marketing email.
const subscriberSchema = new mongoose.Schema({
  email: { type: String, required: true, unique: true },  // trimmed, lower-case
  status: { type: String, required: true, enum: ['pending', 'active', 'unsubscribed', 'bounced'] },

  // Evidence of where, how and when they agreed.
  source: { type: String, default: null },
  consentVersion: { type: String, default: null },
  requestedAt: { type: Date, default: null },
  confirmedAt: { type: Date, default: null },
  unsubscribedAt: { type: Date, default: null },
  bouncedAt: { type: Date, default: null },
  // The site the visitor signed up on, so links in their emails go back to it (beta or live).
  siteOrigin: { type: String, default: null },

  // Confirmation link: only a hash of the token is stored.
  confirmTokenHash: { type: String, default: null },
  confirmExpiresAt: { type: Date, default: null },
  // Set only while pending; the TTL index deletes unconfirmed sign-ups when it passes.
  pendingExpiresAt: { type: Date, default: null },

  // Limits on repeat confirmation / guide emails to one address.
  lastRequestEmailAt: { type: Date, default: null },
  requestEmailDay: { type: String, default: null },
  requestEmailCount: { type: Number, default: 0 },

  // Progress through the welcome emails (1 is sent on confirmation).
  welcomeStep: { type: Number, default: 0 },
  nextEmailAt: { type: Date, default: null },
  welcomeClaimedUntil: { type: Date, default: null },
  welcomeFailures: { type: Number, default: 0 },
}, { timestamps: true, versionKey: false });

subscriberSchema.index({ pendingExpiresAt: 1 }, { expireAfterSeconds: 0 });
subscriberSchema.index({ confirmTokenHash: 1 });
subscriberSchema.index({ status: 1, nextEmailAt: 1 });

// One settings document: the admin on/off switch and the guide's download link.
const newsletterSettingsSchema = new mongoose.Schema({
  __type: { type: String, required: true, unique: true },
  enabled: { type: Boolean, default: false },
  guideUrl: { type: String, default: '' },
}, { timestamps: true, versionKey: false });

export const SubscriberModel = model('subscriber', subscriberSchema);
export const NewsletterSettingsModel = model('newsletter_settings', newsletterSettingsSchema);
