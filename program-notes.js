'use strict';
// Program-day workout sheets (2026-12-16): in the client's My Program, each program day gets a simple two-column table
// (exercise | what I did), like a notes-app table. One sheet per client, per program day, per date, so each session is
// its own sheet and earlier sessions stay in the history.
// Program days are rewritten (deleted and re-inserted) whenever the coach saves a program, so sheets are keyed by the
// program plus the day's position (day_order) and keep a snapshot of the day's name. program_day_id records the day id
// at the time of writing.
const { db } = require('./db');
const S = require('./services');
const { serverToday, addDays } = require('./dates');

const { HttpError } = S;
const bad = (m) => new HttpError(400, m);
const forbidden = () => new HttpError(403, 'Not allowed');
const notFound = (m) => new HttpError(404, m);
const MAX_ROWS = 60;
const MAX_CELL = 300;

db.exec(`
CREATE TABLE IF NOT EXISTS program_day_sheets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  client_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  program_id INTEGER NOT NULL REFERENCES programs(id) ON DELETE CASCADE,
  program_day_id INTEGER,
  day_order INTEGER NOT NULL,
  day_name TEXT,
  date TEXT NOT NULL,
  rows TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT,
  UNIQUE (client_id, program_id, day_order, date)
);
CREATE INDEX IF NOT EXISTS idx_program_day_sheets_client ON program_day_sheets(client_id, date);
`);

function validDate(d) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(d || ''))) return false;
  const t = new Date(d + 'T00:00:00Z');
  return !isNaN(t) && t.toISOString().slice(0, 10) === d;
}
function sheetDate(v, fallback) {
  if (v === '' || v === null || v === undefined) return fallback;
  if (!validDate(v)) throw bad('Date must be YYYY-MM-DD');
  // Allow one day ahead of New York for clients whose device is already on the next day.
  if (v > addDays(serverToday(), 1)) throw bad('Date cannot be in the future');
  return v;
}
function cell(v, what) {
  if (v === null || v === undefined) return '';
  if (typeof v !== 'string' && typeof v !== 'number') throw bad(what + ' must be text');
  const s = String(v).replace(/\r\n?/g, '\n').trim();
  if (s.length > MAX_CELL) throw bad(what + ' is too long (max ' + MAX_CELL + ' characters)');
  return s;
}
/** Rows: array of { exercise, done } (or [exercise, done]). Fully blank rows are dropped. */
function sheetRows(v) {
  if (!Array.isArray(v)) throw bad('rows must be a list');
  if (v.length > MAX_ROWS) throw bad('A sheet can have at most ' + MAX_ROWS + ' rows');
  const out = [];
  for (const r of v) {
    let ex, done;
    if (Array.isArray(r)) { [ex, done] = r; }
    else if (r && typeof r === 'object') { ex = r.exercise ?? r.name; done = r.done ?? r.result; }
    else if (typeof r === 'string') { ex = r; done = ''; }
    else throw bad('Each row must have an exercise and what you did');
    const row = { exercise: cell(ex, 'Exercise'), done: cell(done, '"What I did"') };
    out.push(row); // blank rows are kept so a client can add an empty row and fill it in later
  }
  return out;
}

function dayWithProgram(dayId) {
  const d = db.prepare('SELECT d.id, d.program_id, d.day_order, d.name, p.client_id, p.status FROM program_days d JOIN programs p ON p.id = d.program_id WHERE d.id = ?')
    .get(Number(dayId));
  if (!d) throw notFound('Program day not found');
  return d;
}
/** Clients may only write sheets on days of their own active program. */
function writableDay(user, dayId) {
  if (user.role !== 'client') throw forbidden();
  const d = dayWithProgram(dayId);
  if (d.client_id !== user.id || d.status !== 'active') throw notFound('Program day not found');
  S.assertClientAccess(user, d.client_id);
  return d;
}
function ownSheet(user, id) {
  if (user.role !== 'client') throw forbidden();
  const s = db.prepare('SELECT * FROM program_day_sheets WHERE id = ?').get(Number(id));
  if (!s || s.client_id !== user.id) throw notFound('Sheet not found');
  return s;
}

const SELECT = 'SELECT s.*, p.name AS program_name, p.status AS program_status FROM program_day_sheets s JOIN programs p ON p.id = s.program_id';
function sheetOut(s) {
  const cur = db.prepare('SELECT id, name FROM program_days WHERE program_id = ? AND day_order = ?').get(s.program_id, s.day_order);
  let rows = [];
  try { rows = JSON.parse(s.rows) || []; } catch { rows = []; }
  return {
    id: s.id, client_id: s.client_id, program_id: s.program_id, program_name: s.program_name, program_status: s.program_status,
    program_day_id: cur ? cur.id : null, day_order: s.day_order, day_name: cur ? cur.name : s.day_name, day_removed: !cur,
    date: s.date, rows, created_at: s.created_at, updated_at: s.updated_at ?? null,
    coach_reaction: s.coach_reaction ?? null, coach_comment: s.coach_comment ?? null, coach_feedback_at: s.coach_feedback_at ?? null,
  };
}

