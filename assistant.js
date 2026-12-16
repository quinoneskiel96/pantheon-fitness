'use strict';
// Apollo assistant integration.
// - Outbound webhook: when a client sends an in-app message, POST a signed JSON event to APOLLO_WEBHOOK_URL (fire-and-forget).
// - Scoped assistant token: read-only client context, non-marking message history, and creating PENDING drafts.
// - Coach drafts queue: nothing an assistant drafts reaches a client until the coach approves it.
const crypto = require('node:crypto');
const fs = require('node:fs');
const media = require('./media');
const { db } = require('./db');
const S = require('./services');
const DL = require('./daily-log');
const { serverToday, addDays } = require('./dates');

const { HttpError } = S;
const bad = (m) => new HttpError(400, m);
const notFound = (m = 'Not found') => new HttpError(404, m);

const ASSISTANT_LABEL = 'Apollo · Pantheon assistant';
const DEFAULT_BASE_URL = 'https://app.pantheonfitness.net';
const FLAGS = ['pain', 'health', 'needs_professor'];
// Complimentary clients (never pitch them). Used when profiles.comped is not set.
const COMPED_CLIENT_IDS = [2, 5]; // Amari, Jenna

// ---------- schema (guarded; safe on every start) ----------
db.exec(`
CREATE TABLE IF NOT EXISTS assistant_tokens (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_used_at TEXT,
  revoked_at TEXT
);
CREATE TABLE IF NOT EXISTS assistant_drafts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  client_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body TEXT NOT NULL,
  in_reply_to INTEGER,
  flag TEXT CHECK (flag IS NULL OR flag IN ('pain','health','needs_professor')),
  note TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','discarded')),
  edited_body TEXT,
  message_id INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  decided_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_assistant_drafts_status ON assistant_drafts(status, created_at);
`);
function addColumn(table, col, def) {
  const has = db.prepare('PRAGMA table_info(' + table + ')').all().some((c) => c.name === col);
  if (!has) db.exec('ALTER TABLE ' + table + ' ADD COLUMN ' + col + ' ' + def);
}
addColumn('messages', 'sender_label', 'TEXT');        // set on approved assistant replies
addColumn('messages', 'assistant_flags', 'TEXT');     // JSON array of flags detected on a client message
addColumn('profiles', 'comped', 'INTEGER');           // 1 = complimentary client

// Direct replies Apollo sends on its own (Professor allowed this on 2026-12-14). Recorded so the coach can review them.
db.exec(`
CREATE TABLE IF NOT EXISTS assistant_direct_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  message_id INTEGER NOT NULL,
  client_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  in_reply_to INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_assistant_direct_client ON assistant_direct_messages(client_id, created_at);
`);
addColumn('messages', 'assistant_direct', 'INTEGER DEFAULT 0'); // 1 = sent by Apollo without coach approval

const sha256 = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');

// If APOLLO_TOKEN_HASH (sha256 hex of the assistant token) is set, make sure that token is active.
// The plaintext token never needs to be on the server.
function syncTokenFromEnv() {
  const h = String(process.env.APOLLO_TOKEN_HASH || '').trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(h)) return false;
  const row = db.prepare('SELECT id, revoked_at FROM assistant_tokens WHERE token_hash = ?').get(h);
  if (!row) db.prepare("INSERT INTO assistant_tokens (name, token_hash) VALUES ('apollo', ?)").run(h);
  else if (row.revoked_at) db.prepare('UPDATE assistant_tokens SET revoked_at = NULL WHERE id = ?').run(row.id);
  if (process.env.APOLLO_TOKEN_REVOKE_OTHERS === '1') {
    db.prepare("UPDATE assistant_tokens SET revoked_at = datetime('now') WHERE token_hash <> ? AND revoked_at IS NULL").run(h);
  }
  return true;
}
syncTokenFromEnv();

