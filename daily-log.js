'use strict';
// Daily Log: one quick entry per client per day, "moved up a step" records, and the profile health form (PAR-Q + waiver).
// The query helpers at the bottom are meant for rewards.js (badges) and never write anything.
const { db } = require('./db');
const S = require('./services');
const { PARQ, WAIVER_VERSION } = require('./features');
const { APP_TZ, serverToday, addDays } = require('./dates');

const { HttpError } = S;
const bad = (m) => new HttpError(400, m);
const isDate = (d) => /^\d{4}-\d{2}-\d{2}$/.test(String(d || '')) && !isNaN(Date.parse(d + 'T00:00:00Z'));
const str = (v, max = 200) => { if (v === undefined || v === null) return null; const s = String(v).trim(); return s ? s.slice(0, max) : null; };
const EDIT_DAYS = 7; // a client can fill in or fix today and the 6 days before it

function requireClientSelf(user, clientId) {
  const c = S.assertClientAccess(user, clientId);
  if (user.role !== 'client') throw new HttpError(403, 'Only the client can do this');
  return c;
}
function requireCoachOf(user, clientId) {
  const c = S.assertClientAccess(user, clientId);
  if (user.role !== 'coach') throw new HttpError(403, 'Only the coach can do this');
  return c;
}
const bool = (v) => v === true || v === 1 || v === '1' || v === 'yes' || v === 'on' || v === 'true';
function triBool(v) { // yes / no / not answered
  if (v === undefined || v === null || v === '') return null;
  if (v === false || v === 0 || v === '0' || v === 'no' || v === 'false') return 0;
  return bool(v) ? 1 : null;
}
function intIn(v, lo, hi, field) {
  if (v === undefined || v === null || v === '') return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < lo || n > hi) throw bad(field + ' must be between ' + lo + ' and ' + hi);
  return Math.round(n);
}
function sleepIn(v) {
  if (v === undefined || v === null || v === '') return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0 || n > 24) throw bad('Sleep must be between 0 and 24 hours');
  return Math.round(n * 2) / 2;
}

// ---------- dates ----------
/** Calendar date (business timezone) of a stored timestamp. Accepts ISO strings and SQLite 'YYYY-MM-DD HH:MM:SS' (UTC). */
function localDate(ts) {
  if (!ts) return null;
  const t = String(ts).replace(' ', 'T');
  const d = new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(t) ? t : t + 'Z');
  if (isNaN(d)) return String(ts).slice(0, 10);
  return d.toLocaleDateString('en-CA', { timeZone: APP_TZ });
}
/** Monday of the week containing date d. */
function weekStart(d) {
  const dow = (new Date(d + 'T12:00:00Z').getUTCDay() + 6) % 7;
  return addDays(d, -dow);
}

// ---------- automatic signals from the rest of the app ----------
function workoutDates(clientId, from, to) {
  const rows = db.prepare('SELECT started_at FROM workouts WHERE client_id = ? AND started_at >= ? AND started_at < ?')
    .all(clientId, addDays(from, -1), addDays(to, 2));
  const set = new Set();
  for (const r of rows) { const d = localDate(r.started_at); if (d >= from && d <= to) set.add(d); }
  return set;
}
function activeTargets(clientId) {
  const t = db.prepare('SELECT protein, water_oz, status FROM nutrition_targets WHERE client_id = ?').get(clientId);
  return t && t.status !== 'draft' ? t : null;
}
/** Per-date nutrition facts for [from, to]: water oz, protein g, and whether each met its target. */
function nutritionAuto(clientId, from, to) {
  const t = activeTargets(clientId);
  const water = new Map(db.prepare('SELECT date, SUM(oz) oz FROM water_logs WHERE client_id = ? AND date BETWEEN ? AND ? GROUP BY date').all(clientId, from, to).map((r) => [r.date, r.oz || 0]));
  const prot = new Map(db.prepare('SELECT date, SUM(protein) p FROM food_logs WHERE client_id = ? AND date BETWEEN ? AND ? GROUP BY date').all(clientId, from, to).map((r) => [r.date, r.p || 0]));
  const out = new Map();
  for (let d = from; d <= to; d = addDays(d, 1)) {
    const w = water.get(d) || 0; const p = prot.get(d) || 0;
    out.set(d, { water_oz: w, water_target: t ? t.water_oz : null, protein: Math.round(p), protein_target: t ? t.protein : null,
      water_hit: !!(t && t.water_oz && w >= t.water_oz), protein_hit: !!(t && t.protein && p >= t.protein) });
  }
  return out;
}
function programExercises(clientId) {
  const rows = db.prepare(`SELECT DISTINCT e.name FROM exercises e JOIN program_days d ON d.id = e.day_id JOIN programs p ON p.id = d.program_id
    WHERE p.client_id = ? AND p.status = 'active' ORDER BY d.day_order, e.ord`).all(clientId);
  return [...new Set(rows.map((r) => r.name))];
}

