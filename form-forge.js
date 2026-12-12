'use strict';
// Form Forge (beta): Hephaestus's on-device pose tracker, coach-only and behind a feature flag.
//  - Flag: env FORM_TRACKER_BETA (1/true/on/yes) OR the coach-only setting stored in `meta`. Off by default.
//  - Everything here answers 404 to anyone who is not the coach, and to the coach while the flag is off.
//  - A summary (pantheon.formcheck.v1 JSON) becomes DRAFT comments. Nothing reaches a client until the coach accepts a draft.
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { db } = require('./db');
const S = require('./services');
const FC = require('./form-checks');

const DIR = path.join(__dirname, 'form-tracker');
const VENDOR_DIR = path.join(DIR, 'vendor');
const SETTING_KEY = 'form_tracker_beta';
const EXERCISES = new Set(['goblet_squat', 'split_squat', 'glute_bridge', 'back_squat', 'deadlift', 'bench_press']);

// The deadlift "back rounding" check is only a proxy (hip-shoulder-ear angle drift from a 2D pose estimate).
// It must never be worded to a client as a statement about their back. Coach views say it is a possible
// back position change to review on video; the draft text that a client would see on Accept is a neutral cue.
const PROXY_TYPES = new Set(['back_rounding_proxy']);
const PROXY_COACH_LABEL = 'Possible back position change, review video';
const PROXY_CLIENT_CUE = 'Brace and stay tall through the pull';
const TYPE_LABELS = { back_rounding_proxy: PROXY_COACH_LABEL.toLowerCase() };
/** Unmeasured checks must never show up as results (elbow flare / uneven lockout need a head- or foot-end view). */
const UNMEASURED_TYPES = new Set(['elbow_flare', 'uneven_lockout']);
const SEVERITIES = new Set(['warn', 'info', 'tip']);
const MAX_DRAFTS = 100;
const MAX_JSON_CHARS = 200_000;

const notFound = () => new S.HttpError(404, 'Not found');
const bad = (m) => new S.HttpError(400, m);

function envOn() { return /^(1|true|on|yes)$/i.test(String(process.env.FORM_TRACKER_BETA || '').trim()); }
function settingOn() {
  const row = db.prepare('SELECT value FROM meta WHERE key = ?').get(SETTING_KEY);
  return !!row && row.value === '1';
}
function enabled() { return envOn() || settingOn(); }
function selfHosted() {
  return fs.existsSync(path.join(VENDOR_DIR, 'pose_landmarker_lite.task')) && fs.existsSync(path.join(VENDOR_DIR, 'vision_bundle.mjs'));
}
/** Only the coach ever gets this object; clients get nothing (the key is absent from /me). */
function featuresFor(user) {
  if (!user || user.role !== 'coach') return undefined;
  return { form_tracker: enabled(), form_tracker_env: envOn(), form_tracker_self_hosted: selfHosted() };
}
function requireBeta(user) {
  if (!user || user.role !== 'coach' || !enabled()) throw notFound();
}
function requireCoachOnly(user) {
  if (!user || user.role !== 'coach') throw notFound();
}

function status(user) {
  requireCoachOnly(user);
  return featuresFor(user);
}
function setEnabled(user, on) {
  requireCoachOnly(user);
  db.prepare("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(SETTING_KEY, on ? '1' : '0');
  return featuresFor(user);
}

// review.js is the tracker's own ESM helper; load it once so the server uses exactly Hephaestus's draft logic.
let reviewPromise = null;
function review() {
  if (!reviewPromise) reviewPromise = import(pathToFileURL(path.join(DIR, 'js', 'review.js')).href);
  return reviewPromise;
}

const finite = (v) => typeof v === 'number' && Number.isFinite(v);
const cleanText = (v, max = 300) => String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max);

/** Untrusted-input check on top of review.js isValidSummary: shape, caps, and the clip it is supposed to describe. */
async function validateSummary(summary, fc) {
  const R = await review();
  if (!R.isValidSummary(summary)) throw bad('That is not a Form Forge summary (pantheon.formcheck.v1).');
  if (!EXERCISES.has(summary.exercise.id)) throw bad('Unsupported exercise in summary.');
  if (!summary.totals || !finite(summary.totals.reps)) throw bad('Summary totals are missing.');
  if (!summary.source || summary.source.mode !== 'upload') {
    throw bad('Only clip analyses can be attached: live-camera sets have no timestamps in the uploaded clip. Analyze the clip instead.');
  }
  for (const list of ['faults', 'tips', 'partialAttempts']) {
    if (summary[list] !== undefined && !Array.isArray(summary[list])) throw bad('Summary ' + list + ' is malformed.');
  }
  const items = [...(summary.faults || []), ...(summary.tips || []), ...(summary.partialAttempts || [])];
  if (items.some((it) => it && UNMEASURED_TYPES.has(it.type))) throw bad('Summary contains a check this tool does not measure.');
  if (items.length > MAX_DRAFTS) throw bad('Summary has too many flagged moments (max ' + MAX_DRAFTS + ').');
  const clipLen = fc.duration_sec != null ? Number(fc.duration_sec) : null;
  for (const it of items) {
    if (!it || !finite(it.tSec) || it.tSec < 0) throw bad('Summary has a bad timestamp.');
    if (clipLen != null && it.tSec > clipLen + 1.5) throw bad('Summary timestamps run past the end of this clip. Was it made from a different video?');
  }
  const sd = summary.source.durationSec;
  if (clipLen != null && finite(sd) && Math.abs(sd - clipLen) > 2.5) {
    throw bad('Summary is for a ' + sd.toFixed(1) + ' s clip but this video is ' + clipLen.toFixed(1) + ' s. Was it made from a different video?');
  }
  return R;
}

