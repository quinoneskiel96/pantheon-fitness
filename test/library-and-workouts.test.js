'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { describe, it, before } = require('node:test');
const assert = require('node:assert/strict');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pf-prelaunch-'));
process.env.DB_PATH = path.join(dir, 'test.db');
process.env.UPLOAD_DIR = path.join(dir, 'uploads');
process.env.APP_TZ = 'America/New_York';
process.env.SEED_COACH_PASSWORD = 'test-coach-pass';

const { typeOf, canonicalName, resolve } = require('../exercise-library');
const S = require('../services');
const F = require('../features');
const { seedIfEmpty } = require('../seed');

let coach, client;

describe('exercise library types', () => {
  it('keeps Plank as a timed hold, not cardio', () => {
    assert.equal(typeOf('Plank'), 'timed');
    assert.equal(typeOf('Forearm Plank'), 'timed');
    assert.equal(canonicalName('Forearm Plank'), 'Plank');
    assert.equal(resolve('Plank').kind, 'timed');
  });

  it('keeps runs as cardio and squats as strength, including aliases', () => {
    assert.equal(typeOf('Squat'), 'strength');
    assert.equal(canonicalName('Squat'), 'Barbell Back Squat');
    assert.equal(typeOf('Treadmill Run'), 'cardio');
  });
});

describe('workout logger for timed holds', () => {
  before(() => {
    seedIfEmpty();
    const login = S.login('coach@pantheon.example', 'test-coach-pass');
    coach = { ...login.user, token: login.token };
    const created = F.signup({
      name: 'Test Timed Client',
      email: 'timed.client@example.com',
      password: 'timedpass1',
      age: 26,
      height_in: 70,
      weight: 180,
      goal: 'Test timed holds',
      experience: 'Intermediate',
      days_per_week: 3,
      training_history: 'Gym work for a year.',
      equipment: ['Full gym'],
      injuries: '',
      medical: '',
      parq: { heart: false, chest_pain: false, dizzy: false, chronic: false, meds: false, joint: false, supervised: false },
      waiver_accept: true,
      waiver_name: 'Test Timed Client',
      source: 'Other',
    });
    F.approveApplication(coach, created.user.id);
    const cl = S.login('timed.client@example.com', 'timedpass1');
    client = { ...cl.user, token: cl.token };
  });

  it('saves a Plank set in seconds without a miles field', () => {
    const r = F.saveWorkout(client, client.id, {
      name: 'Core',
      started_at: new Date().toISOString(),
      exercises: [{
        name: 'Plank',
        type: 'timed',
        sets: [
          { duration_sec: 45, done: true },
          { duration_sec: 60, done: true },
        ],
      }],
    });
    const w = F.getWorkout(client, r.workout.id);
    assert.equal(w.exercises.length, 1);
    assert.equal(w.exercises[0].name, 'Plank');
    assert.equal(w.exercises[0].type, 'timed');
    assert.equal(w.exercises[0].sets[0].duration_sec, 45);
    assert.equal(w.exercises[0].sets[0].distance, null);
    assert.equal(w.exercises[0].sets[1].duration_sec, 60);
    const prs = F.personalRecords(client, client.id);
    const plank = prs.find((p) => p.exercise === 'Plank');
    assert.ok(plank, 'Plank PR present');
    assert.equal(plank.type, 'timed');
    assert.equal(plank.longest.duration_sec, 60);
    assert.equal(plank.best, null);
  });

  it('still accepts duration_min from older clients and stores seconds', () => {
    const r = F.saveWorkout(client, client.id, {
      name: 'Legacy plank',
      started_at: new Date().toISOString(),
      exercises: [{ name: 'Plank', type: 'timed', sets: [{ duration_min: 1, done: true }] }],
    });
    const w = F.getWorkout(client, r.workout.id);
    assert.equal(w.exercises[0].type, 'timed');
    assert.equal(w.exercises[0].sets[0].duration_sec, 60);
  });

  it('still logs cardio runs as minutes and miles', () => {
    const r = F.saveWorkout(client, client.id, {
      name: 'Easy run',
      started_at: new Date().toISOString(),
      exercises: [{ name: 'Treadmill Run', type: 'cardio', sets: [{ duration_min: 20, distance: 2, done: true }] }],
    });
    const w = F.getWorkout(client, r.workout.id);
    assert.equal(w.exercises[0].type, 'cardio');
    assert.equal(w.exercises[0].sets[0].duration_sec, 1200);
    assert.equal(w.exercises[0].sets[0].distance, 2);
  });
});

describe('approval measurement uses the business timezone', () => {
  it('dates a sign-up weight on the New York calendar day, not UTC', () => {
    const evening = new Date('2026-12-02T00:40:00Z');
    process.env.APP_TZ = 'America/New_York';
    const { serverToday } = require('../dates');
    assert.equal(serverToday(evening), '2026-12-01');
    const { db } = require('../db');
    const rows = db.prepare('SELECT date, weight, notes FROM measurements WHERE client_id = ? ORDER BY id').all(client.id);
    const signup = rows.find((r) => r.notes === 'From sign-up');
    assert.ok(signup);
    assert.equal(signup.date, serverToday());
    const utcToday = new Date().toISOString().slice(0, 10);
    if (utcToday !== serverToday()) assert.notEqual(signup.date, utcToday);
  });
});
