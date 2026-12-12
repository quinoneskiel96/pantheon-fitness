'use strict';
// Progress for the program honors in the Hall of Olympus (the extra calisthenics badges).
// Read-only: it never writes. It builds on the helpers at the bottom of daily-log.js and on the workout and check-in data.
// Pain reports on the daily log are never read here, so they can't count toward or against any honor.
const { db } = require('./db');
const DL = require('./daily-log');
const { serverToday, addDays } = require('./dates');

const DAY_MS = 86400e3;
const STRENGTH_DAYS_PER_WEEK = 3; // Day A, B and C
const dayNum = (d) => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10));
const isDate = (d) => /^\d{4}-\d{2}-\d{2}$/.test(String(d || ''));

/** The client's active calisthenics program (the same rule that shows the calisthenics honors), or null. */
function activeProgram(clientId) {
  return db.prepare("SELECT id, name, description, start_date, created_at FROM programs WHERE client_id = ? AND status = 'active' AND lower(name) LIKE '%calisthenics%' ORDER BY id DESC").get(clientId) || null;
}

/**
 * The program laid out by program week. Week 1 is the Monday-start week of programs.start_date, or (when that is empty)
 * of the first workout logged on or after the program was created. Nothing is stored; it is worked out each time.
 * A strength day is Day A, B or C (workouts.program_day_id) or, for a workout not tied to a program day, its calendar date.
 * { program, anchor, workouts, days(week), weekRange(week), weekOf(date), firstWeek, currentWeek }
 */
function programWeeks(clientId) {
  const program = activeProgram(clientId);
  const out = { program, anchor: null, workouts: 0, firstWeek: null, currentWeek: null,
    days: () => 0, weekRange: () => null, weekOf: () => null, hasWorkouts: () => false };
  if (!program) return out;
  const startDate = isDate(program.start_date) ? program.start_date : null;
  const from = startDate || DL.localDate(program.created_at);
  const rows = db.prepare('SELECT w.started_at, d.day_order, d.program_id FROM workouts w LEFT JOIN program_days d ON d.id = w.program_day_id WHERE w.client_id = ?').all(clientId);
  const byDate = new Map(); // date -> { tags: Set(day_order), untagged }
  for (const r of rows) {
    const date = DL.localDate(r.started_at);
    const tagged = r.program_id === program.id;
    if (!tagged && date < from) continue; // before the program began
    if (!byDate.has(date)) byDate.set(date, { tags: new Set(), untagged: false });
    const e = byDate.get(date);
    if (tagged) e.tags.add(r.day_order); else e.untagged = true;
  }
  const dates = [...byDate.keys()].sort();
  out.workouts = dates.length;
  out.anchor = startDate ? DL.weekStart(startDate) : (dates.length ? DL.weekStart(dates[0]) : null);
  if (!out.anchor) return out;
  const anchor = out.anchor;
  out.weekOf = (d) => Math.floor((dayNum(DL.weekStart(d)) - dayNum(anchor)) / (7 * DAY_MS)) + 1;
  out.weekRange = (n) => ({ from: addDays(anchor, (n - 1) * 7), to: addDays(anchor, (n - 1) * 7 + 6) });
  const keys = new Map(); // week -> Set of strength-day keys
  for (const date of dates) {
    const e = byDate.get(date); const wk = out.weekOf(date);
    if (!keys.has(wk)) keys.set(wk, new Set());
    if (e.tags.size) for (const t of e.tags) keys.get(wk).add('D' + t); else keys.get(wk).add('T' + date);
  }
  const counts = new Map([...keys].map(([wk, set]) => [wk, Math.min(STRENGTH_DAYS_PER_WEEK, set.size)]));
  out.days = (wk) => counts.get(wk) || 0;
  out.hasWorkouts = () => dates.length > 0;
  const active = [...counts.keys()].filter((wk) => counts.get(wk) > 0).sort((a, b) => a - b);
  out.firstWeek = active.length ? active[0] : null;
  out.currentWeek = out.weekOf(serverToday());
  return out;
}

