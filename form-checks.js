'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs');
const { db } = require('./db');
const media = require('./media');
const S = require('./services');
const Lib = require('./exercise-library');

const bad = (m) => new S.HttpError(400, m);
const forbidden = () => new S.HttpError(403, 'Not allowed');
const notFound = (w = 'Not found') => new S.HttpError(404, w);
function requireCoach(user) { if (user.role !== 'coach') throw forbidden(); }
const str = (v) => (v === undefined || v === null ? null : String(v).trim() || null);
const num = (v) => (v === '' || v === null || v === undefined || isNaN(Number(v)) ? null : Number(v));

function attach(row) {
  if (!row) return null;
  row.comments = db.prepare(`SELECT fcc.*, u.name AS coach_name
    FROM form_check_comments fcc JOIN users u ON u.id = fcc.coach_id
    WHERE fcc.form_check_id = ? ORDER BY fcc.at_sec, fcc.id`).all(row.id);
  row.reviewed = !!row.reviewed_at;
  return row;
}

function formCheckById(id) {
  return attach(db.prepare(`SELECT fc.*, u.name AS client_name
    FROM form_checks fc JOIN users u ON u.id = fc.client_id WHERE fc.id = ?`).get(Number(id)));
}

function listFormChecks(user, clientId) {
  const c = S.assertClientAccess(user, clientId);
  return db.prepare('SELECT fc.*, u.name AS client_name FROM form_checks fc JOIN users u ON u.id = fc.client_id WHERE fc.client_id = ? ORDER BY fc.created_at DESC, fc.id DESC')
    .all(c.id).map(attach);
}

function listAllFormChecks(user) {
  requireCoach(user);
  return db.prepare(`SELECT fc.*, u.name AS client_name
    FROM form_checks fc JOIN users u ON u.id = fc.client_id
    WHERE u.coach_id = ? AND u.status = 'active' AND COALESCE(u.is_test, 0) = 0
    ORDER BY (fc.reviewed_at IS NULL) DESC, fc.created_at DESC, fc.id DESC`).all(user.id).map(attach);
}

function getFormCheck(user, id) {
  const row = formCheckById(id);
  if (!row) throw notFound('Form check not found');
  S.assertClientAccess(user, row.client_id);
  return row;
}

function declaredVideoMime(value) {
  const m = String(value || '').toLowerCase().trim();
  if (m === 'video/x-quicktime') return 'video/quicktime';
  if (media.VIDEO_MIMES.has(m)) return m;
  return null;
}

