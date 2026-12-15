'use strict';
// v2 features: member sign-up, daily habits, workout logger.
const { db } = require('./db');
const S = require('./services');
const { serverToday, addDays } = require('./dates');
const { EXERCISE_LIBRARY, typeOf, canonicalName, namesFor } = require('./exercise-library');
const R = require('./referral-source');
const inList = (names) => `(${names.map(() => '?').join(',')})`;

const { HttpError } = S;
const bad = (m) => new HttpError(400, m);
const forbidden = () => new HttpError(403, 'Not allowed');
const notFound = (m = 'Not found') => new HttpError(404, m);
const num = (v) => (v === '' || v === null || v === undefined || isNaN(Number(v)) ? null : Number(v));
const str = (v) => (v === undefined || v === null ? null : String(v).trim() || null);
const isDate = (d) => /^\d{4}-\d{2}-\d{2}$/.test(String(d || '')) && !isNaN(Date.parse(d + 'T00:00:00Z'));
function requireCoach(u) { if (u.role !== 'coach') throw forbidden(); }
function requireClientSelf(user, clientId) {
  const c = S.assertClientAccess(user, clientId);
  if (user.role !== 'client') throw new HttpError(403, 'Only the client can do this');
  return c;
}

// =====================================================================
// Member sign-up
// =====================================================================
const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/;
const EXPERIENCE = ['Beginner', 'Intermediate', 'Advanced'];
const EQUIPMENT = ['Full gym', 'Home dumbbells', 'Barbell and rack', 'Kettlebells', 'Bands', 'Bodyweight only'];
// Health screening questions (PAR-Q style). Any "yes" flags the application for Professor to review before training starts.
const PARQ = [
  ['heart', 'Has a doctor ever said you have a heart condition or high blood pressure?'],
  ['chest_pain', 'Do you feel pain in your chest at rest, during daily activities, or when you exercise?'],
  ['dizzy', 'Do you lose balance from dizziness, or have you lost consciousness in the last 12 months?'],
  ['chronic', 'Have you been diagnosed with another chronic medical condition (other than heart disease or high blood pressure)?'],
  ['meds', 'Are you currently taking prescribed medication for a chronic medical condition?'],
  ['joint', 'Do you have a bone, joint, or soft tissue problem that could be made worse by becoming more active?'],
  ['supervised', 'Has a doctor ever said you should only do medically supervised physical activity?'],
];
const WAIVER_VERSION = 'draft-2026-12-01';

