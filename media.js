'use strict';
// Upload paths, size limits, MIME sniffing, video duration, and Range responses.
const fs = require('node:fs');
const path = require('node:path');
const { DB_PATH } = require('./db');

const PHOTO_MAX_BYTES = 5 * 1024 * 1024;
const PHOTO_MAX_COUNT = 3;
const CHAT_IMAGE_MAX_BYTES = 10 * 1024 * 1024; // chat (meal) photos, after the app downscales them
const VIDEO_MAX_BYTES = 50 * 1024 * 1024;
const VIDEO_MAX_SEC = 60;
const DISK_BUDGET_BYTES = 1024 * 1024 * 1024; // 1 GB Render disk, shared with the database
const DB_RESERVE_BYTES = 100 * 1024 * 1024;

const UPLOAD_DIR = process.env.UPLOAD_DIR || path.join(path.dirname(DB_PATH), 'uploads');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });
const TMP_DIR = path.join(UPLOAD_DIR, 'tmp');
fs.mkdirSync(TMP_DIR, { recursive: true });

const IMAGE_EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
const VIDEO_EXT = { 'video/mp4': 'mp4', 'video/quicktime': 'mov', 'video/webm': 'webm' };
const VIDEO_MIMES = new Set(Object.keys(VIDEO_EXT));

function safeJoin(filename) {
  const name = String(filename || '');
  if (!name || name !== path.basename(name) || name.includes('..')) {
    const err = new Error('Bad filename'); err.status = 400; throw err;
  }
  const full = path.resolve(UPLOAD_DIR, name);
  const root = path.resolve(UPLOAD_DIR) + path.sep;
  if (!full.startsWith(root)) {
    const err = new Error('Bad filename'); err.status = 400; throw err;
  }
  return full;
}

