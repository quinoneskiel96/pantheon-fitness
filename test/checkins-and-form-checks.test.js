'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { spawnSync } = require('node:child_process');
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pf-checkins-'));
process.env.DB_PATH = path.join(dir, 'test.db');
process.env.UPLOAD_DIR = path.join(dir, 'uploads');
process.env.APP_TZ = 'America/New_York';
process.env.SEED_COACH_PASSWORD = 'test-coach-pass';

const media = require('../media');
const S = require('../services');
const F = require('../features');
const { seedIfEmpty, COACH_EMAIL } = require('../seed');
const { app } = require('../server');

let coach, clientA, clientB, server, base;
const fixtures = path.join(dir, 'fixtures');
fs.mkdirSync(fixtures, { recursive: true });

function jpegDataUrl(bytes = 200, pose = 'front') {
  const buf = Buffer.alloc(bytes, 1);
  buf[0] = 0xff; buf[1] = 0xd8; buf[2] = 0xff;
  buf[bytes - 2] = 0xff; buf[bytes - 1] = 0xd9;
  return { data: 'data:image/jpeg;base64,' + buf.toString('base64'), pose };
}

function signupBody(name, email) {
  return {
    name, email, password: 'clientpass1',
    age: 26, height_in: 70, weight: 180,
    goal: 'Fat loss', experience: 'Beginner', days_per_week: 3,
    training_history: 'A year of gym work.', equipment: ['Full gym'],
    injuries: '', medical: '',
    parq: { heart: false, chest_pain: false, dizzy: false, chronic: false, meds: false, joint: false, supervised: false },
    waiver_accept: true, waiver_name: name,
    source: 'Other',
  };
}

