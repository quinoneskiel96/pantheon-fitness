'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const http = require('node:http');
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pf-apollo-'));
process.env.DB_PATH = path.join(dir, 'test.db');
process.env.UPLOAD_DIR = path.join(dir, 'uploads');
process.env.APP_TZ = 'America/New_York';
process.env.SEED_COACH_PASSWORD = 'test-coach-pass';
delete process.env.APOLLO_WEBHOOK_URL;
delete process.env.APOLLO_WEBHOOK_SECRET;

const TOKEN = 'apl_' + crypto.randomBytes(32).toString('base64url');
process.env.APOLLO_TOKEN_HASH = crypto.createHash('sha256').update(TOKEN).digest('hex');

const S = require('../services');
const A = require('../assistant');
const { db } = require('../db');
const { seedIfEmpty, COACH_EMAIL } = require('../seed');
const { app } = require('../server');

let coach, coachTok, client, clientTok, clientId, other, otherTok, server, base;
const SECRET = 'unit-test-secret';

async function call(token, method, url, body) {
  const headers = { 'content-type': 'application/json' };
  if (token) headers.authorization = 'Bearer ' + token;
  const r = await fetch(base + url, { method, headers, body: body ? JSON.stringify(body) : undefined });
  let j = null; try { j = await r.json(); } catch { /* ignore */ }
  return { status: r.status, body: j };
}
const unreadFrom = (senderId, recipientId) => db.prepare('SELECT COUNT(*) n FROM messages WHERE sender_id = ? AND recipient_id = ? AND read_at IS NULL').get(senderId, recipientId).n;

// local webhook receiver
let hook, hookUrl, received = [], failNext = 0;
function startHook() {
  return new Promise((resolve) => {
    hook = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (c) => { raw += c; });
      req.on('end', () => {
        received.push({ raw, sig: req.headers['x-hub-signature-256'], body: JSON.parse(raw) });
        if (failNext > 0) { failNext--; res.statusCode = 500; }
        res.end('ok');
      });
    });
    hook.listen(0, '127.0.0.1', () => { hookUrl = 'http://127.0.0.1:' + hook.address().port + '/hook'; resolve(); });
  });
}