function verifyAssistantToken(token) {
  if (!token || typeof token !== 'string' || token.length < 20 || token.length > 200) return false;
  const h = sha256(token);
  const rows = db.prepare('SELECT id, token_hash FROM assistant_tokens WHERE revoked_at IS NULL').all();
  let ok = null;
  for (const r of rows) {
    if (r.token_hash.length === h.length && crypto.timingSafeEqual(Buffer.from(r.token_hash), Buffer.from(h))) ok = r;
  }
  if (ok) db.prepare("UPDATE assistant_tokens SET last_used_at = datetime('now') WHERE id = ?").run(ok.id);
  return !!ok;
}

// ---------- flags ----------
const PAIN_WORDS = /\b(hurt\w*|pain\w*|injur\w*|sharp|dizz\w*|chest|faint\w*|numb\w*|swell\w*|swollen|sore|aches?|aching|strain\w*|sprain\w*)\b/i;
function healthInfo(clientId) {
  return DL.getHealthForm({ id: clientId, role: 'client' }, clientId);
}
function parseFlags(s) { try { const a = JSON.parse(s || '[]'); return Array.isArray(a) ? a : []; } catch { return []; } }
function messageFlags(clientId, text) {
  const flags = [];
  if (PAIN_WORDS.test(String(text || ''))) flags.push('pain');
  try {
    const h = healthInfo(clientId);
    if (h.completed && (h.flagged || (h.yes && h.yes.length))) flags.push('health');
  } catch { /* ignore */ }
  return flags;
}

// ---------- webhook ----------
function sign(rawBody, secret) {
  return 'sha256=' + crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
}
function baseUrl() {
  return String(process.env.APP_BASE_URL || DEFAULT_BASE_URL).replace(/\/+$/, '');
}
const imagePath = (messageId) => '/api/assistant/messages/' + messageId + '/image';
const imageUrl = (messageId) => baseUrl() + imagePath(messageId);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pending = new Set();

async function deliver(url, rawBody, secret, { fetchImpl = globalThis.fetch, timeoutMs = 5000, retries = 3, backoffMs = [1000, 3000, 8000] } = {}) {
  let lastErr = '';
  for (let attempt = 0; attempt <= retries; attempt++) {
    if (attempt) await sleep(backoffMs[Math.min(attempt - 1, backoffMs.length - 1)]);
    try {
      const r = await fetchImpl(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'user-agent': 'pantheon-fitness-webhook', 'x-hub-signature-256': sign(rawBody, secret) },
        body: rawBody,
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (r.ok) return { ok: true, attempts: attempt + 1, status: r.status };
      lastErr = 'HTTP ' + r.status;
      if (r.status >= 400 && r.status < 500 && r.status !== 408 && r.status !== 429) break; // client errors won't succeed on retry
    } catch (e) {
      lastErr = (e && (e.name === 'TimeoutError' || e.name === 'AbortError')) ? 'timeout'
        : String((e && e.cause && e.cause.code) || (e && e.message) || e).slice(0, 120);
    }
  }
  return { ok: false, error: lastErr };
}

/** Called after a CLIENT message is stored. Never throws; never blocks the send. */
function notifyClientMessage(client, msg, opts = {}) {
  try {
    const url = process.env.APOLLO_WEBHOOK_URL;
    const secret = process.env.APOLLO_WEBHOOK_SECRET;
    const flags = messageFlags(client.id, msg.body);
    if (flags.length) db.prepare('UPDATE messages SET assistant_flags = ? WHERE id = ?').run(JSON.stringify(flags), msg.id);
    if (!url || !secret) return null;
    const payload = {
      event: 'client_message',
      client_id: client.id,
      client_name: client.name,
      message_id: msg.id,
      text: msg.body,
      created_at: msg.created_at,
      context_url: baseUrl() + '/api/assistant/clients/' + client.id + '/context',
      flags,
      is_test: !!client.is_test,
      // Photo info (added 2026-12-16). text may be '' when the client sent only a photo.
      has_image: !!msg.image,
      image_url: msg.image ? imageUrl(msg.id) : null,
      image_path: msg.image ? imagePath(msg.id) : null,
      image_content_type: msg.image ? msg.image.content_type : null,
      image_bytes: msg.image ? (msg.image.bytes || null) : null,
    };
    const raw = JSON.stringify(payload);
    const p = deliver(url, raw, secret, opts).then((r) => {
      if (!r.ok) console.error('[apollo-webhook] delivery failed for message ' + msg.id + ': ' + r.error);
      return r;
    }).catch((e) => { console.error('[apollo-webhook] error for message ' + msg.id + ': ' + String(e && e.message).slice(0, 120)); return { ok: false }; })
      .finally(() => pending.delete(p));
    pending.add(p);
    return p;
  } catch (e) {
    console.error('[apollo-webhook] could not queue message ' + (msg && msg.id) + ': ' + String(e && e.message).slice(0, 120));
    return null;
  }
}

