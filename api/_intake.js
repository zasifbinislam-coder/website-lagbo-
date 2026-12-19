/* Shared helpers for the public form endpoints (lead.js, contact.js).
 * Leading underscore keeps Vercel from exposing this as a route. */

import { randomInt } from 'node:crypto';
import { getSupabase } from './_supabase.js';

const TO_EMAIL = () => process.env.LEAD_TO_EMAIL || 'websitelagbo@gmail.com';
const FROM_EMAIL = () => process.env.LEAD_FROM_EMAIL || 'onboarding@resend.dev';

export function clip(v, max) {
  if (v == null) return '';
  return String(v).trim().slice(0, max);
}

export function clipList(v, maxItems, maxLen) {
  if (!Array.isArray(v)) return [];
  return v.slice(0, maxItems).map((x) => clip(x, maxLen));
}

export function escapeHtml(s) {
  if (s == null) return '';
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function clientIp(req) {
  const xf = req.headers?.['x-forwarded-for'];
  return (Array.isArray(xf) ? xf[0] : xf || '').split(',')[0].trim().slice(0, 64);
}

// The ref id doubles as the lookup key on the public /track and /payment pages,
// so it must not be guessable: 8 chars from a 32-symbol alphabet (~40 bits).
// (Older leads keep their 5-digit ids; those are still looked up the same way.)
const REF_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export function newRefId(prefix = 'WL') {
  let out = '';
  for (let i = 0; i < 8; i++) out += REF_ALPHABET[randomInt(REF_ALPHABET.length)];
  return `${prefix}-${out}`;
}

/* Best-effort in-memory limiter (per serverless instance). It slows down
 * simple spam; it is not a hard guarantee across instances. */
const hits = new Map();
export function rateLimited(key, max = 5, windowMs = 10 * 60 * 1000, now = Date.now()) {
  const arr = (hits.get(key) || []).filter((t) => now - t < windowMs);
  if (arr.length >= max) {
    hits.set(key, arr);
    return true;
  }
  arr.push(now);
  hits.set(key, arr);
  if (hits.size > 5000) {
    for (const [k, v] of hits) if (!v.some((t) => now - t < windowMs)) hits.delete(k);
  }
  return false;
}
export function _resetRateLimit() {
  hits.clear();
}

/* Returns { configured, ok }. Never throws. */
export async function sendEmail({ subject, html, replyTo }) {
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) return { configured: false, ok: false };
  try {
    const r = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: `Website Lagbo <${FROM_EMAIL()}>`,
        to: [TO_EMAIL()],
        subject,
        html,
        reply_to: replyTo || undefined,
      }),
    });
    if (!r.ok) {
      console.error('Resend error', r.status, await r.text());
      return { configured: true, ok: false };
    }
    return { configured: true, ok: true };
  } catch (e) {
    console.error('Resend exception', e);
    return { configured: true, ok: false };
  }
}

/* Returns { configured, ok }. Never throws. */
export async function saveRow(table, row) {
  const supa = getSupabase();
  if (!supa) return { configured: false, ok: false };
  try {
    const { error } = await supa.from(table).insert(row);
    if (error) {
      console.error('Supabase insert error', table, error);
      return { configured: true, ok: false };
    }
    return { configured: true, ok: true };
  } catch (e) {
    console.error('Supabase exception', table, e);
    return { configured: true, ok: false };
  }
}

/* A submission counts as received only if it was durably stored
 * (database row OR delivered email). Otherwise the caller must return
 * an error so the visitor knows to retry / call instead. */
export function received(saved, mailed) {
  return saved.ok || mailed.ok;
}
