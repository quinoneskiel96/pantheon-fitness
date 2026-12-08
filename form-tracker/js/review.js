/* Helpers for the coach review queue (see INTEGRATION.md). Pure functions, no DOM. */

/**
 * Turn a Form Forge summary into DRAFT timestamped coach comments.
 * These are suggestions only — the coach edits/approves before anything reaches the client.
 * @returns {{tSec:number, rep:number|null, severity:string, text:string}[]} sorted by time
 */
export function summaryToDraftComments(summary) {
  const out = [];
  for (const f of summary.faults || []) out.push({ tSec: f.tSec, rep: f.rep, severity: f.severity, text: `Rep ${f.rep}: ${f.cue}` });
  for (const t of summary.tips || []) out.push({ tSec: t.tSec, rep: t.rep, severity: 'tip', text: `Rep ${t.rep}: ${t.cue}` });
  for (const p of summary.partialAttempts || []) out.push({ tSec: p.tSec, rep: null, severity: 'warn', text: `Partial attempt — ${p.cue}` });
  return out.sort((a, b) => a.tSec - b.tSec);
}

/** One-line headline for the review-queue card. */
export function summaryHeadline(summary) {
  const t = summary.totals;
  const faults = Object.entries(t.faultsByType || {}).map(([k, n]) => `${k.replace(/_/g, ' ')} ×${n}`).join(', ');
  return `${summary.exercise.name} (${summary.exercise.view}): ${t.reps} rep${t.reps === 1 ? '' : 's'}, ${t.cleanReps} clean` + (faults ? ` — flags: ${faults}` : ' — no flags');
}

/** Minimal shape check before you accept a summary from the browser (never trust client JSON blindly). */
export function isValidSummary(s) {
  return !!s && s.schema === 'pantheon.formcheck.v1' && typeof s.exercise?.id === 'string' && Array.isArray(s.reps) && Array.isArray(s.faults)
    && Number.isFinite(s.totals?.reps) && JSON.stringify(s).length < 200_000;
}