// ---------- Coach reactions and comments on client sheets (2026-12-16) ----------
// Professor can react (one emoji) and leave a short comment on each of a client's sheets. Clients see them, labeled with
// the coach's display name. Additive columns; existing sheets are untouched.
function addSheetColumn(col, def) {
  if (!db.prepare('PRAGMA table_info(program_day_sheets)').all().some((c) => c.name === col)) db.exec('ALTER TABLE program_day_sheets ADD COLUMN ' + col + ' ' + def);
}
addSheetColumn('coach_reaction', 'TEXT');
addSheetColumn('coach_comment', 'TEXT');
addSheetColumn('coach_feedback_at', 'TEXT');
const REACTIONS = ['\u{1F525}', '\u{1F4AA}', '\u{1F451}'];
const MAX_COMMENT = 300;

function coachNameFor(clientId) {
  const c = db.prepare('SELECT coach_id FROM users WHERE id = ?').get(clientId);
  const coach = c && c.coach_id ? db.prepare('SELECT name, display_name FROM users WHERE id = ?').get(c.coach_id) : null;
  return coach ? (coach.display_name || coach.name) : 'Professor';
}

const getOut = (id) => sheetOut(db.prepare(SELECT + ' WHERE s.id = ?').get(id));

/** GET /api/clients/:id/program-sheets  (client: own sheets on the active program; coach: all of the client's sheets) */
function listSheets(user, clientId) {
  const c = S.assertClientAccess(user, clientId);
  const sql = SELECT + ' WHERE s.client_id = ?' + (user.role === 'client' ? " AND p.status = 'active'" : '') + ' ORDER BY s.date DESC, s.id DESC';
  return { today: serverToday(), max_rows: MAX_ROWS, max_cell: MAX_CELL, coach_name: coachNameFor(c.id), reactions: REACTIONS, sheets: db.prepare(sql).all(c.id).map(sheetOut) };
}