describe('apollo assistant', () => {
  before(async () => {
    seedIfEmpty();
    coach = S.login(COACH_EMAIL, 'test-coach-pass'); coachTok = coach.token; coach = coach.user;
    S.createClient(coach, { name: 'Draft Client', email: 'draft@example.com', password: 'draft-pass-1' });
    S.createClient(coach, { name: 'Second Client', email: 'second@example.com', password: 'second-pass-1' });
    const c = S.login('draft@example.com', 'draft-pass-1'); clientTok = c.token; client = c.user; clientId = client.id;
    const o = S.login('second@example.com', 'second-pass-1'); otherTok = o.token; other = o.user;
    S.createProgram(coach, clientId, { name: 'Test Program', status: 'active', days: [{ name: 'Day A', exercises: [{ name: 'Squat', sets: '3', reps: '8' }] }] });
    S.setTargets(coach, clientId, { calories: 2000, protein: 120, status: 'active' });
    server = app.listen(0); await new Promise((r) => server.once('listening', r));
    base = 'http://127.0.0.1:' + server.address().port + '/api';
    await startHook();
  });
  after(() => { server && server.close(); hook && hook.close(); });

  it('signs the webhook GitHub-style and sends the payload when a client writes', async () => {
    process.env.APOLLO_WEBHOOK_URL = hookUrl; process.env.APOLLO_WEBHOOK_SECRET = SECRET;
    received = [];
    const r = await call(clientTok, 'POST', '/clients/' + clientId + '/messages', { body: 'Hi, what should I eat before training?' });
    assert.equal(r.status, 200);
    for (let i = 0; i < 50 && !received.length; i++) await new Promise((res) => setTimeout(res, 20));
    assert.equal(received.length, 1);
    const got = received[0];
    const expect = 'sha256=' + crypto.createHmac('sha256', SECRET).update(got.raw).digest('hex');
    assert.equal(got.sig, expect);
    assert.equal(A.sign(got.raw, SECRET), expect);
    assert.equal(got.body.event, 'client_message');
    assert.equal(got.body.client_id, clientId);
    assert.equal(got.body.client_name, 'Draft Client');
    assert.equal(got.body.message_id, r.body.id);
    assert.equal(got.body.text, 'Hi, what should I eat before training?');
    assert.ok(got.body.created_at);
    assert.equal(got.body.context_url, 'https://app.pantheonfitness.net/api/assistant/clients/' + clientId + '/context');
    assert.deepEqual(got.body.flags, []);
    delete process.env.APOLLO_WEBHOOK_URL; delete process.env.APOLLO_WEBHOOK_SECRET;
  });

  it('does not fire for coach messages, and skips when env vars are unset', async () => {
    process.env.APOLLO_WEBHOOK_URL = hookUrl; process.env.APOLLO_WEBHOOK_SECRET = SECRET;
    received = [];
    await call(coachTok, 'POST', '/clients/' + clientId + '/messages', { body: 'Coach reply' });
    await new Promise((res) => setTimeout(res, 150));
    assert.equal(received.length, 0);
    delete process.env.APOLLO_WEBHOOK_URL; delete process.env.APOLLO_WEBHOOK_SECRET;
    const r = await call(clientTok, 'POST', '/clients/' + clientId + '/messages', { body: 'Another question' });
    assert.equal(r.status, 200);
    await new Promise((res) => setTimeout(res, 150));
    assert.equal(received.length, 0);
  });

  it('retries with backoff on failure and never throws', async () => {
    let n = 0;
    const fake = async () => { n++; if (n < 3) throw Object.assign(new Error('boom'), { cause: { code: 'ECONNREFUSED' } }); return { ok: true, status: 200 }; };
    const r = await A.deliver('http://x', '{}', SECRET, { fetchImpl: fake, backoffMs: [1, 1, 1] });
    assert.equal(r.ok, true); assert.equal(n, 3);
    let m = 0;
    const bad = async () => { m++; return { ok: false, status: 503 }; };
    const r2 = await A.deliver('http://x', '{}', SECRET, { fetchImpl: bad, backoffMs: [1, 1, 1] });
    assert.equal(r2.ok, false); assert.equal(m, 4);
  });

  it('flags pain words and health-form yes answers in the webhook payload and on the coach client list', async () => {
    process.env.APOLLO_WEBHOOK_URL = hookUrl; process.env.APOLLO_WEBHOOK_SECRET = SECRET;
    received = [];
    await call(clientTok, 'POST', '/clients/' + clientId + '/messages', { body: 'My knee hurts and feels swollen' });
    for (let i = 0; i < 50 && !received.length; i++) await new Promise((res) => setTimeout(res, 20));
    assert.deepEqual(received[0].body.flags, ['pain']);
    let list = await call(coachTok, 'GET', '/clients');
    let me = list.body.find((c) => c.id === clientId);
    assert.ok(me.alerts.message_flags.includes('pain'));

    db.prepare('INSERT OR IGNORE INTO profiles (user_id) VALUES (?)').run(other.id);
    db.prepare("UPDATE profiles SET parq = ?, waiver_name = 'Second Client', waiver_signed_at = datetime('now') WHERE user_id = ?")
      .run(JSON.stringify({ answers: { heart: true }, flagged: true }), other.id);
    received = [];
    await call(otherTok, 'POST', '/clients/' + other.id + '/messages', { body: 'Can we move my session?' });
    for (let i = 0; i < 50 && !received.length; i++) await new Promise((res) => setTimeout(res, 20));
    assert.deepEqual(received[0].body.flags, ['health']);
    delete process.env.APOLLO_WEBHOOK_URL; delete process.env.APOLLO_WEBHOOK_SECRET;
    // client send still succeeds even if webhook target is down
    process.env.APOLLO_WEBHOOK_URL = 'http://127.0.0.1:9/none'; process.env.APOLLO_WEBHOOK_SECRET = SECRET;
    const ok = await call(clientTok, 'POST', '/clients/' + clientId + '/messages', { body: 'Still works' });
    assert.equal(ok.status, 200);
    delete process.env.APOLLO_WEBHOOK_URL; delete process.env.APOLLO_WEBHOOK_SECRET;
  });

  it('accepts the assistant token only on its scoped routes', async () => {
    assert.equal((await call(null, 'GET', '/assistant/clients')).status, 401);
    assert.equal((await call('apl_wrongwrongwrongwrongwrong', 'GET', '/assistant/clients')).status, 401);
    assert.equal((await call(coachTok, 'GET', '/assistant/clients')).status, 401);
    assert.equal((await call(clientTok, 'GET', '/assistant/clients')).status, 401);
    const list = await call(TOKEN, 'GET', '/assistant/clients');
    assert.equal(list.status, 200);
    assert.ok(list.body.some((c) => c.id === clientId && 'alerts' in c && 'status' in c));
    const ctx = await call(TOKEN, 'GET', '/assistant/clients/' + clientId + '/context');
    assert.equal(ctx.status, 200);
    assert.equal(ctx.body.program.name, 'Test Program');
    assert.equal(ctx.body.program.days[0].exercises[0].name, 'Squat');
    assert.equal(ctx.body.nutrition_targets.protein, 120);
    assert.equal(ctx.body.daily_log.days.length, 14);
    assert.ok('health_form' in ctx.body && 'step_ups' in ctx.body && 'checkins' in ctx.body);
    const txt = JSON.stringify(ctx.body);
    assert.ok(!txt.includes('password_hash'));
    assert.ok(!txt.includes('@example.com'));
    for (const [m, u] of [['GET', '/clients'], ['GET', '/me'], ['GET', '/clients/' + clientId + '/messages'], ['POST', '/clients/' + clientId + '/messages'],
      ['POST', '/apollo-drafts/1/approve'], ['GET', '/apollo-drafts'], ['PUT', '/clients/' + clientId + '/profile']]) {
      const r = await call(TOKEN, m, u, m === 'GET' ? undefined : { body: 'x' });
      assert.ok(r.status === 401 || r.status === 403 || r.status === 404, m + ' ' + u + ' -> ' + r.status);
    }
    // the token is not a session
    assert.equal(S.userForToken(TOKEN), null);
  });

  it('reads message history without marking client messages read', async () => {
    // make sure there is an unread client message
    await call(clientTok, 'POST', '/clients/' + clientId + '/messages', { body: 'Unread one' });
    const before = unreadFrom(clientId, coach.id);
    assert.ok(before > 0);
    const r = await call(TOKEN, 'GET', '/assistant/clients/' + clientId + '/messages?limit=5');
    assert.equal(r.status, 200);
    assert.ok(r.body.messages.length <= 5);
    assert.equal(r.body.messages[r.body.messages.length - 1].body, 'Unread one');
    assert.equal(unreadFrom(clientId, coach.id), before);
  });

  let draftId, painDraftId;
  it('creates pending drafts that clients never see', async () => {
    const last = db.prepare('SELECT id FROM messages WHERE sender_id = ? ORDER BY id DESC LIMIT 1').get(clientId).id;
    const d = await call(TOKEN, 'POST', '/assistant/drafts', { client_id: clientId, body: 'Draft reply text', in_reply_to_message_id: last });
    assert.equal(d.status, 200);
    assert.equal(d.body.status, 'pending');
    draftId = d.body.id;
    const bad = await call(TOKEN, 'POST', '/assistant/drafts', { client_id: clientId, body: 'x', flag: 'weird' });
    assert.equal(bad.status, 400);
    const p = await call(TOKEN, 'POST', '/assistant/drafts', { client_id: clientId, body: 'Please rest and tell Professor.', flag: 'pain' });
    painDraftId = p.body.id;
    const q = await call(TOKEN, 'GET', '/assistant/drafts?status=pending');
    assert.equal(q.status, 200);
    assert.equal(q.body[0].id, painDraftId, 'pain drafts pinned at top');
    const mine = await call(clientTok, 'GET', '/clients/' + clientId + '/messages');
    assert.ok(!JSON.stringify(mine.body).includes('Draft reply text'));
    assert.ok(!JSON.stringify(mine.body).includes('Please rest'));
    assert.equal((await call(clientTok, 'GET', '/apollo-drafts')).status, 403);
    assert.equal((await call(clientTok, 'POST', '/apollo-drafts/' + draftId + '/approve', {})).status, 403);
    const me = await call(coachTok, 'GET', '/me');
    assert.equal(me.body.apollo_drafts, 2);
  });

  it('approves (with an edit) into the client chat labeled as Apollo, and discards', async () => {
    const list = await call(coachTok, 'GET', '/apollo-drafts?status=pending');
    assert.equal(list.status, 200);
    const d = list.body.find((x) => x.id === draftId);
    assert.equal(d.client_name, 'Draft Client');
    assert.ok(d.in_reply_to_message);
    const ap = await call(coachTok, 'POST', '/apollo-drafts/' + draftId + '/approve', { body: 'Edited reply text' });
    assert.equal(ap.status, 200);
    assert.equal(ap.body.status, 'approved');
    const again = await call(coachTok, 'POST', '/apollo-drafts/' + draftId + '/approve', {});
    assert.equal(again.status, 409);
    const mine = await call(clientTok, 'GET', '/clients/' + clientId + '/messages');
    const msg = mine.body.messages.find((m) => m.body === 'Edited reply text');
    assert.ok(msg);
    assert.equal(msg.sender_label, 'Apollo · Pantheon assistant');
    assert.ok(!mine.body.messages.some((m) => m.body === 'Draft reply text'));
    const dis = await call(coachTok, 'POST', '/apollo-drafts/' + painDraftId + '/discard', {});
    assert.equal(dis.status, 200);
    const after = await call(clientTok, 'GET', '/clients/' + clientId + '/messages');
    assert.ok(!JSON.stringify(after.body).includes('Please rest'));
    const me = await call(coachTok, 'GET', '/me');
    assert.equal(me.body.apollo_drafts, 0);
  });

  it('ships the Apollo label and drafts view in the UI', () => {
    const ui = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');
    assert.ok(ui.includes('m.sender_label'));
    assert.ok(ui.includes('#/apollo-drafts'));
    assert.ok(ui.includes('Needs Professor'));
  });
});