function createFormCheck(user, clientId, { file, exercise_id, exercise_name, notes }) {
  const c = S.assertClientAccess(user, clientId);
  if (user.role !== 'client') throw forbidden();
  if (!file || (!file.path && !file.buffer)) throw bad('A video file is required');
  const tmpPath = file.path || null;
  const cleanupTmp = () => { if (tmpPath) fs.rmSync(tmpPath, { force: true }); };
  try {
    const size = file.size != null ? Number(file.size) : (tmpPath ? fs.statSync(tmpPath).size : (file.buffer ? file.buffer.length : 0));
    if (!size) throw bad('A video file is required');
    if (size > media.VIDEO_MAX_BYTES) throw bad('Videos must be 50 MB or less');
    const head = tmpPath
      ? (() => { const buf = Buffer.alloc(Math.min(size, 64)); const fd = fs.openSync(tmpPath, 'r'); fs.readSync(fd, buf, 0, buf.length, 0); fs.closeSync(fd); return buf; })()
      : file.buffer.subarray(0, 64);
    const sniffed = media.sniffVideo(head);
    if (!sniffed) throw bad('Videos must be MP4, MOV or WebM');
    const declared = declaredVideoMime(file.mimetype);
    if (declared && declared !== sniffed && !(declared === 'video/quicktime' && sniffed === 'video/mp4') && !(declared === 'video/mp4' && sniffed === 'video/quicktime')) {
      throw bad('Videos must be MP4, MOV or WebM');
    }
    media.assertRoom(size);
    const workPath = tmpPath || media.safeJoin('tmp-upload-' + crypto.randomBytes(8).toString('hex'));
    if (!tmpPath) fs.writeFileSync(workPath, file.buffer);
    let duration = null;
    try { duration = media.videoDurationSec(workPath, sniffed); } catch { duration = null; }
    if (duration != null && duration > media.VIDEO_MAX_SEC + 0.5) {
      if (!tmpPath) fs.rmSync(workPath, { force: true });
      throw bad('Videos must be 60 seconds or less');
    }
    let exId = str(exercise_id);
    let exName = str(exercise_name);
    if (exId || exName) {
      const hit = Lib.resolve(exId || exName);
      if (hit) { exId = hit.id; exName = hit.name; }
      else if (!exName) throw bad('Unknown exercise');
    }
    const filename = `${c.id}-fc${crypto.randomBytes(10).toString('hex')}.${media.VIDEO_EXT[sniffed]}`;
    fs.renameSync(workPath, media.safeJoin(filename));
    const info = db.prepare(`INSERT INTO form_checks (client_id, exercise_id, exercise_name, notes, filename, mime, size_bytes, duration_sec)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(c.id, exId, exName, str(notes), filename, sniffed, size, duration);
    return getFormCheck(user, Number(info.lastInsertRowid));
  } catch (e) {
    cleanupTmp();
    throw e;
  }
}

function formCheckFile(user, id) {
  const row = formCheckById(id);
  if (!row) throw notFound('Form check not found');
  S.assertClientAccess(user, row.client_id);
  const file = media.safeJoin(row.filename);
  if (!fs.existsSync(file)) throw notFound('Video file missing');
  return { file, mime: row.mime, size: row.size_bytes };
}

function addFormCheckComment(user, id, b) {
  requireCoach(user);
  const row = getFormCheck(user, id);
  const body = str(b.body);
  if (!body) throw bad('Comment is empty');
  if (body.length > 2000) throw bad('Comment is too long');
  const at = num(b.at_sec);
  if (at === null || at < 0) throw bad('Timestamp is required');
  const cap = row.duration_sec != null ? row.duration_sec + 1 : 60 * 60;
  if (at > cap) throw bad('Timestamp is past the end of the video');
  const info = db.prepare('INSERT INTO form_check_comments (form_check_id, coach_id, at_sec, body) VALUES (?, ?, ?, ?)')
    .run(row.id, user.id, Math.round(at * 10) / 10, body);
  return db.prepare('SELECT fcc.*, u.name AS coach_name FROM form_check_comments fcc JOIN users u ON u.id = fcc.coach_id WHERE fcc.id = ?')
    .get(Number(info.lastInsertRowid));
}

function formCheckReply(user, id, b) {
  requireCoach(user);
  const row = getFormCheck(user, id);
  const reply = b.coach_reply !== undefined ? str(b.coach_reply) : row.coach_reply;
  const mark = b.reviewed === undefined ? true : !!b.reviewed;
  const reviewedAt = mark ? (row.reviewed_at || new Date().toISOString()) : null;
  db.prepare('UPDATE form_checks SET coach_reply = ?, reviewed_at = ? WHERE id = ?').run(reply, reviewedAt, row.id);
  return getFormCheck(user, row.id);
}

function deleteFormCheck(user, id) {
  requireCoach(user);
  const row = getFormCheck(user, id);
  fs.rmSync(media.safeJoin(row.filename), { force: true });
  db.prepare('DELETE FROM form_checks WHERE id = ?').run(row.id);
  return { ok: true };
}

function unreviewedFormCheckCount(user) {
  if (user.role !== 'coach') return 0;
  return db.prepare(`SELECT COUNT(*) c FROM form_checks fc JOIN users u ON u.id = fc.client_id
    WHERE u.coach_id = ? AND u.status = 'active' AND COALESCE(u.is_test, 0) = 0 AND fc.reviewed_at IS NULL`).get(user.id).c;
}

function coachStorage(user) {
  requireCoach(user);
  const stats = media.storageStats();
  const photoFiles = db.prepare('SELECT filename FROM checkin_photos').all();
  const videoRows = db.prepare(`SELECT fc.id, fc.client_id, u.name AS client_name, fc.exercise_name, fc.size_bytes, fc.duration_sec, fc.created_at, fc.reviewed_at
    FROM form_checks fc JOIN users u ON u.id = fc.client_id
    WHERE u.coach_id = ? AND COALESCE(u.is_test, 0) = 0 ORDER BY fc.created_at DESC`).all(user.id);
  let photoBytes = 0;
  for (const p of photoFiles) {
    try { photoBytes += fs.statSync(media.safeJoin(p.filename)).size; } catch { /* missing file */ }
  }
  const videoBytes = videoRows.reduce((n, v) => n + (v.size_bytes || 0), 0);
  return {
    ...stats,
    used_label: media.fmtBytes(stats.used_bytes),
    budget_label: media.fmtBytes(stats.budget_bytes),
    db_label: media.fmtBytes(stats.db_bytes),
    upload_label: media.fmtBytes(stats.upload_bytes),
    remaining_label: media.fmtBytes(stats.remaining_bytes),
    photos: { count: photoFiles.length, bytes: photoBytes, label: media.fmtBytes(photoBytes) },
    videos: { count: videoRows.length, bytes: videoBytes, label: media.fmtBytes(videoBytes), items: videoRows },
  };
}

module.exports = {
  listFormChecks, listAllFormChecks, getFormCheck, createFormCheck,
  formCheckFile, addFormCheckComment, formCheckReply, deleteFormCheck,
  unreviewedFormCheckCount, coachStorage,
};