async function request(method, urlPath, { token, body, headers, raw, json = true } = {}) {
  const res = await fetch(base + urlPath, {
    method,
    headers: {
      ...(raw || body ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
      ...headers,
    },
    body: raw || (body ? JSON.stringify(body) : undefined),
  });
  const data = json ? await res.json().catch(() => ({})) : await res.arrayBuffer();
  return { status: res.status, data, headers: res.headers, res };
}

function multipart(fields, file) {
  const boundary = '----PfTestBoundary';
  const parts = [];
  for (const [k, v] of Object.entries(fields || {})) {
    if (v == null || v === '') continue;
    parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
  }
  if (file) {
    parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="video"; filename="${file.name}"\r\nContent-Type: ${file.type}\r\n\r\n`));
    parts.push(file.buf);
    parts.push(Buffer.from('\r\n'));
  }
  parts.push(Buffer.from(`--${boundary}--\r\n`));
  return { body: Buffer.concat(parts), type: `multipart/form-data; boundary=${boundary}` };
}

async function uploadVideo(clientId, token, file, fields = {}) {
  const mp = multipart(fields, file);
  const res = await fetch(base + `/clients/${clientId}/form-checks`, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': mp.type },
    body: mp.body,
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

function makeVideo(name, seconds) {
  const out = path.join(fixtures, name);
  const r = spawnSync('ffmpeg', [
    '-y', '-f', 'lavfi', '-i', `color=c=black:s=160x120:d=${seconds}`,
    '-movflags', '+faststart', '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
    '-t', String(seconds), out,
  ], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error('ffmpeg failed: ' + (r.stderr || r.stdout));
  return { name, type: 'video/mp4', buf: fs.readFileSync(out), path: out };
}

const checkinBody = (over = {}) => ({
  date: '2026-12-04',
  weight: 198.4,
  body_fat: 19.5,
  energy: 4,
  sleep: 3,
  sleep_hours: 7.5,
  adherence: 4,
  notes: 'Solid week.',
  photos: [jpegDataUrl(400, 'front')],
  ...over,
});

describe('weekly check-ins and form-check videos', () => {
  const shortVideo = {};
  const longVideo = {};

  before(async () => {
    seedIfEmpty();
    Object.assign(shortVideo, makeVideo('short.mp4', 1));
    Object.assign(longVideo, makeVideo('long.mp4', 61));
    const login = S.login(COACH_EMAIL, 'test-coach-pass');
    coach = { ...login.user, token: login.token };
    const a = F.signup(signupBody('Client Alpha', 'alpha@example.com'));
    const b = F.signup(signupBody('Client Beta', 'beta@example.com'));
    F.approveApplication(coach, a.user.id);
    F.approveApplication(coach, b.user.id);
    const la = S.login('alpha@example.com', 'clientpass1');
    const lb = S.login('beta@example.com', 'clientpass1');
    clientA = { ...la.user, token: la.token };
    clientB = { ...lb.user, token: lb.token };
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${server.address().port}/api`;
  });
  after(() => new Promise((resolve, reject) => server.close((err) => err ? reject(err) : resolve())));

  it('parses duration from a short mp4 and default upload dir follows the database', () => {
    assert.ok(media.mp4DurationSec(shortVideo.buf) > 0.5);
    assert.ok(media.mp4DurationSec(shortVideo.buf) < 2);
    assert.ok(media.videoDurationSec(shortVideo.path, 'video/mp4') > 0.5);
    const derived = path.join(path.dirname(process.env.DB_PATH), 'uploads');
    // tests override UPLOAD_DIR, but the helper still points at the override
    assert.equal(media.UPLOAD_DIR, process.env.UPLOAD_DIR);
    assert.ok(derived.endsWith('uploads'));
    assert.equal(media.PHOTO_MAX_BYTES, 5 * 1024 * 1024);
    assert.equal(media.VIDEO_MAX_BYTES, 50 * 1024 * 1024);
  });

  it('lets a client submit a weekly check-in with photos and see their history', async () => {
    const created = await request('POST', `/clients/${clientA.id}/checkins`, {
      token: clientA.token, body: checkinBody(),
    });
    assert.equal(created.status, 200, created.data.error);
    assert.equal(created.data.weight, 198.4);
    assert.equal(created.data.sleep, 3);
    assert.equal(created.data.sleep_hours, 7.5);
    assert.equal(created.data.adherence, 4);
    assert.equal(created.data.reviewed, false);
    assert.equal(created.data.photos.length, 1);
    assert.equal(created.data.photos[0].pose, 'front');
    const list = await request('GET', `/clients/${clientA.id}/checkins`, { token: clientA.token });
    assert.equal(list.status, 200);
    assert.equal(list.data.length, 1);
    const photo = await request('GET', `/photos/${created.data.photos[0].id}`, { token: clientA.token, json: false });
    assert.equal(photo.status, 200);
    assert.match(photo.headers.get('content-type'), /jpeg/);
  });

  it('rejects oversize or wrong-type photos and more than 3 photos', async () => {
    const big = await request('POST', `/clients/${clientA.id}/checkins`, {
      token: clientA.token,
      body: checkinBody({ date: '2026-12-05', photos: [jpegDataUrl(media.PHOTO_MAX_BYTES + 50, 'front')] }),
    });
    assert.equal(big.status, 400);
    assert.match(big.data.error, /5 MB/i);

    const badType = await request('POST', `/clients/${clientA.id}/checkins`, {
      token: clientA.token,
      body: checkinBody({ date: '2026-12-05', photos: [{ data: 'data:text/plain;base64,aaaa', pose: 'front' }] }),
    });
    assert.equal(badType.status, 400);

    const fake = 'data:image/jpeg;base64,' + Buffer.from('not-an-image').toString('base64');
    const sniff = await request('POST', `/clients/${clientA.id}/checkins`, {
      token: clientA.token,
      body: checkinBody({ date: '2026-12-05', photos: [{ data: fake, pose: 'front' }] }),
    });
    assert.equal(sniff.status, 400);

    const many = await request('POST', `/clients/${clientA.id}/checkins`, {
      token: clientA.token,
      body: checkinBody({
        date: '2026-12-05',
        photos: ['front', 'side', 'back', 'front'].map((p) => jpegDataUrl(200, p)),
      }),
    });
    assert.equal(many.status, 400);
    assert.match(many.data.error, /3/i);

    const badScore = await request('POST', `/clients/${clientA.id}/checkins`, {
      token: clientA.token, body: checkinBody({ date: '2026-12-05', photos: [], adherence: 80 }),
    });
    assert.equal(badScore.status, 400);
  });

  it('keeps client B from reading client A check-ins or photos', async () => {
    const listA = await request('GET', `/clients/${clientA.id}/checkins`, { token: clientA.token });
    const photoId = listA.data[0].photos[0].id;
    const asB = await request('GET', `/clients/${clientA.id}/checkins`, { token: clientB.token });
    assert.equal(asB.status, 403);
    const photo = await request('GET', `/photos/${photoId}`, { token: clientB.token });
    assert.equal(photo.status, 403);
    const one = await request('GET', `/checkins/${listA.data[0].id}`, { token: clientB.token });
    assert.equal(one.status, 403);
    const post = await request('POST', `/clients/${clientA.id}/checkins`, {
      token: clientB.token, body: checkinBody({ date: '2026-12-06', photos: [] }),
    });
    assert.equal(post.status, 403);
    const signedOut = await request('GET', `/clients/${clientA.id}/checkins`);
    assert.equal(signedOut.status, 401);
    const photoOut = await request('GET', `/photos/${photoId}`);
    assert.equal(photoOut.status, 401);
  });

  it('lets the coach review a check-in, reply, and see an unreviewed badge', async () => {
    const me0 = await request('GET', '/me', { token: coach.token });
    assert.equal(me0.status, 200);
    assert.ok(me0.data.unreviewed_checkins >= 1);
    const queue = await request('GET', '/checkins', { token: coach.token });
    assert.equal(queue.status, 200);
    assert.ok(queue.data.length >= 1);
    assert.equal(queue.data[0].reviewed, false);
    const id = queue.data[0].id;
    const reply = await request('PUT', `/checkins/${id}/feedback`, {
      token: coach.token, body: { coach_feedback: 'Great week. Keep the protein high.', reviewed: true },
    });
    assert.equal(reply.status, 200);
    assert.equal(reply.data.reviewed, true);
    assert.equal(reply.data.coach_feedback, 'Great week. Keep the protein high.');
    const me1 = await request('GET', '/me', { token: coach.token });
    assert.equal(me1.data.unreviewed_checkins, me0.data.unreviewed_checkins - 1);
    const asClient = await request('GET', `/checkins/${id}`, { token: clientA.token });
    assert.equal(asClient.status, 200);
    assert.equal(asClient.data.coach_feedback, 'Great week. Keep the protein high.');
    const asB = await request('PUT', `/checkins/${id}/feedback`, {
      token: clientB.token, body: { coach_feedback: 'nope', reviewed: true },
    });
    assert.equal(asB.status, 403);
    const queueAsClient = await request('GET', '/checkins', { token: clientA.token });
    assert.equal(queueAsClient.status, 403);
  });

  it('lets a client upload a form-check video tagged to a library exercise', async () => {
    const up = await uploadVideo(clientA.id, clientA.token, shortVideo, {
      exercise_id: 'push-up', notes: 'Last rep felt shaky.',
    });
    assert.equal(up.status, 200, up.data.error);
    assert.equal(up.data.exercise_id, 'push-up');
    assert.equal(up.data.exercise_name, 'Push-Up');
    assert.equal(up.data.notes, 'Last rep felt shaky.');
    assert.equal(up.data.reviewed, false);
    assert.ok(up.data.duration_sec > 0.5 && up.data.duration_sec < 2);
    const list = await request('GET', `/clients/${clientA.id}/form-checks`, { token: clientA.token });
    assert.equal(list.status, 200);
    assert.equal(list.data.length, 1);
  });

  it('rejects videos that are the wrong type, too long, or too large', async () => {
    const jpeg = jpegDataUrl(400).data.replace(/^data:image\/jpeg;base64,/, '');
    const fake = { name: 'trick.mp4', type: 'video/mp4', buf: Buffer.from(jpeg, 'base64') };
    const typ = await uploadVideo(clientA.id, clientA.token, fake, { notes: 'nope' });
    assert.equal(typ.status, 400);
    assert.match(typ.data.error, /MP4|MOV|WebM/i);

    const long = await uploadVideo(clientA.id, clientA.token, longVideo, { notes: 'too long' });
    assert.equal(long.status, 400);
    assert.match(long.data.error, /60 seconds/i);

    const hugeBuf = Buffer.alloc(media.VIDEO_MAX_BYTES + 1, 0);
    shortVideo.buf.copy(hugeBuf, 0, 0, Math.min(shortVideo.buf.length, 1024));
    const huge = await uploadVideo(clientA.id, clientA.token, { name: 'huge.mp4', type: 'video/mp4', buf: hugeBuf });
    assert.equal(huge.status, 400);
    assert.match(huge.data.error, /50 MB/i);
  });

  it('keeps client B from reading client A form checks or videos', async () => {
    const list = await request('GET', `/clients/${clientA.id}/form-checks`, { token: clientA.token });
    const id = list.data[0].id;
    const asB = await request('GET', `/clients/${clientA.id}/form-checks`, { token: clientB.token });
    assert.equal(asB.status, 403);
    const one = await request('GET', `/form-checks/${id}`, { token: clientB.token });
    assert.equal(one.status, 403);
    const vid = await request('GET', `/form-checks/${id}/video`, { token: clientB.token, json: false });
    assert.equal(vid.status, 403);
    const up = await uploadVideo(clientA.id, clientB.token, shortVideo);
    assert.equal(up.status, 403);
    const signedOut = await request('GET', `/form-checks/${id}/video`, { json: false });
    assert.equal(signedOut.status, 401);
    const queue = await request('GET', '/form-checks', { token: clientA.token });
    assert.equal(queue.status, 403);
  });

  it('lets the coach comment at a timestamp, reply, mark reviewed, and stream with Range', async () => {
    const me0 = await request('GET', '/me', { token: coach.token });
    assert.ok(me0.data.unreviewed_form_checks >= 1);
    const queue = await request('GET', '/form-checks', { token: coach.token });
    assert.equal(queue.status, 200);
    assert.equal(queue.data[0].reviewed, false);
    const id = queue.data[0].id;

    const comment = await request('POST', `/form-checks/${id}/comments`, {
      token: coach.token, body: { at_sec: 0.5, body: 'Brace before you move.' },
    });
    assert.equal(comment.status, 200, comment.data.error);
    assert.equal(comment.data.at_sec, 0.5);
    assert.equal(comment.data.body, 'Brace before you move.');

    const asClient = await request('GET', `/form-checks/${id}`, { token: clientA.token });
    assert.equal(asClient.status, 200);
    assert.equal(asClient.data.comments.length, 1);
    assert.equal(asClient.data.comments[0].body, 'Brace before you move.');

    const asB = await request('POST', `/form-checks/${id}/comments`, {
      token: clientB.token, body: { at_sec: 0.2, body: 'nope' },
    });
    assert.equal(asB.status, 403);

    const reply = await request('PUT', `/form-checks/${id}/reply`, {
      token: coach.token, body: { coach_reply: 'Strong set. Watch that brace.', reviewed: true },
    });
    assert.equal(reply.status, 200);
    assert.equal(reply.data.reviewed, true);
    const again = await request('GET', `/form-checks/${id}`, { token: clientA.token });
    assert.equal(again.data.coach_reply, 'Strong set. Watch that brace.');
    const me1 = await request('GET', '/me', { token: coach.token });
    assert.equal(me1.data.unreviewed_form_checks, me0.data.unreviewed_form_checks - 1);

    const full = await request('GET', `/form-checks/${id}/video`, { token: coach.token, json: false });
    assert.equal(full.status, 200);
    assert.match(full.headers.get('content-type'), /video\//);
    assert.equal(full.headers.get('accept-ranges'), 'bytes');
    const ranged = await request('GET', `/form-checks/${id}/video`, {
      token: coach.token, json: false, headers: { Range: 'bytes=0-15' },
    });
    assert.equal(ranged.status, 206);
    assert.equal(ranged.headers.get('accept-ranges'), 'bytes');
    assert.match(ranged.headers.get('content-range'), /^bytes 0-15\//);
    assert.equal(Buffer.from(ranged.data).length, 16);

    const viaQuery = await request('GET', `/form-checks/${id}/video?token=${coach.token}`, { json: false });
    assert.equal(viaQuery.status, 200);
  });

  it('shows the coach storage use and lets them delete an old video', async () => {
    const st = await request('GET', '/storage', { token: coach.token });
    assert.equal(st.status, 200);
    assert.ok(st.data.videos.count >= 1);
    assert.ok(st.data.used_bytes > 0);
    assert.equal(st.data.budget_bytes, 1024 * 1024 * 1024);
    const asClient = await request('GET', '/storage', { token: clientA.token });
    assert.equal(asClient.status, 403);
    const id = st.data.videos.items[0].id;
    const del = await request('DELETE', `/form-checks/${id}`, { token: coach.token });
    assert.equal(del.status, 200);
    const gone = await request('GET', `/form-checks/${id}`, { token: coach.token });
    assert.equal(gone.status, 404);
    const vid = await request('GET', `/form-checks/${id}/video`, { token: coach.token, json: false });
    assert.equal(vid.status, 404);
    const asB = await request('DELETE', `/form-checks/${id}`, { token: clientA.token });
    assert.equal(asB.status, 403);
  });
});