/** Coach-only wording for proxy checks in stored summaries (the raw summary is kept untouched in summary_json). */
function coachTotals(t) {
  if (!t || !t.faultsByType) return t;
  const byType = {};
  for (const [k, v] of Object.entries(t.faultsByType)) byType[PROXY_TYPES.has(k) ? 'possible_back_position_change' : k] = v;
  return { ...t, faultsByType: byType };
}
function coachReps(reps) {
  const fix = (f) => (f && PROXY_TYPES.has(f.type) ? { ...f, cue: PROXY_COACH_LABEL } : f);
  return (reps || []).map((r) => ({ ...r, faults: (r.faults || []).map(fix), tips: (r.tips || []).map(fix) }));
}
function draftRows(fcId) {
  return db.prepare('SELECT * FROM form_check_drafts WHERE form_check_id = ? ORDER BY at_sec, id').all(fcId)
    .map((d) => (PROXY_TYPES.has(d.fault_type) ? { ...d, coach_label: PROXY_COACH_LABEL, proxy: true } : d));
}
function analysisView(fc) {
  const a = db.prepare('SELECT * FROM form_check_analyses WHERE form_check_id = ?').get(fc.id);
  if (!a) return { analysis: null, drafts: draftRows(fc.id) };
  const summary = JSON.parse(a.summary_json);
  return {
    analysis: {
      headline: a.headline, tool_version: a.tool_version, exercise_id: a.exercise_id, created_at: a.created_at,
      trust_label: 'Auto-detected (2D pose estimate). Coach to confirm before anything is sent.',
      totals: coachTotals(summary.totals), reps: coachReps(summary.reps), framing: summary.framing, thresholds_used: summary.thresholdsUsed || null,
      disclaimer: summary.disclaimer || null,
    },
    drafts: draftRows(fc.id),
  };
}

function getAnalysis(user, fcId) {
  requireBeta(user);
  const fc = FC.getFormCheck(user, fcId);
  return analysisView(fc);
}