// ---------- read ----------
function rowToLog(r) {
  if (!r) return null;
  return { date: r.date, strength: !!r.strength, pilates: !!r.pilates, pilates_min: r.pilates_min, pilates_effort: r.pilates_effort,
    other_class: !!r.other_class, other_min: r.other_min, other_effort: r.other_effort, rest: !!r.rest,
    water_hit: r.water_hit === null ? null : !!r.water_hit, protein_hit: r.protein_hit === null ? null : !!r.protein_hit,
    sleep_hours: r.sleep_hours, energy: r.energy, soreness: r.soreness, pain: !!r.pain, pain_where: r.pain_where, pain_ack_at: r.pain_ack_at,
    note: r.note, updated_at: r.updated_at };
}
function stepUpsBetween(clientId, from, to) {
  return db.prepare('SELECT id, date, exercise, from_version, to_version, created_at FROM step_ups WHERE client_id = ? AND date BETWEEN ? AND ? ORDER BY date, id').all(clientId, from, to);
}
/** One day as both the stored entry and the "effective" view that folds in workouts and nutrition logs. */
function dayView(clientId, d, { row, workouts, nutrition, steps } = {}) {
  const log = rowToLog(row !== undefined ? row : db.prepare('SELECT * FROM daily_logs WHERE client_id = ? AND date = ?').get(clientId, d));
  const workedOut = workouts ? workouts.has(d) : workoutDates(clientId, d, d).has(d);
  const nut = (nutrition || nutritionAuto(clientId, d, d)).get(d);
  const auto = { strength: workedOut, ...nut };
  const effective = {
    strength: workedOut || !!(log && log.strength),
    pilates: !!(log && log.pilates), other_class: !!(log && log.other_class), rest: !!(log && log.rest),
    water_hit: log && log.water_hit !== null ? log.water_hit : nut.water_hit,
    protein_hit: log && log.protein_hit !== null ? log.protein_hit : nut.protein_hit,
  };
  return { date: d, log, auto, effective, step_ups: steps ? steps.filter((s) => s.date === d) : stepUpsBetween(clientId, d, d) };
}
function editableBy(user, d) {
  if (user.role !== 'client') return false;
  const t = serverToday();
  return d <= t && d > addDays(t, -EDIT_DAYS);
}
function getDay(user, clientId, date) {
  const c = S.assertClientAccess(user, clientId);
  const d = isDate(date) ? date : serverToday();
  return { ...dayView(c.id, d), today: serverToday(), editable: editableBy(user, d), exercises: programExercises(c.id) };
}

