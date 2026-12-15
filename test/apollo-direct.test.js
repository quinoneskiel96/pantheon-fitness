'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pf-apollo-direct-'));
process.env.DB_PATH = path.join(dir, 'test.db');
process.env.UPLOAD_DIR = path.join(dir, 'uploads');
process.env.APP_TZ = 'America/New_York';
process.env.SEED_COACH_PASSWORD = 'test-coach-pass';
delete process.env.APOLLO_WEBHOOK_URL;
delete process.env.APOLLO_WEBHOOK_SECRET;
delete process.env.APOLLO_DIRECT_SEND;

const TOKEN = 'apl_' + crypto.randomBytes(32).toString('base64url');
process.env.APOLLO_TOKEN_HASH = crypto.createHash('sha256').update(TOKEN).digest('hex');

const S = require('../services');
const A = require('../assistant');
const { db } = require('../db');
const { seedIfEmpty, COACH_EMAIL } = require('../seed');
const { serverToday } = require('../dates');
const { app } = require('../server');

let coach, coachTok, server, base;
const LABEL = 'Apollo · Pantheon assistant';

async function call(token, method, url, body) {
  const headers = { 'content-type': 'application/json' };
  if (token) headers.authorization = 'Bearer ' + token;
  const r = await fetch(base + url, { method, headers, body: body ? JSON.stringify(body) : undefined });
  let j = null; try { j = await r.json(); } catch { /* ignore */ }
  return { status: r.status, body: j };
}
function mkClient(name, email) {
  S.createClient(coach, { name, email, password: 'client-pass-1' });
  const l = S.login(email, 'client-pass-1');
  return { id: l.user.id, tok: l.token };
}
const chat = async (c) => (await call(c.tok, 'GET', '/clients/' + c.id + '/messages')).body.messages;
const ask = async (c, body) => (await call(c.tok, 'POST', '/clients/' + c.id + '/messages', { body })).body.id;
const direct = (body) => call(TOKEN, 'POST', '/assistant/messages', body);