// ---------- helpers ----------
function activeClient(id) {
  const c = db.prepare("SELECT * FROM users WHERE id = ? AND role = 'client' AND status = 'active'").get(Number(id));
  if (!c) throw notFound('Client not found');
  return c;
}
function coachFor(c) { return c.coach_id ? db.prepare('SELECT * FROM users WHERE id = ?').get(c.coach_id) : null; }
function isComped(clientId) {
  const p = db.prepare('SELECT comped FROM profiles WHERE user_id = ?').get(clientId);
  if (p && p.comped !== null && p.comped !== undefined) return !!p.comped;
  return COMPED_CLIENT_IDS.includes(Number(clientId));
}

/** Message flags for the coach pill: flagged client messages in the last 14 days. */
function messageAlertsFor(clientId) {
  const since = addDays(serverToday(), -14);
  const rows = db.prepare('SELECT id, assistant_flags, created_at FROM messages WHERE sender_id = ? AND assistant_flags IS NOT NULL ORDER BY id DESC LIMIT 50').all(clientId);
  const recent = rows.filter((r) => DL.localDate(r.created_at) >= since);
  const set = new Set();
  for (const r of recent) for (const f of parseFlags(r.assistant_flags)) set.add(f);
  return { message_flags: [...set], message_flag_count: recent.length };
}

// ---------- assistant API (token) ----------
function listClientsForAssistant() {
  const rows = db.prepare(`SELECT u.id, u.name, u.display_name, u.is_test, p.status FROM users u LEFT JOIN profiles p ON p.user_id = u.id
    WHERE u.role = 'client' AND u.status = 'active' ORDER BY u.name`).all();
  return rows.map((r) => ({ id: r.id, name: r.name, display_name: r.display_name || r.name, status: r.status || 'active', is_test: !!r.is_test,
    comped: isComped(r.id), alerts: { ...DL.alertsFor(r.id), ...messageAlertsFor(r.id) },
    pending_drafts: db.prepare("SELECT COUNT(*) n FROM assistant_drafts WHERE client_id = ? AND status = 'pending'").get(r.id).n }));
}