// ---------- write ----------
function saveDay(user, clientId, date, b = {}) {
  const c = requireClientSelf(user, clientId);
  const d = isDate(date) ? date : serverToday();
  if (!editableBy(user, d)) throw bad('You can fill in today and the last ' + (EDIT_DAYS - 1) + ' days.');
  const act = Array.isArray(b.activities) ? b.activities.map(String) : null;
  const has = (k) => (act ? act.includes(k) : bool(b[k]));
  const pilates = has('pilates'); const other = has('other_class');
  const pain = bool(b.pain);
  const v = {
    strength: has('strength') ? 1 : 0, pilates: pilates ? 1 : 0, other_class: other ? 1 : 0, rest: has('rest') ? 1 : 0,
    pilates_min: pilates ? intIn(b.pilates_min, 1, 600, 'Pilates minutes') : null,
    pilates_effort: pilates ? intIn(b.pilates_effort, 1, 5, 'Pilates effort') : null,
    other_min: other ? intIn(b.other_min, 1, 600, 'Class minutes') : null,
    other_effort: other ? intIn(b.other_effort, 1, 5, 'Class effort') : null,
    water_hit: triBool(b.water_hit), protein_hit: triBool(b.protein_hit),
    sleep_hours: sleepIn(b.sleep_hours), energy: intIn(b.energy, 1, 5, 'Energy'), soreness: intIn(b.soreness, 1, 5, 'Soreness'),
    pain: pain ? 1 : 0, pain_where: pain ? str(b.pain_where, 120) : null, note: str(b.note, 200),
  };
  const prev = db.prepare('SELECT pain, pain_where, pain_ack_at FROM daily_logs WHERE client_id = ? AND date = ?').get(c.id, d);
  // a new or changed pain report re-opens the coach alert
  const ack = prev && prev.pain && v.pain && (prev.pain_where || '') === (v.pain_where || '') ? prev.pain_ack_at : null;
  db.prepare(`INSERT INTO daily_logs (client_id, date, strength, pilates, pilates_min, pilates_effort, other_class, other_min, other_effort, rest,
      water_hit, protein_hit, sleep_hours, energy, soreness, pain, pain_where, pain_ack_at, note)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(client_id, date) DO UPDATE SET strength=excluded.strength, pilates=excluded.pilates, pilates_min=excluded.pilates_min,
      pilates_effort=excluded.pilates_effort, other_class=excluded.other_class, other_min=excluded.other_min, other_effort=excluded.other_effort,
      rest=excluded.rest, water_hit=excluded.water_hit, protein_hit=excluded.protein_hit, sleep_hours=excluded.sleep_hours, energy=excluded.energy,
      soreness=excluded.soreness, pain=excluded.pain, pain_where=excluded.pain_where, pain_ack_at=excluded.pain_ack_at, note=excluded.note,
      updated_at=datetime('now')`)
    .run(c.id, d, v.strength, v.pilates, v.pilates_min, v.pilates_effort, v.other_class, v.other_min, v.other_effort, v.rest,
      v.water_hit, v.protein_hit, v.sleep_hours, v.energy, v.soreness, v.pain, v.pain_where, ack, v.note);
  return getDay(user, c.id, d);
}
function addStepUp(user, clientId, b = {}) {
  const c = requireClientSelf(user, clientId);
  const d = isDate(b.date) ? b.date : serverToday();
  if (!editableBy(user, d)) throw bad('You can log steps for today and the last ' + (EDIT_DAYS - 1) + ' days.');
  const exercise = str(b.exercise, 80);
  if (!exercise) throw bad('Pick the exercise you moved up on');
  const info = db.prepare('INSERT INTO step_ups (client_id, date, exercise, from_version, to_version) VALUES (?, ?, ?, ?, ?)')
    .run(c.id, d, exercise, str(b.from_version, 80), str(b.to_version, 80));
  return db.prepare('SELECT id, date, exercise, from_version, to_version, created_at FROM step_ups WHERE id = ?').get(Number(info.lastInsertRowid));
}
function listStepUps(user, clientId) {
  const c = S.assertClientAccess(user, clientId);
  return db.prepare('SELECT id, date, exercise, from_version, to_version, created_at FROM step_ups WHERE client_id = ? ORDER BY date DESC, id DESC LIMIT 200').all(c.id);
}
function deleteStepUp(user, id) {
  const s = db.prepare('SELECT * FROM step_ups WHERE id = ?').get(Number(id));
  if (!s) throw new HttpError(404, 'Not found');
  requireClientSelf(user, s.client_id);
  if (!editableBy(user, s.date)) throw bad('That step is too old to remove');
  db.prepare('DELETE FROM step_ups WHERE id = ?').run(s.id);
  return { ok: true };
}
function ackPain(user, clientId, date) {
  const c = requireCoachOf(user, clientId);
  if (!isDate(date)) throw bad('Bad date');
  db.prepare("UPDATE daily_logs SET pain_ack_at = datetime('now') WHERE client_id = ? AND date = ? AND pain = 1").run(c.id, date);
  return { ok: true };
}

