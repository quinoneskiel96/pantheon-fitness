'use strict';
// Seeds the database with the coach (Professor), Amari, and three EXAMPLE clients.
// - On server start, seedIfEmpty() runs and only seeds when there are no users. Existing data is never touched.
// - `npm run seed` (node seed.js --reset) WIPES all data and re-seeds. Do not run it against production data.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { db } = require('./db');
const S = require('./services');

const PROD = process.env.NODE_ENV === 'production';
const DEV_PASSWORDS = { coach: 'professor-dev-123', maya: 'maya-example-123', marcus: 'marcus-example-123', priya: 'priya-example-123' };

function seedPassword(envKey, devKey) {
  if (process.env[envKey]) return process.env[envKey];
  if (!PROD) return DEV_PASSWORDS[devKey];
  console.warn(`[seed] ${envKey} is not set; that login gets an unguessable random password and stays locked until it is reset.`);
  return crypto.randomBytes(24).toString('base64url');
}

const isoDaysAgo = (n) => new Date(Date.now() - n * 864e5).toISOString().slice(0, 10);

function insertUser({ email, password, role, name, display_name = null, coach_id = null, is_example = 0 }) {
  const info = db.prepare('INSERT INTO users (email, password_hash, role, name, display_name, coach_id, is_example) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(email, password ? S.hashPassword(password) : null, role, name, display_name, coach_id, is_example);
  return Number(info.lastInsertRowid);
}
function profile(id, p) {
  const cols = Object.keys(p);
  db.prepare(`INSERT INTO profiles (user_id, ${cols.join(', ')}) VALUES (?, ${cols.map(() => '?').join(', ')})`).run(id, ...cols.map((c) => p[c]));
}
function measure(id, daysAgo, weight, bf, extra = {}) {
  db.prepare('INSERT INTO measurements (client_id, date, weight, body_fat, waist, notes) VALUES (?, ?, ?, ?, ?, ?)')
    .run(id, isoDaysAgo(daysAgo), weight, bf, extra.waist ?? null, extra.notes ?? null);
}
function goal(id, g) {
  db.prepare(`INSERT INTO goals (client_id, title, metric, unit, start_value, target_value, current_value, direction, due_date)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, g.title, g.metric, g.unit, g.start, g.target, g.current ?? g.start, g.direction || 'decrease', g.due || null);
}
function program(id, name, description, status, days) {
  const info = db.prepare('INSERT INTO programs (client_id, name, description, status, start_date) VALUES (?, ?, ?, ?, ?)')
    .run(id, name, description, status, status === 'active' ? isoDaysAgo(21) : null);
  const pid = Number(info.lastInsertRowid);
  days.forEach((d, i) => {
    const di = db.prepare('INSERT INTO program_days (program_id, day_order, name, type, notes) VALUES (?, ?, ?, ?, ?)')
      .run(pid, i + 1, d.name, d.type, d.notes || null);
    (d.ex || []).forEach((e, j) => db.prepare('INSERT INTO exercises (day_id, ord, name, sets, reps, load, rest, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(Number(di.lastInsertRowid), j + 1, e[0], e[1] ?? null, e[2] ?? null, e[3] ?? null, e[4] ?? null, e[5] ?? null));
  });
}
function targets(id, t) {
  db.prepare('INSERT INTO nutrition_targets (client_id, calories, protein, carbs, fat, water_oz, notes, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(id, t.calories, t.protein, t.carbs, t.fat, t.water_oz, t.notes || null, t.status || 'active');
}
function msg(from, to, body, minsAgo) {
  db.prepare("INSERT INTO messages (sender_id, recipient_id, body, created_at, read_at) VALUES (?, ?, ?, datetime('now', ?), datetime('now'))")
    .run(from, to, body, `-${minsAgo} minutes`);
}

function seed() {
  db.exec('BEGIN');
  try {
    const coach = insertUser({ email: 'coach@pantheon.example', password: seedPassword('SEED_COACH_PASSWORD', 'coach'),
      role: 'coach', name: 'Pantheon Fitness Coach', display_name: 'Professor' });

    // ---- Amari: first real client (no login until the coach sets one, or SEED_AMARI_PASSWORD is provided) ----
    const amari = insertUser({ email: 'amari@pantheon.example', password: process.env.SEED_AMARI_PASSWORD || null,
      role: 'client', name: 'Amari', coach_id: coach });
    profile(amari, {
      age: 26, sex: 'Male', start_weight: 200, start_body_fat: 20,
      goal_summary: 'Get under 10% body fat while keeping as much muscle as possible.',
      training_schedule: '5 days a week, alternating weight lifting and cardio.',
      experience: 'Trains consistently 5x a week.',
      motivation: 'Get lean: under 10% body fat.',
      status: 'active',
      coach_notes: 'First real Pantheon client. Program and nutrition targets are DRAFTS for Professor to review before activating.',
    });
    measure(amari, 0, 200, 20, { notes: 'Starting measurement' });
    goal(amari, { title: 'Get under 10% body fat', metric: 'body_fat', unit: '%', start: 20, target: 9.9 });
    goal(amari, { title: 'Lean bodyweight target', metric: 'weight', unit: 'lb', start: 200, target: 182 });
    program(amari, 'Fat-Loss Phase 1',
      'DRAFT. 5 training days a week alternating lifting and cardio, with 2 rest days. Keep strength up while in a calorie deficit.',
      'draft', [
        { name: 'Day 1: Upper Body Strength', type: 'lift', ex: [
          ['Barbell Bench Press', '4', '6-8', 'RPE 8', '2-3 min'], ['Weighted Pull-Up', '4', '6-8', 'RPE 8', '2-3 min'],
          ['Seated DB Shoulder Press', '3', '8-10', '', '90 s'], ['Chest-Supported Row', '3', '10-12', '', '90 s'],
          ['Cable Curl / Rope Pushdown superset', '3', '12-15', '', '60 s']] },
        { name: 'Day 2: Zone 2 Cardio + Core', type: 'cardio', ex: [
          ['Incline walk or bike (Zone 2)', '1', '40 min', 'HR 130-145', ''], ['Hanging Knee Raise', '3', '12-15', '', '60 s'],
          ['Plank', '3', '45 s', '', '45 s']] },
        { name: 'Day 3: Lower Body Strength', type: 'lift', ex: [
          ['Back Squat', '4', '5-7', 'RPE 8', '3 min'], ['Romanian Deadlift', '3', '8-10', '', '2 min'],
          ['Walking Lunge', '3', '10/leg', '', '90 s'], ['Leg Curl', '3', '12-15', '', '60 s'], ['Standing Calf Raise', '4', '12-15', '', '60 s']] },
        { name: 'Day 4: Conditioning Intervals', type: 'cardio', ex: [
          ['Rower or Assault Bike intervals', '10', '30 s hard / 90 s easy', '', ''], ['Easy cooldown', '1', '10 min', '', '']] },
        { name: 'Day 5: Full Body Hypertrophy', type: 'lift', ex: [
          ['Trap Bar Deadlift', '3', '6-8', 'RPE 7-8', '2-3 min'], ['Incline DB Press', '3', '8-12', '', '90 s'],
          ['Lat Pulldown', '3', '10-12', '', '90 s'], ['Bulgarian Split Squat', '3', '8-10/leg', '', '90 s'],
          ['Lateral Raise', '3', '15-20', '', '45 s']] },
        { name: 'Day 6: Rest / 8-10k steps', type: 'rest', ex: [] },
        { name: 'Day 7: Rest / mobility', type: 'rest', ex: [['Mobility flow', '1', '15-20 min', '', '']] },
      ]);
    targets(amari, { calories: 2500, protein: 180, carbs: 285, fat: 70, water_oz: 100, status: 'draft',
      notes: 'DRAFT targets for a moderate deficit. Review and activate.' });
    msg(coach, amari, 'Welcome to Pantheon, Amari! Your Fat-Loss Phase 1 plan is being finalized. Log your meals and journal daily, and send your first check-in with photos this week.', 30);

    // ---- EXAMPLE clients ----
    const maya = insertUser({ email: 'maya@pantheon.example', password: seedPassword('SEED_MAYA_PASSWORD', 'maya'),
      role: 'client', name: 'Maya (Example)', coach_id: coach, is_example: 1 });
    profile(maya, { age: 31, sex: 'Female', height_in: 65, start_weight: 158, start_body_fat: 29,
      goal_summary: 'EXAMPLE CLIENT. Recomp: lose fat, build glutes and upper-body strength.', training_schedule: '4 days a week',
      experience: 'Intermediate', injuries: 'Old left ankle sprain', occupation: 'Nurse (12 h shifts)', sleep: '6-7 h',
      stress: 'Moderate', preferences: 'Mostly plant-forward', status: 'active', coach_notes: 'Example data for demo purposes.' });
    [[56, 158, 29], [42, 156.4, 28.2], [28, 154.8, 27.3], [14, 153.6, 26.6], [0, 152.2, 25.9]].forEach(([d, w, b]) => measure(maya, d, w, b));
    goal(maya, { title: 'Reach 24% body fat', metric: 'body_fat', unit: '%', start: 29, target: 24, current: 25.9 });
    goal(maya, { title: 'Hip thrust 225 lb x 5', metric: 'hip_thrust', unit: 'lb', start: 135, target: 225, current: 185, direction: 'increase' });
    program(maya, 'Glute & Upper Strength Block', 'EXAMPLE program.', 'active', [
      { name: 'Lower A', type: 'lift', ex: [['Hip Thrust', '4', '6-8', '185 lb', '2 min'], ['Goblet Squat', '3', '10', '50 lb', '90 s']] },
      { name: 'Upper A', type: 'lift', ex: [['DB Bench', '4', '8', '35 lb', '90 s'], ['Cable Row', '3', '12', '', '60 s']] },
      { name: 'Lower B', type: 'lift', ex: [['RDL', '4', '8', '115 lb', '2 min'], ['Step-Up', '3', '10/leg', '', '60 s']] },
      { name: 'Upper B + Cardio', type: 'lift', ex: [['Assisted Pull-Up', '4', '6-8', '', '90 s'], ['Zone 2 Bike', '1', '20 min', '', '']] }]);
    targets(maya, { calories: 1850, protein: 140, carbs: 190, fat: 60, water_oz: 90 });
    [['Breakfast', 'Greek yogurt + berries + granola', 380, 28, 48, 8], ['Lunch', 'Tofu grain bowl', 610, 35, 70, 20]]
      .forEach(([meal, food, c, p, cb, f]) => db.prepare('INSERT INTO food_logs (client_id, date, meal, food, calories, protein, carbs, fat) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run(maya, isoDaysAgo(0), meal, food, c, p, cb, f));
    db.prepare('INSERT INTO water_logs (client_id, date, oz) VALUES (?, ?, ?)').run(maya, isoDaysAgo(0), 48);
    db.prepare(`INSERT INTO checkins (client_id, date, weight, body_fat, energy, sleep, adherence, wins, struggles, coach_feedback)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(maya, isoDaysAgo(0), 152.2, 25.9, 4, 3, 90, 'Hit 185 on hip thrust!', 'Night shifts wreck my sleep',
      'Huge PR, Maya. Let us anchor a sleep routine on shift weeks.');
    db.prepare(`INSERT INTO journal_entries (client_id, date, mood, energy, sleep_hours, soreness, workout_done, workout_notes, body)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(maya, isoDaysAgo(1), 4, 4, 6.5, 2, 1, 'Lower A, felt strong', 'Good day overall. Meal prepped for the week.');
    msg(maya, coach, 'Can I swap Lower B to Saturday this week?', 120);
    msg(coach, maya, 'Yes, no problem. Keep at least one rest day between lower sessions.', 90);

    const marcus = insertUser({ email: 'marcus@pantheon.example', password: seedPassword('SEED_MARCUS_PASSWORD', 'marcus'),
      role: 'client', name: 'Marcus (Example)', coach_id: coach, is_example: 1 });
    profile(marcus, { age: 42, sex: 'Male', height_in: 71, start_weight: 236, start_body_fat: 31,
      goal_summary: 'EXAMPLE CLIENT. Lose 30 lb and get off blood-pressure meds.', training_schedule: '3 days a week',
      experience: 'Beginner', injuries: 'Lower-back tightness', medical: 'Hypertension (medicated)', occupation: 'Sales manager',
      status: 'active', coach_notes: 'Example data for demo purposes.' });
    [[63, 236, 31], [49, 232, 30.2], [35, 229.5, 29.6], [21, 226, 28.9], [7, 223.8, 28.3]].forEach(([d, w, b]) => measure(marcus, d, w, b));
    goal(marcus, { title: 'Bodyweight 206 lb', metric: 'weight', unit: 'lb', start: 236, target: 206, current: 223.8 });
    program(marcus, 'Foundations 3x', 'EXAMPLE program.', 'active', [
      { name: 'Full Body A', type: 'lift', ex: [['Leg Press', '3', '10', '', '90 s'], ['Machine Chest Press', '3', '10', '', '90 s']] },
      { name: 'Full Body B', type: 'lift', ex: [['Trap Bar Deadlift', '3', '8', '', '2 min'], ['Lat Pulldown', '3', '10', '', '90 s']] },
      { name: 'Walk + Core', type: 'cardio', ex: [['Brisk walk', '1', '45 min', '', ''], ['Dead Bug', '3', '10/side', '', '45 s']] }]);
    targets(marcus, { calories: 2200, protein: 190, carbs: 200, fat: 70, water_oz: 110 });
    msg(marcus, coach, 'Down another 2 lb this week!', 300);

    const priya = insertUser({ email: 'priya@pantheon.example', password: seedPassword('SEED_PRIYA_PASSWORD', 'priya'),
      role: 'client', name: 'Priya (Example)', coach_id: coach, is_example: 1 });
    profile(priya, { age: 24, sex: 'Female', height_in: 63, start_weight: 121, start_body_fat: 21,
      goal_summary: 'EXAMPLE CLIENT. Gain strength and 6 lb of lean mass for powerlifting.', training_schedule: '4 days a week',
      experience: 'Advanced', occupation: 'Grad student', status: 'active', coach_notes: 'Example data for demo purposes.' });
    [[56, 121, 21], [35, 123, 21.2], [14, 124.6, 21.4], [0, 125.8, 21.5]].forEach(([d, w, b]) => measure(priya, d, w, b));
    goal(priya, { title: 'Squat 225 lb', metric: 'squat', unit: 'lb', start: 185, target: 225, current: 205, direction: 'increase' });
    goal(priya, { title: 'Bodyweight 127 lb', metric: 'weight', unit: 'lb', start: 121, target: 127, current: 125.8, direction: 'increase' });
    program(priya, 'Powerlifting Prep', 'EXAMPLE program.', 'active', [
      { name: 'Squat Day', type: 'lift', ex: [['Back Squat', '5', '3', '85%', '3 min']] },
      { name: 'Bench Day', type: 'lift', ex: [['Bench Press', '5', '3', '82%', '3 min']] },
      { name: 'Deadlift Day', type: 'lift', ex: [['Deadlift', '4', '2', '87%', '3-4 min']] },
      { name: 'Accessory Day', type: 'lift', ex: [['Pause Squat', '3', '5', '70%', '2 min']] }]);
    targets(priya, { calories: 2300, protein: 135, carbs: 290, fat: 70, water_oz: 85 });

    db.exec('COMMIT');
    console.log('[seed] Seeded coach (Professor), Amari, and EXAMPLE clients Maya, Marcus, Priya.');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}

function seedIfEmpty() {
  const n = db.prepare('SELECT COUNT(*) n FROM users').get().n;
  if (n === 0) seed();
  return n === 0;
}

function resetAndSeed() {
  db.exec('PRAGMA foreign_keys = OFF');
  for (const t of ['checkin_photos', 'checkins', 'journal_entries', 'messages', 'water_logs', 'food_logs', 'nutrition_targets',
    'exercises', 'program_days', 'programs', 'measurements', 'goals', 'profiles', 'sessions', 'users']) db.exec(`DELETE FROM ${t}`);
  db.exec("DELETE FROM sqlite_sequence");
  db.exec('PRAGMA foreign_keys = ON');
  for (const f of fs.readdirSync(S.UPLOAD_DIR)) fs.rmSync(path.join(S.UPLOAD_DIR, f), { force: true });
  seed();
}

module.exports = { seedIfEmpty, resetAndSeed, DEV_PASSWORDS };

if (require.main === module) {
  if (process.argv.includes('--reset')) resetAndSeed(); else if (!seedIfEmpty()) console.log('[seed] Database already has data; nothing to do. Use --reset to wipe and re-seed.');
}
