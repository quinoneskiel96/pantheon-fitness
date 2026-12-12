'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { describe, it, before } = require('node:test');
const assert = require('node:assert/strict');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pf-prog-honors-'));
process.env.DB_PATH = path.join(dir, 'test.db');
process.env.UPLOAD_DIR = path.join(dir, 'uploads');
process.env.APP_TZ = 'America/New_York';
process.env.SEED_COACH_PASSWORD = 'test-coach-pass';

const S = require('../services');
const R = require('../rewards');
const DL = require('../daily-log');
const { db } = require('../db');
const { serverToday, addDays } = require('../dates');
const { seedIfEmpty, COACH_EMAIL } = require('../seed');

const NEW_KEYS = R.PROGRAM_TROPHIES.map((t) => t.key);
let coach, seq = 0;
const today = serverToday();
const anchor = addDays(DL.weekStart(today), -7 * 12); // program week 1 is 12 weeks ago, so weeks 1 to 13 are all in the past
const D = (week, off = 0) => addDays(anchor, (week - 1) * 7 + off);
const val = (clientId, k) => R.getTrophies(coach, clientId).trophies.find((t) => t.key === k);
const keysOf = (clientId) => R.getTrophies(coach, clientId).trophies.map((t) => t.key);

/** A client on an active calisthenics program with Day A, B and C (warm-up, three main lifts, an accessory and a cooldown each). */
function mkClient(opts = {}) {
  const n = ++seq;
  const email = 'honors' + n + '@example.com';
  const ex = (names) => names.map((name, i) => ({ name, sets: '3', notes: i === 0 ? 'Warm-up. Easy.' : i === names.length - 1 ? 'Cooldown. Gentle stretch.' : 'Tempo 3-1-1.' }));
  const days = [
    { name: 'Day A', exercises: ex(['Walking', 'Bodyweight Squat', 'Incline Push-Up', 'Inverted Row', 'Band Curl', 'Calf Stretch']) },
    { name: 'Day B', exercises: ex(['Walking', 'Romanian Deadlift', 'Band-Assisted Pull-Up', 'Pike Push-Up', 'Band Curl', 'Lat Stretch']) },
    { name: 'Day C', exercises: ex(['Walking', 'Split Squat', 'Single-Leg Glute Bridge', 'Slider Leg Curl', 'Band Pull-Apart', 'Hip Stretch']) },
  ];
  const c = S.createClient(coach, { name: 'Honors Client ' + n, email, password: 'honors-pass-' + n, goal_summary: opts.goal || 'Build lean muscle' }).client;
  const p = S.createProgram(coach, c.id, { name: 'Calisthenics 8 Week', description: opts.description || 'Strength program', status: 'active', days });
  const dayIds = db.prepare('SELECT id FROM program_days WHERE program_id = ? ORDER BY day_order').all(p.id).map((r) => r.id);
  return { id: c.id, email, password: 'honors-pass-' + n, programId: p.id, dayIds };
}
const startAtWeek1 = (c) => db.prepare('UPDATE programs SET start_date = ? WHERE id = ?').run(D(1), c.programId); // fixes week 1 instead of using the first workout
const wo = (c, date, dayIdx) => db.prepare('INSERT INTO workouts (client_id, name, program_day_id, started_at, finished_at) VALUES (?, ?, ?, ?, ?)')
  .run(c.id, 'Workout', dayIdx === undefined ? null : c.dayIds[dayIdx], date + 'T15:00:00.000Z', date + 'T16:00:00.000Z');
const fullWeek = (c, week) => [0, 1, 2].forEach((i) => wo(c, D(week, i * 2), i));
const dlog = (c, date, f) => db.prepare('INSERT INTO daily_logs (client_id, date, strength, pilates, water_hit, protein_hit, pain, pain_where) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(client_id, date) DO UPDATE SET strength=excluded.strength, pilates=excluded.pilates, water_hit=excluded.water_hit, protein_hit=excluded.protein_hit, pain=excluded.pain, pain_where=excluded.pain_where')
  .run(c.id, date, f.strength ? 1 : 0, f.pilates ? 1 : 0, f.water ?? null, f.protein ?? null, f.pain ? 1 : 0, f.pain ? 'knee' : null);