function contextForAssistant(id) {
  const c = activeClient(id);
  const p = db.prepare('SELECT * FROM profiles WHERE user_id = ?').get(c.id) || {};
  const profile = {
    name: c.name, display_name: c.display_name || c.name,
    age: p.age ?? null, sex: p.sex ?? null, height_in: p.height_in ?? null,
    start_weight: p.start_weight ?? null, start_body_fat: p.start_body_fat ?? null,
    goal_summary: p.goal_summary ?? null, training_schedule: p.training_schedule ?? null, experience: p.experience ?? null,
    injuries: p.injuries ?? null, medical: p.medical ?? null, equipment: p.equipment ?? null,
    preferences: p.preferences ?? null, days_available: p.days_available ?? null, status: p.status || 'active',
  };
  const prog = db.prepare("SELECT * FROM programs WHERE client_id = ? AND status = 'active' ORDER BY created_at DESC LIMIT 1").get(c.id);
  let program = null;
  if (prog) {
    const days = db.prepare('SELECT id, day_order, name, type, notes FROM program_days WHERE program_id = ? ORDER BY day_order').all(prog.id);
    for (const d of days) {
      d.exercises = db.prepare('SELECT ord, name, sets, reps, load, rest, notes FROM exercises WHERE day_id = ? ORDER BY ord').all(d.id);
      delete d.id;
    }
    program = { id: prog.id, name: prog.name, description: prog.description, start_date: prog.start_date, days };
  }
  const targets = db.prepare('SELECT calories, protein, carbs, fat, water_oz, notes, status, updated_at FROM nutrition_targets WHERE client_id = ?').get(c.id) || null;
  const checkins = db.prepare(`SELECT id, date, weight, body_fat, energy, sleep, sleep_hours, adherence, wins, struggles, notes, coach_feedback, reviewed_at
    FROM checkins WHERE client_id = ? ORDER BY date DESC, id DESC LIMIT 4`).all(c.id);
  const to = serverToday(); const from = addDays(to, -13);
  const logs = new Map(db.prepare('SELECT * FROM daily_logs WHERE client_id = ? AND date BETWEEN ? AND ?').all(c.id, from, to).map((r) => [r.date, r]));
  const activity = DL.activityDays(c.id);
  const daily = [];
  for (let d = from; d <= to; d = addDays(d, 1)) {
    const r = logs.get(d);
    const a = activity.get(d);
    daily.push({ date: d, logged: !!r, strength: !!(r && r.strength) || !!(a && a.strength), pilates: !!(r && r.pilates), pilates_min: r ? r.pilates_min : null,
      other_class: !!(r && r.other_class), rest: !!(r && r.rest),
      water_hit: r && r.water_hit !== null ? !!r.water_hit : null, protein_hit: r && r.protein_hit !== null ? !!r.protein_hit : null,
      sleep_hours: r ? r.sleep_hours : null, energy: r ? r.energy : null, soreness: r ? r.soreness : null,
      pain: !!(r && r.pain), pain_where: r ? r.pain_where : null, note: r ? r.note : null });
  }
  const step_ups = db.prepare('SELECT id, date, exercise, from_version, to_version, created_at FROM step_ups WHERE client_id = ? ORDER BY date DESC, id DESC LIMIT 50').all(c.id);
  const h = healthInfo(c.id);
  const open_pain = db.prepare('SELECT date, pain_where FROM daily_logs WHERE client_id = ? AND pain = 1 AND pain_ack_at IS NULL AND date >= ? ORDER BY date DESC').all(c.id, addDays(to, -14));
  return {
    client: { id: c.id, name: c.name, comped: isComped(c.id), do_not_pitch: isComped(c.id), is_test: !!c.is_test },
    profile,
    program,
    nutrition_targets: targets,
    checkins,
    daily_log: { from, to, days: daily },
    step_ups,
    health_form: { completed: h.completed, flagged: h.flagged, yes_answers: h.yes, signed_at: h.signed_at },
    open_pain_alerts: open_pain,
    message_alerts: messageAlertsFor(c.id),
    alerts: DL.alertsFor(c.id),
  };
}

function messagesForAssistant(id, limit) {
  const c = activeClient(id);
  const coach = coachFor(c);
  if (!coach) return { client: { id: c.id, name: c.name }, messages: [] };
  const n = Math.min(Math.max(Number(limit) || 50, 1), 200);
  const rows = db.prepare(`SELECT m.id, m.sender_id, m.body, m.read_at, m.created_at, m.sender_label, m.assistant_flags, m.image_filename, m.image_mime, m.image_bytes FROM messages m
    WHERE (m.sender_id = ? AND m.recipient_id = ?) OR (m.sender_id = ? AND m.recipient_id = ?)
    ORDER BY m.created_at DESC, m.id DESC LIMIT ?`).all(c.id, coach.id, coach.id, c.id, n).reverse();
  // read-only: never updates read_at
  return { client: { id: c.id, name: c.name }, messages: rows.map((m) => ({ id: m.id,
    from: m.sender_label ? 'assistant' : (m.sender_id === c.id ? 'client' : 'coach'),
    sender_label: m.sender_label || null, body: m.body, created_at: m.created_at, read: !!m.read_at,
    flags: m.sender_id === c.id ? parseFlags(m.assistant_flags) : [],
    image: m.image_filename ? { url: imageUrl(m.id), path: imagePath(m.id), content_type: m.image_mime, bytes: m.image_bytes || null } : null })) };
}

