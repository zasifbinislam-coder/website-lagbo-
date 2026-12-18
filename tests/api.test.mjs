import test from 'node:test';
import assert from 'node:assert/strict';

import lead from '../api/lead.js';
import contact from '../api/contact.js';
import { _resetRateLimit } from '../api/_intake.js';

const realFetch = globalThis.fetch;
let ipCounter = 0;

function call(handler, body, { method = 'POST', ip } = {}) {
  const res = {
    code: 200, body: null, headers: {},
    setHeader(k, v) { this.headers[k] = v; },
    status(c) { this.code = c; return this; },
    json(b) { this.body = b; return this; },
    end() { return this; },
  };
  const req = { method, body, headers: { 'x-forwarded-for': ip || `10.0.0.${++ipCounter}`, 'user-agent': 'test' } };
  return handler(req, res).then(() => res);
}

const goodLead = { name: 'Rahim', phone: '01712345678', type: 'ecommerce', pricing: { total: 5000 } };
const goodMsg = { name: 'Rahim', phone: '01712345678', message: 'hello' };

function clean() {
  delete process.env.RESEND_API_KEY;
  delete process.env.SUPABASE_URL;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  globalThis.fetch = realFetch;
  _resetRateLimit();
}

test('nothing configured -> 503, not a fake success', async () => {
  clean();
  const r = await call(lead, goodLead);
  assert.equal(r.code, 503);
  const c = await call(contact, goodMsg);
  assert.equal(c.code, 503);
});

test('email delivered -> 200 with server-made refId', async () => {
  clean();
  process.env.RESEND_API_KEY = 'x';
  let sent;
  globalThis.fetch = async (url, opts) => { sent = JSON.parse(opts.body); return { ok: true, text: async () => '' }; };
  const r = await call(lead, { ...goodLead, refId: 'WL-00001', name: '<b>Rahim</b>' });
  assert.equal(r.code, 200);
  assert.match(r.body.refId, /^WL-\d{5}$/);
  assert.notEqual(r.body.refId, 'WL-00001');
  assert.ok(!sent.html.includes('<b>Rahim</b>'), 'html must be escaped');
  clean();
});

test('email provider failing -> 503', async () => {
  clean();
  process.env.RESEND_API_KEY = 'x';
  globalThis.fetch = async () => ({ ok: false, status: 500, text: async () => 'boom' });
  const r = await call(contact, goodMsg);
  assert.equal(r.code, 503);
  clean();
});

test('validation and size bounds', async () => {
  clean();
  assert.equal((await call(lead, { name: 'a', phone: '123' })).code, 400);
  assert.equal((await call(contact, { name: 'a', phone: '01712345678' })).code, 400);
  assert.equal((await call(lead, goodLead, { method: 'GET' })).code, 405);
  process.env.RESEND_API_KEY = 'x';
  let sent;
  globalThis.fetch = async (u, o) => { sent = JSON.parse(o.body); return { ok: true, text: async () => '' }; };
  const r = await call(contact, { ...goodMsg, message: 'x'.repeat(100000) });
  assert.equal(r.code, 200);
  assert.ok(sent.html.length < 10000);
  clean();
});

test('rate limit per IP', async () => {
  clean();
  const codes = [];
  for (let i = 0; i < 7; i++) codes.push((await call(lead, goodLead, { ip: '9.9.9.9' })).code);
  assert.equal(codes.filter((c) => c === 429).length, 2);
  clean();
});
