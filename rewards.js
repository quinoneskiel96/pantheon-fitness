'use strict';
// Myth-themed rewards ("Hall of Olympus"). Computed server-side from habits, journal and workouts.
const { db } = require('./db');
const S = require('./services');
const { serverToday, addDays } = require('./dates');
const PH = require('./program-honors');

const TIERS = ['bronze', 'silver', 'gold'];
const TROPHIES = [
  { key: 'hermes', name: 'Hermes', title: 'Swift of Foot', desc: 'Longest streak on a step habit', unit: 'days', tiers: [7, 30, 100] },
  { key: 'poseidon', name: 'Poseidon', title: 'Lord of the Waters', desc: 'Longest streak on a water habit', unit: 'days', tiers: [7, 30, 100] },
  { key: 'athena', name: 'Athena', title: 'Wisdom of the Journal', desc: 'Longest daily journal streak', unit: 'days', tiers: [7, 30, 100] },
  { key: 'apollo', name: 'Apollo', title: 'Golden Consistency', desc: '30-day habit completion (after 14+ days of habits)', unit: '%', tiers: [60, 80, 95] },
  { key: 'atlas', name: 'Atlas', title: 'Bearer of the Heavens', desc: 'Best deadlift (estimated 1RM)', unit: 'lb', tiers: [225, 315, 405] },
  { key: 'hercules', name: 'Hercules', title: 'The Twelve Labors', desc: 'Total workouts logged', unit: 'workouts', tiers: [10, 50, 150] },
  { key: 'nike', name: 'Nike', title: 'Goddess of Victory', desc: 'Personal records broken', unit: 'PRs', tiers: [5, 25, 75] },
];
// Program-specific honors: shown only while the client's active program is a calisthenics program.
const CALISTHENICS_TROPHIES = [
  { key: 'zeus', name: 'Zeus', title: 'Ascent to Olympus', desc: 'Calisthenics: most strict pull-ups in one set', unit: 'reps', tiers: [1, 3, 5] },
  { key: 'achilles', name: 'Achilles', title: 'Shield of Achilles', desc: 'Calisthenics: most full push-ups in one set', unit: 'reps', tiers: [5, 10, 20] },
  { key: 'artemis', name: 'Artemis', title: "The Huntress's Rhythm", desc: 'Calisthenics: weeks with all 3 strength days done', unit: 'weeks', tiers: [2, 4, 8] },
  { key: 'demeter', name: 'Demeter', title: 'Harvest of Strength', desc: 'Calisthenics: bodyweight gained since your start', unit: 'lb', tiers: [2, 5, 8] },
  { key: 'hestia', name: 'Hestia', title: 'Keeper of the Hearth', desc: 'Calisthenics: weekly check-ins sent', unit: 'check-ins', tiers: [2, 4, 8] },
  { key: 'aphrodite', name: 'Aphrodite', title: 'Sculpted by the Gods', desc: 'Calisthenics: lower-body working sets logged', unit: 'sets', tiers: [50, 150, 300] },
];
// Program extras (Hephaestus's 12 badges), shown on the same calisthenics gate. Tiers are [bronze, silver, gold].
// single: true is a one-time honor, shown as one medal (bronze) instead of three.
const PROGRAM_TROPHIES = [
  { key: 'hermes_sandals', name: 'Hermes', title: "Hermes' Sandals", desc: 'Calisthenics: first strength day logged', unit: 'workouts', tiers: [1, 2, 3], single: true },
  { key: 'horkos', name: 'Horkos', title: 'Oath of Olympus', desc: 'Calisthenics: health form and waiver done, plus first strength workout', unit: 'steps', tiers: [1, 2, 2] },
  { key: 'week_olympus', name: 'Olympus', title: 'Week of Olympus', desc: 'Calisthenics: strength days logged in your best week (Day A, B and C)', unit: 'days', tiers: [1, 2, 3] },
  { key: 'halfway_olympus', name: 'Janus', title: 'Halfway to Olympus', desc: 'Calisthenics: strength days logged in weeks 1 to 4 (Base phase)', unit: 'days', tiers: [4, 8, 12] },
  { key: 'hephaestus', name: 'Hephaestus', title: "Hephaestus' Forge", desc: 'Calisthenics: strength days logged in weeks 5 to 7 (Build phase)', unit: 'days', tiers: [3, 6, 9] },
  { key: 'hades', name: 'Hades', title: 'Return from the Underworld', desc: 'Calisthenics: missed a week, then came back and completed the next week in full', unit: 'comebacks', tiers: [1, 2, 3] },
  { key: 'athena_ladder', name: 'Athena', title: "Athena's Ladder", desc: 'Calisthenics: rungs climbed above your starting rung, across all ladders', unit: 'rungs', tiers: [1, 4, 8] },
  { key: 'trident', name: 'Poseidon', title: 'Trident of Poseidon', desc: 'Calisthenics: longest run of days hitting your daily water target', unit: 'days', tiers: [3, 5, 7] },
  { key: 'demeter_table', name: 'Demeter', title: "Demeter's Table", desc: 'Calisthenics: days in one week you hit your protein target', unit: 'days', tiers: [3, 4, 5] },
  { key: 'tidekeeper', name: 'Nereus', title: 'Tidekeeper', desc: 'Calisthenics: weeks in a row with all 6 sessions, 3 strength days and 3 Pilates classes', unit: 'weeks', tiers: [1, 2, 4] },
  { key: 'deload_laurel', name: 'Olympia', title: 'Laurel of the Deload', desc: 'Calisthenics: week 8 deload strength days done, plus the week 8 check-in', unit: 'parts', tiers: [1, 2, 3] },
  { key: 'nike_program', name: 'Nike', title: "Nike's Laurel", desc: 'Calisthenics: 8 weeks finished, and every main lift moved up at least one rung', unit: 'goals', tiers: [1, 2, 2] },
];
const ALL_TROPHIES = [...TROPHIES, ...CALISTHENICS_TROPHIES, ...PROGRAM_TROPHIES];
function hasCalisthenicsProgram(clientId) {
  return !!db.prepare("SELECT 1 FROM programs WHERE client_id = ? AND status = 'active' AND lower(name) LIKE '%calisthenics%'").get(clientId);
}
function wantsWeightGain(clientId) {
  const p = db.prepare('SELECT goal_summary FROM profiles WHERE user_id = ?').get(clientId);
  const g = (p && p.goal_summary) || '';
  return /gain(ing)? (weight|mass|muscle)|weight gain|bulk|lean[- ]mass|put on (weight|size)/i.test(g) && !/lose|loss|cut|lean(ing)? out/i.test(g);
}
// Demeter (weight gained) only shows for clients whose goal is gaining weight; Tidekeeper only where the program involves Pilates.
function trophiesFor(clientId) {
  if (!hasCalisthenicsProgram(clientId)) return TROPHIES;
  const gain = wantsWeightGain(clientId);
  const pilates = PH.usesPilates(clientId);
  return ALL_TROPHIES.filter((t) => (t.key !== 'demeter' || gain) && (t.key !== 'tidekeeper' || pilates));
}
function bestReps(clientId, include, exclude) {
  const rows = db.prepare('SELECT exercise, MAX(reps) r FROM workout_sets WHERE client_id = ? AND done = 1 AND reps IS NOT NULL GROUP BY exercise').all(clientId);
  return rows.filter((x) => include.test(x.exercise) && !exclude.test(x.exercise)).reduce((m, x) => Math.max(m, x.r || 0), 0);
}
function weekKey(d) { // Monday of the week, from YYYY-MM-DD
  const dt = new Date(d.slice(0, 10) + 'T12:00:00Z'); const dow = (dt.getUTCDay() + 6) % 7;
  return addDays(d.slice(0, 10), -dow);
}

