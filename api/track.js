/* Vercel serverless function — looks up a lead by ref_id from Supabase.
 * Returns a small "public-safe" projection so the customer can see status
 * and timeline without exposing internal fields like IP / UA / payload.
 * The ref id is the only secret here, so: exact match only (no LIKE
 * wildcards), rate limited, and only the customer's first name is returned. */

import { getSupabase } from './_supabase.js';
import { clientIp, rateLimited } from './_intake.js';

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');

  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });

  if (rateLimited(`track:${clientIp(req) || 'unknown'}`, 30, 10 * 60 * 1000)) {
    return res.status(429).json({ error: 'Too many requests. Please try again later.' });
  }

  const refId = (req.query.ref || req.query.refId || '').toString().trim().toUpperCase();
  if (!refId) return res.status(400).json({ error: 'Missing ref query parameter' });
  // Only characters a real ref id can contain: blocks %, _ and anything odd.
  if (!/^[A-Z0-9-]{4,24}$/.test(refId)) return res.status(404).json({ error: 'Not found' });

  const supa = getSupabase();
  if (!supa) {
    return res.status(503).json({ error: 'Database not configured' });
  }

  const { data, error } = await supa
    .from('leads')
    .select('ref_id, submitted_at, name, type, features, duration, pricing, status, lang')
    .eq('ref_id', refId)
    .maybeSingle();

  if (error) {
    console.error('Supabase select error', error);
    return res.status(500).json({ error: 'Lookup failed' });
  }
  if (!data) {
    return res.status(404).json({ error: 'Not found' });
  }

  return res.status(200).json({
    ok: true,
    lead: {
      refId: data.ref_id,
      submittedAt: data.submitted_at,
      name: String(data.name || '').trim().split(/\s+/)[0] || '',
      type: data.type,
      features: data.features || [],
      duration: data.duration,
      pricing: data.pricing || {},
      status: data.status || 'new',
      lang: data.lang || 'bn',
    },
  });
}
