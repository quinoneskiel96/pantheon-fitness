'use strict';
// Coach "My Training Log": the coach's own workout sheets, coach-only.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pf-coachlog-'));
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

let coachTok, server, base, client;

async function call(token, method, url, body) {
  const headers = { 'content-type': 'application/json' };
  if (token) headers.authorization = 'Bearer ' + token;
  const r = await fetch(base + url, { method, headers, body: body ? JSON.stringify(body) : undefined });
  let j = null; try { j = await r.json(); } catch { /* ignore */ }
  return { status: r.status, body: j };
}

describe('coach training log', () => {
  before(async () => {
    seedIfEmpty();
    coachTok = S.login(COACH_EMAIL, 'test-coach-pass').token;
    server = app.listen(0);
    base = 'http://127.0.0.1:' + server.address().port + '/api';
    S.createClient(S.login(COACH_EMAIL, 'test-coach-pass').user, { name: 'Cli Log', email: 'cli-log@example.com', password: 'client-pass-1' });
    client = S.login('cli-log@example.com', 'client-pass-1');
  });
  after(() => { server.close(); });

  it('schema: additive coach_training_sheets table', () => {
    const cols = db.prepare('PRAGMA table_info(coach_training_sheets)').all().map((c) => c.name);
    for (const c of ['id', 'coach_id', 'date', 'title', 'rows', 'created_at', 'updated_at']) assert.ok(cols.includes(c), c);
  });

  let id;
  it('starts empty; coach saves a sheet for today with rows and a label', async () => {
    let r = await call(coachTok, 'GET', '/coach/training-sheets');
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.sheets, []);
    assert.equal(r.body.today, serverToday());
    r = await call(coachTok, 'PUT', '/coach/training-sheets', { title: 'Day 25', rows: [{ exercise: 'Bench (pause)', done: '4x2(215) TS:235' }, { exercise: 'Stairmaster', done: '20 min' }] });
    assert.equal(r.status, 200);
    assert.equal(r.body.created, true);
    assert.equal(r.body.sheet.date, serverToday());
    assert.equal(r.body.sheet.title, 'Day 25');
    assert.equal(r.body.sheet.rows.length, 2);
    id = r.body.sheet.id;
  });

  it('same date updates the same sheet and keeps the label when not sent; other dates are separate', async () => {
    let r = await call(coachTok, 'PUT', '/coach/training-sheets', { rows: [{ exercise: 'Bench (pause)', done: '4x2(220)' }] });
    assert.equal(r.body.created, false);
    assert.equal(r.body.sheet.id, id);
    assert.equal(r.body.sheet.title, 'Day 25');
    r = await call(coachTok, 'PUT', '/coach/training-sheets', { date: addDays(serverToday(), -1), rows: [{ exercise: 'Deadlift', done: '3x5(315)' }] });
    assert.equal(r.body.created, true);
    const l = await call(coachTok, 'GET', '/coach/training-sheets');
    assert.equal(l.body.sheets.length, 2);
    assert.equal(l.body.sheets[0].date, serverToday());
  });

  it('edit and delete by id', async () => {
    let r = await call(coachTok, 'PUT', '/coach/training-sheets/' + id, { title: 'Day 26', rows: [] });
    assert.equal(r.status, 200);
    assert.equal(r.body.title, 'Day 26');
    const l = await call(coachTok, 'GET', '/coach/training-sheets');
    const other = l.body.sheets.find((s) => s.id !== id);
    r = await call(coachTok, 'DELETE', '/coach/training-sheets/' + other.id);
    assert.equal(r.status, 200);
    assert.equal((await call(coachTok, 'GET', '/coach/training-sheets')).body.sheets.length, 1);
  });

  it('validation', async () => {
    assert.equal((await call(coachTok, 'PUT', '/coach/training-sheets', { date: 'bad', rows: [] })).status, 400);
    assert.equal((await call(coachTok, 'PUT', '/coach/training-sheets', { date: addDays(serverToday(), 3), rows: [] })).status, 400);
    assert.equal((await call(coachTok, 'PUT', '/coach/training-sheets', { rows: 'x' })).status, 400);
    assert.equal((await call(coachTok, 'PUT', '/coach/training-sheets', { title: 'x'.repeat(81), rows: [] })).status, 400);
  });

  it('clients and anonymous users cannot use the coach log', async () => {
    assert.equal((await call(client.token, 'GET', '/coach/training-sheets')).status, 403);
    assert.equal((await call(client.token, 'PUT', '/coach/training-sheets', { rows: [] })).status, 403);
    assert.equal((await call(client.token, 'PUT', '/coach/training-sheets/' + id, { rows: [] })).status, 403);
    assert.equal((await call(client.token, 'DELETE', '/coach/training-sheets/' + id)).status, 403);
    assert.equal((await call(null, 'GET', '/coach/training-sheets')).status, 401);
  });
});
