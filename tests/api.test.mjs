import test from 'node:test';
import assert from 'node:assert/strict';

import lead from '../api/lead.js';
import contact from '../api/contact.js';
import track from '../api/track.js';
import payment from '../api/payment.js';
import { isAdmin, _resetAdminLockout } from '../api/_admin-auth.js';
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
  assert.match(r.body.refId, /^WL-[A-HJ-NP-Z2-9]{8}$/);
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

// ---- track / payment / admin auth ----
function callQ(handler, { method = 'GET', query = {}, body, headers = {}, ip } = {}) {
  const res = {
    code: 200, body: null, headers: {},
    setHeader(k, v) { this.headers[k] = v; },
    status(c) { this.code = c; return this; },
    json(b) { this.body = b; return this; },
    end() { return this; },
  };
  const req = { method, query, body, headers: { 'x-forwarded-for': ip || `20.0.0.${++ipCounter}`, ...headers } };
  return handler(req, res).then(() => res);
}

function fakeSupabase(tables) {
  const calls = [];
  return {
    calls,
    from(t) {
      const q = { filters: [] };
      const api = {
        select() { return api; },
        eq(c, v) { calls.push(['eq', c, v]); q.filters.push([c, v]); return api; },
        ilike(c, v) { calls.push(['ilike', c, v]); return api; },
        insert(row) { calls.push(['insert', t, row]); q.row = row; return api; },
        single() { return Promise.resolve({ data: { id: 'p1' }, error: null }); },
        maybeSingle() {
          const rows = tables[t] || [];
          const hit = rows.find((r) => q.filters.every(([c, v]) => r[c] === v));
          return Promise.resolve({ data: hit || null, error: null });
        },
        then(resolve) { resolve({ data: null, error: null }); },
      };
      return api;
    },
  };
}

test('track: exact match only, wildcard refs rejected, first name only', async () => {
  clean();
  const sb = fakeSupabase({ leads: [{ ref_id: 'WL-AB12CD34', name: 'Rahim Uddin', pricing: { total: 5000 }, status: 'new' }] });
  globalThis.__supabaseMock = sb;
  const bad = await callQ(track, { query: { ref: 'WL-%' } });
  assert.equal(bad.code, 404);
  const okRes = await callQ(track, { query: { ref: 'wl-ab12cd34' } });
  assert.equal(okRes.code, 200);
  assert.equal(okRes.body.lead.name, 'Rahim');
  assert.ok(!sb.calls.some((c) => c[0] === 'ilike'));
  delete globalThis.__supabaseMock;
});

test('track is rate limited', async () => {
  clean();
  const codes = [];
  for (let i = 0; i < 33; i++) codes.push((await callQ(track, { query: { ref: 'ZZZZ' }, ip: '5.5.5.5' })).code);
  assert.ok(codes.includes(429));
  clean();
});

test('admin token: correct works, 10 wrong guesses lock the IP out', () => {
  process.env.ADMIN_TOKEN = 'correct-horse-battery';
  _resetAdminLockout();
  const mk = (tok, ip) => ({ headers: { authorization: `Bearer ${tok}`, 'x-forwarded-for': ip } });
  assert.equal(isAdmin(mk('correct-horse-battery', '7.7.7.7')), true);
  for (let i = 0; i < 10; i++) assert.equal(isAdmin(mk('wrong' + i, '8.8.8.8')), false);
  assert.equal(isAdmin(mk('correct-horse-battery', '8.8.8.8')), false); // locked
  assert.equal(isAdmin(mk('correct-horse-battery', '9.9.9.9')), true);   // others unaffected
  assert.equal(isAdmin({ headers: { 'x-forwarded-for': '1.1.1.1' } }), false);
  delete process.env.ADMIN_TOKEN;
  _resetAdminLockout();
});

test('payment: validation, unknown order rejected, no wildcard CORS', async () => {
  clean();
  const noRef = await callQ(payment, { method: 'POST', body: { method: 'bkash', transactionId: 'ABC12345', senderPhone: '01712345678' } });
  assert.equal(noRef.code, 400);
  const badTrx = await callQ(payment, { method: 'POST', body: { refId: 'WL-AB12CD34', method: 'bkash', transactionId: 'x y!', senderPhone: '01712345678' } });
  assert.equal(badTrx.code, 400);
  const noDb = await callQ(payment, { method: 'POST', body: { refId: 'WL-AB12CD34', method: 'bkash', transactionId: 'ABC12345', senderPhone: '01712345678' } });
  assert.equal(noDb.code, 503);
  assert.equal(noDb.headers['Access-Control-Allow-Origin'], undefined);
});
