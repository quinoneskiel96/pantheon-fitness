'use strict';
// Starter programs forged by Hephaestus (library/program-templates.json).
// Starter programs plus Hephaestus's specialty programs (bone health, athletic, speed,
// strength, post-therapy, injury prevention, corrective, After-PT). Slugs are free-form.
// Week 1 lives in `days`; later weeks are described in `progression` / `weekly_plan`.
const RAW = require('./library/program-templates.json');
const LIB = require('./library/exercises.json');

const GOAL_LABELS = {
  'fat-loss': 'Fat loss',
  'muscle-gain': 'Muscle gain',
  'gen-strength': 'General strength',
  'bone-health': 'Bone health',
  'athletic-performance': 'Athletic performance',
  'speed-agility': 'Speed & agility',
  'max-strength': 'Max strength',
  'return-to-training': 'Return to training',
  'injury-prevention': 'Injury prevention',
  'corrective': 'Corrective',
};
const LEVEL_LABELS = { beginner: 'Beginner', intermediate: 'Intermediate' };
const GOALS = new Set(Object.keys(GOAL_LABELS));
const LEVELS = new Set(Object.keys(LEVEL_LABELS));
const DAYS_PER_WEEK = [2, 3, 4]; // 2 = short add-on meant to run alongside another program
const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const EX_FIELDS = ['ord', 'exercise_id', 'name', 'sets', 'reps', 'load', 'rest', 'notes'];

function isNonEmptyString(v) { return typeof v === 'string' && v.trim().length > 0; }

function validateTemplates(templates = RAW, library = LIB) {
  const errors = [];
  const err = (id, m) => errors.push(`[${id}] ${m}`);
  const byId = new Map(library.map((e) => [e.id, e]));
  if (!Array.isArray(templates)) return ['templates must be an array'];
  if (templates.length < 12) err('file', `expected at least 12 templates, found ${templates.length}`);
  const slugs = new Set();
  for (const t of templates) {
    const id = t && t.slug ? t.slug : '(no slug)';
    if (!t || typeof t !== 'object') { err(id, 'template must be an object'); continue; }
    if (!isNonEmptyString(t.slug)) err(id, 'missing slug');
    else if (!SLUG_RE.test(t.slug)) err(id, 'slug must be lowercase letters, numbers and dashes');
    if (slugs.has(t.slug)) err(id, 'duplicate slug'); slugs.add(t.slug);
    for (const f of ['name', 'description', 'goal', 'level', 'phase', 'progression', 'home_substitutions']) {
      if (!isNonEmptyString(t[f])) err(id, `missing/empty ${f}`);
    }
    if (!GOALS.has(t.goal)) err(id, `bad goal ${t.goal}`);
    if (!LEVELS.has(t.level)) err(id, `bad level ${t.level}`);
    if (t.hidden != null && typeof t.hidden !== 'boolean') err(id, 'hidden must be a boolean if set');
    if (typeof t.days_per_week !== 'number' || !DAYS_PER_WEEK.includes(t.days_per_week)) err(id, `days_per_week must be one of ${DAYS_PER_WEEK.join(', ')}`);
    if (typeof t.weeks !== 'number' || t.weeks < 1) err(id, 'weeks must be a positive number');
    if (!Array.isArray(t.weekly_plan)) err(id, 'weekly_plan must be an array');
    if (!Array.isArray(t.days)) { err(id, 'days must be an array'); continue; }
    if (t.days.length !== t.days_per_week) err(id, `days.length (${t.days.length}) must equal days_per_week`);
    t.days.forEach((d, di) => {
      const dl = `${id} day ${di + 1}`;
      if (typeof d.day_order !== 'number' || d.day_order !== di + 1) err(dl, `day_order must be the number ${di + 1}`);
      if (!isNonEmptyString(d.name)) err(dl, 'missing name');
      if (!['lift', 'cardio'].includes(d.type)) err(dl, `type must be lift or cardio, got ${d.type}`);
      if (!Array.isArray(d.exercises)) { err(dl, 'exercises must be an array'); return; }
      d.exercises.forEach((e, ei) => {
        const el = `${dl} ex ${ei + 1}`;
        for (const f of EX_FIELDS) {
          if (typeof e[f] !== 'string') err(el, `${f} must be text (got ${typeof e[f]})`);
        }
        if (!isNonEmptyString(e.exercise_id) || !isNonEmptyString(e.name)) return;
        const lib = byId.get(e.exercise_id);
        if (!lib) { err(el, `unknown exercise_id ${e.exercise_id}`); return; }
        if (e.name !== lib.name) err(el, `name "${e.name}" != library "${lib.name}"`);
      });
    });
  }
  return errors;
}

