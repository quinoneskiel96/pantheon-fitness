'use strict';
// Program-day workout sheets: two-column (exercise | what I did) tables per program day per date.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pf-sheets-'));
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
const DAYS = [
  { name: 'Day A', type: 'lift', exercises: [{ name: 'Bench (pause)', sets: '4', reps: '2' }, { name: 'Dumbbell row', sets: '3', reps: '8' }] },
  { name: 'Day B', type: 'lift', exercises: [{ name: 'Stairmaster' }] },
];

describe('program-day workout sheets', () => {
  before(async () => {
    seedIfEmpty();
    const l = S.login(COACH_EMAIL, 'test-coach-pass'); coachTok = l.token; coach = l.user;
    server = app.listen(0);
    base = 'http://127.0.0.1:' + server.address().port + '/api';
    alice = mkClient('Alice Sheets', 'alice-sheets@example.com');
    bob = mkClient('Bob Sheets', 'bob-sheets@example.com');
    let r = await call(coachTok, 'POST', '/clients/' + alice.id + '/programs', { name: 'Alice program', status: 'active', days: DAYS });
    assert.equal(r.status, 200); alice.prog = r.body;
    r = await call(coachTok, 'POST', '/clients/' + bob.id + '/programs', { name: 'Bob program', status: 'active', days: DAYS });
    bob.prog = r.body;
    r = await call(coachTok, 'POST', '/clients/' + alice.id + '/programs', { name: 'Alice draft', status: 'draft', days: DAYS });
    alice.draft = r.body;
  });
  after(() => { server.close(); });

  it('schema: additive program_day_sheets table', () => {
    const cols = db.prepare('PRAGMA table_info(program_day_sheets)').all().map((c) => c.name);
    for (const c of ['id', 'client_id', 'program_id', 'program_day_id', 'day_order', 'day_name', 'date', 'rows', 'created_at', 'updated_at']) assert.ok(cols.includes(c), c);
    assert.ok(db.prepare('PRAGMA table_info(journal_entries)').all().some((c) => c.name === 'workout_notes'));
  });

  const dayA = () => alice.prog.days[0].id;
  let firstId;
  it('client saves a sheet for today by default, with edited cells and added rows', async () => {
    const r = await call(alice.tok, 'PUT', '/program-days/' + dayA() + '/sheets', { rows: [
      { exercise: 'Bench (pause)', done: '4x2(215) TS:235' }, { exercise: 'Dumbbell row', done: '3x8(75)' }, { exercise: 'Stairmaster', done: '20 min' }] });
    assert.equal(r.status, 200);
    assert.equal(r.body.created, true);
    assert.equal(r.body.sheet.date, serverToday());
    assert.equal(r.body.sheet.rows.length, 3);
    assert.equal(r.body.sheet.rows[0].done, '4x2(215) TS:235');
    assert.equal(r.body.sheet.day_order, 1);
    firstId = r.body.sheet.id;
  });

  it('saving the same day and date again updates that sheet instead of adding one', async () => {
    const r = await call(alice.tok, 'PUT', '/program-days/' + dayA() + '/sheets', { date: serverToday(), rows: [{ exercise: 'Bench (pause)', done: '4x2(220)' }] });
    assert.equal(r.status, 200);
    assert.equal(r.body.created, false);
    assert.equal(r.body.sheet.id, firstId);
    assert.equal(r.body.sheet.rows.length, 1);
  });

  it('a sheet on another date is kept separately (history per date)', async () => {
    const last = addDays(serverToday(), -7);
    const r = await call(alice.tok, 'PUT', '/program-days/' + dayA() + '/sheets', { date: last, rows: [['Bench (pause)', '4x2(205)']] });
    assert.equal(r.status, 200);
    const l = await call(alice.tok, 'GET', '/clients/' + alice.id + '/program-sheets');
    assert.equal(l.status, 200);
    assert.equal(l.body.today, serverToday());
    const a = l.body.sheets.filter((s) => s.day_order === 1);
    assert.equal(a.length, 2);
    assert.equal(a[0].date, serverToday());
    assert.equal(a[1].date, last);
  });

  it('sheets on different program days are separate', async () => {
    const r = await call(alice.tok, 'PUT', '/program-days/' + alice.prog.days[1].id + '/sheets', { rows: [{ exercise: 'Stairmaster', done: '15 min (7/14 speed) bursts' }] });
    assert.equal(r.status, 200);
    assert.equal(r.body.sheet.day_order, 2);
  });

  it('blank rows are kept, rows can be deleted by saving fewer rows', async () => {
    let r = await call(alice.tok, 'PUT', '/program-days/' + dayA() + '/sheets', { rows: [{ exercise: 'Bench (pause)', done: 'x' }, { exercise: '', done: '' }] });
    assert.equal(r.body.sheet.rows.length, 2);
    r = await call(alice.tok, 'PUT', '/program-days/' + dayA() + '/sheets', { rows: [{ exercise: 'Bench (pause)', done: 'x' }] });
    assert.equal(r.body.sheet.rows.length, 1);
  });

  it('validation: bad date, future date, too many rows, cell too long, rows not a list', async () => {
    let r = await call(alice.tok, 'PUT', '/program-days/' + dayA() + '/sheets', { date: '12/16/2026', rows: [] });
    assert.equal(r.status, 400);
    r = await call(alice.tok, 'PUT', '/program-days/' + dayA() + '/sheets', { date: '2026-02-30', rows: [] });
    assert.equal(r.status, 400);
    r = await call(alice.tok, 'PUT', '/program-days/' + dayA() + '/sheets', { date: addDays(serverToday(), 3), rows: [] });
    assert.equal(r.status, 400);
    r = await call(alice.tok, 'PUT', '/program-days/' + dayA() + '/sheets', { rows: Array.from({ length: 61 }, () => ({ exercise: 'a' })) });
    assert.equal(r.status, 400);
    r = await call(alice.tok, 'PUT', '/program-days/' + dayA() + '/sheets', { rows: [{ exercise: 'a', done: 'x'.repeat(301) }] });
    assert.equal(r.status, 400);
    r = await call(alice.tok, 'PUT', '/program-days/' + dayA() + '/sheets', { rows: 'nope' });
    assert.equal(r.status, 400);
  });

  it('clients cannot write on another client\'s program day or a draft program day', async () => {
    let r = await call(bob.tok, 'PUT', '/program-days/' + dayA() + '/sheets', { rows: [] });
    assert.equal(r.status, 404);
    r = await call(alice.tok, 'PUT', '/program-days/' + alice.draft.days[0].id + '/sheets', { rows: [] });
    assert.equal(r.status, 404);
    r = await call(bob.tok, 'GET', '/clients/' + alice.id + '/program-sheets');
    assert.equal(r.status, 403);
    r = await call(null, 'GET', '/clients/' + alice.id + '/program-sheets');
    assert.equal(r.status, 401);
  });

  it('coach can read sheets but cannot write, edit or delete them', async () => {
    const r = await call(coachTok, 'GET', '/clients/' + alice.id + '/program-sheets');
    assert.equal(r.status, 200);
    assert.ok(r.body.sheets.length >= 3);
    assert.equal((await call(coachTok, 'PUT', '/program-days/' + dayA() + '/sheets', { rows: [] })).status, 403);
    assert.equal((await call(coachTok, 'PUT', '/program-sheets/' + firstId, { rows: [] })).status, 403);
    assert.equal((await call(coachTok, 'DELETE', '/program-sheets/' + firstId)).status, 403);
  });

  it('client edits and deletes own sheets; cannot touch another client\'s sheet', async () => {
    let r = await call(alice.tok, 'PUT', '/program-sheets/' + firstId, { rows: [{ exercise: 'Bench (pause)', done: 'edited' }] });
    assert.equal(r.status, 200);
    assert.equal(r.body.rows[0].done, 'edited');
    assert.ok(r.body.updated_at);
    assert.equal((await call(bob.tok, 'PUT', '/program-sheets/' + firstId, { rows: [] })).status, 404);
    assert.equal((await call(bob.tok, 'DELETE', '/program-sheets/' + firstId)).status, 404);
    const last = addDays(serverToday(), -7);
    r = await call(alice.tok, 'PUT', '/program-sheets/' + firstId, { date: last });
    assert.equal(r.status, 409);
    const tmp = await call(alice.tok, 'PUT', '/program-days/' + dayA() + '/sheets', { date: addDays(serverToday(), -2), rows: [] });
    r = await call(alice.tok, 'DELETE', '/program-sheets/' + tmp.body.sheet.id);
    assert.equal(r.status, 200);
    assert.equal((await call(alice.tok, 'DELETE', '/program-sheets/' + tmp.body.sheet.id)).status, 404);
  });

  it('sheets survive the coach editing the program (day ids are rewritten on save)', async () => {
    const before = (await call(alice.tok, 'GET', '/clients/' + alice.id + '/program-sheets')).body.sheets;
    const oldDayId = dayA();
    const r = await call(coachTok, 'PUT', '/programs/' + alice.prog.id, { days: DAYS.map((d) => ({ ...d, name: d.name + ' edited' })) });
    assert.equal(r.status, 200);
    alice.prog = r.body;
    assert.notEqual(alice.prog.days[0].id, oldDayId);
    const afterL = (await call(alice.tok, 'GET', '/clients/' + alice.id + '/program-sheets')).body.sheets;
    assert.equal(afterL.length, before.length);
    const a = afterL.find((s) => s.id === firstId);
    assert.equal(a.program_day_id, alice.prog.days[0].id);
    assert.equal(a.day_name, 'Day A edited');
    assert.equal(a.day_removed, false);
    // saving through the new day id updates the same sheet
    const s = await call(alice.tok, 'PUT', '/program-days/' + alice.prog.days[0].id + '/sheets', { rows: [{ exercise: 'Bench', done: 'after edit' }] });
    assert.equal(s.body.sheet.id, firstId);
  });

  it('removing a program day keeps its sheets, marked as removed (coach still sees them)', async () => {
    const r = await call(coachTok, 'PUT', '/programs/' + alice.prog.id, { days: [DAYS[0]] });
    assert.equal(r.status, 200);
    alice.prog = r.body;
    const c = await call(coachTok, 'GET', '/clients/' + alice.id + '/program-sheets');
    const b = c.body.sheets.filter((s) => s.day_order === 2);
    assert.equal(b.length, 1);
    assert.equal(b[0].day_removed, true);
    assert.equal(b[0].day_name, 'Day B');
    const cl = await call(alice.tok, 'GET', '/clients/' + alice.id + '/program-sheets');
    assert.equal(cl.body.sheets.filter((s) => s.day_order === 2).length, 1);
  });
});
