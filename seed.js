'use strict';
// Seeds the database with the coach (Professor) and Amari.
// - On server start, seedIfEmpty() runs and only seeds when there are no users. Existing data is never touched.
// - `npm run seed` (node seed.js --reset) WIPES all data and re-seeds. Do not run it against production data.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { db } = require('./db');
const S = require('./services');

const PROD = process.env.NODE_ENV === 'production';
const COACH_EMAIL = 'kiel@pantheonfitness.net';
const LEGACY_COACH_EMAIL = 'coach@pantheon.example';
const DEV_PASSWORDS = { coach: 'Apollo2020' };

function seedPassword(envKey, devKey) {
  if (process.env[envKey]) return process.env[envKey];
  if (!PROD) return DEV_PASSWORDS[devKey];
  console.warn(`[seed] ${envKey} is not set; that login gets an unguessable random password and stays locked until it is reset.`);
  return crypto.randomBytes(24).toString('base64url');
}

const isoDaysAgo = (n) => new Date(Date.now() - n * 864e5).toISOString().slice(0, 10);

function insertUser({ email, password, role, name, display_name = null, coach_id = null, username = null }) {
  const info = db.prepare('INSERT INTO users (email, password_hash, role, name, display_name, coach_id, username) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(email, password ? S.hashPassword(password) : null, role, name, display_name, coach_id, username);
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
    const coach = insertUser({ email: COACH_EMAIL, password: seedPassword('SEED_COACH_PASSWORD', 'coach'),
      role: 'coach', name: 'Pantheon Fitness Coach', display_name: 'Professor' });

    // ---- Amari: first real client (no login until the coach sets one, or SEED_AMARI_PASSWORD is provided) ----
    const amari = insertUser({ email: 'amari@pantheon.example', password: process.env.SEED_AMARI_PASSWORD || null,
      role: 'client', name: 'Amari', coach_id: coach, username: 'THEGOAT' });
    profile(amari, {
      age: 22, sex: 'Male', start_weight: 200, start_body_fat: 20,
      goal_summary: 'Get under 10% body fat while keeping as much muscle as possible.',
      training_schedule: '5 days a week, alternating weight lifting and cardio.',
      experience: 'Trains consistently 5x a week.',
      motivation: 'Get lean: under 10% body fat.',
      status: 'active',
      coach_notes: 'Comped test client. Program and nutrition targets are DRAFTS for Professor to review before activating.',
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

    db.exec('COMMIT');
    console.log('[seed] Seeded coach (Professor) and Amari.');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}

// Removes the retired demo clients from databases seeded by earlier versions. Safe to run on every start.
const RETIRED_DEMO_EMAILS = ['maya@pantheon.example', 'marcus@pantheon.example', 'priya@pantheon.example'];
function removeRetiredDemoClients() {
  const rows = db.prepare(`SELECT id, email FROM users WHERE role = 'client'
    AND (is_example = 1 OR lower(email) IN (${RETIRED_DEMO_EMAILS.map(() => '?').join(', ')}))`).all(...RETIRED_DEMO_EMAILS);
  for (const r of rows) {
    const photos = db.prepare('SELECT cp.filename FROM checkin_photos cp JOIN checkins c ON c.id = cp.checkin_id WHERE c.client_id = ?').all(r.id);
    for (const p of photos) fs.rmSync(path.join(S.UPLOAD_DIR, p.filename), { force: true });
    const videos = db.prepare('SELECT filename FROM form_checks WHERE client_id = ?').all(r.id);
    for (const v of videos) fs.rmSync(path.join(S.UPLOAD_DIR, v.filename), { force: true });
    db.prepare('DELETE FROM users WHERE id = ?').run(r.id);
  }
  if (rows.length) console.log(`[seed] Removed ${rows.length} retired demo client(s).`);
  return rows.length;
}

function seedIfEmpty() {
  const n = db.prepare('SELECT COUNT(*) n FROM users').get().n;
  if (n === 0) seed();
  return n === 0;
}

/** Rename the seeded coach login on existing databases that still use the old example address. */
function migrateCoachEmail() {
  const prev = db.prepare("SELECT id, email FROM users WHERE lower(email) = lower(?) AND role = 'coach'").get(LEGACY_COACH_EMAIL);
  if (!prev) return 0;
  const taken = db.prepare('SELECT id FROM users WHERE lower(email) = lower(?)').get(COACH_EMAIL);
  if (taken) {
    console.warn(`[seed] Coach email was not renamed: ${COACH_EMAIL} is already in use`);
    return 0;
  }
  db.prepare('UPDATE users SET email = ? WHERE id = ?').run(COACH_EMAIL, prev.id);
  console.log(`[seed] Renamed coach login from ${prev.email} to ${COACH_EMAIL}`);
  return 1;
}

function resetAndSeed() {
  db.exec('PRAGMA foreign_keys = OFF');
  for (const t of ['trophy_awards', 'workout_sets', 'workouts', 'habit_logs', 'habits', 'meta', 'form_check_comments', 'form_checks', 'checkin_photos', 'checkins', 'journal_entries', 'messages', 'water_logs', 'food_logs', 'nutrition_targets',
    'exercises', 'program_days', 'programs', 'measurements', 'goals', 'profiles', 'sessions', 'users']) db.exec(`DELETE FROM ${t}`);
  db.exec("DELETE FROM sqlite_sequence");
  db.exec('PRAGMA foreign_keys = ON');
  for (const f of fs.readdirSync(S.UPLOAD_DIR)) fs.rmSync(path.join(S.UPLOAD_DIR, f), { force: true });
  seed();
  require('./features').seedAmariHabits();
}

module.exports = { seedIfEmpty, resetAndSeed, removeRetiredDemoClients, migrateCoachEmail, COACH_EMAIL, LEGACY_COACH_EMAIL, DEV_PASSWORDS };

if (require.main === module) {
  removeRetiredDemoClients();
  migrateCoachEmail();
  if (process.argv.includes('--reset')) resetAndSeed(); else if (seedIfEmpty()) require('./features').seedAmariHabits(); else console.log('[seed] Database already has data; nothing to do. Use --reset to wipe and re-seed.');
}