function longestRun(dates) {
  const sorted = [...new Set(dates)].sort();
  let best = 0, run = 0, prev = null;
  for (const d of sorted) { run = prev && addDays(prev, 1) === d ? run + 1 : 1; best = Math.max(best, run); prev = d; }
  return best;
}
function habitStreak(clientId, re) {
  const habits = db.prepare('SELECT id, name, unit, start_date FROM habits WHERE client_id = ?').all(clientId).filter((h) => re.test(`${h.name} ${h.unit || ''}`));
  let best = 0;
  // same rule as the habit stats: days before the habit was assigned don't count
  for (const h of habits) best = Math.max(best, longestRun(db.prepare('SELECT date FROM habit_logs WHERE habit_id = ? AND done = 1 AND date >= ?').all(h.id, h.start_date || '0000').map((r) => r.date)));
  return { value: best, applicable: habits.length > 0 };
}
function consistency(clientId) {
  const habits = db.prepare('SELECT id, start_date FROM habits WHERE client_id = ? AND active = 1').all(clientId);
  if (!habits.length) return { value: 0, applicable: false };
  const ref = serverToday();
  let eligible = 0, done = 0, maxDays = 0;
  for (const h of habits) {
    const logs = new Set(db.prepare('SELECT date FROM habit_logs WHERE habit_id = ? AND done = 1 AND date >= ?').all(h.id, addDays(ref, -30)).map((r) => r.date));
    let days = 0;
    for (let i = 0; i < 30; i++) { const d = addDays(ref, -i); if (h.start_date && d < h.start_date) break; days++; eligible++; if (logs.has(d)) done++; }
    maxDays = Math.max(maxDays, days);
  }
  const pct = eligible ? Math.round((done / eligible) * 100) : 0;
  return { value: maxDays >= 14 ? pct : 0, applicable: true, note: maxDays < 14 ? `Unlocks after 14 days of habits (${maxDays}/14)` : null };
}
function metric(clientId, key) {
  switch (key) {
    case 'hermes': return habitStreak(clientId, /step/i);
    case 'poseidon': return habitStreak(clientId, /water|hydrat|\boz\b/i);
    case 'athena': return { value: longestRun(db.prepare('SELECT date FROM journal_entries WHERE client_id = ?').all(clientId).map((r) => r.date)), applicable: true };
    case 'apollo': return consistency(clientId);
    case 'atlas': {
      const r = db.prepare(`SELECT MAX(e1rm) v FROM workout_sets WHERE client_id = ? AND done = 1 AND lower(exercise) LIKE '%deadlift%'
        AND lower(exercise) NOT LIKE '%romanian%' AND lower(exercise) NOT LIKE '%stiff%' AND lower(exercise) NOT LIKE '%rdl%'`).get(clientId);
      return { value: r.v ? Math.round(r.v) : 0, applicable: true };
    }
    case 'hercules': return { value: db.prepare('SELECT COUNT(*) n FROM workouts WHERE client_id = ?').get(clientId).n, applicable: true };
    case 'nike': return { value: db.prepare('SELECT COALESCE(SUM(pr_count), 0) n FROM workouts WHERE client_id = ?').get(clientId).n, applicable: true };
    case 'zeus': return { value: bestReps(clientId, /pull-?ups?\b|chin-?ups?\b/i, /negative|band|assist|jump|inverted|eccentric/i), applicable: true };
    case 'achilles': return { value: bestReps(clientId, /push-?ups?\b/i, /incline|knee|wall|hands-elevated|negative|eccentric|pike/i), applicable: true };
    case 'artemis': {
      const weeks = new Map();
      for (const w of db.prepare('SELECT started_at FROM workouts WHERE client_id = ?').all(clientId)) { const k = weekKey(w.started_at); weeks.set(k, (weeks.get(k) || 0) + 1); }
      return { value: [...weeks.values()].filter((n) => n >= 3).length, applicable: true };
    }
    case 'demeter': {
      const ws = db.prepare(`SELECT date, weight, created_at FROM measurements WHERE client_id = ? AND weight IS NOT NULL
        UNION ALL SELECT date, weight, created_at FROM checkins WHERE client_id = ? AND weight IS NOT NULL ORDER BY date, created_at`).all(clientId, clientId);
      if (ws.length < 2) return { value: 0, applicable: true, note: ws.length ? 'Log your weight at check-in to track gains' : null };
      return { value: Math.max(0, Math.round((ws[ws.length - 1].weight - ws[0].weight) * 10) / 10), applicable: true };
    }
    case 'hestia': return { value: db.prepare('SELECT COUNT(*) n FROM checkins WHERE client_id = ?').get(clientId).n, applicable: true };
    case 'aphrodite': {
      const re = /squat|lunge|split|bridge|hip thrust|glute|hamstring|deadlift|calf|step-?up|abduction/i;
      const rows = db.prepare('SELECT exercise, COUNT(*) n FROM workout_sets WHERE client_id = ? AND done = 1 GROUP BY exercise').all(clientId);
      return { value: rows.filter((x) => re.test(x.exercise)).reduce((m, x) => m + x.n, 0), applicable: true };
    }
    default: return PH.programMetric(clientId, key) || { value: 0, applicable: false };
  }
}
function computeTrophies(clientId) {
  return trophiesFor(clientId).map((t) => {
    const m = metric(clientId, t.key);
    const tiers = t.single ? t.tiers.slice(0, 1) : t.tiers; // a one-time honor has bronze only
    let tierIdx = -1;
    tiers.forEach((th, i) => { if (m.value >= th) tierIdx = i; });
    const next = tierIdx < tiers.length - 1 ? { tier: TIERS[tierIdx + 1], threshold: tiers[tierIdx + 1] } : null;
    const prevTh = tierIdx >= 0 ? tiers[tierIdx] : 0;
    const progress = next ? Math.max(0, Math.min(100, Math.round(((m.value - prevTh) / (next.threshold - prevTh)) * 100))) : 100;
    return { key: t.key, name: t.name, title: t.title, desc: t.desc, unit: t.unit, value: m.value, applicable: m.applicable, note: m.note || null,
      tiers: tiers.map((th, i) => ({ tier: TIERS[i], threshold: th, earned: i <= tierIdx })),
      tier: tierIdx >= 0 ? TIERS[tierIdx] : null, next, progress };
  });
}

