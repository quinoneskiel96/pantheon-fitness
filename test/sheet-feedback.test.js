'use strict';
// Workout sheets upgrades: coach reactions/comments on client sheets (route protection), feedback kept on client edits.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pf-sheetfb-'));
process.env.DB_PATH = path.join(dir, 'test.db');
process.env.UPLOAD_DIR = path.join(dir, 'uploads');
process.env.APP_TZ = 'America/New_York';
process.env.SEED_COACH_PASSWORD = 'test-coach-pass';
delete process.env.APOLLO_WEBHOOK_URL;

const S = require('../services');
const { db } = require('../db');
const { seedIfEmpty, COACH_EMAIL } = require('../seed');
const { app } = require('../server');
const { serverToday, addDays } = require('../dates');

let coach, coachTok, server, base, alice, bob;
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

describe('workout sheet reactions and comments', () => {
  before(async () => {
    seedIfEmpty();
    const l = S.login(COACH_EMAIL, 'test-coach-pass'); coachTok = l.token; coach = l.user;
    server = app.listen(0);
    base = 'http://127.0.0.1:' + server.address().port + '/api';
    alice = mkClient('Alice Fb', 'alice-fb@example.com');
    bob = mkClient('Bob Fb', 'bob-fb@example.com');
    const r = await call(coachTok, 'POST', '/clients/' + alice.id + '/programs', { name: 'P', status: 'active', days: [{ name: 'Day A', exercises: [{ name: 'Bench' }] }] });
    alice.day = r.body.days[0].id;
    const s = await call(alice.tok, 'PUT', '/program-days/' + alice.day + '/sheets', { rows: [{ exercise: 'Bench', done: '3x8(75)' }] });
    alice.sheet = s.body.sheet.id;
  });
  after(() => { server.close(); });

  it('schema: additive feedback columns', () => {
    const cols = db.prepare('PRAGMA table_info(program_day_sheets)').all().map((c) => c.name);
    for (const c of ['coach_reaction', 'coach_comment', 'coach_feedback_at']) assert.ok(cols.includes(c), c);
  });

  it('list includes coach display name and reaction choices', async () => {
    const r = await call(alice.tok, 'GET', '/clients/' + alice.id + '/program-sheets');
    assert.equal(r.status, 200);
    assert.equal(typeof r.body.coach_name, 'string');
    assert.deepEqual(r.body.reactions, ['\u{1F525}', '\u{1F4AA}', '\u{1F451}']);
    assert.equal(r.body.sheets[0].coach_reaction, null);
  });

  it('coach adds a reaction and comment; client sees them', async () => {
    let r = await call(coachTok, 'PUT', '/program-sheets/' + alice.sheet + '/feedback', { reaction: '\u{1F525}', comment: 'Strong session!' });
    assert.equal(r.status, 200);
    assert.equal(r.body.coach_reaction, '\u{1F525}');
    assert.equal(r.body.coach_comment, 'Strong session!');
    assert.ok(r.body.coach_feedback_at);
    r = await call(alice.tok, 'GET', '/clients/' + alice.id + '/program-sheets');
    assert.equal(r.body.sheets[0].coach_comment, 'Strong session!');
  });

  it('coach edits the comment, changes reaction, removes both', async () => {
    let r = await call(coachTok, 'PUT', '/program-sheets/' + alice.sheet + '/feedback', { comment: 'Nice work' });
    assert.equal(r.body.coach_comment, 'Nice work');
    assert.equal(r.body.coach_reaction, '\u{1F525}');
    r = await call(coachTok, 'PUT', '/program-sheets/' + alice.sheet + '/feedback', { reaction: '\u{1F451}' });
    assert.equal(r.body.coach_reaction, '\u{1F451}');
    r = await call(coachTok, 'PUT', '/program-sheets/' + alice.sheet + '/feedback', { reaction: null, comment: '' });
    assert.equal(r.body.coach_reaction, null);
    assert.equal(r.body.coach_comment, null);
    r = await call(coachTok, 'PUT', '/program-sheets/' + alice.sheet + '/feedback', { reaction: '\u{1F4AA}', comment: 'Keep going' });
    assert.equal(r.body.coach_reaction, '\u{1F4AA}');
  });

  it('client editing the sheet keeps the coach feedback', async () => {
    const r = await call(alice.tok, 'PUT', '/program-days/' + alice.day + '/sheets', { rows: [{ exercise: 'Bench', done: '3x8(80)' }] });
    assert.equal(r.body.sheet.coach_comment, 'Keep going');
  });

  it('validation: unknown reaction, long comment', async () => {
    assert.equal((await call(coachTok, 'PUT', '/program-sheets/' + alice.sheet + '/feedback', { reaction: 'x' })).status, 400);
    assert.equal((await call(coachTok, 'PUT', '/program-sheets/' + alice.sheet + '/feedback', { comment: 'y'.repeat(301) })).status, 400);
    assert.equal((await call(coachTok, 'PUT', '/program-sheets/999999/feedback', { comment: 'a' })).status, 404);
  });

  it('clients cannot post reactions or comments, even on their own sheet', async () => {
    assert.equal((await call(alice.tok, 'PUT', '/program-sheets/' + alice.sheet + '/feedback', { reaction: '\u{1F451}' })).status, 403);
    assert.equal((await call(bob.tok, 'PUT', '/program-sheets/' + alice.sheet + '/feedback', { comment: 'hi' })).status, 403);
    assert.equal((await call(null, 'PUT', '/program-sheets/' + alice.sheet + '/feedback', { comment: 'hi' })).status, 401);
    const r = await call(alice.tok, 'GET', '/clients/' + alice.id + '/program-sheets');
    assert.equal(r.body.sheets[0].coach_reaction, '\u{1F4AA}');
  });
});