describe('apollo direct replies', () => {
  let plain, painMsg, openPain, healthYes;
  before(async () => {
    seedIfEmpty();
    coach = S.login(COACH_EMAIL, 'test-coach-pass'); coachTok = coach.token; coach = coach.user;
    plain = mkClient('Plain Client', 'plain@example.com');
    painMsg = mkClient('Pain Msg Client', 'painmsg@example.com');
    openPain = mkClient('Open Pain Client', 'openpain@example.com');
    healthYes = mkClient('Health Yes Client', 'healthyes@example.com');
    server = app.listen(0); await new Promise((r) => server.once('listening', r));
    base = 'http://127.0.0.1:' + server.address().port + '/api';
  });
  after(() => { server && server.close(); });

  it('posts a direct reply immediately, labeled as Apollo, visible to client and coach', async () => {
    const q = await ask(plain, 'How much protein should I eat today?');
    const r = await direct({ client_id: plain.id, body: 'Aim for your protein target across the day.', in_reply_to_message_id: q });
    assert.equal(r.status, 201);
    assert.equal(r.body.sender_label, LABEL);
    assert.equal(r.body.client_id, plain.id);
    assert.equal(r.body.recipient_id, plain.id);
    assert.equal(r.body.sender_id, coach.id);
    assert.equal(r.body.assistant_direct, true);
    assert.equal(r.body.in_reply_to_message_id, q);
    const mine = (await chat(plain)).find((m) => m.id === r.body.id);
    assert.ok(mine);
    assert.equal(mine.sender_label, LABEL);
    assert.equal(mine.assistant_direct, 1);
    const coachView = (await call(coachTok, 'GET', '/clients/' + plain.id + '/messages')).body.messages.find((m) => m.id === r.body.id);
    assert.equal(coachView.sender_label, LABEL);
    assert.equal(coachView.body, 'Aim for your protein target across the day.');
  });

  it('lists direct replies for the coach under status=sent, and keeps drafts unchanged', async () => {
    const sent = await call(coachTok, 'GET', '/apollo-drafts?status=sent');
    assert.equal(sent.status, 200);
    assert.equal(sent.body.length, 1);
    assert.equal(sent.body[0].client_name, 'Plain Client');
    assert.equal(sent.body[0].sender_label, LABEL);
    assert.ok(sent.body[0].in_reply_to_message);
    assert.equal((await call(plain.tok, 'GET', '/apollo-drafts?status=sent')).status, 403);
    assert.equal((await call(TOKEN, 'GET', '/apollo-drafts?status=sent')).status, 401);
    const d = await call(TOKEN, 'POST', '/assistant/drafts', { client_id: plain.id, body: 'Draft still works' });
    assert.equal(d.status, 200);
    assert.equal(d.body.status, 'pending');
    const pend = await call(coachTok, 'GET', '/apollo-drafts?status=pending');
    assert.ok(pend.body.some((x) => x.body === 'Draft still works'));
    assert.ok(!(await chat(plain)).some((m) => m.body === 'Draft still works'));
  });

  it('validates the body, the client and in_reply_to', async () => {
    assert.equal((await direct({ client_id: plain.id, body: '   ' })).status, 400);
    assert.equal((await direct({ client_id: plain.id })).status, 400);
    assert.equal((await direct({ client_id: plain.id, body: 'x'.repeat(2000) })).status, 400);
    assert.equal((await direct({ client_id: plain.id, body: 'x'.repeat(1999) })).status, 201);
    assert.equal((await direct({ client_id: 99999, body: 'hi' })).status, 404);
    const q = await ask(painMsg, 'hello');
    assert.equal((await direct({ client_id: plain.id, body: 'reply', in_reply_to_message_id: q })).status, 400);
    db.prepare("UPDATE users SET status = 'inactive' WHERE id = ?").run(healthYes.id);
    assert.equal((await direct({ client_id: healthYes.id, body: 'hi' })).status, 404);
    db.prepare("UPDATE users SET status = 'active' WHERE id = ?").run(healthYes.id);
  });

  it('refuses replies to a client message flagged for pain (409, use drafts)', async () => {
    const q = await ask(painMsg, 'My shoulder hurts since yesterday');
    const r = await direct({ client_id: painMsg.id, body: 'Try this stretch', in_reply_to_message_id: q });
    assert.equal(r.status, 409);
    assert.equal(r.body.use, 'drafts');
    assert.match(r.body.error, /pain/);
    assert.ok(!(await chat(painMsg)).some((m) => m.body === 'Try this stretch'));
    // without in_reply_to, a pain message alone does not block (spec: only the answered message or open alerts)
    assert.equal((await direct({ client_id: painMsg.id, body: 'Unrelated note' })).status, 201);
    // but the draft path still works for the pain message
    const d = await call(TOKEN, 'POST', '/assistant/drafts', { client_id: painMsg.id, body: 'Please tell Professor', in_reply_to_message_id: q });
    assert.equal(d.status, 200);
    assert.equal(d.body.flag, 'pain');
  });

  it('refuses when the client has an open pain alert, and allows again once acknowledged', async () => {
    const today = serverToday();
    db.prepare('INSERT INTO daily_logs (client_id, date, pain, pain_where) VALUES (?, ?, 1, ?)').run(openPain.id, today, 'knee');
    const r = await direct({ client_id: openPain.id, body: 'Keep going' });
    assert.equal(r.status, 409);
    assert.equal(r.body.use, 'drafts');
    assert.match(r.body.error, /open pain alert/);
    assert.equal((await call(coachTok, 'POST', '/clients/' + openPain.id + '/daily-log/' + today + '/pain-ack', {})).status, 200);
    assert.equal((await direct({ client_id: openPain.id, body: 'Keep going' })).status, 201);
  });

  it('refuses health: flagged answered message and health-form yes answers', async () => {
    const pq = { answers: { heart: true }, flagged: true };
    db.prepare('INSERT OR IGNORE INTO profiles (user_id) VALUES (?)').run(healthYes.id);
    db.prepare("UPDATE profiles SET parq = ?, waiver_name = 'Health Yes Client', waiver_signed_at = datetime('now') WHERE user_id = ?").run(JSON.stringify(pq), healthYes.id);
    const q = await ask(healthYes, 'Can I do squats?');
    const flags = JSON.parse(db.prepare('SELECT assistant_flags f FROM messages WHERE id = ?').get(q).f || '[]');
    assert.ok(flags.includes('health'));
    const r1 = await direct({ client_id: healthYes.id, body: 'Yes, go ahead', in_reply_to_message_id: q });
    assert.equal(r1.status, 409);
    assert.equal(r1.body.use, 'drafts');
    const r2 = await direct({ client_id: healthYes.id, body: 'Yes, go ahead' });
    assert.equal(r2.status, 409);
    assert.match(r2.body.error, /health-form yes/);
    assert.ok(!(await chat(healthYes)).some((m) => m.body === 'Yes, go ahead'));
  });

  it('kill switch: APOLLO_DIRECT_SEND=off returns 403 with use drafts', async () => {
    process.env.APOLLO_DIRECT_SEND = 'off';
    try {
      const r = await direct({ client_id: plain.id, body: 'blocked' });
      assert.equal(r.status, 403);
      assert.equal(r.body.use, 'drafts');
      assert.ok(!(await chat(plain)).some((m) => m.body === 'blocked'));
      const d = await call(TOKEN, 'POST', '/assistant/drafts', { client_id: plain.id, body: 'Draft while off' });
      assert.equal(d.status, 200);
    } finally { delete process.env.APOLLO_DIRECT_SEND; }
    process.env.APOLLO_DIRECT_SEND = 'on';
    try { assert.equal((await direct({ client_id: plain.id, body: 'on means on' })).status, 201); } finally { delete process.env.APOLLO_DIRECT_SEND; }
  });

  it('rate limits direct replies per client to 10 per hour', async () => {
    const rl = mkClient('Rate Client', 'rate@example.com');
    for (let i = 0; i < 10; i++) assert.equal((await direct({ client_id: rl.id, body: 'msg ' + i })).status, 201);
    const r = await direct({ client_id: rl.id, body: 'msg 11' });
    assert.equal(r.status, 429);
    assert.equal(r.body.use, 'drafts');
    assert.equal((await chat(rl)).filter((m) => m.sender_label === LABEL).length, 10);
    // other clients are unaffected
    assert.equal((await direct({ client_id: plain.id, body: 'other client ok' })).status, 201);
    // older sends fall out of the window
    db.prepare("UPDATE assistant_direct_messages SET created_at = datetime('now', '-2 hours') WHERE client_id = ?").run(rl.id);
    assert.equal((await direct({ client_id: rl.id, body: 'after window' })).status, 201);
  });

  it('token scope: no token or session tokens cannot send directly; assistant token stays limited', async () => {
    assert.equal((await call(null, 'POST', '/assistant/messages', { client_id: plain.id, body: 'x' })).status, 401);
    assert.equal((await call(coachTok, 'POST', '/assistant/messages', { client_id: plain.id, body: 'x' })).status, 401);
    assert.equal((await call(plain.tok, 'POST', '/assistant/messages', { client_id: plain.id, body: 'x' })).status, 401);
    assert.equal((await call(TOKEN, 'POST', '/clients/' + plain.id + '/messages', { body: 'x' })).status, 401);
    assert.equal((await call(TOKEN, 'PUT', '/assistant/messages', { client_id: plain.id, body: 'x' })).status, 403);
  });

  it('UI marks direct replies and shows the Apollo sent list', () => {
    const ui = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');
    assert.ok(ui.includes('Sent by Apollo on its own'));
    assert.ok(ui.includes('/apollo-drafts?status=sent'));
    assert.ok(ui.includes('Apollo sent'));
  });
});