async function saveAnalysis(user, fcId, body) {
  requireBeta(user);
  const fc = FC.getFormCheck(user, fcId);
  const summary = body && body.summary;
  if (!summary || JSON.stringify(summary).length > MAX_JSON_CHARS) throw bad('Summary is missing or too large.');
  const R = await validateSummary(summary, fc);
  // Which drafts came from a proxy check? (review.js drops the fault type, so match on time, rep and cue.)
  const proxyKey = new Set((summary.faults || []).concat(summary.tips || []).filter((f) => f && PROXY_TYPES.has(f.type))
    .map((f) => `${f.tSec}|${f.rep}|Rep ${f.rep}: ${f.cue}`));
  const drafts = R.summaryToDraftComments(summary).map((d) => {
    const proxy = proxyKey.has(`${d.tSec}|${d.rep}|${d.text}`);
    return {
      at_sec: Math.round(Number(d.tSec) * 10) / 10,
      rep: Number.isInteger(d.rep) ? d.rep : null,
      severity: SEVERITIES.has(d.severity) ? d.severity : 'warn',
      // A client may read this if the coach accepts it, so a proxy check gets a neutral cue, never a claim about their back.
      text: proxy ? cleanText(`Rep ${d.rep}: ${PROXY_CLIENT_CUE}`) : cleanText(d.text),
      fault_type: proxy ? 'back_rounding_proxy' : null,
    };
  }).filter((d) => d.text && finite(d.at_sec));
  let headline = cleanText(R.summaryHeadline(summary), 300);
  for (const [raw, label] of Object.entries(TYPE_LABELS)) headline = headline.split(raw.replace(/_/g, ' ')).join(label);
  db.exec('BEGIN');
  try {
    db.prepare(`INSERT INTO form_check_analyses (form_check_id, exercise_id, headline, tool_version, summary_json, created_by)
      VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(form_check_id) DO UPDATE SET exercise_id = excluded.exercise_id, headline = excluded.headline,
      tool_version = excluded.tool_version, summary_json = excluded.summary_json, created_by = excluded.created_by, created_at = datetime('now')`)
      .run(fc.id, summary.exercise.id, headline, cleanText(summary.tool && summary.tool.version, 40) || null, JSON.stringify(summary), user.id);
    // A re-run replaces drafts the coach has not touched; accepted and dismissed ones are kept as a record.
    db.prepare("DELETE FROM form_check_drafts WHERE form_check_id = ? AND status = 'draft'").run(fc.id);
    const ins = db.prepare('INSERT INTO form_check_drafts (form_check_id, at_sec, rep, severity, text, fault_type) VALUES (?, ?, ?, ?, ?, ?)');
    for (const d of drafts) ins.run(fc.id, d.at_sec, d.rep, d.severity, d.text, d.fault_type);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  return analysisView(fc);
}

function draftFor(user, draftId) {
  requireBeta(user);
  const d = db.prepare('SELECT * FROM form_check_drafts WHERE id = ?').get(Number(draftId));
  if (!d) throw new S.HttpError(404, 'Draft not found');
  const fc = FC.getFormCheck(user, d.form_check_id); // 403/404 unless this is the coach's own client
  return { d, fc };
}

/** Coach approves a draft (optionally edited): only now does it become a real comment the client can see. */
function acceptDraft(user, draftId, body = {}) {
  const { d, fc } = draftFor(user, draftId);
  if (d.status !== 'draft') throw bad('That draft was already ' + d.status + '.');
  const text = body.text !== undefined ? cleanText(body.text, 2000) : d.text;
  if (!text) throw bad('Comment is empty');
  // A proxy check cannot see the spine: do not let its draft reach a client worded as a finding about their back.
  if (PROXY_TYPES.has(d.fault_type) && /\b(rounded|rounding|rounds|round(ed)? back|back is round)/i.test(text)) {
    throw bad('This check is only a rough proxy. Word it as a cue (for example "Brace and stay tall"), not as a finding about their back.');
  }
  const at = body.at_sec !== undefined && body.at_sec !== '' ? Number(body.at_sec) : d.at_sec;
  const comment = FC.addFormCheckComment(user, fc.id, { at_sec: at, body: text });
  db.prepare("UPDATE form_check_drafts SET status = 'accepted', comment_id = ?, text = ? WHERE id = ?").run(comment.id, text, d.id);
  return { comment, ...analysisView(fc) };
}
function dismissDraft(user, draftId) {
  const { d, fc } = draftFor(user, draftId);
  if (d.status !== 'draft') throw bad('That draft was already ' + d.status + '.');
  db.prepare("UPDATE form_check_drafts SET status = 'dismissed' WHERE id = ?").run(d.id);
  return analysisView(fc);
}

/** { formCheckId: pendingDraftCount } for the coach's queue. */
function draftCounts(user) {
  requireBeta(user);
  const rows = db.prepare(`SELECT d.form_check_id id, COUNT(*) n FROM form_check_drafts d
    JOIN form_checks fc ON fc.id = d.form_check_id JOIN users u ON u.id = fc.client_id
    WHERE d.status = 'draft' AND u.coach_id = ? GROUP BY d.form_check_id`).all(user.id);
  return Object.fromEntries(rows.map((r) => [r.id, r.n]));
}

// ---------- static assets (coach-only, flag-gated, whitelisted) ----------
const COOKIE = 'pf_ft';
function cookieToken(req) {
  const raw = req.headers.cookie || '';
  for (const part of raw.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === COOKIE) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return null;
}
/** Starts a short browser session so the iframe and its ES modules can load without putting a token in a URL. */
function startSession(user, token, req, res) {
  requireBeta(user);
  const parts = [`${COOKIE}=${encodeURIComponent(token)}`, 'Path=/form-tracker', 'HttpOnly', 'SameSite=Strict', 'Max-Age=28800'];
  if (req.secure) parts.push('Secure');
  res.append('Set-Cookie', parts.join('; '));
  const q = new URLSearchParams({ embed: '1', parentOrigin: req.protocol + '://' + req.get('host') });
  if (selfHosted()) q.set('vendor', '1');
  return { url: '/form-tracker/?' + q.toString() };
}
const ALLOWED_PATH = /^\/(?:index\.html|css\/[\w.-]+\.css|js\/[\w.-]+\.js|vendor\/[\w./-]+)?$/;
function assetGate(req, res, next) {
  const user = S.userForToken(cookieToken(req));
  if (!user || user.role !== 'coach' || (user.status || 'active') !== 'active' || !enabled()) return res.status(404).type('text').send('Not found');
  if (!ALLOWED_PATH.test(req.path) || req.path.includes('..')) return res.status(404).type('text').send('Not found');
  res.set('X-Frame-Options', 'SAMEORIGIN');
  res.set('Cache-Control', req.path.startsWith('/vendor/') ? 'private, max-age=31536000, immutable' : 'private, no-cache');
  next();
}
function assetHeaders(res, file) {
  if (file.endsWith('.mjs')) res.setHeader('Content-Type', 'text/javascript; charset=utf-8');
  else if (file.endsWith('.wasm')) res.setHeader('Content-Type', 'application/wasm');
  else if (file.endsWith('.task')) res.setHeader('Content-Type', 'application/octet-stream');
}

module.exports = {
  DIR, VENDOR_DIR, enabled, envOn, featuresFor, status, setEnabled, requireBeta,
  getAnalysis, saveAnalysis, acceptDraft, dismissDraft, draftCounts,
  startSession, assetGate, assetHeaders, validateSummary,
};