function sniffImage(buf) {
  if (!buf || buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png';
  if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}

/** HEIC/HEIF (iPhone) still images: recognised only to give a clear error; browsers convert them before upload. */
function isHeic(buf) {
  if (!buf || buf.length < 12 || buf.toString('ascii', 4, 8) !== 'ftyp') return false;
  return /^(heic|heix|hevc|hevx|heim|heis|mif1|msf1|avif)$/.test(buf.toString('ascii', 8, 12));
}

function sniffVideo(buf) {
  if (!buf || buf.length < 12) return null;
  if (buf.toString('ascii', 4, 8) === 'ftyp') {
    const brand = buf.toString('ascii', 8, 12);
    if (brand === 'qt  ') return 'video/quicktime';
    return 'video/mp4';
  }
  if (buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) return 'video/webm';
  return null;
}

function readBoxSize(buf, off) {
  if (off + 8 > buf.length) return null;
  let size = buf.readUInt32BE(off);
  let header = 8;
  if (size === 1) {
    if (off + 16 > buf.length) return null;
    const big = buf.readBigUInt64BE(off + 8);
    if (big > BigInt(Number.MAX_SAFE_INTEGER)) return null;
    size = Number(big);
    header = 16;
  } else if (size === 0) {
    size = buf.length - off;
  }
  if (size < header) return null;
  return { size, header, type: buf.toString('ascii', off + 4, off + 8) };
}

function findBox(buf, name, start = 0, end = buf.length) {
  let off = start;
  while (off + 8 <= end) {
    const box = readBoxSize(buf, off);
    if (!box) break;
    if (box.type === name) return { off, ...box };
    off += box.size;
  }
  return null;
}

function durationFromMvhd(buf, body) {
  if (body + 24 > buf.length) return null;
  const version = buf[body];
  if (version === 1) {
    if (body + 32 > buf.length) return null;
    const timescale = buf.readUInt32BE(body + 20);
    const duration = buf.readUInt32BE(body + 24) * 0x100000000 + buf.readUInt32BE(body + 28);
    return timescale ? duration / timescale : null;
  }
  if (version === 0) {
    const timescale = buf.readUInt32BE(body + 12);
    const duration = buf.readUInt32BE(body + 16);
    return timescale ? duration / timescale : null;
  }
  return null;
}

function mp4DurationSec(buf) {
  const moov = findBox(buf, 'moov');
  if (moov) {
    const mvhd = findBox(buf, 'mvhd', moov.off + moov.header, moov.off + moov.size);
    if (mvhd) return durationFromMvhd(buf, mvhd.off + mvhd.header);
  }
  // Some phones write moov at the end of a truncated slice; search for mvhd.
  const tag = Buffer.from('mvhd');
  let idx = 0;
  while ((idx = buf.indexOf(tag, idx)) !== -1) {
    const d = durationFromMvhd(buf, idx + 4);
    if (d) return d;
    idx += 4;
  }
  return null;
}

function readVint(buf, off) {
  if (off >= buf.length) return null;
  const b = buf[off];
  let len = 1;
  while (len <= 8 && (b & (0x80 >> (len - 1))) === 0) len++;
  if (len > 8 || off + len > buf.length) return null;
  let val = b & (0xff >> len);
  for (let i = 1; i < len; i++) val = val * 256 + buf[off + i];
  return { val, len };
}

function webmDurationSec(buf) {
  const limit = Math.min(buf.length, 256 * 1024);
  let off = 0;
  let scale = 1000000; // default TimecodeScale, nanoseconds
  let duration = null;
  while (off + 2 < limit) {
    const id = readVint(buf, off);
    if (!id) break;
    const size = readVint(buf, off + id.len);
    if (!size) break;
    const start = off + id.len + size.len;
    const end = start + size.val;
    // TimecodeScale 0x2AD7B1, Duration 0x4489
    if (id.val === 0x2AD7B1 && size.val <= 8 && end <= buf.length) {
      scale = 0;
      for (let i = 0; i < size.val; i++) scale = scale * 256 + buf[start + i];
    } else if (id.val === 0x4489 && (size.val === 4 || size.val === 8) && end <= buf.length) {
      duration = size.val === 4 ? buf.readFloatBE(start) : buf.readDoubleBE(start);
    }
    // Walk into EBML/Segment/Info (header-sized elements near the start)
    if (id.val === 0x18538067 || id.val === 0x1549A966 || id.val === 0x1A45DFA3) {
      off = start;
      continue;
    }
    if (end > limit || size.val > limit) { off += id.len + size.len; continue; }
    off = end;
    if (duration != null) break;
  }
  if (duration == null) return null;
  return (duration * scale) / 1e9;
}

function videoDurationSec(filePath, mime) {
  const fd = fs.openSync(filePath, 'r');
  try {
    const stat = fs.fstatSync(fd);
    const headLen = Math.min(stat.size, 2 * 1024 * 1024);
    const head = Buffer.alloc(headLen);
    fs.readSync(fd, head, 0, headLen, 0);
    let tail = head;
    if (stat.size > headLen) {
      const tailLen = Math.min(stat.size, 2 * 1024 * 1024);
      tail = Buffer.alloc(tailLen);
      fs.readSync(fd, tail, 0, tailLen, Math.max(0, stat.size - tailLen));
    }
    if ((mime || '').includes('webm')) {
      return webmDurationSec(head) || webmDurationSec(tail);
    }
    return mp4DurationSec(head) || mp4DurationSec(tail);
  } finally {
    fs.closeSync(fd);
  }
}

function fileSize(p) {
  try { return fs.statSync(p).size; } catch { return 0; }
}

function dirBytes(dir) {
  if (!fs.existsSync(dir)) return { bytes: 0, files: 0 };
  let bytes = 0, files = 0;
  for (const name of fs.readdirSync(dir)) {
    if (name === 'tmp') continue;
    const p = path.join(dir, name);
    const st = fs.statSync(p);
    if (st.isFile()) { bytes += st.size; files += 1; }
  }
  return { bytes, files };
}

function dbBytes() {
  let bytes = 0;
  for (const p of [DB_PATH, DB_PATH + '-wal', DB_PATH + '-shm']) bytes += fileSize(p);
  return bytes;
}

function storageStats() {
  const uploads = dirBytes(UPLOAD_DIR);
  const database = dbBytes();
  const used = uploads.bytes + database;
  return {
    upload_bytes: uploads.bytes,
    upload_files: uploads.files,
    db_bytes: database,
    used_bytes: used,
    budget_bytes: DISK_BUDGET_BYTES,
    reserve_bytes: DB_RESERVE_BYTES,
    remaining_bytes: Math.max(0, DISK_BUDGET_BYTES - used),
    upload_remaining_bytes: Math.max(0, DISK_BUDGET_BYTES - DB_RESERVE_BYTES - uploads.bytes),
  };
}

function assertRoom(extraBytes) {
  const s = storageStats();
  if (s.upload_bytes + extraBytes > DISK_BUDGET_BYTES - DB_RESERVE_BYTES || s.used_bytes + extraBytes > DISK_BUDGET_BYTES) {
    const err = new Error('The data disk is almost full. Delete old form-check videos to free space.');
    err.status = 400;
    throw err;
  }
}

function sendFileRange(req, res, file, mime) {
  const stat = fs.statSync(file);
  const size = stat.size;
  res.set('Accept-Ranges', 'bytes');
  res.set('Content-Type', mime);
  res.set('Cache-Control', 'private, max-age=3600');
  res.set('X-Content-Type-Options', 'nosniff');
  const range = req.headers.range;
  if (!range) {
    res.set('Content-Length', String(size));
    fs.createReadStream(file).pipe(res);
    return;
  }
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(range).trim());
  if (!m) {
    res.set('Content-Range', `bytes */${size}`);
    res.status(416).end();
    return;
  }
  const start = m[1] === '' ? Math.max(0, size - Number(m[2] || 0)) : Number(m[1]);
  const end = m[2] === '' ? size - 1 : Number(m[2]);
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end < start || start >= size) {
    res.set('Content-Range', `bytes */${size}`);
    res.status(416).end();
    return;
  }
  const last = Math.min(end, size - 1);
  res.status(206);
  res.set('Content-Range', `bytes ${start}-${last}/${size}`);
  res.set('Content-Length', String(last - start + 1));
  fs.createReadStream(file, { start, end: last }).pipe(res);
}

function fmtBytes(n) {
  const v = Number(n) || 0;
  if (v < 1024) return v + ' B';
  if (v < 1024 * 1024) return (v / 1024).toFixed(1).replace(/\.0$/, '') + ' KB';
  if (v < 1024 * 1024 * 1024) return (v / (1024 * 1024)).toFixed(1).replace(/\.0$/, '') + ' MB';
  return (v / (1024 * 1024 * 1024)).toFixed(2).replace(/\.00$/, '') + ' GB';
}

module.exports = {
  UPLOAD_DIR, TMP_DIR,
  PHOTO_MAX_BYTES, PHOTO_MAX_COUNT, CHAT_IMAGE_MAX_BYTES, VIDEO_MAX_BYTES, VIDEO_MAX_SEC,
  DISK_BUDGET_BYTES, DB_RESERVE_BYTES,
  IMAGE_EXT, VIDEO_EXT, VIDEO_MIMES,
  safeJoin, sniffImage, isHeic, sniffVideo, videoDurationSec, mp4DurationSec, webmDurationSec,
  storageStats, assertRoom, sendFileRange, fmtBytes,
};
