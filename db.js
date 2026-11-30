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

module.exports = { db, DB_PATH };