const LOAD_ERRORS = validateTemplates();
if (LOAD_ERRORS.length) {
  throw new Error('Invalid program templates:\n' + LOAD_ERRORS.join('\n'));
}

const TEMPLATES = RAW.map((t) => ({ ...t }));
const BY_SLUG = new Map(TEMPLATES.map((t) => [t.slug, t]));

function publicTemplate(t, { full = true } = {}) {
  if (!t) return null;
  const base = {
    slug: t.slug,
    name: t.name,
    description: t.description,
    goal: t.goal,
    goal_label: GOAL_LABELS[t.goal] || t.goal,
    level: t.level,
    level_label: LEVEL_LABELS[t.level] || t.level,
    days_per_week: t.days_per_week,
    weeks: t.weeks,
    phase: t.phase,
  };
  if (!full) {
    return { ...base, day_count: t.days.length, day_names: t.days.map((d) => d.name) };
  }
  return {
    ...base,
    weekly_plan: t.weekly_plan,
    progression: t.progression,
    home_substitutions: t.home_substitutions,
    days: t.days,
  };
}

function listTemplates(filters = {}, { full = false, includeHidden = false } = {}) {
  let list = includeHidden ? TEMPLATES : TEMPLATES.filter((t) => !t.hidden);
  const goal = filters.goal && String(filters.goal).trim();
  const level = filters.level && String(filters.level).trim();
  const days = filters.days_per_week === '' || filters.days_per_week == null ? null : Number(filters.days_per_week);
  if (goal) list = list.filter((t) => t.goal === goal);
  if (level) list = list.filter((t) => t.level === level);
  if (Number.isFinite(days)) list = list.filter((t) => t.days_per_week === days);
  return list.map((t) => publicTemplate(t, { full }));
}

function isHidden(t) { return !!(t && t.hidden); }

function getTemplate(slug) {
  return BY_SLUG.get(String(slug || '').trim()) || null;
}

function week1Notes(t) {
  const w = (t.weekly_plan || []).find((row) => String(row.week) === '1');
  if (!w) return null;
  return ['Week 1 — ' + (w.focus || 'Week 1'), w.work, w.effort].filter((s) => s && String(s).trim()).join(' ');
}

function buildProgramDescription(t) {
  const parts = [t.description && t.description.trim()];
  if (t.phase) parts.push('Phase: ' + t.phase.trim());
  const plan = t.weekly_plan || [];
  if (plan.length) {
    const lines = plan.map((w) => {
      const head = `Week ${w.week}${w.focus ? ' — ' + w.focus : ''}`;
      return [head, w.work, w.effort].filter((s) => s && String(s).trim()).join('\n');
    });
    parts.push('Weekly plan:\n' + lines.join('\n\n'));
  }
  if (t.progression) parts.push('Progression:\n' + t.progression.trim());
  if (t.home_substitutions) parts.push('Home substitutions:\n' + t.home_substitutions.trim());
  return parts.filter(Boolean).join('\n\n');
}

function daysForProgram(t) {
  const notes = week1Notes(t);
  return [...(t.days || [])]
    .sort((a, b) => a.day_order - b.day_order)
    .map((d) => ({
      name: d.name,
      type: d.type,
      notes,
      exercises: [...(d.exercises || [])]
        .sort((a, b) => Number(a.ord) - Number(b.ord))
        .map((e) => ({
          name: e.name,
          sets: e.sets,
          reps: e.reps,
          load: e.load,
          rest: e.rest,
          notes: e.notes,
        })),
    }));
}

module.exports = {
  GOAL_LABELS, LEVEL_LABELS, DAYS_PER_WEEK, TEMPLATES,
  validateTemplates, listTemplates, getTemplate, publicTemplate, isHidden,
  buildProgramDescription, daysForProgram, week1Notes,
};
