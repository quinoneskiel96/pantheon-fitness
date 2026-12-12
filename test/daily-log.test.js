'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pf-dlog-'));
process.env.DB_PATH = path.join(dir, 'test.db');
process.env.UPLOAD_DIR = path.join(dir, 'uploads');
process.env.APP_TZ = 'America/New_York';
process.env.SEED_COACH_PASSWORD = 'test-coach-pass';

const S = require('../services');
const DL = require('../daily-log');
const { db } = require('../db');
const { serverToday, addDays } = require('../dates');
const { seedIfEmpty, COACH_EMAIL } = require('../seed');
const { app } = require('../server');

let coach, client, clientId, other, server, base;
const today = serverToday();
const mon = DL.weekStart(today);

function logWorkout(date) {
  db.prepare('INSERT INTO workouts (client_id, name, started_at, finished_at) VALUES (?, ?, ?, ?)').run(clientId, 'Day', date + ' 16:00:00', date + ' 17:00:00');
}
function rawLog(date, f) {
  db.prepare('INSERT INTO daily_logs (client_id, date, strength, pilates, water_hit, protein_hit) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(client_id, date) DO UPDATE SET strength=excluded.strength, pilates=excluded.pilates, water_hit=excluded.water_hit, protein_hit=excluded.protein_hit')
    .run(clientId, date, f.strength ? 1 : 0, f.pilates ? 1 : 0, f.water ?? null, f.protein ?? null);
}
async function call(token, method, url, body) {
  const r = await fetch(base + url, { method, headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json() };
}

describe('daily log', () => {
  before(async () => {
    seedIfEmpty();
    coach = S.login(COACH_EMAIL, 'test-coach-pass').user;
    S.createClient(coach, { name: 'Log Client', email: 'log@example.com', password: 'log-pass-1' });
    S.createClient(coach, { name: 'Other Client', email: 'other@example.com', password: 'other-pass-1' });
    client = S.login('log@example.com', 'log-pass-1').user; clientId = client.id;
    other = S.login('other@example.com', 'other-pass-1').user;
    S.createProgram(coach, clientId, { name: 'Calisthenics 8 Week', status: 'active', days: [{ name: 'Day A', exercises: [{ name: 'Incline Push-Up' }, { name: 'Band Pull-Up' }] }] });
    S.setTargets(coach, clientId, { protein: 100, water_oz: 75, status: 'active' });
    server = app.listen(0); await new Promise((r) => server.once('listening', r));
    base = 'http://127.0.0.1:' + server.address().port + '/api';
  });
  after(() => server && server.close());

  it('pre-fills strength from the workout logger and water/protein from nutrition logs', () => {
    logWorkout(today);
    S.addWater(client, clientId, { oz: 80, date: today });
    S.addFood(client, clientId, { food: 'Chicken', protein: 60, date: today });
    const d = DL.getDay(client, clientId, today);
    assert.equal(d.log, null);
    assert.equal(d.auto.strength, true);
    assert.equal(d.effective.strength, true);
    assert.equal(d.auto.water_hit, true);
    assert.equal(d.auto.protein_hit, false);
    assert.equal(d.editable, true);
    assert.deepEqual(d.exercises, ['Incline Push-Up', 'Band Pull-Up']);
  });

  it('upserts one entry per day with activities, ratings, pain and note', () => {
    DL.saveDay(client, clientId, today, { activities: ['pilates', 'strength'], pilates_min: 50, pilates_effort: 3, water_hit: true, protein_hit: false,
      sleep_hours: 7.5, energy: 4, soreness: 2, note: 'Felt strong' });
    const d = DL.saveDay(client, clientId, today, { activities: ['pilates', 'strength'], pilates_min: 55, pilates_effort: 4, water_hit: true, protein_hit: true,
      sleep_hours: 7.5, energy: 4, soreness: 3, pain: true, pain_where: 'Left knee', note: 'Felt strong' });
    assert.equal(db.prepare('SELECT COUNT(*) n FROM daily_logs WHERE client_id = ?').get(clientId).n, 1);
    assert.equal(d.log.pilates_min, 55); assert.equal(d.log.pilates_effort, 4); assert.equal(d.log.pain, true);
    assert.equal(d.log.pain_where, 'Left knee'); assert.equal(d.effective.protein_hit, true); assert.equal(d.log.sleep_hours, 7.5);
    assert.throws(() => DL.saveDay(client, clientId, today, { energy: 9 }), /Energy/);
  });

  it('flags pain to the coach until handled, and a new report re-opens it', () => {
    let a = DL.alertsFor(clientId);
    assert.equal(a.pain_open, 1); assert.equal(a.pain_latest.pain_where, 'Left knee');
    assert.equal(DL.openPainCount(coach), 1);
    assert.throws(() => DL.ackPain(client, clientId, today), /Only the coach/);
    DL.ackPain(coach, clientId, today);
    assert.equal(DL.alertsFor(clientId).pain_open, 0);
    DL.saveDay(client, clientId, today, { activities: ['strength'], pain: true, pain_where: 'Right wrist' });
    a = DL.alertsFor(clientId); assert.equal(a.pain_open, 1);
    const roster = S.listClients(coach); assert.ok(roster.find((c) => c.id === clientId));
  });

  it('limits editing to the client, today and the last 6 days', () => {
    assert.throws(() => DL.saveDay(coach, clientId, today, {}), /Only the client/);
    assert.throws(() => DL.saveDay(client, clientId, addDays(today, 1), {}), /last 6 days/);
    assert.throws(() => DL.saveDay(client, clientId, addDays(today, -7), {}), /last 6 days/);
    DL.saveDay(client, clientId, addDays(today, -6), { activities: ['rest'] });
    assert.throws(() => DL.getDay(other, clientId, today), /Not allowed/);
    assert.equal(DL.getDay(coach, clientId, today).editable, false);
  });

  it('records step-ups as their own dated records', () => {
    const s = DL.addStepUp(client, clientId, { exercise: 'Incline Push-Up', to_version: 'Push-Up' });
    assert.equal(s.date, today); assert.equal(s.to_version, 'Push-Up');
    DL.addStepUp(client, clientId, { exercise: 'Band Pull-Up', from_version: 'Heavy band', to_version: 'Light band' });
    assert.throws(() => DL.addStepUp(client, clientId, {}), /Pick the exercise/);
    assert.equal(DL.stepUpCount(clientId), 2);
    assert.equal(DL.stepUpCount(clientId, /push/i), 1);
    assert.equal(DL.getDay(client, clientId, today).step_ups.length, 2);
    DL.deleteStepUp(client, s.id);
    assert.equal(DL.stepUpCount(clientId), 1);
  });

  it('builds a Monday-start week for the coach with totals and prev/next', () => {
    const w = DL.getWeek(coach, clientId, today);
    assert.equal(w.start, mon); assert.equal(w.days.length, 7); assert.equal(w.prev, addDays(mon, -7)); assert.equal(w.next, addDays(mon, 7));
    const td = w.days.find((d) => d.date === today);
    assert.equal(td.log.pain, true); assert.equal(td.step_ups.length, 1);
    assert.ok(w.totals.strength >= 1); assert.equal(w.totals.pain_days >= 1, true);
  });

  it('exposes badge helpers: Pilates weeks, full six-session weeks, streaks, comeback', () => {
    // Weeks 6 and 5 ago: full six-session weeks. Week 4 ago: missed. Week 3 ago: full strength week (comeback).
    for (const back of [6, 5]) {
      const m = addDays(mon, -7 * back);
      for (const off of [0, 2, 4]) rawLog(addDays(m, off), { strength: true });
      for (const off of [1, 3, 5]) rawLog(addDays(m, off), { pilates: true });
    }
    const m3 = addDays(mon, -21);
    for (const off of [0, 2, 4]) logWorkout(addDays(m3, off));
    const full = DL.fullSessionWeeks(clientId);
    assert.equal(full.count, 2); assert.equal(full.longestRun, 2);
    const pil = DL.pilatesSessionsPerWeek(clientId);
    assert.equal(pil.find((x) => x.week === addDays(mon, -42)).count, 3);
    const cb = DL.comebacks(clientId);
    assert.deepEqual(cb.weeks, [m3]);
    // water streak: 4 days ending yesterday logged as hit
    for (let i = 1; i <= 4; i++) rawLog(addDays(today, -i), { water: 1 });
    const ws = DL.hitStreak(clientId, 'water');
    assert.ok(ws.current >= 4); assert.ok(ws.longest >= 4);
    assert.equal(DL.healthFormCompleted(clientId), false);
  });

  it('health form: one-time PAR-Q + waiver from the profile, flagged on any yes', () => {
    const f = DL.getHealthForm(client, clientId);
    assert.equal(f.completed, false); assert.equal(f.questions.length, 7);
    const parq = Object.fromEntries(f.questions.map((q) => [q.key, false]));
    assert.throws(() => DL.submitHealthForm(client, clientId, { parq: {}, waiver_accept: true, waiver_name: 'Log Client' }), /every health/);
    assert.throws(() => DL.submitHealthForm(client, clientId, { parq, waiver_accept: true, waiver_name: 'Someone Else' }), /full name/);
    assert.throws(() => DL.submitHealthForm(coach, clientId, { parq, waiver_accept: true, waiver_name: 'Log Client' }), /Only the client/);
    parq.joint = true;
    const done = DL.submitHealthForm(client, clientId, { parq, waiver_accept: true, waiver_name: 'log client' });
    assert.equal(done.completed, true); assert.equal(done.flagged, true); assert.equal(done.yes.length, 1);
    assert.equal(done.source, 'profile'); assert.ok(done.waiver_version); assert.ok(done.signed_at);
    assert.equal(DL.getHealthForm(coach, clientId).flagged, true);
    assert.equal(DL.alertsFor(clientId).health_flagged, true);
    assert.throws(() => DL.submitHealthForm(client, clientId, { parq, waiver_accept: true, waiver_name: 'Log Client' }), /already on file/);
    assert.equal(DL.healthFormCompleted(clientId), true);
  });

  it('serves the endpoints with access control', async () => {
    const ct = S.login('log@example.com', 'log-pass-1').token;
    const kt = S.login(COACH_EMAIL, 'test-coach-pass').token;
    const ot = S.login('other@example.com', 'other-pass-1').token;
    let r = await call(ct, 'GET', '/clients/' + clientId + '/daily-log?date=' + today);
    assert.equal(r.status, 200); assert.equal(r.body.date, today);
    r = await call(ct, 'PUT', '/clients/' + clientId + '/daily-log?date=' + today, { activities: ['strength'], energy: 3 });
    assert.equal(r.status, 200); assert.equal(r.body.log.energy, 3);
    assert.equal((await call(kt, 'PUT', '/clients/' + clientId + '/daily-log?date=' + today, {})).status, 403);
    assert.equal((await call(ot, 'GET', '/clients/' + clientId + '/daily-log')).status, 403);
    r = await call(kt, 'GET', '/clients/' + clientId + '/daily-log/week?start=' + today);
    assert.equal(r.status, 200); assert.equal(r.body.days.length, 7);
    r = await call(ct, 'POST', '/clients/' + clientId + '/step-ups', { exercise: 'Band Pull-Up', to_version: 'Pull-Up' });
    assert.equal(r.status, 200);
    r = await call(kt, 'GET', '/clients/' + clientId + '/health-form');
    assert.equal(r.status, 200); assert.equal(r.body.completed, true);
    r = await call(kt, 'GET', '/me'); assert.equal(typeof r.body.pain_alerts, 'number');
    r = await call(kt, 'GET', '/clients'); assert.ok(r.body.find((c) => c.id === clientId).alerts);
    assert.equal((await call(ct, 'GET', '/clients/' + clientId + '/daily-log/recent')).body.length, 7);
  });
});
