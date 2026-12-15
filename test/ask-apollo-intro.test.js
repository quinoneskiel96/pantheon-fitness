'use strict';
// Ask Apollo intro card: one-time dismissal stored server-side on users.apollo_intro_seen_at.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
//
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pf-askapollo-'));
process.env.DB_PATH = path.join(dir, 'test.db');
process.env.UPLOAD_DIR = path.join(dir, 'uploads');
process.env.APP_TZ = 'America/New_York';
process.env.SEED_COACH_PASSWORD = 'test-coach-pass';
delete process.env.APOLLO_WEBHOOK_URL;
delete process.env.APOLLO_WEBHOOK_SECRET;

const S = require('../services');
const { db } = require('../db');
const { seedIfEmpty, COACH_EMAIL } = require('../seed');
const { app } = require('../server');

let coach, coachTok, a, aTok, b, bTok, t, tTok, server, base;
async function call(token, method, url, body) {
  const headers = { 'content-type': 'application/json' };
  if (token) headers.authorization = 'Bearer ' + token;
  const r = await fetch(base + url, { method, headers, body: body ? JSON.stringify(body) : undefined });
  let j = null; const tx = await r.text(); try { j = JSON.parse(tx); } catch { console.log('NONJSON', r.status, method, url, tx.slice(0,150)); }
  return { status: r.status, body: j };
}

describe('Ask Apollo intro dismissal', () => {
  before(async () => {
    seedIfEmpty();
    coach = S.login(COACH_EMAIL, 'test-coach-pass').user; coachTok = S.login(COACH_EMAIL, 'test-coach-pass').token;
    a = S.createClient(coach, { name: 'Intro A', email: 'intro-a@example.com', password: 'intro-pass-a' }).client;
    b = S.createClient(coach, { name: 'Intro B', email: 'intro-b@example.com', password: 'intro-pass-b' }).client;
    t = S.createClient(coach, { name: 'TEST Client', email: 'intro-t@example.com', password: 'intro-pass-t', is_test: true }).client;
    aTok = S.login('intro-a@example.com', 'intro-pass-a').token;
    bTok = S.login('intro-b@example.com', 'intro-pass-b').token;
    tTok = S.login('intro-t@example.com', 'intro-pass-t').token;
    server = app.listen(0); await new Promise((r) => server.once('listening', r));
    base = 'http://127.0.0.1:' + server.address().port + '/api';
  });
  after(() => server.close());

  it('reports apollo_intro_seen=false for a new client', async () => {
    const r = await call(aTok, 'GET', '/me');
    assert.equal(r.status, 200);
    assert.equal(r.body.user.apollo_intro_seen, false);
  });

  it('requires sign-in', async () => {
    assert.equal((await call(null, 'POST', '/me/apollo-intro-seen')).status, 401);
  });

  it('marks the intro seen for the signed-in client only, idempotently', async () => {
    const r = await call(aTok, 'POST', '/me/apollo-intro-seen');
    assert.equal(r.status, 200); assert.equal(r.body.apollo_intro_seen, true);
    const first = db.prepare('SELECT apollo_intro_seen_at FROM users WHERE id = ?').get(a.id).apollo_intro_seen_at;
    assert.ok(first);
    assert.equal((await call(aTok, 'POST', '/me/apollo-intro-seen')).status, 200);
    assert.equal(db.prepare('SELECT apollo_intro_seen_at FROM users WHERE id = ?').get(a.id).apollo_intro_seen_at, first);
    // survives a fresh sign-in (another device)
    const again = S.login('intro-a@example.com', 'intro-pass-a').token;
    assert.equal((await call(again, 'GET', '/me')).body.user.apollo_intro_seen, true);
    // other clients unaffected
    assert.equal((await call(bTok, 'GET', '/me')).body.user.apollo_intro_seen, false);
  });

  it('ignores any client id in the body (cannot dismiss for someone else)', async () => {
    await call(bTok, 'POST', '/me/apollo-intro-seen', { client_id: a.id, user_id: t.id });
    assert.equal((await call(bTok, 'GET', '/me')).body.user.apollo_intro_seen, true);
    assert.equal((await call(tTok, 'GET', '/me')).body.user.apollo_intro_seen, false);
  });

  it('test clients behave like real clients', async () => {
    assert.equal((await call(tTok, 'POST', '/me/apollo-intro-seen')).status, 200);
    assert.equal((await call(tTok, 'GET', '/me')).body.user.apollo_intro_seen, true);
  });

  it('refuses the coach and does not add the field to the coach', async () => {
    assert.equal((await call(coachTok, 'POST', '/me/apollo-intro-seen')).status, 403);
    assert.equal('apollo_intro_seen' in (await call(coachTok, 'GET', '/me')).body.user, false);
    assert.equal(db.prepare('SELECT apollo_intro_seen_at FROM users WHERE id = ?').get(coach.id).apollo_intro_seen_at, null);
  });
});