/** Chat photo for the assistant token: only images in a chat between an active client and their coach. */
function assistantImageFile(messageId) {
  const m = db.prepare('SELECT id, sender_id, recipient_id, image_filename, image_mime FROM messages WHERE id = ?').get(Number(messageId));
  if (!m || !m.image_filename) throw notFound('Photo not found');
  const parties = db.prepare('SELECT id, role, coach_id, status FROM users WHERE id IN (?, ?)').all(m.sender_id, m.recipient_id);
  const client = parties.find((u) => u.role === 'client');
  if (!client || (client.status || 'active') !== 'active') throw notFound('Photo not found');
  const other = parties.find((u) => u.id !== client.id);
  if (!other || other.role !== 'coach' || client.coach_id !== other.id) throw notFound('Photo not found');
  const file = media.safeJoin(m.image_filename);
  if (!fs.existsSync(file)) throw notFound('Photo not found');
  return { file, mime: m.image_mime };
}

function draftOut(d) {
  const c = db.prepare('SELECT name FROM users WHERE id = ?').get(d.client_id);
  let original = null;
  if (d.in_reply_to) original = db.prepare('SELECT id, sender_id, body, created_at, assistant_flags FROM messages WHERE id = ?').get(d.in_reply_to) || null;
  if (!original) original = db.prepare('SELECT id, body, created_at, assistant_flags FROM messages WHERE sender_id = ? AND created_at <= ? ORDER BY created_at DESC, id DESC LIMIT 1').get(d.client_id, d.created_at) || null;
  return { id: d.id, client_id: d.client_id, client_name: c ? c.name : null, body: d.body, edited_body: d.edited_body,
    final_body: d.edited_body || d.body, in_reply_to: d.in_reply_to || null,
    in_reply_to_message: original ? { id: original.id, body: original.body, created_at: original.created_at, flags: parseFlags(original.assistant_flags) } : null,
    flag: d.flag || null, note: d.note || null, status: d.status, message_id: d.message_id || null, created_at: d.created_at, decided_at: d.decided_at };
}
function sortDrafts(list) {
  const pinned = (d) => (d.status === 'pending' && (d.flag === 'pain' || d.flag === 'health') ? 0 : 1);
  return list.sort((a, b) => pinned(a) - pinned(b) || b.id - a.id);
}
const str = (v, max) => { if (v === undefined || v === null) return null; const s = String(v).trim(); return s ? s.slice(0, max) : null; };

function createDraft(b = {}) {
  const c = activeClient(b.client_id);
  const body = str(b.body, 5000);
  if (!body) throw bad('Draft body is required');
  let reply = null;
  if (b.in_reply_to_message_id !== undefined && b.in_reply_to_message_id !== null && b.in_reply_to_message_id !== '') {
    reply = db.prepare('SELECT id, sender_id FROM messages WHERE id = ?').get(Number(b.in_reply_to_message_id));
    if (!reply || reply.sender_id !== c.id) throw bad('in_reply_to_message_id must be a message from this client');
  }
  let flag = str(b.flag, 30);
  if (flag && !FLAGS.includes(flag)) throw bad('flag must be pain, health or needs_professor');
  if (!flag && reply) {
    const f = parseFlags(db.prepare('SELECT assistant_flags f FROM messages WHERE id = ?').get(reply.id).f);
    if (f.includes('pain')) flag = 'pain'; else if (f.includes('health')) flag = 'health';
  }
  const info = db.prepare('INSERT INTO assistant_drafts (client_id, body, in_reply_to, flag, note) VALUES (?, ?, ?, ?, ?)')
    .run(c.id, body, reply ? reply.id : null, flag, str(b.note, 1000));
  return draftOut(db.prepare('SELECT * FROM assistant_drafts WHERE id = ?').get(Number(info.lastInsertRowid)));
}
function listDrafts(status) {
  let rows;
  if (status && status !== 'all') {
    if (!['pending', 'approved', 'discarded'].includes(status)) throw bad('status must be pending, approved, discarded or all');
    rows = db.prepare('SELECT * FROM assistant_drafts WHERE status = ?').all(status);
  } else rows = db.prepare('SELECT * FROM assistant_drafts').all();
  return sortDrafts(rows.map(draftOut));
}

