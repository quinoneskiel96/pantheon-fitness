'use strict';
// Business logic and access control for Pantheon Fitness.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { db } = require('./db');
const { serverToday, addDays } = require('./dates');
const Tpl = require('./program-templates');
const R = require('./referral-source');
const media = require('./media');

const UPLOAD_DIR = media.UPLOAD_DIR;
const SESSION_DAYS = 30;

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const bad = (m) => new HttpError(400, m);
const forbidden = () => new HttpError(403, 'Not allowed');
const notFound = (what = 'Not found') => new HttpError(404, what);

// ---------- passwords & sessions ----------
function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `scrypt$${salt}$${hash}`;
}
function verifyPassword(password, stored) {
  if (!stored) return false;
  const [scheme, salt, hash] = stored.split('$');
  if (scheme !== 'scrypt' || !salt || !hash) return false;
  const test = crypto.scryptSync(String(password), salt, 64);
  const real = Buffer.from(hash, 'hex');
  return real.length === test.length && crypto.timingSafeEqual(real, test);
}

function publicUser(u) {
  if (!u) return null;
  return { id: u.id, email: u.email, username: u.username || null, role: u.role, name: u.name,
    display_name: u.display_name || u.name, coach_id: u.coach_id, status: u.status || 'active',
    has_login: !!u.password_hash,
    ...(u.role === 'client' ? { apollo_intro_seen: !!u.apollo_intro_seen_at } : {}) };
}

/** Client marks the one-time Ask Apollo intro as seen. Idempotent; clients only. */
function markApolloIntroSeen(user) {
  if (!user || user.role !== 'client') throw new HttpError(403, 'Only clients can dismiss the Ask Apollo intro');
  db.prepare("UPDATE users SET apollo_intro_seen_at = datetime('now') WHERE id = ? AND apollo_intro_seen_at IS NULL").run(user.id);
  return { ok: true, apollo_intro_seen: true };
}

function login(identifier, password) {
  const ident = String(identifier || '').trim();
  const user = db.prepare(`SELECT * FROM users WHERE lower(email) = lower(?)
    OR (username IS NOT NULL AND lower(username) = lower(?))`).get(ident, ident);
  if (!user || !verifyPassword(password, user.password_hash)) throw new HttpError(401, 'Wrong email, username, or password');
  if (user.status === 'declined') throw new HttpError(403, 'This application was not approved. Contact Pantheon Fitness with any questions.');
  const token = crypto.randomBytes(32).toString('hex');
  const expires = new Date(Date.now() + SESSION_DAYS * 864e5).toISOString();
  db.prepare('INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)').run(token, user.id, expires);
  db.prepare("DELETE FROM sessions WHERE expires_at < ?").run(new Date().toISOString());
  return { token, user: publicUser(user) };
}
function logout(token) { db.prepare('DELETE FROM sessions WHERE token = ?').run(token); }
function userForToken(token) {
  if (!token) return null;
  const row = db.prepare(`SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.token = ? AND s.expires_at > ?`).get(token, new Date().toISOString());
  return row || null;
}
function changePassword(user, current, next) {
  if (!verifyPassword(current, user.password_hash)) throw bad('Current password is wrong');
  if (!next || String(next).length < 8) throw bad('New password must be at least 8 characters');
  db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(next), user.id);
}

// ---------- access control ----------
function getUser(id) { return db.prepare('SELECT * FROM users WHERE id = ?').get(id); }
function requireCoach(user) { if (user.role !== 'coach') throw forbidden(); }
/** Returns the client row if `user` may see client `clientId`, else throws. */
function assertClientAccess(user, clientId) {
  const client = getUser(Number(clientId));
  if (!client || client.role !== 'client') throw notFound('Client not found');
  if ((client.status || 'active') !== 'active') throw notFound('Client not found');
  if (user.role === 'coach' && client.coach_id === user.id) return client;
  if (user.role === 'client' && client.id === user.id) return client;
  throw forbidden();
}
function coachOf(client) { return client.coach_id ? getUser(client.coach_id) : null; }

const num = (v) => (v === '' || v === null || v === undefined || isNaN(Number(v)) ? null : Number(v));
const str = (v) => (v === undefined || v === null ? null : String(v).trim() || null);
const USERNAME_RE = /^[A-Za-z0-9_]{3,30}$/;
function normalizeUsername(raw) {
  const u = str(raw);
  if (!u) return null;
  if (!USERNAME_RE.test(u)) throw bad('Username must be 3-30 letters, numbers, or underscores');
  return u;
}
function identClash(ident, exceptId) {
  if (!ident) return null;
  return db.prepare(`SELECT id FROM users WHERE (lower(email) = lower(?) OR (username IS NOT NULL AND lower(username) = lower(?))) AND id <> ?`)
    .get(ident, ident, exceptId || 0);
}
const today = serverToday;
const isDate = (d) => /^\d{4}-\d{2}-\d{2}$/.test(String(d || ''));

// ---------- clients ----------
function listClients(coach) {
  requireCoach(coach);
  const rows = db.prepare(`SELECT u.*, p.age, p.goal_summary, p.status, p.start_weight, p.start_body_fat
    FROM users u LEFT JOIN profiles p ON p.user_id = u.id
    WHERE u.role = 'client' AND u.coach_id = ? AND u.status = 'active' AND COALESCE(u.is_test, 0) = 0 ORDER BY u.name`).all(coach.id);
  return rows.map((r) => {
    const meas = db.prepare('SELECT * FROM measurements WHERE client_id = ? ORDER BY date, id').all(r.id);
    const last = meas.length ? latestOf(meas) : null;
    const lastCheckin = db.prepare('SELECT date FROM checkins WHERE client_id = ? ORDER BY date DESC LIMIT 1').get(r.id);
    const unread = db.prepare('SELECT COUNT(*) c FROM messages WHERE sender_id = ? AND recipient_id = ? AND read_at IS NULL').get(r.id, coach.id).c;
    return { ...publicUser(r), age: r.age, goal_summary: r.goal_summary, status: r.status,
      start_weight: r.start_weight, start_body_fat: r.start_body_fat,
      latest: last || null, last_checkin: lastCheckin ? lastCheckin.date : null, unread };
  });
}

