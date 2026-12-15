'use strict';
// Hidden test clients (users.is_test): invisible to the coach's lists, counts and tallies, visible to the Apollo assistant.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const http = require('node:http');
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pf-testclients-'));
process.env.DB_PATH = path.join(dir, 'test.db');
process.env.UPLOAD_DIR = path.join(dir, 'uploads');
process.env.APP_TZ = 'America/New_York';
process.env.SEED_COACH_PASSWORD = 'test-coach-pass';
delete process.env.APOLLO_WEBHOOK_URL;
delete process.env.APOLLO_WEBHOOK_SECRET;

const TOKEN = 'apl_' + crypto.randomBytes(32).toString('base64url');
process.env.APOLLO_TOKEN_HASH = crypto.createHash('sha256').update(TOKEN).digest('hex');

const S = require('../services');
const F = require('../features');
const DL = require('../daily-log');
const { db } = require('../db');
const { seedIfEmpty, COACH_EMAIL } = require('../seed');
const { app } = require('../server');

let coach, coachTok, real, realTok, test, testTok, testId, server, base;
let hook, hookUrl, received = [];

async function call(token, method, url, body) {
  const headers = { 'content-type': 'application/json' };
  if (token) headers.authorization = 'Bearer ' + token;
  const r = await fetch(base + url, { method, headers, body: body ? JSON.stringify(body) : undefined });
  let j = null; try { j = await r.json(); } catch { /* ignore */ }
  return { status: r.status, body: j };
}