/** Computes trophies, records newly reached tiers, and (for the client only) returns unseen awards. */
function getTrophies(user, clientId) {
  const c = S.assertClientAccess(user, clientId);
  const list = computeTrophies(c.id);
  const ins = db.prepare('INSERT OR IGNORE INTO trophy_awards (client_id, trophy_key, tier) VALUES (?, ?, ?)');
  for (const t of list) for (const tr of t.tiers) if (tr.earned) ins.run(c.id, t.key, tr.tier);
  const awards = db.prepare('SELECT trophy_key, tier, earned_at, seen_at FROM trophy_awards WHERE client_id = ?').all(c.id);
  for (const t of list) {
    for (const tr of t.tiers) { const a = awards.find((x) => x.trophy_key === t.key && x.tier === tr.tier); tr.earned_at = a ? a.earned_at : null; if (a) tr.earned = true; }
    // once won, an honor is kept even if the metric later dips (e.g. Apollo %)
    const won = t.tiers.filter((x) => x.earned); if (won.length) t.tier = won[won.length - 1].tier;
  }
  const order = (tier) => TIERS.indexOf(tier);
  const shown = new Set(list.map((t) => t.key));
  const fresh = user.role === 'client' ? awards.filter((a) => !a.seen_at && shown.has(a.trophy_key)) : [];
  const byKey = new Map(); // celebrate only the highest new tier per trophy
  for (const a of fresh) if (!byKey.has(a.trophy_key) || order(a.tier) > order(byKey.get(a.trophy_key).tier)) byKey.set(a.trophy_key, a);
  const newly = [...byKey.values()].map((a) => { const t = list.find((x) => x.key === a.trophy_key); return { key: a.trophy_key, tier: a.tier, name: t.name, title: t.title, desc: t.desc, value: t.value, unit: t.unit }; });
  return { trophies: list, earned: awards.length, total: list.reduce((n, t) => n + t.tiers.length, 0), new: newly };
}
function markSeen(user, clientId) {
  const c = S.assertClientAccess(user, clientId);
  if (user.role !== 'client') throw new S.HttpError(403, 'Only the client can do this');
  db.prepare("UPDATE trophy_awards SET seen_at = datetime('now') WHERE client_id = ? AND seen_at IS NULL").run(c.id);
  return { ok: true };
}
module.exports = { TROPHIES, CALISTHENICS_TROPHIES, PROGRAM_TROPHIES, getTrophies, markSeen, longestRun };