function createClient(coach, body) {
  requireCoach(coach);
  const name = str(body.name); const email = str(body.email);
  if (!name || !email) throw bad('Name and email are required');
  const username = normalizeUsername(body.username);
  if (identClash(email)) throw bad('That email is already in use');
  if (username && identClash(username)) throw bad('That username is already in use');
  const pw = str(body.password);
  if (pw && pw.length < 8) throw bad('Password must be at least 8 characters');
  const info = db.prepare("INSERT INTO users (email, password_hash, role, name, coach_id, username) VALUES (?, ?, 'client', ?, ?, ?)")
    .run(email, pw ? hashPassword(pw) : null, name, coach.id, username);
  const id = Number(info.lastInsertRowid);
  // Coach-only endpoint: is_test marks a hidden test client (kept out of coach lists, counts and tallies).
  if (body.is_test === true || body.is_test === 1 || body.is_test === '1' || body.is_test === 'true') db.prepare('UPDATE users SET is_test = 1 WHERE id = ?').run(id);
  db.prepare('INSERT INTO profiles (user_id) VALUES (?)').run(id);
  updateProfile(coach, id, body);
  if (num(body.start_weight) || num(body.start_body_fat)) {
    db.prepare('INSERT INTO measurements (client_id, date, weight, body_fat, notes) VALUES (?, ?, ?, ?, ?)')
      .run(id, today(), num(body.start_weight), num(body.start_body_fat), 'Starting measurement');
  }
  return getClientOverview(coach, id);
}

function setClientLogin(coach, clientId, body) {
  requireCoach(coach);
  const client = assertClientAccess(coach, clientId);
  const pw = str(body.password);
  if (!pw || pw.length < 8) throw bad('Password must be at least 8 characters');
  const email = str(body.email) || client.email;
  if (identClash(email, client.id)) throw bad('That email is already in use');
  const username = body.username !== undefined ? normalizeUsername(body.username) : (client.username || null);
  if (username && identClash(username, client.id)) throw bad('That username is already in use');
  db.prepare('UPDATE users SET email = ?, password_hash = ?, username = ? WHERE id = ?').run(email, hashPassword(pw), username, client.id);
  db.prepare('DELETE FROM sessions WHERE user_id = ?').run(client.id);
  return publicUser(getUser(client.id));
}

const PROFILE_FIELDS = ['age', 'sex', 'height_in', 'start_weight', 'start_body_fat', 'goal_summary',
  'training_schedule', 'experience', 'injuries', 'medical', 'occupation', 'sleep', 'stress',
  'preferences', 'motivation', 'phone', 'status', 'training_history', 'equipment'];
const NUM_FIELDS = new Set(['age', 'height_in', 'start_weight', 'start_body_fat']);

function getProfile(user, clientId) {
  const client = assertClientAccess(user, clientId);
  const p = db.prepare('SELECT * FROM profiles WHERE user_id = ?').get(client.id) || {};
  if (user.role !== 'coach') delete p.coach_notes;
  return R.decorateReferral({ ...p, name: client.name, email: client.email, username: client.username || null, has_login: !!client.password_hash });
}
function updateProfile(user, clientId, body) {
  const client = assertClientAccess(user, clientId);
  db.prepare('INSERT OR IGNORE INTO profiles (user_id) VALUES (?)').run(client.id);
  const sets = []; const vals = [];
  for (const f of PROFILE_FIELDS) {
    if (body[f] === undefined) continue;
    sets.push(`${f} = ?`); vals.push(NUM_FIELDS.has(f) ? num(body[f]) : str(body[f]));
  }
  if (user.role === 'coach' && body.coach_notes !== undefined) { sets.push('coach_notes = ?'); vals.push(str(body.coach_notes)); }
  if (sets.length) {
    db.prepare(`UPDATE profiles SET ${sets.join(', ')}, updated_at = datetime('now') WHERE user_id = ?`).run(...vals, client.id);
  }
  if (user.role === 'coach' && str(body.name)) db.prepare('UPDATE users SET name = ? WHERE id = ?').run(str(body.name), client.id);
  return getProfile(user, client.id);
}

function deleteClient(coach, clientId) {
  requireCoach(coach);
  const client = assertClientAccess(coach, clientId);
  const photos = db.prepare(`SELECT cp.filename FROM checkin_photos cp JOIN checkins c ON c.id = cp.checkin_id WHERE c.client_id = ?`).all(client.id);
  for (const p of photos) fs.rmSync(media.safeJoin(p.filename), { force: true });
  const videos = db.prepare('SELECT filename FROM form_checks WHERE client_id = ?').all(client.id);
  for (const v of videos) fs.rmSync(media.safeJoin(v.filename), { force: true });
  const chatImgs = db.prepare('SELECT image_filename FROM messages WHERE (sender_id = ? OR recipient_id = ?) AND image_filename IS NOT NULL').all(client.id, client.id);
  for (const m of chatImgs) fs.rmSync(media.safeJoin(m.image_filename), { force: true });
  db.prepare('DELETE FROM users WHERE id = ?').run(client.id);
}

