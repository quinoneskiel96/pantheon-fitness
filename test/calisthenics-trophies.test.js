'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { describe, it, before } = require('node:test');
const assert = require('node:assert/strict');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pf-cali-'));
process.env.DB_PATH = path.join(dir, 'test.db');
process.env.UPLOAD_DIR = path.join(dir, 'uploads');
process.env.APP_TZ = 'America/New_York';
process.env.SEED_COACH_PASSWORD = 'test-coach-pass';

const S = require('../services');
const R = require('../rewards');
const { db } = require('../db');
const { seedIfEmpty, COACH_EMAIL } = require('../seed');

let coach, clientId;
const keys = (r) => r.trophies.map((t) => t.key);
const get = (r, k) => r.trophies.find((t) => t.key === k);

function logWorkout(date, sets) {
  const w = db.prepare('INSERT INTO workouts (client_id, name, started_at, finished_at) VALUES (?, ?, ?, ?)').run(clientId, 'Day', `${date} 10:00:00`, `${date} 11:00:00`);
  sets.forEach(([exercise, reps], i) => db.prepare('INSERT INTO workout_sets (workout_id, client_id, exercise, ex_order, set_order, reps) VALUES (?, ?, ?, ?, ?, ?)')
    .run(w.lastInsertRowid, clientId, exercise, i, 1, reps));
}

describe('calisthenics program honors', () => {
  before(() => {
    seedIfEmpty();
    const login = S.login(COACH_EMAIL, 'test-coach-pass');
    coach = login.user;
    const ov = S.createClient(coach, { name: 'Cali Client', email: 'cali@example.com', password: 'cali-pass-1', start_weight: 104, goal_summary: 'More toned build while gaining weight (lean mass gain)' });
    clientId = ov.client.id;
  });

  it('stays hidden without an active calisthenics program', () => {
    const r = R.getTrophies(coach, clientId);
    assert.equal(keys(r).includes('zeus'), false);
    assert.equal(r.total, R.TROPHIES.length * 3);
  });

  it('appears with an active calisthenics program and scores the right work', () => {
    const p = S.createProgram(coach, clientId, { name: 'Calisthenics Lean-Mass Program', status: 'active', days: [] });
    assert.ok(p);
    // two full weeks of 3 strength days (Mon/Wed/Fri)
    for (const d of ['2026-12-14', '2026-12-16', '2026-12-18', '2026-12-21', '2026-12-23', '2026-12-25']) {
      logWorkout(d, [['Pull-Up', 3], ['Negative Pull-Up', 8], ['Push-Up', 11], ['Incline Push-Up', 25], ['Bodyweight Squat', 15], ['Glute Bridge', 12]]);
    }
    db.prepare('INSERT INTO checkins (client_id, date, weight) VALUES (?, ?, ?)').run(clientId, '2026-12-20', 106.5);
    const r = R.getTrophies(coach, clientId);
    for (const k of ['zeus', 'achilles', 'artemis', 'demeter', 'hestia', 'aphrodite']) assert.ok(keys(r).includes(k), k);
    // 7 global + 6 calisthenics honors, plus the 12 program honors except Tidekeeper (no Pilates in this program), with Hermes' Sandals a one-medal honor
    assert.equal(r.total, (R.TROPHIES.length + R.CALISTHENICS_TROPHIES.length + R.PROGRAM_TROPHIES.length - 1) * 3 - 2);
    for (const k of R.PROGRAM_TROPHIES.map((t) => t.key).filter((x) => x !== 'tidekeeper')) assert.ok(keys(r).includes(k), k);
    assert.equal(get(r, 'zeus').value, 3);       // negatives don't count
    assert.equal(get(r, 'zeus').tier, 'silver');
    assert.equal(get(r, 'achilles').value, 11);  // incline doesn't count
    assert.equal(get(r, 'artemis').value, 2);
    assert.equal(get(r, 'demeter').value, 2.5);
    assert.equal(get(r, 'hestia').value, 1);
    assert.equal(get(r, 'aphrodite').value, 12);
  });

  it('hides the weight-gain honor for a client whose goal is fat loss', () => {
    const ov = S.createClient(coach, { name: 'Cut Client', email: 'cut@example.com', password: 'cut-pass-11', goal_summary: 'Lose 15 lb and tone up' });
    S.createProgram(coach, ov.client.id, { name: 'Calisthenics Base', status: 'active', days: [] });
    const r = R.getTrophies(coach, ov.client.id);
    assert.ok(keys(r).includes('zeus'));
    assert.equal(keys(r).includes('demeter'), false);
  });
});
