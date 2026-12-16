'use strict';
// SQLite storage using Node's built-in node:sqlite module.
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const DB_PATH = process.env.DB_PATH || path.join(__dirname, 'data', 'pantheon.db');
fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });

const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT UNIQUE NOT NULL,
  password_hash TEXT,
  role TEXT NOT NULL CHECK (role IN ('coach','client')),
  name TEXT NOT NULL,
  display_name TEXT,
  coach_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  is_example INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS profiles (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  age INTEGER, sex TEXT, height_in REAL,
  start_weight REAL, start_body_fat REAL,
  goal_summary TEXT, training_schedule TEXT, experience TEXT,
  injuries TEXT, medical TEXT, occupation TEXT,
  sleep TEXT, stress TEXT, preferences TEXT, motivation TEXT,
  phone TEXT, status TEXT DEFAULT 'active',
  coach_notes TEXT,
  updated_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS goals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  client_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL, metric TEXT, unit TEXT,
  start_value REAL, target_value REAL, current_value REAL,
  direction TEXT DEFAULT 'decrease',
  due_date TEXT, status TEXT DEFAULT 'active',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS measurements (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  client_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  date TEXT NOT NULL, weight REAL, body_fat REAL,
  waist REAL, chest REAL, hips REAL, arms REAL, thighs REAL,
  notes TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS programs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  client_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL, description TEXT,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','active','archived')),
  start_date TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS program_days (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  program_id INTEGER NOT NULL REFERENCES programs(id) ON DELETE CASCADE,
  day_order INTEGER NOT NULL, name TEXT NOT NULL,
  type TEXT DEFAULT 'lift', notes TEXT
);
CREATE TABLE IF NOT EXISTS exercises (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  day_id INTEGER NOT NULL REFERENCES program_days(id) ON DELETE CASCADE,
  ord INTEGER NOT NULL, name TEXT NOT NULL,
  sets TEXT, reps TEXT, load TEXT, rest TEXT, notes TEXT
);
CREATE TABLE IF NOT EXISTS nutrition_targets (
  client_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  calories INTEGER, protein INTEGER, carbs INTEGER, fat INTEGER, water_oz INTEGER,
  notes TEXT, status TEXT DEFAULT 'draft',
  updated_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS food_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  client_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  date TEXT NOT NULL, meal TEXT, food TEXT NOT NULL,
  calories REAL DEFAULT 0, protein REAL DEFAULT 0, carbs REAL DEFAULT 0, fat REAL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS water_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  client_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  date TEXT NOT NULL, oz REAL NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sender_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  recipient_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body TEXT NOT NULL,
  read_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS checkins (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  client_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  date TEXT NOT NULL, weight REAL, body_fat REAL,
  energy INTEGER, sleep INTEGER, adherence INTEGER,
  wins TEXT, struggles TEXT, notes TEXT,
  coach_feedback TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS checkin_photos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  checkin_id INTEGER NOT NULL REFERENCES checkins(id) ON DELETE CASCADE,
  filename TEXT NOT NULL, mime TEXT NOT NULL, pose TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS journal_entries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  client_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  date TEXT NOT NULL,
  mood INTEGER, energy INTEGER, sleep_hours REAL, soreness INTEGER,
  workout_done INTEGER DEFAULT 0, workout_notes TEXT, body TEXT,
  coach_comment TEXT,
  updated_at TEXT DEFAULT (datetime('now')),
  UNIQUE (client_id, date)
);
CREATE INDEX IF NOT EXISTS idx_meas_client ON measurements(client_id, date);
CREATE INDEX IF NOT EXISTS idx_food_client ON food_logs(client_id, date);
CREATE INDEX IF NOT EXISTS idx_msg_pair ON messages(sender_id, recipient_id);
`);

// ---------- migrations (safe to run on every start, on new and existing databases) ----------
function hasColumn(table, col) {
  return db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === col);
}
function addColumn(table, col, def) {
  if (!hasColumn(table, col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`);
}
// v2: member sign-up (pending / active / declined accounts)
addColumn('users', 'status', "TEXT NOT NULL DEFAULT 'active'");
addColumn('users', 'applied_at', 'TEXT');
addColumn('users', 'reviewed_at', 'TEXT');
addColumn('profiles', 'days_available', 'INTEGER');
// v3: intake form and waiver at sign-up
addColumn('profiles', 'training_history', 'TEXT');
addColumn('profiles', 'equipment', 'TEXT');
addColumn('profiles', 'parq', 'TEXT');          // JSON: { answers: {key: bool}, flagged: bool }
addColumn('profiles', 'waiver_name', 'TEXT');
addColumn('profiles', 'waiver_signed_at', 'TEXT');
addColumn('profiles', 'waiver_version', 'TEXT');
// v4: how the member heard about us (join form + referral partner links)
addColumn('profiles', 'source', 'TEXT');
addColumn('profiles', 'source_detail', 'TEXT');
addColumn('profiles', 'ref_code', 'TEXT');
// v5: optional username so a client can sign in without typing their email
addColumn('users', 'username', 'TEXT');
// Weekly schedule. program_days.weekdays = JSON array of weekday numbers (0 = Sun ... 6 = Sat), NULL = no schedule.
addColumn('program_days', 'weekdays', 'TEXT');
db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_users_username_lower ON users(lower(username)) WHERE username IS NOT NULL`);
// v6: weekly check-in review + optional sleep hours; form-check videos
addColumn('checkins', 'reviewed_at', 'TEXT');
addColumn('checkins', 'sleep_hours', 'REAL');
db.exec(`
CREATE TABLE IF NOT EXISTS form_checks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  client_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  exercise_id TEXT,
  exercise_name TEXT,
  notes TEXT,
  filename TEXT NOT NULL,
  mime TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  duration_sec REAL,
  coach_reply TEXT,
  reviewed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS form_check_comments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  form_check_id INTEGER NOT NULL REFERENCES form_checks(id) ON DELETE CASCADE,
  coach_id INTEGER NOT NULL REFERENCES users(id),
  at_sec REAL NOT NULL,
  body TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_checkins_coach ON checkins(reviewed_at, created_at);
CREATE INDEX IF NOT EXISTS idx_form_checks_client ON form_checks(client_id, created_at);
CREATE INDEX IF NOT EXISTS idx_form_checks_review ON form_checks(reviewed_at, created_at);
CREATE INDEX IF NOT EXISTS idx_form_check_comments ON form_check_comments(form_check_id, at_sec);
`);

// v7: Form Forge (beta) analysis of a form-check clip. Coach-only; drafts never reach a client until the coach accepts them.
db.exec(`
CREATE TABLE IF NOT EXISTS form_check_analyses (
  form_check_id INTEGER PRIMARY KEY REFERENCES form_checks(id) ON DELETE CASCADE,
  exercise_id TEXT NOT NULL,
  headline TEXT,
  tool_version TEXT,
  summary_json TEXT NOT NULL,
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS form_check_drafts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  form_check_id INTEGER NOT NULL REFERENCES form_checks(id) ON DELETE CASCADE,
  at_sec REAL NOT NULL,
  rep INTEGER,
  severity TEXT,
  text TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','accepted','dismissed')),
  comment_id INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_form_check_drafts ON form_check_drafts(form_check_id, status, at_sec);
`);


db.exec(`
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
-- v2: daily habits
CREATE TABLE IF NOT EXISTS habits (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  client_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL, target REAL, unit TEXT,
  ord INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1,
  start_date TEXT NOT NULL DEFAULT (date('now')),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS habit_logs (
  habit_id INTEGER NOT NULL REFERENCES habits(id) ON DELETE CASCADE,
  client_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  date TEXT NOT NULL,
  done INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (habit_id, date)
);
CREATE INDEX IF NOT EXISTS idx_habit_logs_client ON habit_logs(client_id, date);
-- v2: workout logger
CREATE TABLE IF NOT EXISTS workouts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  client_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  program_day_id INTEGER,
  started_at TEXT NOT NULL, finished_at TEXT NOT NULL,
  duration_sec INTEGER, total_volume REAL DEFAULT 0, total_sets INTEGER DEFAULT 0, pr_count INTEGER DEFAULT 0,
  notes TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS workout_sets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  workout_id INTEGER NOT NULL REFERENCES workouts(id) ON DELETE CASCADE,
  client_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  exercise TEXT NOT NULL, ex_type TEXT NOT NULL DEFAULT 'strength',
  ex_order INTEGER NOT NULL, set_order INTEGER NOT NULL,
  weight REAL, reps INTEGER, duration_sec INTEGER, distance REAL,
  done INTEGER NOT NULL DEFAULT 1,
  e1rm REAL, is_pr INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_wsets_client_ex ON workout_sets(client_id, exercise);
CREATE INDEX IF NOT EXISTS idx_workouts_client ON workouts(client_id, finished_at);
CREATE TABLE IF NOT EXISTS trophy_awards (
  client_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  trophy_key TEXT NOT NULL, tier TEXT NOT NULL,
  earned_at TEXT NOT NULL DEFAULT (datetime('now')), seen_at TEXT,
  PRIMARY KEY (client_id, trophy_key, tier)
);
`);

// v8: Daily Log (one entry per client per day), step-ups ("moved up a step"), profile health form, pain alerts
db.exec(`
CREATE TABLE IF NOT EXISTS daily_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  client_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  date TEXT NOT NULL,
  strength INTEGER NOT NULL DEFAULT 0,
  pilates INTEGER NOT NULL DEFAULT 0, pilates_min INTEGER, pilates_effort INTEGER,
  other_class INTEGER NOT NULL DEFAULT 0, other_min INTEGER, other_effort INTEGER,
  rest INTEGER NOT NULL DEFAULT 0,
  water_hit INTEGER, protein_hit INTEGER,
  sleep_hours REAL, energy INTEGER, soreness INTEGER,
  pain INTEGER NOT NULL DEFAULT 0, pain_where TEXT, pain_ack_at TEXT,
  note TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (client_id, date)
);
CREATE TABLE IF NOT EXISTS step_ups (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  client_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  date TEXT NOT NULL,
  exercise TEXT NOT NULL,
  from_version TEXT, to_version TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_daily_logs_client ON daily_logs(client_id, date);
CREATE INDEX IF NOT EXISTS idx_daily_logs_pain ON daily_logs(pain, pain_ack_at);
CREATE INDEX IF NOT EXISTS idx_step_ups_client ON step_ups(client_id, date);
`);
// Health form from the profile reuses profiles.parq / waiver_* (same as sign-up); remember where it was completed.
addColumn('profiles', 'health_form_source', 'TEXT');
// Hidden test clients (e.g. for the Apollo assistant end-to-end test): kept out of coach lists, counts and tallies.
addColumn('users', 'is_test', 'INTEGER DEFAULT 0');
// Ask Apollo intro card: set once the client dismisses it or taps Try it (stored server-side, works across devices).
addColumn('users', 'apollo_intro_seen_at', 'TEXT');
// Chat photos (e.g. meal photos for Apollo). Stored as private files in UPLOAD_DIR on the persistent disk; never served publicly.
addColumn('messages', 'image_filename', 'TEXT');
addColumn('messages', 'image_mime', 'TEXT');
addColumn('messages', 'image_bytes', 'INTEGER');

// Macro tracker (2026-12-16): who logged a food entry ('client', 'coach' or 'apollo'; NULL on older rows) and the chat
// message an Apollo entry came from (e.g. a meal photo). Additive; existing rows are untouched.
addColumn('food_logs', 'logged_by', 'TEXT');
addColumn('food_logs', 'source_message_id', 'INTEGER');
addColumn('food_logs', 'updated_at', 'TEXT');

module.exports = { db, DB_PATH };