// ---------- goals ----------
function listGoals(user, clientId) {
  const c = assertClientAccess(user, clientId);
  return db.prepare('SELECT * FROM goals WHERE client_id = ? ORDER BY status, created_at').all(c.id);
}
function createGoal(user, clientId, b) {
  const c = assertClientAccess(user, clientId);
  if (!str(b.title)) throw bad('Goal title is required');
  const info = db.prepare(`INSERT INTO goals (client_id, title, metric, unit, start_value, target_value, current_value, direction, due_date, status)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(c.id, str(b.title), str(b.metric), str(b.unit), num(b.start_value),
    num(b.target_value), num(b.current_value ?? b.start_value), b.direction === 'increase' ? 'increase' : 'decrease',
    str(b.due_date), str(b.status) || 'active');
  return db.prepare('SELECT * FROM goals WHERE id = ?').get(Number(info.lastInsertRowid));
}
function goalFor(user, goalId) {
  const g = db.prepare('SELECT * FROM goals WHERE id = ?').get(Number(goalId));
  if (!g) throw notFound('Goal not found');
  assertClientAccess(user, g.client_id); return g;
}
function updateGoal(user, goalId, b) {
  const g = goalFor(user, goalId);
  const m = { ...g, ...b };
  db.prepare(`UPDATE goals SET title=?, metric=?, unit=?, start_value=?, target_value=?, current_value=?, direction=?, due_date=?, status=? WHERE id=?`)
    .run(str(m.title) || g.title, str(m.metric), str(m.unit), num(m.start_value), num(m.target_value), num(m.current_value),
      m.direction === 'increase' ? 'increase' : 'decrease', str(m.due_date), str(m.status) || 'active', g.id);
  return db.prepare('SELECT * FROM goals WHERE id = ?').get(g.id);
}
function deleteGoal(user, goalId) { const g = goalFor(user, goalId); db.prepare('DELETE FROM goals WHERE id = ?').run(g.id); }

// ---------- measurements ----------
function listMeasurements(user, clientId) {
  const c = assertClientAccess(user, clientId);
  return db.prepare('SELECT * FROM measurements WHERE client_id = ? ORDER BY date, id').all(c.id);
}
function addMeasurement(user, clientId, b) {
  const c = assertClientAccess(user, clientId);
  const date = isDate(b.date) ? b.date : today();
  const info = db.prepare(`INSERT INTO measurements (client_id, date, weight, body_fat, waist, chest, hips, arms, thighs, notes)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(c.id, date, num(b.weight), num(b.body_fat), num(b.waist), num(b.chest),
    num(b.hips), num(b.arms), num(b.thighs), str(b.notes));
  syncGoalsFromMeasurement(c.id, b);
  return db.prepare('SELECT * FROM measurements WHERE id = ?').get(Number(info.lastInsertRowid));
}
function syncGoalsFromMeasurement(clientId, b) {
  for (const metric of ['weight', 'body_fat', 'waist']) {
    if (num(b[metric]) === null) continue;
    db.prepare("UPDATE goals SET current_value = ? WHERE client_id = ? AND metric = ? AND status = 'active'").run(num(b[metric]), clientId, metric);
  }
}
function deleteMeasurement(user, id) {
  const m = db.prepare('SELECT * FROM measurements WHERE id = ?').get(Number(id));
  if (!m) throw notFound(); assertClientAccess(user, m.client_id);
  db.prepare('DELETE FROM measurements WHERE id = ?').run(m.id);
}

// ---------- programs ----------
function programFull(p) {
  const days = db.prepare('SELECT * FROM program_days WHERE program_id = ? ORDER BY day_order').all(p.id);
  for (const d of days) { d.exercises = db.prepare('SELECT * FROM exercises WHERE day_id = ? ORDER BY ord').all(d.id); d.weekdays = parseWeekdays(d.weekdays); }
  return { ...p, days };
}
function listPrograms(user, clientId) {
  const c = assertClientAccess(user, clientId);
  const sql = user.role === 'coach'
    ? "SELECT * FROM programs WHERE client_id = ? ORDER BY CASE status WHEN 'active' THEN 0 WHEN 'draft' THEN 1 ELSE 2 END, created_at DESC"
    : "SELECT * FROM programs WHERE client_id = ? AND status = 'active' ORDER BY created_at DESC";
  return db.prepare(sql).all(c.id).map(programFull);
}
// ---------- weekly schedule (optional) ----------
// A program day may list the weekdays it is done on: numbers 0 (Sun) to 6 (Sat), or names like "mon", "Monday".
// Stored as a JSON array on program_days.weekdays. A program follows the weekly schedule when any of its days has weekdays.
const WEEKDAY_NAMES = { sun: 0, sunday: 0, mon: 1, monday: 1, tue: 2, tues: 2, tuesday: 2, wed: 3, wednesday: 3, thu: 4, thur: 4, thurs: 4, thursday: 4, fri: 5, friday: 5, sat: 6, saturday: 6 };
function parseWeekdays(v) {
  if (v === null || v === undefined || v === '') return null;
  try { const a = typeof v === 'string' ? JSON.parse(v) : v; return Array.isArray(a) && a.length ? a : null; } catch { return null; }
}
/** Normalizes one day's weekdays from a request. undefined = not sent (keep what is stored), null/[] = clear. */
function normWeekdays(v, dayName) {
  if (v === undefined) return undefined;
  if (v === null || v === '') return null;
  const list = Array.isArray(v) ? v : String(v).split(/[\s,]+/).filter(Boolean);
  const out = [];
  for (const x of list) {
    let n = null;
    if (typeof x === 'number' || /^\d+$/.test(String(x).trim())) { n = Number(x); if (!(Number.isInteger(n) && n >= 0 && n <= 6)) n = null; }
    else n = WEEKDAY_NAMES[String(x).trim().toLowerCase()] ?? null;
    if (n === null) throw bad(`Weekdays for ${dayName || 'a day'} must be 0 (Sunday) to 6 (Saturday) or names like "mon"`);
    if (!out.includes(n)) out.push(n);
  }
  return out.length ? out.sort((a, b) => a - b) : null;
}
function writeDays(programId, days) {
  // Days are rewritten on every save. A day sent without "weekdays" keeps the weekdays stored for the same day_order,
  // so older editors or API callers that don't know about the schedule can't wipe it. Send [] or null to clear.
  const prev = new Map(db.prepare('SELECT day_order, weekdays FROM program_days WHERE program_id = ?').all(programId).map((r) => [r.day_order, parseWeekdays(r.weekdays)]));
  const plan = (days || []).map((d, i) => {
    let wd = normWeekdays(d.weekdays, str(d.name));
    if (wd === undefined) wd = prev.get(i + 1) || null;
    return wd;
  });
  const owner = new Map();
  plan.forEach((wd, i) => { for (const n of wd || []) { if (owner.has(n)) throw bad('Each weekday can belong to only one program day'); owner.set(n, i); } });
  db.prepare('DELETE FROM program_days WHERE program_id = ?').run(programId);
  (days || []).forEach((d, i) => {
    const info = db.prepare('INSERT INTO program_days (program_id, day_order, name, type, notes, weekdays) VALUES (?, ?, ?, ?, ?, ?)')
      .run(programId, i + 1, str(d.name) || `Day ${i + 1}`, str(d.type) || 'lift', str(d.notes), plan[i] ? JSON.stringify(plan[i]) : null);
    const dayId = Number(info.lastInsertRowid);
    (d.exercises || []).forEach((e, j) => {
      if (!str(e.name)) return;
      db.prepare('INSERT INTO exercises (day_id, ord, name, sets, reps, load, rest, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run(dayId, j + 1, str(e.name), str(e.sets), str(e.reps), str(e.load), str(e.rest), str(e.notes));
    });
  });
}
function createProgram(user, clientId, b) {
  requireCoach(user);
  const c = assertClientAccess(user, clientId);
  if (!str(b.name)) throw bad('Program name is required');
  const status = ['draft', 'active', 'archived'].includes(b.status) ? b.status : 'draft';
  db.exec('BEGIN');
  try {
    if (status === 'active') db.prepare("UPDATE programs SET status = 'archived' WHERE client_id = ? AND status = 'active'").run(c.id);
    const info = db.prepare('INSERT INTO programs (client_id, name, description, status, start_date) VALUES (?, ?, ?, ?, ?)')
      .run(c.id, str(b.name), str(b.description), status, str(b.start_date));
    const id = Number(info.lastInsertRowid);
    writeDays(id, b.days);
    db.exec('COMMIT');
    return programFull(db.prepare('SELECT * FROM programs WHERE id = ?').get(id));
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}
function programFor(user, id) {
  const p = db.prepare('SELECT * FROM programs WHERE id = ?').get(Number(id));
  if (!p) throw notFound('Program not found');
  assertClientAccess(user, p.client_id); return p;
}
function updateProgram(user, id, b) {
  requireCoach(user);
  const p = programFor(user, id);
  const status = ['draft', 'active', 'archived'].includes(b.status) ? b.status : p.status;
  db.exec('BEGIN');
  try {
    if (status === 'active') db.prepare("UPDATE programs SET status = 'archived' WHERE client_id = ? AND status = 'active' AND id <> ?").run(p.client_id, p.id);
    db.prepare('UPDATE programs SET name = ?, description = ?, status = ?, start_date = ? WHERE id = ?')
      .run(str(b.name) || p.name, b.description !== undefined ? str(b.description) : p.description, status,
        b.start_date !== undefined ? str(b.start_date) : p.start_date, p.id);
    if (Array.isArray(b.days)) writeDays(p.id, b.days);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  return programFull(db.prepare('SELECT * FROM programs WHERE id = ?').get(p.id));
}
function deleteProgram(user, id) { requireCoach(user); const p = programFor(user, id); db.prepare('DELETE FROM programs WHERE id = ?').run(p.id); }

function listProgramTemplates(user, filters) {
  requireCoach(user);
  return Tpl.listTemplates(filters || {}, { full: false });
}
function visibleTemplate(slug) {
  const t = Tpl.getTemplate(slug);
  if (!t || Tpl.isHidden(t)) throw notFound('Starter program not found');
  return t;
}
function getProgramTemplate(user, slug) {
  requireCoach(user);
  return Tpl.publicTemplate(visibleTemplate(slug), { full: true });
}
function applyStarterProgram(user, clientId, slug) {
  requireCoach(user);
  const t = visibleTemplate(slug);
  return createProgram(user, clientId, {
    name: t.name,
    description: Tpl.buildProgramDescription(t),
    status: 'draft',
    days: Tpl.daysForProgram(t),
  });
}

// ---------- nutrition ----------
function getTargets(user, clientId) {
  const c = assertClientAccess(user, clientId);
  const t = db.prepare('SELECT * FROM nutrition_targets WHERE client_id = ?').get(c.id);
  if (!t) return null;
  // Draft targets stay hidden from clients, including the numbers themselves (only a "pending" marker is sent).
  if (user.role === 'client' && t.status === 'draft') return { status: 'draft', pending: true };
  return t;
}
function setTargets(user, clientId, b) {
  requireCoach(user);
  const c = assertClientAccess(user, clientId);
  db.prepare(`INSERT INTO nutrition_targets (client_id, calories, protein, carbs, fat, water_oz, notes, status)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(client_id) DO UPDATE SET calories=excluded.calories, protein=excluded.protein, carbs=excluded.carbs,
      fat=excluded.fat, water_oz=excluded.water_oz, notes=excluded.notes, status=excluded.status, updated_at=datetime('now')`)
    .run(c.id, num(b.calories), num(b.protein), num(b.carbs), num(b.fat), num(b.water_oz), str(b.notes),
      b.status === 'active' ? 'active' : 'draft');
  return getTargets(user, c.id);
}
function nutritionDay(user, clientId, date) {
  const c = assertClientAccess(user, clientId);
  const d = isDate(date) ? date : today();
  const foods = db.prepare('SELECT * FROM food_logs WHERE client_id = ? AND date = ? ORDER BY id').all(c.id, d).map(foodOut);
  const water = db.prepare('SELECT COALESCE(SUM(oz),0) oz FROM water_logs WHERE client_id = ? AND date = ?').get(c.id, d).oz;
  const totals = foods.reduce((t, f) => ({ calories: t.calories + (f.calories || 0), protein: t.protein + (f.protein || 0),
    carbs: t.carbs + (f.carbs || 0), fat: t.fat + (f.fat || 0) }), { calories: 0, protein: 0, carbs: 0, fat: 0 });
  return { date: d, foods, water_oz: water, totals, targets: getTargets(user, c.id) };
}
function nutritionHistory(user, clientId, days = 14) {
  const c = assertClientAccess(user, clientId);
  const since = addDays(serverToday(), -Number(days) || 14);
  return db.prepare(`SELECT date, SUM(calories) calories, SUM(protein) protein, SUM(carbs) carbs, SUM(fat) fat
    FROM food_logs WHERE client_id = ? AND date >= ? GROUP BY date ORDER BY date`).all(c.id, since);
}
// ---------- food log (macro tracker) ----------
const FOOD_MEALS = ['Breakfast', 'Lunch', 'Dinner', 'Snack', 'Pre-workout', 'Post-workout'];
const FOOD_LIMITS = { calories: 10000, protein: 2000, carbs: 2000, fat: 2000 };
function validDate(d) {
  if (!isDate(d)) return false;
  const t = new Date(d + 'T00:00:00Z');
  return !isNaN(t) && t.toISOString().slice(0, 10) === d;
}
/** Non-negative number up to max; blank/missing -> 0. */
function foodNum(v, field) {
  if (v === '' || v === null || v === undefined) return 0;
  const x = Number(v);
  if (!isFinite(x)) throw bad(field + ' must be a number');
  if (x < 0) throw bad(field + ' cannot be negative');
  if (x > FOOD_LIMITS[field]) throw bad(field + ' is too large (max ' + FOOD_LIMITS[field] + ')');
  return Math.round(x * 10) / 10;
}
function foodMeal(v, fallback, keep) {
  const m = str(v);
  if (!m) return fallback;
  if (keep && m === keep) return keep; // older entries may carry a meal label outside the list
  const hit = FOOD_MEALS.find((x) => x.toLowerCase() === m.toLowerCase());
  if (!hit) throw bad('Meal must be one of: ' + FOOD_MEALS.join(', '));
  return hit;
}
function foodName(v) {
  const f = str(v);
  if (!f) throw bad('Food name is required');
  if (f.length > 200) throw bad('Food name is too long (max 200 characters)');
  return f;
}
function foodDate(v, fallback) {
  if (v === '' || v === null || v === undefined) return fallback;
  if (!validDate(v)) throw bad('Date must be YYYY-MM-DD');
  return v;
}
function foodOut(f) {
  const by = f.logged_by || null;
  return { ...f, logged_by: by, added_by_apollo: by === 'apollo' };
}
function getFood(id) {
  const f = db.prepare('SELECT * FROM food_logs WHERE id = ?').get(Number(id));
  if (!f) throw notFound('Food entry not found');
  return f;
}
function addFood(user, clientId, b) {
  const c = assertClientAccess(user, clientId);
  b = b || {};
  const info = db.prepare('INSERT INTO food_logs (client_id, date, meal, food, calories, protein, carbs, fat, logged_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(c.id, foodDate(b.date, today()), foodMeal(b.meal, 'Snack'), foodName(b.food ?? b.name),
      foodNum(b.calories, 'calories'), foodNum(b.protein, 'protein'), foodNum(b.carbs, 'carbs'), foodNum(b.fat, 'fat'),
      user.role === 'coach' ? 'coach' : 'client');
  return foodOut(getFood(info.lastInsertRowid));
}
/** Edit a food entry (client: own entries; coach: their clients' entries). Only the fields sent are changed. */
function updateFood(user, id, b) {
  const f = getFood(id);
  assertClientAccess(user, f.client_id);
  b = b || {};
  const next = {
    date: 'date' in b ? foodDate(b.date, f.date) : f.date,
    meal: 'meal' in b ? foodMeal(b.meal, f.meal || 'Snack', f.meal) : f.meal,
    food: ('food' in b || 'name' in b) ? foodName(b.food ?? b.name) : f.food,
    calories: 'calories' in b ? foodNum(b.calories, 'calories') : f.calories,
    protein: 'protein' in b ? foodNum(b.protein, 'protein') : f.protein,
    carbs: 'carbs' in b ? foodNum(b.carbs, 'carbs') : f.carbs,
    fat: 'fat' in b ? foodNum(b.fat, 'fat') : f.fat,
  };
  db.prepare("UPDATE food_logs SET date = ?, meal = ?, food = ?, calories = ?, protein = ?, carbs = ?, fat = ?, updated_at = datetime('now') WHERE id = ?")
    .run(next.date, next.meal, next.food, next.calories, next.protein, next.carbs, next.fat, f.id);
  return foodOut(getFood(f.id));
}
function deleteFood(user, id) {
  const f = getFood(id);
  assertClientAccess(user, f.client_id);
  db.prepare('DELETE FROM food_logs WHERE id = ?').run(f.id);
}
// Used by the assistant endpoints (assistant.js).
function foodHelpers() { return { validDate, foodNum, foodMeal, foodName, foodDate, foodOut, FOOD_MEALS }; }

function addWater(user, clientId, b) {
  const c = assertClientAccess(user, clientId);
  const oz = num(b.oz); if (!oz) throw bad('Enter ounces');
  db.prepare('INSERT INTO water_logs (client_id, date, oz) VALUES (?, ?, ?)').run(c.id, isDate(b.date) ? b.date : today(), oz);
  return nutritionDay(user, c.id, b.date);
}

// ---------- messages ----------
function conversation(user, clientId) {
  const c = assertClientAccess(user, clientId);
  const coach = coachOf(c); if (!coach) return { messages: [], coach: null };
  const msgs = db.prepare(`SELECT m.*, u.role sender_role FROM messages m JOIN users u ON u.id = m.sender_id
    WHERE (sender_id = ? AND recipient_id = ?) OR (sender_id = ? AND recipient_id = ?) ORDER BY m.created_at, m.id`)
    .all(c.id, coach.id, coach.id, c.id);
  db.prepare("UPDATE messages SET read_at = datetime('now') WHERE recipient_id = ? AND sender_id = ? AND read_at IS NULL")
    .run(user.id, user.id === c.id ? coach.id : c.id);
  return { messages: msgs.map(messageOut), coach: { id: coach.id, display_name: coach.display_name || coach.name }, client: { id: c.id, name: c.name } };
}
/** Public shape of a chat message: hides the stored filename, adds image info (or null). */
function messageOut(m) {
  if (!m) return m;
  const { image_filename, image_mime, image_bytes, ...rest } = m;
  rest.image = image_filename ? { url: '/api/messages/' + m.id + '/image', content_type: image_mime, bytes: image_bytes || null } : null;
  return rest;
}
/** Decode an optional chat photo sent as a data URL. JPEG, PNG or WebP only (checked by content, not by the label). */
function decodeChatImage(v) {
  if (v === undefined || v === null || v === '' || v === false) return null;
  if (typeof v !== 'string') throw bad('Photo must be sent as an image data URL');
  const comma = v.indexOf(',');
  const head = comma > 0 ? v.slice(0, comma) : '';
  if (!/^data:image\/[\w.+-]+;base64$/i.test(head)) throw bad('Only photos can be attached (JPEG, PNG or WebP)');
  if ((v.length - comma - 1) * 0.75 > media.CHAT_IMAGE_MAX_BYTES + 4) throw bad('Photos must be 10 MB or less');
  const buf = Buffer.from(v.slice(comma + 1), 'base64');
  if (!buf.length) throw bad('The photo is empty');
  if (buf.length > media.CHAT_IMAGE_MAX_BYTES) throw bad('Photos must be 10 MB or less');
  const mime = media.sniffImage(buf);
  if (!mime) {
    if (media.isHeic(buf)) throw bad('HEIC photos could not be converted. Try again from the app, or set your camera to "Most Compatible" (JPEG).');
    throw bad('Only photos can be attached (JPEG, PNG or WebP)');
  }
  return { mime, buf };
}
function sendMessage(user, clientId, b) {
  const c = assertClientAccess(user, clientId);
  const coach = coachOf(c); if (!coach) throw bad('No coach assigned');
  const body = str(b.body) || '';
  if (body.length > 5000) throw bad('Message is too long');
  const img = decodeChatImage(b.image);
  if (!body && !img) throw bad('Message is empty');
  const to = user.id === c.id ? coach.id : c.id;
  let filename = null;
  if (img) {
    media.assertRoom(img.buf.length);
    filename = c.id + '-msg-' + crypto.randomBytes(12).toString('hex') + '.' + media.IMAGE_EXT[img.mime];
    fs.writeFileSync(media.safeJoin(filename), img.buf);
  }
  let info;
  try {
    info = db.prepare('INSERT INTO messages (sender_id, recipient_id, body, image_filename, image_mime, image_bytes) VALUES (?, ?, ?, ?, ?, ?)')
      .run(user.id, to, body, filename, img ? img.mime : null, img ? img.buf.length : null);
  } catch (e) {
    if (filename) fs.rmSync(media.safeJoin(filename), { force: true });
    throw e;
  }
  return messageOut(db.prepare('SELECT * FROM messages WHERE id = ?').get(Number(info.lastInsertRowid)));
}
/** The client a chat message belongs to (one side is always the client), or null. */
function messageClientId(m) {
  const s = getUser(m.sender_id), r = getUser(m.recipient_id);
  if (s && s.role === 'client') return s.id;
  if (r && r.role === 'client') return r.id;
  return null;
}
/** File for a chat photo: only the client in that chat or their coach. */
function messageImageFile(user, messageId) {
  const m = db.prepare('SELECT * FROM messages WHERE id = ?').get(Number(messageId));
  if (!m || !m.image_filename) throw notFound('Photo not found');
  const clientId = messageClientId(m);
  if (!clientId) throw notFound('Photo not found');
  const c = assertClientAccess(user, clientId);
  const coach = coachOf(c);
  if (!coach || ![m.sender_id, m.recipient_id].includes(coach.id)) throw notFound('Photo not found');
  const file = media.safeJoin(m.image_filename);
  if (!fs.existsSync(file)) throw notFound('Photo file missing');
  return { file, mime: m.image_mime };
}
function unreadCount(user) {
  if (user.role === 'coach') {
    // Messages from hidden test clients do not raise the coach's Inbox badge.
    return db.prepare(`SELECT COUNT(*) c FROM messages m LEFT JOIN users s ON s.id = m.sender_id
      WHERE m.recipient_id = ? AND m.read_at IS NULL AND COALESCE(s.is_test, 0) = 0`).get(user.id).c;
  }
  return db.prepare('SELECT COUNT(*) c FROM messages WHERE recipient_id = ? AND read_at IS NULL').get(user.id).c;
}

// ---------- check-ins & photos ----------
const POSES = new Set(['front', 'side', 'back']);
function rating(v, field) {
  const n0 = num(v);
  if (n0 === null) return null;
  if (!Number.isInteger(n0) || n0 < 1 || n0 > 5) throw bad(field + ' must be a whole number from 1 to 5');
  return n0;
}
function sleepHours(v) {
  const n0 = num(v);
  if (n0 === null) return null;
  if (n0 < 0 || n0 > 24) throw bad('Sleep hours must be between 0 and 24');
  return n0;
}
function attachPhotos(row) {
  row.photos = db.prepare('SELECT id, pose, created_at FROM checkin_photos WHERE checkin_id = ? ORDER BY id').all(row.id);
  row.reviewed = !!row.reviewed_at;
  return row;
}
function checkinById(id) {
  const row = db.prepare(`SELECT ci.*, u.name AS client_name FROM checkins ci JOIN users u ON u.id = ci.client_id WHERE ci.id = ?`).get(Number(id));
  return row ? attachPhotos(row) : null;
}
function listCheckins(user, clientId) {
  const c = assertClientAccess(user, clientId);
  const rows = db.prepare('SELECT * FROM checkins WHERE client_id = ? ORDER BY date DESC, id DESC').all(c.id);
  return rows.map(attachPhotos);
}
function listAllCheckins(user) {
  requireCoach(user);
  const rows = db.prepare(`SELECT ci.*, u.name AS client_name
    FROM checkins ci JOIN users u ON u.id = ci.client_id
    WHERE u.coach_id = ? AND u.status = 'active' AND COALESCE(u.is_test, 0) = 0
    ORDER BY (ci.reviewed_at IS NULL) DESC, ci.created_at DESC, ci.id DESC`).all(user.id);
  return rows.map(attachPhotos);
}
function getCheckin(user, id) {
  const ci = checkinById(id);
  if (!ci) throw notFound('Check-in not found');
  assertClientAccess(user, ci.client_id);
  return ci;
}
function createCheckin(user, clientId, b) {
  const c = assertClientAccess(user, clientId);
  if (user.role !== 'client') throw forbidden();
  const date = isDate(b.date) ? b.date : today();
  const weight = num(b.weight);
  if (weight === null) throw bad('Weight is required');
  if (weight <= 0 || weight > 1000) throw bad('Weight looks off');
  const energy = rating(b.energy, 'Energy');
  const sleep = rating(b.sleep, 'Sleep quality');
  const hours = sleepHours(b.sleep_hours);
  const adherence = rating(b.adherence, 'How the week went');
  if (energy === null) throw bad('Energy (1-5) is required');
  if (adherence === null) throw bad('How the week went (1-5) is required');
  if (sleep === null && hours === null) throw bad('Add sleep quality (1-5) or average sleep hours');
  const photos = Array.isArray(b.photos) ? b.photos : [];
  if (photos.length > media.PHOTO_MAX_COUNT) throw bad('Up to 3 progress photos (front, side, back)');
  const decoded = photos.map((p, i) => {
    const m = /^data:(image\/(?:jpeg|png|webp));base64,(.+)$/.exec(String(p.data || ''));
    if (!m) throw bad('Photos must be JPEG, PNG or WebP');
    const buf = Buffer.from(m[2], 'base64');
    if (buf.length > media.PHOTO_MAX_BYTES) throw bad('Each photo must be under 5 MB');
    const sniffed = media.sniffImage(buf);
    if (!sniffed) throw bad('Photos must be JPEG, PNG or WebP');
    const pose = str(p.pose) && POSES.has(str(p.pose)) ? str(p.pose) : (['front', 'side', 'back'][i] || 'front');
    return { mime: sniffed, buf, pose };
  });
  media.assertRoom(decoded.reduce((n, p) => n + p.buf.length, 0));
  const info = db.prepare(`INSERT INTO checkins (client_id, date, weight, body_fat, energy, sleep, sleep_hours, adherence, wins, struggles, notes)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(c.id, date, weight, num(b.body_fat), energy, sleep, hours,
    adherence, str(b.wins), str(b.struggles), str(b.notes));
  const id = Number(info.lastInsertRowid);
  for (const p of decoded) {
    const filename = `${c.id}-ci${id}-${crypto.randomBytes(8).toString('hex')}.${media.IMAGE_EXT[p.mime]}`;
    fs.writeFileSync(media.safeJoin(filename), p.buf);
    db.prepare('INSERT INTO checkin_photos (checkin_id, filename, mime, pose) VALUES (?, ?, ?, ?)').run(id, filename, p.mime, p.pose);
  }
  if (weight !== null || num(b.body_fat) !== null) {
    addMeasurement(user, c.id, { date, weight: b.weight, body_fat: b.body_fat, notes: 'From check-in' });
  }
  return getCheckin(user, id);
}
function checkinFeedback(user, id, b) {
  requireCoach(user);
  const ci = db.prepare('SELECT * FROM checkins WHERE id = ?').get(Number(id));
  if (!ci) throw notFound(); assertClientAccess(user, ci.client_id);
  const feedback = b.coach_feedback !== undefined ? str(b.coach_feedback) : ci.coach_feedback;
  const mark = b.reviewed === undefined ? true : !!b.reviewed;
  const reviewedAt = mark ? (ci.reviewed_at || new Date().toISOString()) : null;
  db.prepare('UPDATE checkins SET coach_feedback = ?, reviewed_at = ? WHERE id = ?').run(feedback, reviewedAt, ci.id);
  return getCheckin(user, ci.id);
}
function photoFile(user, photoId) {
  const p = db.prepare('SELECT cp.*, c.client_id FROM checkin_photos cp JOIN checkins c ON c.id = cp.checkin_id WHERE cp.id = ?').get(Number(photoId));
  if (!p) throw notFound('Photo not found');
  assertClientAccess(user, p.client_id);
  const file = media.safeJoin(p.filename);
  if (!fs.existsSync(file)) throw notFound('Photo file missing');
  return { file, mime: p.mime };
}
function unreviewedCheckinCount(user) {
  if (user.role !== 'coach') return 0;
  return db.prepare(`SELECT COUNT(*) c FROM checkins ci JOIN users u ON u.id = ci.client_id
    WHERE u.coach_id = ? AND u.status = 'active' AND COALESCE(u.is_test, 0) = 0 AND ci.reviewed_at IS NULL`).get(user.id).c;
}

// ---------- journal ----------
function listJournal(user, clientId, limit = 60) {
  const c = assertClientAccess(user, clientId);
  return db.prepare('SELECT * FROM journal_entries WHERE client_id = ? ORDER BY date DESC LIMIT ?').all(c.id, Number(limit));
}
function saveJournal(user, clientId, date, b) {
  const c = assertClientAccess(user, clientId);
  if (user.role !== 'client') throw forbidden();
  if (!isDate(date)) throw bad('Bad date');
  db.prepare(`INSERT INTO journal_entries (client_id, date, mood, energy, sleep_hours, soreness, workout_done, workout_notes, body)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(client_id, date) DO UPDATE SET mood=excluded.mood, energy=excluded.energy, sleep_hours=excluded.sleep_hours,
      soreness=excluded.soreness, workout_done=excluded.workout_done, workout_notes=excluded.workout_notes, body=excluded.body,
      updated_at=datetime('now')`)
    .run(c.id, date, num(b.mood), num(b.energy), num(b.sleep_hours), num(b.soreness), b.workout_done ? 1 : 0, str(b.workout_notes), str(b.body));
  return db.prepare('SELECT * FROM journal_entries WHERE client_id = ? AND date = ?').get(c.id, date);
}
function journalComment(user, id, b) {
  requireCoach(user);
  const j = db.prepare('SELECT * FROM journal_entries WHERE id = ?').get(Number(id));
  if (!j) throw notFound(); assertClientAccess(user, j.client_id);
  db.prepare('UPDATE journal_entries SET coach_comment = ? WHERE id = ?').run(str(b.coach_comment), j.id);
  return db.prepare('SELECT * FROM journal_entries WHERE id = ?').get(j.id);
}

// ---------- overview ----------
/** Most recent non-empty value of each metric across measurements (oldest first). */
function latestOf(meas) {
  const out = { ...meas[meas.length - 1] };
  for (const k of ['weight', 'body_fat', 'waist', 'chest', 'hips', 'arms', 'thighs']) {
    const m = [...meas].reverse().find((x) => x[k] !== null && x[k] !== undefined);
    out[k] = m ? m[k] : null;
  }
  return out;
}
function getClientOverview(user, clientId) {
  const c = assertClientAccess(user, clientId);
  const coach = coachOf(c);
  const meas = listMeasurements(user, c.id);
  return {
    client: publicUser(c),
    coach: coach ? { id: coach.id, display_name: coach.display_name || coach.name } : null,
    profile: getProfile(user, c.id),
    goals: listGoals(user, c.id),
    latest: meas.length ? latestOf(meas) : null,
    first: meas[0] || null,
    program: listPrograms(user, c.id)[0] || null,
    nutrition_today: nutritionDay(user, c.id),
    last_checkin: listCheckins(user, c.id)[0] || null,
    journal_today: db.prepare('SELECT * FROM journal_entries WHERE client_id = ? AND date = ?').get(c.id, today()) || null,
    unread: db.prepare('SELECT COUNT(*) n FROM messages WHERE recipient_id = ? AND sender_id = ? AND read_at IS NULL')
      .get(user.id, user.id === c.id ? (coach ? coach.id : 0) : c.id).n,
  };
}

module.exports = {
  HttpError, UPLOAD_DIR, hashPassword, verifyPassword, publicUser, markApolloIntroSeen, login, logout, userForToken, changePassword,
  assertClientAccess, listClients, createClient, setClientLogin, getProfile, updateProfile, deleteClient,
  listGoals, createGoal, updateGoal, deleteGoal,
  listMeasurements, addMeasurement, deleteMeasurement,
  listPrograms, createProgram, updateProgram, deleteProgram,
  listProgramTemplates, getProgramTemplate, applyStarterProgram,
  getTargets, setTargets, nutritionDay, nutritionHistory, addFood, updateFood, deleteFood, addWater, foodHelpers,
  conversation, sendMessage, unreadCount, messageImageFile, messageOut, decodeChatImage,
  listCheckins, listAllCheckins, getCheckin, createCheckin, checkinFeedback, photoFile, unreviewedCheckinCount,
  listJournal, saveJournal, journalComment, getClientOverview,
};