// ---------- week (coach view, and the client's recent days) ----------
function getWeek(user, clientId, start) {
  const c = S.assertClientAccess(user, clientId);
  const from = weekStart(isDate(start) ? start : serverToday());
  const to = addDays(from, 6);
  const rows = new Map(db.prepare('SELECT * FROM daily_logs WHERE client_id = ? AND date BETWEEN ? AND ?').all(c.id, from, to).map((r) => [r.date, r]));
  const workouts = workoutDates(c.id, from, to); const nutrition = nutritionAuto(c.id, from, to); const steps = stepUpsBetween(c.id, from, to);
  const days = [];
  for (let d = from; d <= to; d = addDays(d, 1)) days.push(dayView(c.id, d, { row: rows.get(d) || null, workouts, nutrition, steps }));
  const sum = (k) => days.filter((x) => x.effective[k]).length;
  return { start: from, end: to, prev: addDays(from, -7), next: addDays(from, 7), today: serverToday(), days,
    totals: { strength: sum('strength'), pilates: sum('pilates'), other_class: sum('other_class'), water_hit: sum('water_hit'), protein_hit: sum('protein_hit'),
      pain_days: days.filter((x) => x.log && x.log.pain).length, step_ups: steps.length, logged: days.filter((x) => x.log).length } };
}
function recentDays(user, clientId, n = 7) {
  const c = S.assertClientAccess(user, clientId);
  const to = serverToday(); const from = addDays(to, -(n - 1));
  const logged = new Set(db.prepare('SELECT date FROM daily_logs WHERE client_id = ? AND date BETWEEN ? AND ?').all(c.id, from, to).map((r) => r.date));
  const out = [];
  for (let d = to; d >= from; d = addDays(d, -1)) out.push({ date: d, logged: logged.has(d) });
  return out;
}

// ---------- health form (PAR-Q + waiver) from the profile ----------
function healthFor(clientId) {
  const p = db.prepare('SELECT parq, waiver_name, waiver_signed_at, waiver_version, health_form_source FROM profiles WHERE user_id = ?').get(clientId) || {};
  let pq = null; try { pq = JSON.parse(p.parq || 'null'); } catch { pq = null; }
  const answers = pq && pq.answers ? pq.answers : null;
  const completed = !!(answers && p.waiver_signed_at && p.waiver_name);
  const yes = answers ? PARQ.filter(([k]) => answers[k]).map(([, q]) => q) : [];
  return { completed, flagged: completed && (!!pq.flagged || yes.length > 0), answers, yes,
    waiver_name: p.waiver_name || null, signed_at: p.waiver_signed_at || null, waiver_version: p.waiver_version || null,
    source: p.health_form_source || (completed ? 'signup' : null) };
}
function getHealthForm(user, clientId) {
  const c = S.assertClientAccess(user, clientId);
  return { ...healthFor(c.id), questions: PARQ.map(([key, text]) => ({ key, text })), current_waiver_version: WAIVER_VERSION, client_name: c.name };
}
function submitHealthForm(user, clientId, b = {}) {
  const c = requireClientSelf(user, clientId);
  if (healthFor(c.id).completed) throw new HttpError(409, 'Your health form is already on file. Message Professor if something has changed.');
  const pq = b.parq || {}; const answers = {}; const errors = [];
  for (const [k] of PARQ) {
    if (pq[k] === true || pq[k] === 'yes') answers[k] = true; else if (pq[k] === false || pq[k] === 'no') answers[k] = false;
    else { errors.push('Answer every health screening question.'); break; }
  }
  const name = str(b.waiver_name, 80);
  if (!bool(b.waiver_accept)) errors.push('Read and accept the waiver.');
  if (!name || name.toLowerCase() !== String(c.name || '').trim().toLowerCase()) errors.push('Sign the waiver by typing your full name: ' + c.name + '.');
  if (errors.length) throw bad(errors.join(' '));
  const flagged = Object.values(answers).some(Boolean);
  db.prepare('INSERT OR IGNORE INTO profiles (user_id) VALUES (?)').run(c.id);
  db.prepare(`UPDATE profiles SET parq = ?, waiver_name = ?, waiver_signed_at = datetime('now'), waiver_version = ?, health_form_source = 'profile',
    updated_at = datetime('now') WHERE user_id = ?`).run(JSON.stringify({ answers, flagged }), name, WAIVER_VERSION, c.id);
  return getHealthForm(user, c.id);
}