const stepUp = (c, exercise, date = today) => db.prepare('INSERT INTO step_ups (client_id, date, exercise, from_version, to_version) VALUES (?, ?, ?, ?, ?)').run(c.id, date, exercise, 'easier', 'harder');

describe('program honors (12 calisthenics extras)', () => {
  before(() => { seedIfEmpty(); coach = S.login(COACH_EMAIL, 'test-coach-pass').user; });

  it('defines the 12 honors with the approved names, tiers and unique keys', () => {
    assert.equal(R.PROGRAM_TROPHIES.length, 12);
    assert.deepEqual(R.PROGRAM_TROPHIES.map((t) => t.title), ["Hermes' Sandals", 'Oath of Olympus', 'Week of Olympus', 'Halfway to Olympus', "Hephaestus' Forge",
      'Return from the Underworld', "Athena's Ladder", 'Trident of Poseidon', "Demeter's Table", 'Tidekeeper', 'Laurel of the Deload', "Nike's Laurel"]);
    const all = [...R.TROPHIES, ...R.CALISTHENICS_TROPHIES, ...R.PROGRAM_TROPHIES].map((t) => t.key);
    assert.equal(new Set(all).size, all.length);
    for (const t of R.PROGRAM_TROPHIES) assert.equal(t.tiers.length, 3);
  });

  it('shows on the calisthenics gate only; Tidekeeper needs Pilates; Harvest of Strength stays weight-gain only', () => {
    const plain = mkClient();
    const k = keysOf(plain.id);
    for (const key of NEW_KEYS.filter((x) => x !== 'tidekeeper')) assert.ok(k.includes(key), key);
    assert.equal(k.includes('tidekeeper'), false);       // no Pilates in this program
    assert.equal(k.includes('demeter'), false);          // not a weight-gain goal
    const pil = mkClient({ description: 'Runs alongside 3 Pilates classes a week', goal: 'Gain lean mass' });
    const k2 = keysOf(pil.id);
    for (const key of NEW_KEYS) assert.ok(k2.includes(key), key);
    assert.ok(k2.includes('demeter'));                   // weight-gain goal still sees Harvest of Strength
    // a client with no calisthenics program sees none of them
    const other = S.createClient(coach, { name: 'Lifter', email: 'lifter-ph@example.com', password: 'lifter-pass-1' }).client;
    S.createProgram(coach, other.id, { name: 'Strength Block', status: 'active', days: [] });
    const ko = keysOf(other.id);
    for (const key of NEW_KEYS) assert.equal(ko.includes(key), false, key);
    // Pilates logged on the daily log also reveals Tidekeeper
    dlog(plain, D(3, 1), { pilates: true });
    assert.ok(keysOf(plain.id).includes('tidekeeper'));
  });

  it("Hermes' Sandals: a one-time honor, bronze on the first strength workout", () => {
    const c = mkClient();
    let t = val(c.id, 'hermes_sandals');
    assert.equal(t.value, 0); assert.equal(t.tier, null); assert.equal(t.tiers.length, 1);
    wo(c, D(1), 0);
    t = val(c.id, 'hermes_sandals');
    assert.equal(t.value, 1); assert.equal(t.tier, 'bronze'); assert.equal(t.next, null);
    fullWeek(c, 2);
    assert.equal(val(c.id, 'hermes_sandals').value, 1); // never more than one
    assert.equal(R.getTrophies(coach, c.id).total, R.getTrophies(coach, c.id).trophies.reduce((n, x) => n + x.tiers.length, 0));
  });

  it('Oath of Olympus: health form and first strength workout, one step each', () => {
    const c = mkClient();
    assert.equal(val(c.id, 'horkos').value, 0);
    const me = S.login(c.email, c.password).user;
    const f = DL.getHealthForm(me, c.id);
    DL.submitHealthForm(me, c.id, { parq: Object.fromEntries(f.questions.map((q) => [q.key, true])), waiver_accept: true, waiver_name: me.name }); // a "yes" never counts against it
    let t = val(c.id, 'horkos');
    assert.equal(t.value, 1); assert.equal(t.tier, 'bronze');
    wo(c, D(1), 0);
    t = val(c.id, 'horkos');
    assert.equal(t.value, 2); assert.equal(t.tier, 'gold');
    const w = mkClient(); wo(w, D(1), 1); // workout only
    assert.equal(val(w.id, 'horkos').value, 1);
  });

  it('Week of Olympus: best week of distinct Day A, B and C', () => {
    const c = mkClient();
    wo(c, D(1, 0), 0); wo(c, D(1, 2), 0); // Day A twice is still one day
    assert.equal(val(c.id, 'week_olympus').value, 1);
    wo(c, D(2, 0), 0); wo(c, D(2, 2), 1);
    let t = val(c.id, 'week_olympus');
    assert.equal(t.value, 2); assert.equal(t.tier, 'silver');
    wo(c, D(3, 4), 2); wo(c, D(3, 0), 0); wo(c, D(3, 2), 1);
    t = val(c.id, 'week_olympus');
    assert.equal(t.value, 3); assert.equal(t.tier, 'gold');
  });

  it('Week of Olympus: workouts not tied to a program day count as one day per date', () => {
    const c = mkClient();
    db.prepare('UPDATE programs SET created_at = ? WHERE id = ?').run(D(1) + ' 08:00:00', c.programId);
    wo(c, D(1, 0)); wo(c, D(1, 0)); wo(c, D(1, 2));
    assert.equal(val(c.id, 'week_olympus').value, 2);
    // a workout from before the program began is ignored
    const e = mkClient();
    db.prepare('UPDATE programs SET created_at = ? WHERE id = ?').run(D(2) + ' 08:00:00', e.programId);
    wo(e, D(1, 0));
    assert.equal(val(e.id, 'hermes_sandals').value, 0);
  });

  it('with no start date, week 1 is the Monday week of the first program workout', () => {
    const c = mkClient();
    fullWeek(c, 4);                                                  // first logged week becomes week 1 (Base phase)
    assert.equal(val(c.id, 'halfway_olympus').value, 3);
    fullWeek(c, 5); fullWeek(c, 6); fullWeek(c, 7);                  // now weeks 2 to 4
    assert.equal(val(c.id, 'halfway_olympus').value, 12);
    assert.equal(val(c.id, 'hephaestus').value, 0);
  });

  it('program weeks follow programs.start_date when it is set', () => {
    const c = mkClient();
    db.prepare('UPDATE programs SET start_date = ? WHERE id = ?').run(D(1, 3), c.programId); // a Thursday: week 1 is that Monday week
    wo(c, D(1, 4), 0); wo(c, D(2, 0), 1);
    assert.equal(val(c.id, 'halfway_olympus').value, 2);
    assert.equal(val(c.id, 'halfway_olympus').tier, null);
  });

  it('Halfway to Olympus: strength days in weeks 1 to 4 only, up to 3 per week', () => {
    const c = mkClient();
    for (let w = 1; w <= 3; w++) fullWeek(c, w);
    wo(c, D(1, 6), 0); // extra session in week 1 does not add a 4th day
    assert.equal(val(c.id, 'halfway_olympus').value, 9);
    assert.equal(val(c.id, 'halfway_olympus').tier, 'silver');
    wo(c, D(4, 0), 0); wo(c, D(5, 0), 0);               // week 5 is the Build phase
    assert.equal(val(c.id, 'halfway_olympus').value, 10);
    wo(c, D(4, 2), 1); wo(c, D(4, 4), 2);
    assert.equal(val(c.id, 'halfway_olympus').value, 12);
    assert.equal(val(c.id, 'halfway_olympus').tier, 'gold');
  });

  it("Hephaestus' Forge: strength days in weeks 5 to 7 only", () => {
    const c = mkClient(); startAtWeek1(c);
    fullWeek(c, 4); fullWeek(c, 8);                     // outside the Build phase
    assert.equal(val(c.id, 'hephaestus').value, 0);
    fullWeek(c, 5);
    assert.equal(val(c.id, 'hephaestus').value, 3); assert.equal(val(c.id, 'hephaestus').tier, 'bronze');
    fullWeek(c, 6);
    assert.equal(val(c.id, 'hephaestus').tier, 'silver');
    fullWeek(c, 7);
    assert.equal(val(c.id, 'hephaestus').value, 9); assert.equal(val(c.id, 'hephaestus').tier, 'gold');
  });

  it('Return from the Underworld: a week with no strength, then a full Day A, B and C week', () => {
    const c = mkClient();
    fullWeek(c, 1);
    wo(c, D(2, 0), 0); wo(c, D(2, 2), 1);               // a partial week is not a miss
    fullWeek(c, 3);
    assert.equal(val(c.id, 'hades').value, 0);
    // week 4 is missed (only Pilates), week 5 is full: first comeback
    dlog(c, D(4, 1), { pilates: true });
    fullWeek(c, 5);
    assert.equal(val(c.id, 'hades').value, 1); assert.equal(val(c.id, 'hades').tier, 'bronze');
    // week 6 missed, week 7 only two days: not yet; week 8 full is not preceded by a miss
    wo(c, D(7, 0), 0); wo(c, D(7, 2), 1); fullWeek(c, 8);
    assert.equal(val(c.id, 'hades').value, 1);
    // week 9 missed, week 10 full
    fullWeek(c, 10);
    const t = val(c.id, 'hades');
    assert.equal(t.value, 2); assert.equal(t.tier, 'silver');
  });

  it("Athena's Ladder: counts the rungs moved up", () => {
    const c = mkClient();
    assert.equal(val(c.id, 'athena_ladder').value, 0);
    stepUp(c, 'Incline Push-Up');
    assert.equal(val(c.id, 'athena_ladder').tier, 'bronze');
    for (const e of ['Bodyweight Squat', 'Inverted Row', 'Split Squat']) stepUp(c, e);
    assert.equal(val(c.id, 'athena_ladder').value, 4); assert.equal(val(c.id, 'athena_ladder').tier, 'silver');
    for (let i = 0; i < 4; i++) stepUp(c, 'Incline Push-Up');
    assert.equal(val(c.id, 'athena_ladder').value, 8); assert.equal(val(c.id, 'athena_ladder').tier, 'gold');
  });

  it('Trident of Poseidon: longest run of days hitting the water target', () => {
    const c = mkClient();
    assert.match(val(c.id, 'trident').note, /water target/); // no target yet
    S.setTargets(coach, c.id, { protein: 100, water_oz: 75, status: 'active' });
    assert.equal(val(c.id, 'trident').note, null);
    const water = (date, oz) => db.prepare('INSERT INTO water_logs (client_id, date, oz) VALUES (?, ?, ?)').run(c.id, date, oz);
    for (let i = 20; i >= 16; i--) water(addDays(today, -i), 80);   // 5 days in a row
    water(addDays(today, -15), 60);                                  // short day breaks it
    for (let i = 14; i >= 13; i--) water(addDays(today, -i), 75);    // exactly the target counts
    let t = val(c.id, 'trident');
    assert.equal(t.value, 5); assert.equal(t.tier, 'silver');
    dlog(c, addDays(today, -15), { water: 1 });                      // the daily log answer wins: bridges to a run of 8
    t = val(c.id, 'trident');
    assert.equal(t.value, 8); assert.equal(t.tier, 'gold');
  });

  it("Demeter's Table: most days in one week hitting the protein target", () => {
    const c = mkClient();
    assert.match(val(c.id, 'demeter_table').note, /protein target/);
    S.setTargets(coach, c.id, { protein: 100, water_oz: 75, status: 'active' });
    const food = (date, p) => db.prepare('INSERT INTO food_logs (client_id, date, food, protein) VALUES (?, ?, ?, ?)').run(c.id, date, 'Meal', p);
    for (const off of [0, 1, 2]) food(D(9, off), 110);
    food(D(9, 3), 60);                                               // under target
    assert.equal(val(c.id, 'demeter_table').value, 3); assert.equal(val(c.id, 'demeter_table').tier, 'bronze');
    food(D(10, 0), 60); food(D(10, 0), 45);                          // adds up to 105
    for (const off of [1, 2, 3]) food(D(10, off), 100);
    assert.equal(val(c.id, 'demeter_table').value, 4); assert.equal(val(c.id, 'demeter_table').tier, 'silver');
    dlog(c, D(10, 4), { protein: 1 });                               // logged "yes" on the daily log counts too
    assert.equal(val(c.id, 'demeter_table').value, 5); assert.equal(val(c.id, 'demeter_table').tier, 'gold');
  });

  it('Tidekeeper: weeks in a row with 3 strength days and 3 Pilates days', () => {
    const c = mkClient({ description: 'Runs alongside 3 Pilates classes a week' });
    assert.equal(val(c.id, 'tidekeeper').value, 0);
    const six = (w) => { for (const off of [0, 2, 4]) dlog(c, D(w, off), { strength: true }); for (const off of [1, 3, 5]) dlog(c, D(w, off), { pilates: true }); };
    six(2);
    assert.equal(val(c.id, 'tidekeeper').value, 1); assert.equal(val(c.id, 'tidekeeper').tier, 'bronze');
    six(4);                                                           // not in a row with week 2
    assert.equal(val(c.id, 'tidekeeper').value, 1);
    six(3);
    assert.equal(val(c.id, 'tidekeeper').value, 3); assert.equal(val(c.id, 'tidekeeper').tier, 'silver');
    six(5);
    assert.equal(val(c.id, 'tidekeeper').value, 4); assert.equal(val(c.id, 'tidekeeper').tier, 'gold');
    // 3 strength days but only 2 Pilates days is not a full week
    const d = mkClient({ description: 'Pilates alongside' });
    for (const off of [0, 2, 4]) dlog(d, D(2, off), { strength: true });
    for (const off of [1, 3]) dlog(d, D(2, off), { pilates: true });
    assert.equal(val(d.id, 'tidekeeper').value, 0);
  });

  it('Laurel of the Deload: week 8 days, and the week 8 check-in for gold', () => {
    const c = mkClient(); startAtWeek1(c);
    fullWeek(c, 7);
    assert.equal(val(c.id, 'deload_laurel').value, 0);
    wo(c, D(8, 0), 0);
    assert.equal(val(c.id, 'deload_laurel').value, 1); assert.equal(val(c.id, 'deload_laurel').tier, 'bronze');
    wo(c, D(8, 2), 1);
    assert.equal(val(c.id, 'deload_laurel').value, 2); assert.equal(val(c.id, 'deload_laurel').tier, 'silver');
    wo(c, D(8, 4), 2);
    assert.equal(val(c.id, 'deload_laurel').value, 2);               // all three days, check-in still to come
    db.prepare('INSERT INTO checkins (client_id, date) VALUES (?, ?)').run(c.id, D(7, 6));  // week 7 check-in is not week 8
    assert.equal(val(c.id, 'deload_laurel').value, 2);
    db.prepare('INSERT INTO checkins (client_id, date) VALUES (?, ?)').run(c.id, D(8, 6));
    assert.equal(val(c.id, 'deload_laurel').value, 3); assert.equal(val(c.id, 'deload_laurel').tier, 'gold');
    // a check-in without the three days is not enough
    const e = mkClient(); startAtWeek1(e); wo(e, D(8, 0), 0); db.prepare('INSERT INTO checkins (client_id, date) VALUES (?, ?)').run(e.id, D(8, 5));
    assert.equal(val(e.id, 'deload_laurel').value, 1);
  });

  it("Nike's Laurel: all 8 weeks trained, and every main lift moved up", () => {
    const c = mkClient();
    for (let w = 1; w <= 7; w++) wo(c, D(w, 0), 0);
    assert.equal(val(c.id, 'nike_program').value, 0);
    assert.match(val(c.id, 'nike_program').note, /Weeks trained 7\/8 · main lifts moved up 0\/9/);
    wo(c, D(8, 0), 1);
    let t = val(c.id, 'nike_program');
    assert.equal(t.value, 1); assert.equal(t.tier, 'bronze');
    const main = ['Bodyweight Squat', 'Incline Push-Up', 'Inverted Row', 'Romanian Deadlift', 'Band-Assisted Pull-Up', 'Pike Push-Up', 'Split Squat', 'Single-Leg Glute Bridge', 'Slider Leg Curl'];
    for (const m of main.slice(0, 8)) stepUp(c, m.toLowerCase());
    stepUp(c, 'Walking'); stepUp(c, 'Band Curl');                    // warm-ups and accessories are not main lifts
    assert.equal(val(c.id, 'nike_program').value, 1);
    assert.match(val(c.id, 'nike_program').note, /moved up 8\/9/);
    stepUp(c, main[8]);
    t = val(c.id, 'nike_program');
    assert.equal(t.value, 2); assert.equal(t.tier, 'gold'); assert.equal(t.note, null);
    // main lifts alone, without the 8 weeks, is one goal
    const e = mkClient(); for (const m of main) stepUp(e, m);
    assert.equal(val(e.id, 'nike_program').value, 1);
  });

  it('pain reports never count toward or against any honor', () => {
    const c = mkClient({ description: 'Pilates alongside' });
    S.setTargets(coach, c.id, { protein: 100, water_oz: 75, status: 'active' });
    fullWeek(c, 9); fullWeek(c, 11);
    for (let i = 10; i >= 6; i--) db.prepare('INSERT INTO water_logs (client_id, date, oz) VALUES (?, ?, 80)').run(c.id, addDays(today, -i));
    for (const off of [0, 1, 2]) db.prepare('INSERT INTO food_logs (client_id, date, food, protein) VALUES (?, ?, ?, 110)').run(c.id, D(10, off), 'Meal');
    stepUp(c, 'Split Squat');
    const snap = () => JSON.stringify(R.getTrophies(coach, c.id).trophies.map((t) => [t.key, t.value, t.tier, t.progress]));
    const before = snap();
    // pain reported on rest days, on workout days and on days that hit the water and protein targets
    for (const date of [D(9, 0), D(9, 1), D(10, 1), addDays(today, -8), addDays(today, -7)]) {
      const prev = db.prepare('SELECT * FROM daily_logs WHERE client_id = ? AND date = ?').get(c.id, date);
      db.prepare("INSERT INTO daily_logs (client_id, date, pain, pain_where) VALUES (?, ?, 1, 'shoulder') ON CONFLICT(client_id, date) DO UPDATE SET pain = 1, pain_where = 'shoulder'").run(c.id, date);
      assert.ok(prev === undefined || prev.pain === 0);
    }
    assert.equal(snap(), before);
    for (const k of NEW_KEYS.filter((x) => x !== 'tidekeeper')) assert.ok(val(c.id, k), k);
  });

  it('serves the honors on GET /api/clients/:id/trophies and awards only reached tiers', () => {
    const c = mkClient();
    wo(c, D(1), 0);
    const r = R.getTrophies(coach, c.id);
    const sandals = r.trophies.find((t) => t.key === 'hermes_sandals');
    assert.equal(sandals.tier, 'bronze'); assert.ok(sandals.tiers[0].earned_at);
    assert.equal(r.trophies.find((t) => t.key === 'horkos').tier, 'bronze');
    assert.equal(r.trophies.find((t) => t.key === 'hephaestus').tier, null);
    const awarded = db.prepare('SELECT trophy_key, tier FROM trophy_awards WHERE client_id = ?').all(c.id);
    assert.ok(awarded.some((a) => a.trophy_key === 'hermes_sandals' && a.tier === 'bronze'));
    assert.equal(awarded.some((a) => a.trophy_key === 'hermes_sandals' && a.tier !== 'bronze'), false);
  });
});
