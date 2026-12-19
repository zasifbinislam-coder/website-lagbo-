/* Shared admin auth check.
 * Compares the Authorization: Bearer <token> header against
 * process.env.ADMIN_TOKEN using a timing-safe comparison.
 * Repeated wrong tokens from one IP are locked out for a while, so the
 * token can't be brute-forced through the admin endpoints. */

import { timingSafeEqual, createHash } from 'node:crypto';

const MAX_FAILS = 10;
const WINDOW_MS = 15 * 60 * 1000;
const fails = new Map(); // ip -> [timestamps]

function ipOf(req) {
  const xf = req.headers['x-forwarded-for'];
  return (Array.isArray(xf) ? xf[0] : xf || '').split(',')[0].trim() || 'unknown';
}

function recentFails(ip, now) {
  const arr = (fails.get(ip) || []).filter((t) => now - t < WINDOW_MS);
  fails.set(ip, arr);
  return arr;
}

export function isAdmin(req) {
  const expected = process.env.ADMIN_TOKEN;
  if (!expected) return false;
  const ip = ipOf(req);
  const now = Date.now();
  if (recentFails(ip, now).length >= MAX_FAILS) return false;

  const header = req.headers.authorization || '';
  const provided = header.startsWith('Bearer ') ? header.slice(7) : '';
  // Hash both sides so lengths always match (no length side-channel).
  const a = createHash('sha256').update(provided).digest();
  const b = createHash('sha256').update(expected).digest();
  const ok = provided.length > 0 && timingSafeEqual(a, b);
  if (!ok) {
    fails.get(ip).push(now);
    if (fails.size > 5000) {
      for (const [k, v] of fails) if (!v.some((t) => now - t < WINDOW_MS)) fails.delete(k);
    }
  }
  return ok;
}

export function _resetAdminLockout() {
  fails.clear();
}