/** Strength days logged across program weeks from..to (each week counts at most Day A, B and C). */
function phaseDays(pw, fromWeek, toWeek) {
  let n = 0; for (let w = fromWeek; w <= toWeek; w++) n += pw.days(w); return n;
}
/** The most strength days logged in any one program week (0 to 3). */
function bestWeekDays(pw) {
  let best = 0;
  if (pw.firstWeek === null) return 0;
  for (let w = pw.firstWeek; w <= pw.currentWeek; w++) best = Math.max(best, pw.days(w));
  return best;
}
/** Comebacks: a program week with no strength workouts, after the client had started, followed by a week with all of Day A, B and C. */
function comebackCount(pw) {
  if (pw.firstWeek === null) return 0;
  let n = 0;
  for (let w = pw.firstWeek + 2; w <= pw.currentWeek; w++) if (pw.days(w - 1) === 0 && pw.days(w) >= STRENGTH_DAYS_PER_WEEK) n++;
  return n;
}
/** Laurel of the Deload (week 8): first deload day = 1, second = 2, all three days plus the week 8 check-in = 3. */
function deloadParts(clientId, pw) {
  if (!pw.anchor) return 0;
  const days = pw.days(8);
  const r = pw.weekRange(8);
  const checkin = !!db.prepare('SELECT 1 FROM checkins WHERE client_id = ? AND date BETWEEN ? AND ? LIMIT 1').get(clientId, r.from, r.to);
  return Math.min(days, 2) + (days >= STRENGTH_DAYS_PER_WEEK && checkin ? 1 : 0);
}
/** Main lifts: the first three working exercises of each program day (warm-ups and cooldowns are skipped). Lower-case names. */
function mainLifts(programId) {
  const rows = db.prepare('SELECT d.day_order, e.name, e.notes FROM exercises e JOIN program_days d ON d.id = e.day_id WHERE d.program_id = ? ORDER BY d.day_order, e.ord').all(programId);
  const perDay = new Map();
  for (const r of rows) {
    if (/^\s*(warm-?up|cool-?down)/i.test(r.notes || '')) continue;
    if (!perDay.has(r.day_order)) perDay.set(r.day_order, []);
    if (perDay.get(r.day_order).length < 3) perDay.get(r.day_order).push(String(r.name).trim().toLowerCase());
  }
  return [...new Set([...perDay.values()].flat())];
}
/** Nike's Laurel: two goals. 1) a strength day in each of the 8 program weeks, 2) every main lift moved up at least one step. */
function nikeGoals(clientId, pw) {
  let weeks = 0;
  if (pw.anchor) for (let w = 1; w <= 8; w++) if (pw.days(w) > 0) weeks++;
  const lifts = pw.program ? mainLifts(pw.program.id) : [];
  const moved = new Set(db.prepare('SELECT exercise FROM step_ups WHERE client_id = ?').all(clientId).map((r) => String(r.exercise).trim().toLowerCase()));
  const up = lifts.filter((l) => moved.has(l)).length;
  const goals = (weeks === 8 ? 1 : 0) + (lifts.length && up === lifts.length ? 1 : 0);
  return { goals, weeks, up, lifts: lifts.length };
}
/** Does the client have an active water or protein target from the coach? */
function hasTarget(clientId, col) {
  const t = db.prepare('SELECT protein, water_oz, status FROM nutrition_targets WHERE client_id = ?').get(clientId);
  return !!(t && t.status !== 'draft' && t[col]);
}
/** Tidekeeper needs Pilates: shown when the program mentions Pilates or the client has logged any. */
function usesPilates(clientId) {
  const p = activeProgram(clientId);
  if (!p) return false;
  if (/pilates/i.test(p.name + ' ' + (p.description || ''))) return true;
  return DL.pilatesSessionsPerWeek(clientId).length > 0;
}

function programMetric(clientId, key) {
  const pw = programWeeks(clientId);
  const firstDone = pw.hasWorkouts() ? 1 : 0;
  switch (key) {
    case 'hermes_sandals': return { value: firstDone, applicable: true };
    case 'horkos': return { value: (DL.healthFormCompleted(clientId) ? 1 : 0) + firstDone, applicable: true };
    case 'week_olympus': return { value: bestWeekDays(pw), applicable: true };
    case 'halfway_olympus': return { value: phaseDays(pw, 1, 4), applicable: true };
    case 'hephaestus': return { value: phaseDays(pw, 5, 7), applicable: true };
    case 'hades': return { value: comebackCount(pw), applicable: true };
    case 'athena_ladder': return { value: DL.stepUpCount(clientId), applicable: true };
    case 'trident': return { value: DL.hitStreak(clientId, 'water').longest, applicable: true, note: hasTarget(clientId, 'water_oz') ? null : 'Professor sets your daily water target' };
    case 'demeter_table': return { value: Math.max(0, ...DL.hitDaysPerWeek(clientId, 'protein').values()), applicable: true, note: hasTarget(clientId, 'protein') ? null : 'Professor sets your daily protein target' };
    case 'tidekeeper': return { value: DL.fullSessionWeeks(clientId).longestRun, applicable: true };
    case 'deload_laurel': return { value: deloadParts(clientId, pw), applicable: true };
    case 'nike_program': {
      const g = nikeGoals(clientId, pw);
      return { value: g.goals, applicable: true, note: g.goals < 2 ? `Weeks trained ${g.weeks}/8 · main lifts moved up ${g.up}/${g.lifts}` : null };
    }
    default: return null;
  }
}
module.exports = { activeProgram, programWeeks, phaseDays, bestWeekDays, comebackCount, deloadParts, mainLifts, nikeGoals, usesPilates, programMetric };
