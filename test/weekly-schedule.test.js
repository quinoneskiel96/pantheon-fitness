'use strict';
// Weekly schedule: optional weekdays per program day, stored on program_days.weekdays.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pf-weekly-schedule-'));
process.env.DB_PATH = path.join(dir, 'test.db');
process.env.UPLOAD_DIR = path.join(dir, 'uploads');
process.env.APP_TZ = 'America/New_York';
process.env.SEED_COACH_PASSWORD = 'test-coach-pass';

const S = require('../services');
const R = require('../rewards');
const { db } = require('../db');
const { seedIfEmpty, COACH_EMAIL } = require('../seed');
const { app } = require('../server');

let coach, client, other, server, base;
async function request(method, urlPath, { token, body } = {}) {
  const res = await fetch(base + urlPath, {
    method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, data: await res.json().catch(() => ({})) };
}
const days3 = () => ([
  { name: 'Day A', type: 'lift', notes: null, exercises: [{ name: 'Squats', sets: '5', reps: '15' }, { name: 'Sit-ups', sets: '5', reps: '10' }, { name: 'Push-ups', sets: '5', reps: '5' }, { name: 'Plank', sets: '5', reps: '1 min' }] },
  { name: 'Day B', type: 'lift', exercises: [{ name: 'Walking', sets: '1', reps: '3 min', notes: 'Warm-up.' }, { name: 'Romanian Deadlift', sets: '3', reps: '8-12' }] },
  { name: 'Day C', type: 'lift', exercises: [{ name: 'Split Squat', sets: '3', reps: '8-12' }] },
]);
const DESC = 'Weekly schedule: Mon Day A, Tue Pilates, Wed Day B, Thu Pilates, Fri Day C, Sat Pilates, Sun full rest. Week 8 check-in.';

// The client-side picker, loaded straight from public/app.js.
function clientPicker() {
  const src = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');
  const a = src.indexOf('// ---------- weekly schedule (optional)');
  const b = src.indexOf('function programPreview(p) {');
  assert.ok(a > 0 && b > a, 'schedule helpers present in app.js');
  const mod = {};
  new Function('exports', src.slice(a, b) + '\nexports.programToday = programToday; exports.offDayKinds = offDayKinds;')(mod);
  return mod;
}

describe('weekly schedule', () => {
  before(async () => {
    seedIfEmpty();
    const login = S.login(COACH_EMAIL, 'test-coach-pass');
    coach = { ...login.user, token: login.token };
    client = S.createClient(coach, { name: 'Sched Client', email: 'sched@example.com', password: 'clientpass1' }).client;
    other = S.createClient(coach, { name: 'Plain Client', email: 'plain@example.com', password: 'clientpass1' }).client;
    server = http.createServer(app).listen(0);
    base = 'http://127.0.0.1:' + server.address().port + '/api';
  });
  after(() => server && server.close());

  it('adds the optional weekdays column and leaves programs without a schedule as they were', async () => {
    assert.ok(db.prepare('PRAGMA table_info(program_days)').all().some((c) => c.name === 'weekdays'));
    const r = await request('POST', '/clients/' + other.id + '/programs', { token: coach.token, body: { name: 'Plain calisthenics', status: 'active', start_date: '2026-12-14', days: days3() } });
    assert.equal(r.status, 200);
    assert.deepEqual(r.data.days.map((d) => d.weekdays), [null, null, null]);
  });

  it('stores weekdays from PUT (numbers or names) and returns them as arrays', async () => {
    const c = await request('POST', '/clients/' + client.id + '/programs', { token: coach.token, body: { name: 'Calisthenics sched', description: DESC, status: 'active', start_date: '2026-12-14', days: days3() } });
    const days = c.data.days.map((d) => ({ name: d.name, type: d.type, notes: d.notes, exercises: d.exercises }));
    days[0].weekdays = ['mon']; days[1].weekdays = [3]; days[2].weekdays = 'Friday';
    const r = await request('PUT', '/programs/' + c.data.id, { token: coach.token, body: { days } });
    assert.equal(r.status, 200);
    assert.deepEqual(r.data.days.map((d) => d.weekdays), [[1], [3], [5]]);
    assert.deepEqual(r.data.days[0].exercises.map((e) => e.name), ['Squats', 'Sit-ups', 'Push-ups', 'Plank']);
    const list = await request('GET', '/clients/' + client.id + '/programs', { token: coach.token });
    assert.deepEqual(list.data[0].days.map((d) => d.weekdays), [[1], [3], [5]]);
  });

  it('keeps stored weekdays when a save sends days without weekdays, and clears them with []', async () => {
    const p = (await request('GET', '/clients/' + client.id + '/programs', { token: coach.token })).data[0];
    const bare = p.days.map((d) => ({ name: d.name, type: d.type, notes: d.notes, exercises: d.exercises }));
    let r = await request('PUT', '/programs/' + p.id, { token: coach.token, body: { days: bare } });
    assert.deepEqual(r.data.days.map((d) => d.weekdays), [[1], [3], [5]]);
    // status-only updates don't touch days
    r = await request('PUT', '/programs/' + p.id, { token: coach.token, body: { status: 'active' } });
    assert.deepEqual(r.data.days.map((d) => d.weekdays), [[1], [3], [5]]);
    const cleared = bare.map((d) => ({ ...d, weekdays: [] }));
    r = await request('PUT', '/programs/' + p.id, { token: coach.token, body: { days: cleared } });
    assert.deepEqual(r.data.days.map((d) => d.weekdays), [null, null, null]);
    // put the schedule back
    const again = bare.map((d, i) => ({ ...d, weekdays: [[1], [3], [5]][i] }));
    r = await request('PUT', '/programs/' + p.id, { token: coach.token, body: { days: again } });
    assert.deepEqual(r.data.days.map((d) => d.weekdays), [[1], [3], [5]]);
  });

  it('rejects bad weekdays and the same weekday on two days', async () => {
    const p = (await request('GET', '/clients/' + client.id + '/programs', { token: coach.token })).data[0];
    const bare = p.days.map((d) => ({ name: d.name, type: d.type, notes: d.notes, exercises: d.exercises }));
    let bad = bare.map((d) => ({ ...d })); bad[0].weekdays = [7];
    let r = await request('PUT', '/programs/' + p.id, { token: coach.token, body: { days: bad } });
    assert.equal(r.status, 400);
    bad = bare.map((d) => ({ ...d })); bad[0].weekdays = ['mon']; bad[1].weekdays = [1];
    r = await request('PUT', '/programs/' + p.id, { token: coach.token, body: { days: bad } });
    assert.equal(r.status, 400);
    const after = (await request('GET', '/clients/' + client.id + '/programs', { token: coach.token })).data[0];
    assert.deepEqual(after.days.map((d) => d.weekdays), [[1], [3], [5]], 'failed saves change nothing');
    assert.deepEqual(after.days.map((d) => d.name), ['Day A', 'Day B', 'Day C']);
  });

  it('only the coach can set the schedule', async () => {
    const cl = S.login('sched@example.com', 'clientpass1');
    const p = (await request('GET', '/clients/' + client.id + '/programs', { token: coach.token })).data[0];
    const r = await request('PUT', '/programs/' + p.id, { token: cl.token, body: { days: [] } });
    assert.equal(r.status, 403);
  });

  it('client picker: scheduled program shows the weekday day, Pilates/rest on other days; unscheduled keeps rotation', async () => {
    const { programToday, offDayKinds } = clientPicker();
    const p = (await request('GET', '/clients/' + client.id + '/programs', { token: coach.token })).data[0];
    const want = ['Day A', 'Pilates day, no strength session today', 'Day B', 'Pilates day, no strength session today', 'Day C', 'Pilates day, no strength session today', 'Rest / check-in day, no strength session today'];
    for (let k = 0; k < 7; k++) {
      const t = programToday(p, new Date(2026, 11, 14 + k, 13));
      assert.equal(t.off || t.day.name, want[k], 'Dec ' + (14 + k));
    }
    // next week repeats the same weekdays
    assert.equal(programToday(p, new Date(2026, 11, 21, 13)).day.name, 'Day A');
    assert.deepEqual(offDayKinds(DESC), { 0: 'rest', 2: 'pilates', 4: 'pilates', 6: 'pilates' });
    const plain = (await request('GET', '/clients/' + other.id + '/programs', { token: coach.token })).data[0];
    const rot = ['Day A', 'Day B', 'Day C', 'Day A', 'Day B', 'Day C', 'Day A'];
    for (let k = 0; k < 7; k++) assert.equal(programToday(plain, new Date(2026, 11, 14 + k, 13)).day.name, rot[k]);
  });

  it('badges: setting weekdays does not change Nike\'s Laurel main-lift count', async () => {
    const before = R.getTrophies(coach, other.id).trophies.find((x) => x.key === 'nike_program');
    const plain = (await request('GET', '/clients/' + other.id + '/programs', { token: coach.token })).data[0];
    const days = plain.days.map((d, i) => ({ name: d.name, type: d.type, notes: d.notes, exercises: d.exercises, weekdays: [[1], [3], [5]][i] }));
    const r = await request('PUT', '/programs/' + plain.id, { token: coach.token, body: { days } });
    assert.equal(r.status, 200);
    const after = R.getTrophies(coach, other.id).trophies.find((x) => x.key === 'nike_program');
    assert.equal(after.note, before.note);
  });
});
