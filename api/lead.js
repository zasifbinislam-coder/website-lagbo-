/* Vercel serverless function — receives Pricing-page lead submissions.
   - Stores the lead in Supabase `leads` (if SUPABASE_* env set) and emails it
     via Resend (if RESEND_API_KEY set).
   - Returns 200 ONLY if the lead was stored or emailed. If neither worked
     (or neither is configured) it returns 503 so the form can tell the visitor. */

import {
  clip, clipList, escapeHtml as escape, clientIp, newRefId, rateLimited,
  sendEmail, saveRow, received,
} from './_intake.js';

export default async function handler(req, res) {
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const data = req.body && typeof req.body === 'object' ? req.body : {};
  const ip = clientIp(req);
  if (rateLimited(`lead:${ip || 'unknown'}`)) {
    return res.status(429).json({ error: 'Too many requests. Please try again later.' });
  }

  const name = clip(data.name, 120);
  const phone = clip(data.phone, 20);
  if (!name || !phone) {
    return res.status(400).json({ error: 'Missing required fields: name and phone' });
  }
  if (!/^01[3-9]\d{8}$/.test(phone)) {
    return res.status(400).json({ error: 'Invalid Bangladeshi phone number' });
  }

  // Never trust a client-supplied reference id: it could collide with / overwrite another lead's.
  const prefix = clip(data.type, 10) === 'audit' ? 'AUDIT' : 'WL';
  const refId = newRefId(prefix);
  const pricing = data.pricing && typeof data.pricing === 'object' ? data.pricing : {};
  const total = Number.isFinite(Number(pricing.total)) ? Number(pricing.total) : 0;
  const durationNum = Number(data.duration);

  const summary = {
    refId,
    receivedAt: new Date().toISOString(),
    name,
    phone,
    email: clip(data.email, 160),
    business: clip(data.business, 200),
    note: clip(data.note, 2000),
    type: clip(data.type, 40),
    features: clipList(data.features, 50, 60),
    duration: Number.isFinite(durationNum) ? durationNum : null,
    addons: clipList(data.addons, 50, 60),
    pricing: { ...pricing, total },
    lang: clip(data.lang, 8),
    ip,
    ua: clip(req.headers['user-agent'], 300),
  };

  console.log('NEW LEAD', JSON.stringify(summary));

  const saved = await saveRow('leads', {
    ref_id:   refId,
    name:     summary.name,
    phone:    summary.phone,
    email:    summary.email || null,
    business: summary.business || null,
    note:     summary.note || null,
    type:     summary.type || null,
    features: summary.features,
    duration: summary.duration,
    addons:   summary.addons,
    pricing:  summary.pricing,
    lang:     summary.lang || 'bn',
    ip:       summary.ip || null,
    ua:       summary.ua || null,
    payload:  summary,
  });

  const html = `
    <h2>New Quote Request — ${escape(refId)}</h2>
    <p><strong>Name:</strong> ${escape(summary.name)}</p>
    <p><strong>Phone:</strong> <a href="tel:${escape(summary.phone)}">${escape(summary.phone)}</a></p>
    <p><strong>Email:</strong> ${escape(summary.email) || '<em>not provided</em>'}</p>
    <p><strong>Business:</strong> ${escape(summary.business) || '<em>not provided</em>'}</p>
    <p><strong>Site type:</strong> ${escape(summary.type)}</p>
    <p><strong>Features:</strong> ${summary.features.map(escape).join(', ') || '<em>none</em>'}</p>
    <p><strong>Service duration:</strong> ${escape(summary.duration)} months</p>
    <p><strong>Add-ons:</strong> ${summary.addons.map(escape).join(', ') || '<em>none</em>'}</p>
    <p><strong>Estimated total:</strong> BDT ${total.toLocaleString('en-IN')}</p>
    <p><strong>Note:</strong> ${escape(summary.note) || '<em>none</em>'}</p>
    <hr/>
    <p style="color:#888;font-size:12px">${escape(summary.receivedAt)} · ${escape(summary.lang)} · ${escape(summary.ip)}</p>
  `;
  const mailed = await sendEmail({
    subject: `New quote request — ${refId} · ${summary.name}`.replace(/[\r\n]+/g, ' '),
    html,
    replyTo: /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(summary.email) ? summary.email : undefined,
  });

  if (!received(saved, mailed)) {
    console.error('LEAD NOT DELIVERED', refId, { saved, mailed });
    return res.status(503).json({ error: 'Could not record your request. Please try again or call us.' });
  }
  return res.status(200).json({ ok: true, refId });
}