/** PUT /api/program-days/:dayId/sheets  { date?, rows }  creates or replaces the client's sheet for that program day and date. */
function saveDaySheet(user, dayId, b = {}) {
  const d = writableDay(user, dayId);
  b = b || {};
  const date = sheetDate(b.date, serverToday());
  const rows = JSON.stringify(sheetRows(b.rows === undefined ? [] : b.rows));
  const existing = db.prepare('SELECT id FROM program_day_sheets WHERE client_id = ? AND program_id = ? AND day_order = ? AND date = ?')
    .get(d.client_id, d.program_id, d.day_order, date);
  let id;
  if (existing) {
    id = existing.id;
    db.prepare("UPDATE program_day_sheets SET rows = ?, program_day_id = ?, day_name = ?, updated_at = datetime('now') WHERE id = ?").run(rows, d.id, d.name, id);
  } else {
    id = Number(db.prepare('INSERT INTO program_day_sheets (client_id, program_id, program_day_id, day_order, day_name, date, rows) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(d.client_id, d.program_id, d.id, d.day_order, d.name, date, rows).lastInsertRowid);
  }
  return { sheet: getOut(id), created: !existing };
}

/** PUT /api/program-sheets/:sid  { rows?, date? }  edit one of the client's own sheets (moving it to a date needs that date free). */
function updateSheet(user, id, b = {}) {
  const s = ownSheet(user, id);
  b = b || {};
  const rows = 'rows' in b ? JSON.stringify(sheetRows(b.rows)) : s.rows;
  const date = 'date' in b ? sheetDate(b.date, s.date) : s.date;
  if (date !== s.date) {
    const clash = db.prepare('SELECT id FROM program_day_sheets WHERE client_id = ? AND program_id = ? AND day_order = ? AND date = ? AND id <> ?')
      .get(s.client_id, s.program_id, s.day_order, date, s.id);
    if (clash) throw new HttpError(409, 'There is already a sheet for that program day on that date');
  }
  db.prepare("UPDATE program_day_sheets SET rows = ?, date = ?, updated_at = datetime('now') WHERE id = ?").run(rows, date, s.id);
  return getOut(s.id);
}

/** DELETE /api/program-sheets/:sid  delete one of the client's own sheets. */
function deleteSheet(user, id) {
  const s = ownSheet(user, id);
  db.prepare('DELETE FROM program_day_sheets WHERE id = ?').run(s.id);
  return { ok: true };
}


/** PUT /api/program-sheets/:sid/feedback  { reaction?, comment? }  coach only. Send null or '' to clear a field. */
function setSheetFeedback(user, id, b = {}) {
  if (!user || user.role !== 'coach') throw forbidden();
  const s = db.prepare('SELECT * FROM program_day_sheets WHERE id = ?').get(Number(id));
  if (!s) throw notFound('Sheet not found');
  S.assertClientAccess(user, s.client_id);
  b = b || {};
  let reaction = s.coach_reaction ?? null;
  let comment = s.coach_comment ?? null;
  if ('reaction' in b) {
    const x = b.reaction === null || b.reaction === undefined ? '' : String(b.reaction).trim();
    if (x && !REACTIONS.includes(x)) throw bad('Reaction must be one of: ' + REACTIONS.join(' '));
    reaction = x || null;
  }
  if ('comment' in b) {
    if (b.comment !== null && b.comment !== undefined && typeof b.comment !== 'string') throw bad('Comment must be text');
    const c = String(b.comment ?? '').replace(/\r\n?/g, '\n').trim();
    if (c.length > MAX_COMMENT) throw bad('Comment is too long (max ' + MAX_COMMENT + ' characters)');
    comment = c || null;
  }
  db.prepare("UPDATE program_day_sheets SET coach_reaction = ?, coach_comment = ?, coach_feedback_at = ? WHERE id = ?")
    .run(reaction, comment, reaction || comment ? new Date().toISOString() : null, s.id);
  return getOut(s.id);
}


// ---------- Coach "My Training Log" (2026-12-16) ----------
// The coach keeps his own workout sheets (same two-column Exercise | What I did table), one sheet per date, stored for
// the coach user. Clients cannot read or write these.
db.exec(`
CREATE TABLE IF NOT EXISTS coach_training_sheets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  coach_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  date TEXT NOT NULL,
  title TEXT,
  rows TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT,
  UNIQUE (coach_id, date)
);
`);
function requireCoachUser(user) { if (!user || user.role !== 'coach') throw forbidden(); }
function coachTitle(v) {
  if (v === null || v === undefined) return null;
  if (typeof v !== 'string' && typeof v !== 'number') throw bad('Title must be text');
  const t = String(v).trim();
  if (t.length > 80) throw bad('Title is too long (max 80 characters)');
  return t || null;
}
function coachOut(s) {
  let rows = [];
  try { rows = JSON.parse(s.rows) || []; } catch { rows = []; }
  return { id: s.id, date: s.date, title: s.title ?? null, rows, created_at: s.created_at, updated_at: s.updated_at ?? null };
}
function ownCoachSheet(user, id) {
  requireCoachUser(user);
  const s = db.prepare('SELECT * FROM coach_training_sheets WHERE id = ?').get(Number(id));
  if (!s || s.coach_id !== user.id) throw notFound('Sheet not found');
  return s;
}
/** GET /api/coach/training-sheets */
function listCoachSheets(user) {
  requireCoachUser(user);
  return { today: serverToday(), max_rows: MAX_ROWS, max_cell: MAX_CELL, sheets: db.prepare('SELECT * FROM coach_training_sheets WHERE coach_id = ? ORDER BY date DESC, id DESC').all(user.id).map(coachOut) };
}
/** PUT /api/coach/training-sheets  { date?, title?, rows }  creates or replaces the coach's sheet for that date. */
function saveCoachSheet(user, b = {}) {
  requireCoachUser(user);
  b = b || {};
  const date = sheetDate(b.date, serverToday());
  const rows = JSON.stringify(sheetRows(b.rows === undefined ? [] : b.rows));
  const existing = db.prepare('SELECT * FROM coach_training_sheets WHERE coach_id = ? AND date = ?').get(user.id, date);
  let id;
  if (existing) {
    id = existing.id;
    const title = 'title' in b ? coachTitle(b.title) : existing.title;
    db.prepare("UPDATE coach_training_sheets SET rows = ?, title = ?, updated_at = datetime('now') WHERE id = ?").run(rows, title, id);
  } else {
    id = Number(db.prepare('INSERT INTO coach_training_sheets (coach_id, date, title, rows) VALUES (?, ?, ?, ?)').run(user.id, date, coachTitle(b.title), rows).lastInsertRowid);
  }
  return { sheet: coachOut(db.prepare('SELECT * FROM coach_training_sheets WHERE id = ?').get(id)), created: !existing };
}
/** PUT /api/coach/training-sheets/:sid  { rows?, title?, date? } */
function updateCoachSheet(user, id, b = {}) {
  const s = ownCoachSheet(user, id);
  b = b || {};
  const rows = 'rows' in b ? JSON.stringify(sheetRows(b.rows)) : s.rows;
  const title = 'title' in b ? coachTitle(b.title) : s.title;
  const date = 'date' in b ? sheetDate(b.date, s.date) : s.date;
  if (date !== s.date && db.prepare('SELECT id FROM coach_training_sheets WHERE coach_id = ? AND date = ? AND id <> ?').get(user.id, date, s.id)) {
    throw new HttpError(409, 'There is already a sheet on that date');
  }
  db.prepare("UPDATE coach_training_sheets SET rows = ?, title = ?, date = ?, updated_at = datetime('now') WHERE id = ?").run(rows, title, date, s.id);
  return coachOut(db.prepare('SELECT * FROM coach_training_sheets WHERE id = ?').get(s.id));
}
/** DELETE /api/coach/training-sheets/:sid */
function deleteCoachSheet(user, id) {
  const s = ownCoachSheet(user, id);
  db.prepare('DELETE FROM coach_training_sheets WHERE id = ?').run(s.id);
  return { ok: true };
}

module.exports = { listSheets, saveDaySheet, updateSheet, deleteSheet, listCoachSheets, saveCoachSheet, updateCoachSheet, deleteCoachSheet, setSheetFeedback, MAX_ROWS, MAX_CELL };
