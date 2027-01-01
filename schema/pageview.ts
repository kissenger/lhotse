import mongoose, { model } from 'mongoose';

// One document per page view, written by the browser beacon (src/server-stats.ts). No IP address,
// cookie or lasting ID is stored: `visitor` is a hash made with a salt that is replaced every day and
// then deleted, so it links page views within one UTC day only.
const RETENTION_DAYS = 730;

const pageviewSchema = new mongoose.Schema({
  ts: { type: Date, required: true },
  viewId: { type: String, required: true },
  visitor: { type: String, required: true },
  path: { type: String, required: true },
  ref: { type: String, default: null },
  source: { type: String, default: null },
  country: { type: String, default: null },
  device: { type: String, required: true },
  engagedMs: { type: Number, default: null },
}, { versionKey: false });

pageviewSchema.index({ ts: 1 }, { expireAfterSeconds: RETENTION_DAYS * 24 * 60 * 60 });
pageviewSchema.index({ viewId: 1 }, { unique: true });
pageviewSchema.index({ visitor: 1, ts: 1 });

// The daily salts behind `visitor`. Each is deleted about two days after its day ends.
const statsSaltSchema = new mongoose.Schema({
  day: { type: String, required: true, unique: true },
  salt: { type: String, required: true },
  createdAt: { type: Date, default: Date.now, expires: 2 * 24 * 60 * 60 },
}, { versionKey: false });

export const PageviewModel = model('pageview', pageviewSchema);
export const StatsSaltModel = model('statssalt', statsSaltSchema);