// ---------- coach ----------
function requireCoach(user) { if (!user || user.role !== 'coach') throw new HttpError(403, 'Not allowed'); }
function coachListDrafts(user, status) {
  requireCoach(user);
  return listDrafts(status || 'pending').filter((d) => { const c = db.prepare('SELECT coach_id FROM users WHERE id = ?').get(d.client_id); return c && c.coach_id === user.id; });
}
function pendingDraftCount(user) {
  if (!user || user.role !== 'coach') return 0;
  return db.prepare(`SELECT COUNT(*) n FROM assistant_drafts d JOIN users u ON u.id = d.client_id
    WHERE d.status = 'pending' AND u.coach_id = ? AND u.status = 'active' AND COALESCE(u.is_test, 0) = 0`).get(user.id).n;
}
function coachDraft(user, id) {
  requireCoach(user);
  const d = db.prepare('SELECT * FROM assistant_drafts WHERE id = ?').get(Number(id));
  if (!d) throw notFound('Draft not found');
  S.assertClientAccess(user, d.client_id);
  return d;
}
function approveDraft(user, id, b = {}) {
  const d = coachDraft(user, id);
  if (d.status !== 'pending') throw new HttpError(409, 'This draft was already ' + d.status);
  const c = activeClient(d.client_id);
  const edited = b && b.body !== undefined ? str(b.body, 5000) : null;
  if (b && b.body !== undefined && !edited) throw bad('The reply is empty');
  const body = edited || d.body;
  db.exec('BEGIN');
  try {
    const info = db.prepare('INSERT INTO messages (sender_id, recipient_id, body, sender_label) VALUES (?, ?, ?, ?)').run(user.id, c.id, body, ASSISTANT_LABEL);
    db.prepare("UPDATE assistant_drafts SET status = 'approved', edited_body = ?, decided_at = datetime('now'), message_id = ? WHERE id = ?")
      .run(edited && edited !== d.body ? edited : null, Number(info.lastInsertRowid), d.id);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  return draftOut(db.prepare('SELECT * FROM assistant_drafts WHERE id = ?').get(d.id));
}
function discardDraft(user, id) {
  const d = coachDraft(user, id);
  if (d.status !== 'pending') throw new HttpError(409, 'This draft was already ' + d.status);
  db.prepare("UPDATE assistant_drafts SET status = 'discarded', decided_at = datetime('now') WHERE id = ?").run(d.id);
  return draftOut(db.prepare('SELECT * FROM assistant_drafts WHERE id = ?').get(d.id));
}

// ---------- direct replies (assistant token) ----------
const DIRECT_MAX_CHARS = 2000; // must be under 2000
const DIRECT_PER_HOUR = 10;
function directSendEnabled() {
  return String(process.env.APOLLO_DIRECT_SEND || '').trim().toLowerCase() !== 'off';
}
function useDrafts(status, message) { const e = new HttpError(status, message); e.use = 'drafts'; return e; }

/** Reasons a direct reply must go to Professor instead. */
function directGuardReasons(c, replyMsg) {
  const reasons = [];
  if (replyMsg) {
    const stored = parseFlags(replyMsg.assistant_flags);
    const live = messageFlags(c.id, replyMsg.body);
    const f = new Set([...stored, ...live]);
    if (f.has('pain')) reasons.push('the client message being answered is flagged for pain');
    if (f.has('health')) reasons.push('the client message being answered is flagged for health');
  }
  const a = DL.alertsFor(c.id);
  if (a.pain_open) reasons.push('the client has an open pain alert');
  try {
    const h = healthInfo(c.id);
    if (h.completed && ((h.yes && h.yes.length) || h.flagged)) reasons.push('the client has health-form yes answers');
  } catch { reasons.push('the health form could not be checked'); }
  return reasons;
}

function sendDirect(b = {}) {
  if (!directSendEnabled()) throw useDrafts(403, 'Direct replies are turned off. Send this as a draft for Professor.');
  const c = activeClient(b.client_id);
  const coach = coachFor(c);
  if (!coach || coach.role !== 'coach') throw notFound('Client not found');
  if (typeof b.body !== 'string' && typeof b.body !== 'number') { if (b.body === undefined || b.body === null) throw bad('Message body is required'); throw bad('Message body must be text'); }
  const body = String(b.body).trim();
  if (!body) throw bad('Message body is required');
  if (body.length >= DIRECT_MAX_CHARS) throw bad('Message must be under 2000 characters');
  let reply = null;
  if (b.in_reply_to_message_id !== undefined && b.in_reply_to_message_id !== null && b.in_reply_to_message_id !== '') {
    reply = db.prepare('SELECT id, sender_id, body, assistant_flags FROM messages WHERE id = ?').get(Number(b.in_reply_to_message_id));
    if (!reply || reply.sender_id !== c.id) throw bad('in_reply_to_message_id must be a message from this client');
  }
  const reasons = directGuardReasons(c, reply);
  if (reasons.length) throw useDrafts(409, 'This reply needs Professor: ' + reasons.join('; ') + '. Send it as a draft.');
  const recent = db.prepare("SELECT COUNT(*) n FROM assistant_direct_messages WHERE client_id = ? AND created_at > datetime('now', '-1 hour')").get(c.id).n;
  if (recent >= DIRECT_PER_HOUR) throw useDrafts(429, 'Direct reply limit reached for this client (' + DIRECT_PER_HOUR + ' per hour). Send it as a draft.');
  let msgId;
  db.exec('BEGIN');
  try {
    const info = db.prepare('INSERT INTO messages (sender_id, recipient_id, body, sender_label, assistant_direct) VALUES (?, ?, ?, ?, 1)')
      .run(coach.id, c.id, body, ASSISTANT_LABEL);
    msgId = Number(info.lastInsertRowid);
    db.prepare('INSERT INTO assistant_direct_messages (message_id, client_id, in_reply_to) VALUES (?, ?, ?)').run(msgId, c.id, reply ? reply.id : null);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  const m = db.prepare('SELECT id, sender_id, recipient_id, body, read_at, created_at, sender_label, assistant_direct FROM messages WHERE id = ?').get(msgId);
  return { ...m, client_id: c.id, from: 'assistant', assistant_direct: true, in_reply_to_message_id: reply ? reply.id : null };
}

function directOut(r) {
  const orig = r.in_reply_to ? db.prepare('SELECT id, body, created_at, assistant_flags FROM messages WHERE id = ?').get(r.in_reply_to) : null;
  return { id: r.id, message_id: r.message_id, client_id: r.client_id, client_name: r.client_name, is_test: !!r.is_test,
    body: r.body, sender_label: r.sender_label, read: !!r.read_at, created_at: r.created_at,
    in_reply_to: r.in_reply_to || null,
    in_reply_to_message: orig ? { id: orig.id, body: orig.body, created_at: orig.created_at, flags: parseFlags(orig.assistant_flags) } : null };
}
/** Coach review list: replies Apollo sent on its own. */
function coachListDirect(user, limit) {
  requireCoach(user);
  const n = Math.min(Math.max(Number(limit) || 100, 1), 500);
  return db.prepare(`SELECT d.id, d.message_id, d.client_id, d.in_reply_to, u.name client_name, u.is_test, m.body, m.sender_label, m.read_at, m.created_at
    FROM assistant_direct_messages d JOIN users u ON u.id = d.client_id JOIN messages m ON m.id = d.message_id
    WHERE u.coach_id = ? ORDER BY d.id DESC LIMIT ?`).all(user.id, n).map(directOut);
}

module.exports = {
  ASSISTANT_LABEL, COMPED_CLIENT_IDS, sha256, syncTokenFromEnv, verifyAssistantToken,
  messageFlags, sign, deliver, notifyClientMessage, messageAlertsFor,
  listClientsForAssistant, contextForAssistant, messagesForAssistant, assistantImageFile,
  createDraft, listDrafts, sendDirect, coachListDirect, directSendEnabled, coachListDrafts, pendingDraftCount, approveDraft, discardDraft,
};
