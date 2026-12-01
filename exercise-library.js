'use strict';
// Exercise master library (built by Hephaestus, library/exercises.json).
// `type` is the logger type the app uses ('strength' = weight x reps, 'cardio' = time/distance);
// `kind` keeps the library's own type ('strength' | 'cardio' | 'timed').
const RAW = require('./library/exercises.json');

const LIB = RAW.map((e) => ({ ...e, kind: e.type, type: e.type === 'strength' ? 'strength' : 'cardio' }));
const BY_KEY = new Map();
for (const e of LIB) {
  BY_KEY.set(e.name.toLowerCase(), e);
  for (const a of e.aliases || []) if (!BY_KEY.has(a.toLowerCase())) BY_KEY.set(a.toLowerCase(), e);
}
const BY_ID = new Map(LIB.map((e) => [e.id, e]));

function resolve(name) { return BY_KEY.get(String(name || '').trim().toLowerCase()) || BY_ID.get(String(name || '').trim()) || null; }
function typeOf(name) { const e = resolve(name); return e ? e.type : null; }
// Standard display name for a logged exercise; unknown (custom) names pass through unchanged.
function canonicalName(name) { const e = resolve(name); return e ? e.name : name; }
// Every lowercase name an exercise may have been logged under (name + aliases), so old history keeps matching.
function namesFor(name) {
  const e = resolve(name);
  const s = new Set([String(name || '').trim().toLowerCase()]);
  if (e) { s.add(e.name.toLowerCase()); for (const a of e.aliases || []) s.add(a.toLowerCase()); }
  return [...s];
}
module.exports = { EXERCISE_LIBRARY: LIB, typeOf, resolve, canonicalName, namesFor };
