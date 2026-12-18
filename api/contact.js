/* Vercel serverless function — receives Contact-page messages.
   - Stores the message in Supabase `contact_messages` and emails it via Resend.
   - Returns 200 ONLY if it was stored or emailed; otherwise 503. */

import {
  clip, escapeHtml as escape, clientIp, rateLimited, sendEmail, saveRow, received,
} from './_intake.js';

export default async function handler(req, res) {
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const data = req.body && typeof req.body === 'object' ? req.body : {};
  const ip = clientIp(req);
  if (rateLimited(`contact:${ip || 'unknown'}`)) {
    return res.status(429).json({ error: 'Too many requests. Please try again later.' });
  }

  const name = clip(data.name, 120);
  const phone = clip(data.phone, 20);
  const message = clip(data.message, 4000);
  if (!name || !phone || !message) {
    return res.status(400).json({ error: 'Missing required fields: name, phone, message' });
  }
  if (!/^01[3-9]\d{8}$/.test(phone)) {
    return res.status(400).json({ error: 'Invalid Bangladeshi phone number' });
  }

  const summary = {
    receivedAt: new Date().toISOString(),
    name,
    phone,
    email: clip(data.email, 160),
    subject: clip(data.subject, 200),
    message,
    lang: clip(data.lang, 8),
    ip,
    ua: clip(req.headers['user-agent'], 300),
  };

  console.log('NEW CONTACT MESSAGE', JSON.stringify(summary));

  const saved = await saveRow('contact_messages', {
    name:    summary.name,
    phone:   summary.phone,
    email:   summary.email || null,
    subject: summary.subject || null,
    message: summary.message,
    lang:    summary.lang || 'bn',
    ip:      summary.ip || null,
    ua:      summary.ua || null,
  });

  const html = `
    <h2>New Contact Message</h2>
    <p><strong>Name:</strong> ${escape(summary.name)}</p>
    <p><strong>Phone:</strong> <a href="tel:${escape(summary.phone)}">${escape(summary.phone)}</a></p>
    <p><strong>Email:</strong> ${escape(summary.email) || '<em>not provided</em>'}</p>
    <p><strong>Subject:</strong> ${escape(summary.subject) || '<em>not provided</em>'}</p>
    <hr/>
    <p style="white-space:pre-wrap">${escape(summary.message)}</p>
    <hr/>
    <p style="color:#888;font-size:12px">${escape(summary.receivedAt)} · ${escape(summary.lang)} · ${escape(summary.ip)}</p>
  `;
  const mailed = await sendEmail({
    subject: `${summary.subject || 'Contact'} — ${summary.name}`.replace(/[\r\n]+/g, ' '),
    html,
    replyTo: /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(summary.email) ? summary.email : undefined,
  });

  if (!received(saved, mailed)) {
    console.error('CONTACT NOT DELIVERED', { saved, mailed });
    return res.status(503).json({ error: 'Could not send your message. Please try again or call us.' });
  }
  return res.status(200).json({ ok: true });
}