// ---------- coach alerts ----------
const PAIN_WINDOW_DAYS = 14;
/** Open alerts for one client: unhandled pain reports in the last 14 days and the health form status. */
function alertsFor(clientId) {
  const since = addDays(serverToday(), -PAIN_WINDOW_DAYS);
  const pain = db.prepare('SELECT date, pain_where FROM daily_logs WHERE client_id = ? AND pain = 1 AND pain_ack_at IS NULL AND date >= ? ORDER BY date DESC').all(clientId, since);
  const h = healthFor(clientId);
  return { pain_open: pain.length, pain_latest: pain[0] || null, health_form_done: h.completed, health_flagged: h.flagged };
}
function openPainCount(coach) {
  if (!coach || coach.role !== 'coach') return 0;
  const since = addDays(serverToday(), -PAIN_WINDOW_DAYS);
  return db.prepare(`SELECT COUNT(DISTINCT l.client_id) n FROM daily_logs l JOIN users u ON u.id = l.client_id
    WHERE u.coach_id = ? AND u.status = 'active' AND COALESCE(u.is_test, 0) = 0 AND l.pain = 1 AND l.pain_ack_at IS NULL AND l.date >= ?`).get(coach.id, since).n;
}

// =====================================================================
// Query helpers for rewards.js (badges). Read-only; weeks start on Monday (same as rewards.js).
// =====================================================================
/** Every logged or inferred activity day for a client: Map<date, { strength, pilates, other_class, rest, water_hit, protein_hit, logged }>. */
function activityDays(clientId) {
  const days = new Map();
  const get = (d) => { if (!days.has(d)) days.set(d, { strength: false, pilates: false, other_class: false, rest: false, water_hit: null, protein_hit: null, logged: false }); return days.get(d); };
  for (const r of db.prepare('SELECT * FROM daily_logs WHERE client_id = ?').all(clientId)) {
    const x = get(r.date); x.logged = true;
    x.strength = x.strength || !!r.strength; x.pilates = !!r.pilates; x.other_class = !!r.other_class; x.rest = !!r.rest;
    x.water_hit = r.water_hit === null ? null : !!r.water_hit; x.protein_hit = r.protein_hit === null ? null : !!r.protein_hit;
  }
  for (const w of db.prepare('SELECT started_at FROM workouts WHERE client_id = ?').all(clientId)) get(localDate(w.started_at)).strength = true;
  return days;
}
/** Map<weekStart, { strength, pilates, other_class, sessions }> counting days (not entries). */
function weeklyCounts(clientId) {
  const weeks = new Map();
  for (const [d, x] of activityDays(clientId)) {
    const k = weekStart(d);
    if (!weeks.has(k)) weeks.set(k, { strength: 0, pilates: 0, other_class: 0, sessions: 0 });
    const w = weeks.get(k);
    if (x.strength) w.strength++; if (x.pilates) w.pilates++; if (x.other_class) w.other_class++;
    w.sessions += (x.strength ? 1 : 0) + (x.pilates ? 1 : 0);
  }
  return weeks;
}
/** Pilates sessions per week, oldest first: [{ week, count }]. */
function pilatesSessionsPerWeek(clientId) {
  return [...weeklyCounts(clientId)].filter(([, w]) => w.pilates).sort(([a], [b]) => (a < b ? -1 : 1)).map(([week, w]) => ({ week, count: w.pilates }));
}
function isFullWeek(w, strength, pilates) { return !!w && w.strength >= strength && w.pilates >= pilates; }
/** Weeks with all six sessions (default 3 strength days + 3 Pilates days): { weeks: [weekStart], count, longestRun }. */
function fullSessionWeeks(clientId, { strength = 3, pilates = 3 } = {}) {
  const wk = weeklyCounts(clientId);
  const full = [...wk].filter(([, w]) => isFullWeek(w, strength, pilates)).map(([k]) => k).sort();
  let longest = 0, run = 0, prev = null;
  for (const k of full) { run = prev && addDays(prev, 7) === k ? run + 1 : 1; longest = Math.max(longest, run); prev = k; }
  return { weeks: full, count: full.length, longestRun: longest };
}
/** Number of "moved up a step" records (optionally only for exercises matching a regex). */
function stepUpCount(clientId, match) {
  const rows = db.prepare('SELECT exercise FROM step_ups WHERE client_id = ?').all(clientId);
  return match ? rows.filter((r) => match.test(r.exercise)).length : rows.length;
}
/** Which days hit the water or protein target (the daily log answer wins, else the nutrition logs): { hit(date), first, today }. Read-only. */
function hitContext(clientId, kind) {
  if (kind !== 'water' && kind !== 'protein') throw new Error('kind must be water or protein');
  const key = kind + '_hit';
  const days = activityDays(clientId);
  const first = db.prepare(kind === 'water' ? 'SELECT MIN(date) d FROM water_logs WHERE client_id = ?' : 'SELECT MIN(date) d FROM food_logs WHERE client_id = ?').get(clientId).d;
  const dates = [...days.keys()].concat(first ? [first] : []).sort();
  const today = serverToday();
  if (!dates.length) return { hit: () => false, first: null, today };
  const start = dates[0] < today ? dates[0] : today;
  const nut = nutritionAuto(clientId, start, today);
  const hit = (d) => { const x = days.get(d); if (x && x[key] !== null) return x[key]; const n = nut.get(d); return !!(n && n[key]); };
  return { hit, first: start, today };
}
/** Water or protein target-hit streaks from the daily log, falling back to the nutrition logs: { longest, current }. */
function hitStreak(clientId, kind) {
  const { hit, first, today } = hitContext(clientId, kind);
  if (!first) return { longest: 0, current: 0 };
  let longest = 0, run = 0;
  for (let d = first; d <= today; d = addDays(d, 1)) { run = hit(d) ? run + 1 : 0; longest = Math.max(longest, run); }
  let current = 0; // today still counts as in progress: start from yesterday if today isn't hit yet
  for (let d = hit(today) ? today : addDays(today, -1); hit(d); d = addDays(d, -1)) current++;
  return { longest, current };
}
/** Days in each Monday-start week that hit the water or protein target: Map<weekStart, count>. */
function hitDaysPerWeek(clientId, kind) {
  const { hit, first, today } = hitContext(clientId, kind);
  const out = new Map();
  if (!first) return out;
  for (let d = first; d <= today; d = addDays(d, 1)) if (hit(d)) { const k = weekStart(d); out.set(k, (out.get(k) || 0) + 1); }
  return out;
}
function healthFormCompleted(clientId) { return healthFor(clientId).completed; }
/** Comebacks: a week with no strength or Pilates at all (after the client had started), followed by a full week.
 * Full = at least strengthDays strength days (Pilates is not required unless pilatesDays > 0). Returns { count, weeks: [comeback week] }. */
function comebacks(clientId, { strengthDays = 3, pilatesDays = 0 } = {}) {
  const wk = weeklyCounts(clientId);
  const starts = [...wk.keys()].sort();
  if (!starts.length) return { count: 0, weeks: [] };
  const out = [];
  for (let k = addDays(starts[0], 14); k <= weekStart(serverToday()); k = addDays(k, 7)) {
    const missed = wk.get(addDays(k, -7));
    if ((!missed || missed.sessions === 0) && isFullWeek(wk.get(k), strengthDays, pilatesDays)) out.push(k);
  }
  return { count: out.length, weeks: out };
}

module.exports = {
  EDIT_DAYS, localDate, weekStart,
  getDay, saveDay, addStepUp, listStepUps, deleteStepUp, ackPain, getWeek, recentDays,
  getHealthForm, submitHealthForm, alertsFor, openPainCount,
  activityDays, weeklyCounts, pilatesSessionsPerWeek, fullSessionWeeks, stepUpCount, hitStreak, hitDaysPerWeek, healthFormCompleted, comebacks,
};