describe('hidden test clients', () => {
  before(async () => {
    seedIfEmpty();
    const c = S.login(COACH_EMAIL, 'test-coach-pass'); coachTok = c.token; coach = c.user;
    S.createClient(coach, { name: 'Real Client', email: 'real@example.com', password: 'real-pass-1' });
    const r = S.login('real@example.com', 'real-pass-1'); realTok = r.token; real = r.user;
    server = app.listen(0); await new Promise((res) => server.once('listening', res));
    base = 'http://127.0.0.1:' + server.address().port + '/api';
    hook = http.createServer((req, res) => {
      let raw = ''; req.on('data', (d) => { raw += d; });
      req.on('end', () => { received.push(JSON.parse(raw)); res.end('ok'); });
    });
    await new Promise((res) => hook.listen(0, '127.0.0.1', res));
    hookUrl = 'http://127.0.0.1:' + hook.address().port + '/hook';
  });
  after(() => { server && server.close(); hook && hook.close(); });

  it('adds the guarded users.is_test column with default 0', () => {
    const col = db.prepare('PRAGMA table_info(users)').all().find((c) => c.name === 'is_test');
    assert.ok(col, 'is_test column exists');
    assert.equal(String(col.dflt_value), '0');
    assert.equal(db.prepare('SELECT is_test FROM users WHERE id = ?').get(real.id).is_test, 0);
  });

  it('lets the coach create a hidden test client with is_test', async () => {
    const r = await call(coachTok, 'POST', '/clients', { name: 'TEST Client', email: 'test-client@example.com', password: 'test-client-pass-123456', is_test: true });
    assert.equal(r.status, 200, r.body && r.body.error);
    testId = r.body.client ? r.body.client.id : db.prepare("SELECT id FROM users WHERE email = 'test-client@example.com'").get().id;
    assert.equal(db.prepare('SELECT is_test FROM users WHERE id = ?').get(testId).is_test, 1);
    const t = S.login('test-client@example.com', 'test-client-pass-123456'); testTok = t.token; test = t.user;
    assert.equal(test.id, testId);
  });

  it('keeps the test client out of the coach client list, check-in and form-check queues', async () => {
    const list = await call(coachTok, 'GET', '/clients');
    assert.equal(list.status, 200);
    assert.ok(list.body.some((c) => c.id === real.id));
    assert.ok(!list.body.some((c) => c.id === testId || c.name === 'TEST Client'));
    const today = DL.localDate ? DL.localDate(new Date().toISOString()) : new Date().toISOString().slice(0, 10);
    for (const id of [real.id, testId]) {
      db.prepare('INSERT INTO checkins (client_id, date, weight, energy, adherence) VALUES (?, ?, 150, 3, 3)').run(id, today);
      db.prepare("INSERT INTO daily_logs (client_id, date, pain, pain_where) VALUES (?, ?, 1, 'knee')").run(id, today);
    }
    const q = await call(coachTok, 'GET', '/checkins');
    assert.ok(q.body.some((c) => c.client_id === real.id));
    assert.ok(!q.body.some((c) => c.client_id === testId));
    const fc = await call(coachTok, 'GET', '/form-checks');
    assert.ok(!fc.body.some((c) => c.client_id === testId));
  });

  it('keeps the test client out of coach alert counts and the Inbox unread badge', async () => {
    const me0 = await call(coachTok, 'GET', '/me');
    assert.equal(me0.body.unreviewed_checkins, 1);
    assert.equal(me0.body.pain_alerts, 1);
    const unread0 = me0.body.unread;
    const m = await call(testTok, 'POST', '/clients/' + testId + '/messages', { body: 'hello from the test client' });
    assert.equal(m.status, 200);
    const me1 = await call(coachTok, 'GET', '/me');
    assert.equal(me1.body.unread, unread0, 'test client message does not raise the coach unread badge');
    await call(realTok, 'POST', '/clients/' + real.id + '/messages', { body: 'hello from a real client' });
    const me2 = await call(coachTok, 'GET', '/me');
    assert.equal(me2.body.unread, unread0 + 1);
  });

  it('keeps the test client out of acquisition and referral tallies', async () => {
    db.prepare("UPDATE profiles SET source = 'Instagram' WHERE user_id IN (?, ?)").run(real.id, testId);
    const t = F.referralTally(coach);
    assert.equal(t.total_signups, 1);
  });

  it('shows the test client to the assistant with is_test true and lets it read context', async () => {
    const list = await call(TOKEN, 'GET', '/assistant/clients');
    assert.equal(list.status, 200);
    const row = list.body.find((c) => c.id === testId);
    assert.ok(row, 'assistant sees the test client');
    assert.equal(row.is_test, true);
    assert.equal(list.body.find((c) => c.id === real.id).is_test, false);
    const ctx = await call(TOKEN, 'GET', '/assistant/clients/' + testId + '/context');
    assert.equal(ctx.status, 200);
    assert.equal(ctx.body.client.is_test, true);
  });

  it('sends is_test in the webhook payload', async () => {
    process.env.APOLLO_WEBHOOK_URL = hookUrl; process.env.APOLLO_WEBHOOK_SECRET = 'unit-test-secret';
    received = [];
    const m = await call(testTok, 'POST', '/clients/' + testId + '/messages', { body: 'Hey, quick question: what should I focus on this week?' });
    assert.equal(m.status, 200);
    for (let i = 0; i < 50 && !received.length; i++) await new Promise((res) => setTimeout(res, 20));
    assert.equal(received.length, 1);
    assert.equal(received[0].client_id, testId);
    assert.equal(received[0].is_test, true);
    received = [];
    await call(realTok, 'POST', '/clients/' + real.id + '/messages', { body: 'real question' });
    for (let i = 0; i < 50 && !received.length; i++) await new Promise((res) => setTimeout(res, 20));
    assert.equal(received[0].is_test, false);
    delete process.env.APOLLO_WEBHOOK_URL; delete process.env.APOLLO_WEBHOOK_SECRET;
  });

  it('keeps test drafts out of the Apollo drafts badge but lets the coach see and discard them', async () => {
    const before = (await call(coachTok, 'GET', '/me')).body.apollo_drafts;
    const d = await call(TOKEN, 'POST', '/assistant/drafts', { client_id: testId, body: 'Test draft reply' });
    assert.equal(d.status, 200, d.body && d.body.error);
    const q = await call(coachTok, 'GET', '/apollo-drafts');
    assert.ok(q.body.some((x) => x.id === d.body.id && x.client_id === testId));
    assert.equal((await call(coachTok, 'GET', '/me')).body.apollo_drafts, before);
    const disc = await call(coachTok, 'POST', '/apollo-drafts/' + d.body.id + '/discard');
    assert.equal(disc.status, 200);
    assert.equal(disc.body.status, 'discarded');
    const sent = db.prepare("SELECT COUNT(*) n FROM messages WHERE recipient_id = ? AND sender_label IS NOT NULL").get(testId).n;
    assert.equal(sent, 0);
  });

  it('does not let a client mark itself or others as test through other endpoints', async () => {
    const r = await call(testTok, 'POST', '/clients', { name: 'X', email: 'x@example.com', is_test: true });
    assert.equal(r.status, 403);
  });
});