function signup(body) {
  // Honeypot: real people never see or fill this field. Pretend success, store nothing.
  if (str(body.website) || str(body.company_url)) return { ok: true, pending: true };
  const name = str(body.name); const email = str(body.email); const password = String(body.password || '');
  const age = num(body.age); const height = num(body.height_in); const weight = num(body.weight);
  const goal = str(body.goal); const experience = str(body.experience); const days = num(body.days_per_week);
  const errors = [];
  if (!name || name.length < 2 || name.length > 80) errors.push('Enter your name (2-80 characters).');
  if (!email || email.length > 254 || !EMAIL_RE.test(email)) errors.push('Enter a valid email address.');
  if (password.length < 8 || password.length > 200) errors.push('Password must be at least 8 characters.');
  if (age === null || !Number.isInteger(age) || age < 13 || age > 100) errors.push('Age must be between 13 and 100.');
  if (height === null || height < 36 || height > 96) errors.push('Height must be between 3 ft and 8 ft.');
  if (weight === null || weight < 60 || weight > 700) errors.push('Weight must be between 60 and 700 lb.');
  if (!goal || goal.length > 500) errors.push('Tell us your main goal (up to 500 characters).');
  if (!EXPERIENCE.includes(experience)) errors.push('Pick your training experience.');
  if (days === null || !Number.isInteger(days) || days < 1 || days > 7) errors.push('Days per week must be 1-7.');
  const history = str(body.training_history); const injuries = str(body.injuries); const medical = str(body.medical);
  const equipment = (Array.isArray(body.equipment) ? body.equipment : String(body.equipment || '').split(',')).map((x) => String(x).trim()).filter((x) => EQUIPMENT.includes(x));
  const answers = {}; const pq = body.parq || {};
  for (const [k] of PARQ) {
    if (pq[k] === true || pq[k] === 'yes') answers[k] = true; else if (pq[k] === false || pq[k] === 'no') answers[k] = false;
    else { errors.push('Answer every health screening question.'); break; }
  }
  const flagged = Object.values(answers).some(Boolean);
  const waiverName = str(body.waiver_name);
  if (!history || history.length > 1000) errors.push('Tell us about your training history (up to 1000 characters).');
  if (!equipment.length) errors.push('Pick the equipment you have access to.');
  if (injuries && injuries.length > 1000) errors.push('Injuries can be up to 1000 characters.');
  if (medical && medical.length > 1000) errors.push('Medical notes can be up to 1000 characters.');
  if (body.waiver_accept !== true && body.waiver_accept !== 'on') errors.push('Read and accept the waiver.');
  if (!waiverName || waiverName.toLowerCase() !== (name || '').toLowerCase()) errors.push('Sign the waiver by typing your full name exactly as entered above.');
  const source = str(body.source);
  const sourceDetail = str(body.source_detail);
  const refCode = R.canonicalRefCode(body.ref_code);
  if (!source || !R.SOURCES.includes(source)) errors.push('Tell us how you heard about us.');
  if (sourceDetail && sourceDetail.length > 500) errors.push('Source details can be up to 500 characters.');
  if (body.ref_code != null && String(body.ref_code).trim().length > 80) errors.push('Referral code is too long.');
  if (errors.length) throw bad(errors.join(' '));
  if (db.prepare('SELECT 1 FROM users WHERE lower(email) = lower(?) OR (username IS NOT NULL AND lower(username) = lower(?))').get(email, email)) {
    throw new HttpError(409, 'An account with that email already exists. Try signing in.');
  }
  db.exec('BEGIN');
  try {
    const info = db.prepare(`INSERT INTO users (email, password_hash, role, name, coach_id, status, applied_at)
      VALUES (?, ?, 'client', ?, NULL, 'pending', datetime('now'))`).run(email, S.hashPassword(password), name);
    const id = Number(info.lastInsertRowid);
    db.prepare(`INSERT INTO profiles (user_id, age, height_in, start_weight, goal_summary, experience, days_available, training_schedule,
        training_history, equipment, injuries, medical, parq, waiver_name, waiver_signed_at, waiver_version, source, source_detail, ref_code, status)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), ?, ?, ?, ?, 'onboarding')`).run(id, age, height, weight, goal, experience, days,
      `${days} days a week available`, history, equipment.join(', '), injuries, medical, JSON.stringify({ answers, flagged }), waiverName, WAIVER_VERSION,
      source, sourceDetail, refCode);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  return { ok: true, pending: true, ...S.login(email, password) };
}

function listApplications(coach) {
  requireCoach(coach);
  return db.prepare(`SELECT u.id, u.name, u.email, u.applied_at, p.age, p.height_in, p.start_weight, p.goal_summary, p.experience, p.days_available,
      p.training_history, p.equipment, p.injuries, p.medical, p.parq, p.waiver_name, p.waiver_signed_at,
      p.source, p.source_detail, p.ref_code
    FROM users u LEFT JOIN profiles p ON p.user_id = u.id WHERE u.role = 'client' AND u.status = 'pending' AND COALESCE(u.is_test, 0) = 0 ORDER BY u.applied_at`).all()
    .map((a) => {
      let pq = null; try { pq = JSON.parse(a.parq || 'null'); } catch { pq = null; }
      const yes = pq ? PARQ.filter(([k]) => pq.answers && pq.answers[k]).map(([, q]) => q) : [];
      return R.decorateReferral({ ...a, parq: undefined, health_flagged: !!(pq && pq.flagged), health_yes: yes });
    });
}

function referralTally(coach) {
  requireCoach(coach);
  const rows = db.prepare(`SELECT u.status, p.source, p.source_detail, p.ref_code
    FROM users u LEFT JOIN profiles p ON p.user_id = u.id
    WHERE u.role = 'client' AND COALESCE(u.is_test, 0) = 0 AND (u.applied_at IS NOT NULL OR p.source IS NOT NULL OR p.ref_code IS NOT NULL)`).all();
  const bump = (map, key, approved) => {
    const cur = map.get(key) || { signups: 0, approved: 0 };
    cur.signups += 1;
    if (approved) cur.approved += 1;
    map.set(key, cur);
  };
  const bySource = new Map();
  const byPartner = new Map();
  for (const r of rows) {
    const approved = r.status === 'active';
    bump(bySource, r.source || 'Unknown', approved);
    if (r.ref_code) bump(byPartner, r.ref_code, approved);
  }
  const by_source = [...bySource.entries()]
    .map(([source, c]) => ({ source, signups: c.signups, approved: c.approved }))
    .sort((a, b) => b.signups - a.signups || a.source.localeCompare(b.source));
  const by_partner = [...byPartner.entries()]
    .map(([ref_code, c]) => {
      const partner = R.partnerFor(ref_code);
      return { ref_code, partner_name: partner ? partner.name : null, signups: c.signups, approved: c.approved };
    })
    .sort((a, b) => b.signups - a.signups || a.ref_code.localeCompare(b.ref_code));
  return { by_source, by_partner, total_signups: rows.length, total_approved: rows.filter((r) => r.status === 'active').length };
}
function pendingFor(coach, id) {
  requireCoach(coach);
  const u = db.prepare("SELECT * FROM users WHERE id = ? AND role = 'client' AND status = 'pending'").get(Number(id));
  if (!u) throw notFound('Application not found');
  return u;
}
function approveApplication(coach, id) {
  const u = pendingFor(coach, id);
  const p = db.prepare('SELECT * FROM profiles WHERE user_id = ?').get(u.id) || {};
  db.exec('BEGIN');
  try {
    db.prepare("UPDATE users SET status = 'active', coach_id = ?, reviewed_at = datetime('now') WHERE id = ?").run(coach.id, u.id);
    db.prepare("UPDATE profiles SET status = 'active', updated_at = datetime('now') WHERE user_id = ?").run(u.id);
    if (p.start_weight) {
      db.prepare('INSERT INTO measurements (client_id, date, weight, notes) VALUES (?, ?, ?, ?)').run(u.id, serverToday(), p.start_weight, 'From sign-up');
    }
    db.prepare('INSERT INTO messages (sender_id, recipient_id, body) VALUES (?, ?, ?)')
      .run(coach.id, u.id, `Welcome to Pantheon Fitness, ${u.name.split(' ')[0]}! Your application is approved. I'll set up your program and habits shortly.`);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  return S.publicUser(db.prepare('SELECT * FROM users WHERE id = ?').get(u.id));
}
function declineApplication(coach, id) {
  const u = pendingFor(coach, id);
  db.prepare("UPDATE users SET status = 'declined', reviewed_at = datetime('now') WHERE id = ?").run(u.id);
  db.prepare('DELETE FROM sessions WHERE user_id = ?').run(u.id);
  return { ok: true };
}

// =====================================================================
// Habits
// =====================================================================
function habitStats(habit, doneDates, ref) {
  const start = habit.start_date > ref ? ref : habit.start_date;
  let d = doneDates.has(ref) ? ref : addDays(ref, -1);
  let streak = 0;
  while (d >= start && doneDates.has(d)) { streak++; d = addDays(d, -1); }
  const pct = (n) => {
    let eligible = 0, done = 0;
    for (let i = 0; i < n; i++) {
      const day = addDays(ref, -i); if (day < start) break;
      eligible++; if (doneDates.has(day)) done++;
    }
    return { eligible, done, pct: eligible ? Math.round((done / eligible) * 100) : null };
  };
  const recent = [];
  for (let i = 13; i >= 0; i--) { const day = addDays(ref, -i); recent.push({ date: day, done: doneDates.has(day), eligible: day >= start }); }
  return { streak, d7: pct(7), d30: pct(30), done_today: doneDates.has(ref), recent };
}
function habitsFor(clientId, ref) {
  const habits = db.prepare('SELECT * FROM habits WHERE client_id = ? AND active = 1 ORDER BY ord, id').all(clientId);
  const logs = db.prepare('SELECT habit_id, date FROM habit_logs WHERE client_id = ? AND done = 1 AND date >= ?').all(clientId, addDays(ref, -400));
  const by = new Map();
  for (const l of logs) { if (!by.has(l.habit_id)) by.set(l.habit_id, new Set()); by.get(l.habit_id).add(l.date); }
  const list = habits.map((h) => ({ ...h, ...habitStats(h, by.get(h.id) || new Set(), ref) }));
  const agg = (k) => {
    const e = list.reduce((s, h) => s + h[k].eligible, 0); const d = list.reduce((s, h) => s + h[k].done, 0);
    return e ? Math.round((d / e) * 100) : null;
  };
  return { date: ref, habits: list, summary: { pct7: agg('d7'), pct30: agg('d30'),
    done_today: list.filter((h) => h.done_today).length, total: list.length } };
}
function listHabits(user, clientId, date) {
  const c = S.assertClientAccess(user, clientId);
  return habitsFor(c.id, isDate(date) ? date : serverToday());
}
function createHabit(user, clientId, b) {
  requireCoach(user);
  const c = S.assertClientAccess(user, clientId);
  const name = str(b.name); if (!name || name.length > 80) throw bad('Habit name is required (up to 80 characters)');
  const ord = db.prepare('SELECT COALESCE(MAX(ord), 0) + 1 n FROM habits WHERE client_id = ?').get(c.id).n;
  const info = db.prepare('INSERT INTO habits (client_id, name, target, unit, ord, start_date) VALUES (?, ?, ?, ?, ?, ?)')
    .run(c.id, name, num(b.target), str(b.unit), ord, isDate(b.start_date) ? b.start_date : serverToday());
  return db.prepare('SELECT * FROM habits WHERE id = ?').get(Number(info.lastInsertRowid));
}
function habitFor(user, id) {
  const h = db.prepare('SELECT * FROM habits WHERE id = ?').get(Number(id));
  if (!h) throw notFound('Habit not found');
  S.assertClientAccess(user, h.client_id); return h;
}
function updateHabit(user, id, b) {
  requireCoach(user);
  const h = habitFor(user, id);
  db.prepare('UPDATE habits SET name = ?, target = ?, unit = ? WHERE id = ?')
    .run(str(b.name) || h.name, b.target !== undefined ? num(b.target) : h.target, b.unit !== undefined ? str(b.unit) : h.unit, h.id);
  return db.prepare('SELECT * FROM habits WHERE id = ?').get(h.id);
}
function removeHabit(user, id) {
  requireCoach(user);
  const h = habitFor(user, id);
  db.prepare('UPDATE habits SET active = 0 WHERE id = ?').run(h.id); // keep history
}
function logHabit(user, id, date, b) {
  const h = habitFor(user, id);
  requireClientSelf(user, h.client_id);
  if (!h.active) throw bad('This habit was removed');
  if (!isDate(date)) throw bad('Bad date');
  const t = serverToday();
  if (date > addDays(t, 1) || date < addDays(t, -7)) throw bad('You can only check off the last 7 days');
  if (b.done) {
    db.prepare(`INSERT INTO habit_logs (habit_id, client_id, date, done) VALUES (?, ?, ?, 1)
      ON CONFLICT(habit_id, date) DO UPDATE SET done = 1, updated_at = datetime('now')`).run(h.id, h.client_id, date);
  } else {
    db.prepare('DELETE FROM habit_logs WHERE habit_id = ? AND date = ?').run(h.id, date);
  }
  return habitsFor(h.client_id, date);
}

// =====================================================================
// Workouts
// =====================================================================
const epley = (w, r) => (w > 0 && r > 0 ? (r === 1 ? w : w * (1 + r / 30)) : null);
const round1 = (x) => (x === null ? null : Math.round(x * 10) / 10);

function saveWorkout(user, clientId, b) {
  const c = requireClientSelf(user, clientId);
  const exercises = Array.isArray(b.exercises) ? b.exercises : [];
  if (exercises.length > 40) throw bad('Too many exercises');
  const rows = [];
  exercises.forEach((ex, ei) => {
    const raw = str(ex.name); if (!raw || raw.length > 80) return;
    const name = canonicalName(raw);
    const type = ['strength', 'cardio', 'timed'].includes(ex.type) ? ex.type : (typeOf(name) || 'strength');
    const sets = (Array.isArray(ex.sets) ? ex.sets : []).slice(0, 50).filter((s) => s && s.done);
    sets.forEach((s, si) => {
      if (type === 'timed') {
        const secs = num(s.duration_sec) ?? (num(s.duration_min) != null ? Math.round(num(s.duration_min) * 60) : null);
        if (secs === null || secs <= 0) return;
        if (secs > 24 * 3600) throw bad(`Check the numbers for ${name}`);
        rows.push({ name, type, ei, si, weight: null, reps: null, duration_sec: Math.round(secs), distance: null, e1rm: null });
      } else if (type === 'cardio') {
        const mins = num(s.duration_min); const dist = num(s.distance);
        if ((mins === null || mins <= 0) && (dist === null || dist <= 0)) return;
        if ((mins !== null && mins > 1440) || (dist !== null && dist > 500)) throw bad(`Check the numbers for ${name}`);
        rows.push({ name, type, ei, si, weight: null, reps: null, duration_sec: mins ? Math.round(mins * 60) : null, distance: dist, e1rm: null });
      } else {
        const w = num(s.weight) ?? 0; const r = num(s.reps);
        if (r === null || r <= 0) return;
        if (w < 0 || w > 2500 || r > 1000) throw bad(`Check the numbers for ${name}`);
        rows.push({ name, type, ei, si, weight: w, reps: Math.round(r), duration_sec: null, distance: null, e1rm: epley(w, Math.round(r)) });
      }
    });
  });
  if (!rows.length) throw bad('Complete at least one set before finishing');

  const now = new Date();
  let started = new Date(b.started_at);
  if (isNaN(started) || started > now || now - started > 12 * 3600e3) started = now;
  const duration = Math.round((now - started) / 1000);
  let dayId = num(b.program_day_id);
  if (dayId !== null) {
    const ok = db.prepare('SELECT 1 FROM program_days d JOIN programs p ON p.id = d.program_id WHERE d.id = ? AND p.client_id = ?').get(dayId, c.id);
    if (!ok) dayId = null;
  }
  // Previous bests (before this workout) for PR detection
  const names = [...new Set(rows.map((r) => r.name))];
  const prev = new Map();
  for (const n of names) {
    const ns = namesFor(n);
    const p = db.prepare(`SELECT MAX(e1rm) best FROM workout_sets WHERE client_id = ? AND lower(exercise) IN ${inList(ns)} AND done = 1`).get(c.id, ...ns);
    prev.set(n, p.best);
  }
  const best = new Map();
  for (const r of rows) if (r.e1rm && (!best.has(r.name) || r.e1rm > best.get(r.name).e1rm)) best.set(r.name, r);
  const prs = [];
  for (const [n, r] of best) {
    const before = prev.get(n);
    if (before === null || before === undefined || r.e1rm > before + 1e-9) {
      r.is_pr = 1;
      prs.push({ exercise: n, weight: r.weight, reps: r.reps, e1rm: round1(r.e1rm), previous: before ? round1(before) : null, first: !before });
    }
  }
  const volume = rows.reduce((s, r) => s + (r.weight || 0) * (r.reps || 0), 0);
  db.exec('BEGIN');
  let id;
  try {
    const info = db.prepare(`INSERT INTO workouts (client_id, name, program_day_id, started_at, finished_at, duration_sec, total_volume, total_sets, pr_count, notes)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(c.id, (str(b.name) || 'Workout').slice(0, 100), dayId, started.toISOString(), now.toISOString(),
      duration, volume, rows.length, prs.filter((p) => !p.first).length, str(b.notes));
    id = Number(info.lastInsertRowid);
    const ins = db.prepare(`INSERT INTO workout_sets (workout_id, client_id, exercise, ex_type, ex_order, set_order, weight, reps, duration_sec, distance, done, e1rm, is_pr)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`);
    for (const r of rows) ins.run(id, c.id, r.name, r.type, r.ei, r.si, r.weight, r.reps, r.duration_sec, r.distance, r.e1rm, r.is_pr || 0);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  return { workout: getWorkoutRow(id), prs };
}
function getWorkoutRow(id) {
  const w = db.prepare('SELECT * FROM workouts WHERE id = ?').get(id);
  const sets = db.prepare('SELECT * FROM workout_sets WHERE workout_id = ? ORDER BY ex_order, set_order').all(id);
  const exercises = [];
  for (const s of sets) {
    let e = exercises[exercises.length - 1];
    if (!e || e.name !== s.exercise || e.order !== s.ex_order) { e = { name: s.exercise, type: s.ex_type, order: s.ex_order, sets: [] }; exercises.push(e); }
    e.sets.push({ weight: s.weight, reps: s.reps, duration_sec: s.duration_sec, distance: s.distance, e1rm: round1(s.e1rm), is_pr: !!s.is_pr });
  }
  return { ...w, exercises };
}
function getWorkout(user, id) {
  const w = db.prepare('SELECT * FROM workouts WHERE id = ?').get(Number(id));
  if (!w) throw notFound('Workout not found');
  S.assertClientAccess(user, w.client_id);
  const full = getWorkoutRow(w.id);
  full.prs = db.prepare('SELECT exercise, weight, reps, e1rm FROM workout_sets WHERE workout_id = ? AND is_pr = 1').all(w.id)
    .map((p) => ({ ...p, e1rm: round1(p.e1rm) }));
  return full;
}
function listWorkouts(user, clientId) {
  const c = S.assertClientAccess(user, clientId);
  const ws = db.prepare('SELECT * FROM workouts WHERE client_id = ? ORDER BY finished_at DESC LIMIT 100').all(c.id);
  for (const w of ws) {
    w.exercises = db.prepare('SELECT exercise, COUNT(*) sets FROM workout_sets WHERE workout_id = ? GROUP BY ex_order, exercise ORDER BY ex_order').all(w.id);
  }
  return ws;
}
function deleteWorkout(user, id) {
  const w = db.prepare('SELECT * FROM workouts WHERE id = ?').get(Number(id));
  if (!w) throw notFound('Workout not found');
  S.assertClientAccess(user, w.client_id);
  db.prepare('DELETE FROM workouts WHERE id = ?').run(w.id);
}
function lastPerformance(user, clientId, names) {
  const c = S.assertClientAccess(user, clientId);
  const out = {};
  for (const n of (names || []).slice(0, 40)) {
    const ns = namesFor(n);
    const last = db.prepare(`SELECT w.id, w.finished_at FROM workouts w JOIN workout_sets s ON s.workout_id = w.id
      WHERE w.client_id = ? AND lower(s.exercise) IN ${inList(ns)} ORDER BY w.finished_at DESC LIMIT 1`).get(c.id, ...ns);
    if (!last) continue;
    out[n] = { date: last.finished_at, sets: db.prepare(`SELECT weight, reps, duration_sec, distance FROM workout_sets
      WHERE workout_id = ? AND lower(exercise) IN ${inList(ns)} ORDER BY ex_order, set_order`).all(last.id, ...ns) };
  }
  return out;
}
function exerciseHistory(user, clientId, name) {
  const c = S.assertClientAccess(user, clientId);
  const ns = namesFor(name);
  return db.prepare(`SELECT w.id workout_id, w.finished_at, MAX(s.e1rm) best_e1rm, MAX(s.weight) top_weight,
      SUM(COALESCE(s.weight,0) * COALESCE(s.reps,0)) volume, COUNT(*) sets, MAX(s.reps) max_reps,
      SUM(COALESCE(s.duration_sec,0)) duration_sec, SUM(COALESCE(s.distance,0)) distance
    FROM workout_sets s JOIN workouts w ON w.id = s.workout_id
    WHERE s.client_id = ? AND lower(s.exercise) IN ${inList(ns)} GROUP BY w.id ORDER BY w.finished_at`).all(c.id, ...ns)
    .map((r) => ({ ...r, best_e1rm: round1(r.best_e1rm) }));
}
function personalRecords(user, clientId) {
  const c = S.assertClientAccess(user, clientId);
  const rows = db.prepare(`SELECT s.exercise, s.ex_type, s.weight, s.reps, s.e1rm, s.duration_sec, s.distance, w.finished_at
    FROM workout_sets s JOIN workouts w ON w.id = s.workout_id WHERE s.client_id = ?`).all(c.id);
  const by = new Map();
  for (const r of rows) {
    const disp = canonicalName(r.exercise);
    const k = disp.toLowerCase();
    const cur = by.get(k) || { exercise: disp, type: r.ex_type, best: null, heaviest: null, longest: null, sessions: new Set() };
    cur.sessions.add(r.finished_at);
    if (r.e1rm && (!cur.best || r.e1rm > cur.best.e1rm)) cur.best = { weight: r.weight, reps: r.reps, e1rm: round1(r.e1rm), date: r.finished_at };
    if (r.weight && (!cur.heaviest || r.weight > cur.heaviest.weight)) cur.heaviest = { weight: r.weight, reps: r.reps, date: r.finished_at };
    if (r.ex_type === 'timed' && r.duration_sec && (!cur.longest || r.duration_sec > (cur.longest.duration_sec || 0))) {
      cur.longest = { distance: null, duration_sec: r.duration_sec, date: r.finished_at };
    } else if (r.distance && (!cur.longest || r.distance > cur.longest.distance)) {
      cur.longest = { distance: r.distance, duration_sec: r.duration_sec, date: r.finished_at };
    }
    by.set(k, cur);
  }
  return [...by.values()].map((x) => ({ ...x, sessions: x.sessions.size }))
    .sort((a, b) => (b.best?.e1rm || 0) - (a.best?.e1rm || 0) || a.exercise.localeCompare(b.exercise));
}
function workoutSummaryForClient(clientId) {
  const last = db.prepare('SELECT finished_at FROM workouts WHERE client_id = ? ORDER BY finished_at DESC LIMIT 1').get(clientId);
  const n7 = db.prepare("SELECT COUNT(*) n FROM workouts WHERE client_id = ? AND finished_at >= ?").get(clientId, new Date(Date.now() - 7 * 864e5).toISOString()).n;
  return { last_workout: last ? last.finished_at : null, workouts_7d: n7 };
}

// =====================================================================
// Seed helpers / migrations
// =====================================================================
const AMARI_HABITS = [
  ['10k steps', 10000, 'steps'], ['Sleep 7+ hours', 7, 'hours'], ['Drink 100 oz water', 100, 'oz'],
  ['Hit 180 g protein', 180, 'g'], ['Log all meals', null, null],
];
function seedAmariHabits() {
  if (db.prepare("SELECT value FROM meta WHERE key = 'amari_habits_v1'").get()) return false;
  const amari = db.prepare("SELECT id FROM users WHERE lower(email) = 'amari@pantheon.example' AND role = 'client'").get();
  if (amari && !db.prepare('SELECT 1 FROM habits WHERE client_id = ?').get(amari.id)) {
    AMARI_HABITS.forEach(([name, target, unit], i) => db.prepare('INSERT INTO habits (client_id, name, target, unit, ord) VALUES (?, ?, ?, ?, ?)')
      .run(amari.id, name, target, unit, i + 1));
  }
  if (amari) db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('amari_habits_v1', datetime('now'))").run();
  return !!amari;
}

module.exports = {
  EXERCISE_LIBRARY, PARQ, EQUIPMENT, WAIVER_VERSION, SOURCES: R.SOURCES, signup, listApplications, approveApplication, declineApplication,
  referralTally,
  listHabits, createHabit, updateHabit, removeHabit, logHabit, habitsFor,
  saveWorkout, getWorkout, listWorkouts, deleteWorkout, lastPerformance, exerciseHistory, personalRecords, workoutSummaryForClient,
  seedAmariHabits, serverToday,
};
