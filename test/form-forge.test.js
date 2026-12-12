'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { spawnSync } = require('node:child_process');
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pf-forge-'));
process.env.DB_PATH = path.join(dir, 'test.db');
process.env.UPLOAD_DIR = path.join(dir, 'uploads');
process.env.APP_TZ = 'America/New_York';
process.env.SEED_COACH_PASSWORD = 'test-coach-pass';
delete process.env.FORM_TRACKER_BETA;

const S = require('../services');
const F = require('../features');
const FF = require('../form-forge');
const { db } = require('../db');
const { seedIfEmpty, COACH_EMAIL } = require('../seed');
const { app } = require('../server');

let coach, clientA, clientB, server, root, base, fcId;

function signupBody(name, email) {
  return {
    name, email, password: 'clientpass1', age: 26, height_in: 70, weight: 180,
    goal: 'Fat loss', experience: 'Beginner', days_per_week: 3,
    training_history: 'A year of gym work.', equipment: ['Full gym'], injuries: '', medical: '',
    parq: { heart: false, chest_pain: false, dizzy: false, chronic: false, meds: false, joint: false, supervised: false },
    waiver_accept: true, waiver_name: name, source: 'Other',
  };
}
async function req(method, p, { token, body, cookie } = {}) {
  const res = await fetch(root + p, {
    method,
    headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(cookie ? { Cookie: cookie } : {}) },
    body: body ? JSON.stringify(body) : undefined, redirect: 'manual',
  });
  const text = await res.text();
  let data = {}; try { data = JSON.parse(text); } catch { data = { text }; }
  return { status: res.status, data, headers: res.headers };
}
const api = (m, p, o) => req(m, '/api' + p, o);

function summary(over = {}) {
  return {
    schema: 'pantheon.formcheck.v1', generatedAt: new Date().toISOString(),
    tool: { name: 'Pantheon Form Forge', version: '0.1.0', model: 'pose_landmarker_lite', processing: 'on-device (no video uploaded)' },
    context: { clipId: null },
    source: { mode: 'upload', fileName: 'x.mp4', durationSec: 2, framesAnalyzed: 40, avgAnalysisFps: 20, timestampsAre: 'seconds into the uploaded clip' },
    exercise: { id: 'goblet_squat', name: 'Goblet Squat', view: 'side', viewRequested: 'auto' },
    totals: { reps: 1, partialAttempts: 1, faults: 1, mildNotes: 0, tips: 1, cleanReps: 0, faultsByType: { depth: 1 } },
    reps: [{ n: 1, startSec: 0.2, bottomSec: 1, endSec: 1.9, durationSec: 1.7, metrics: {}, faults: [{ type: 'depth', cue: 'Go a little deeper', severity: 'warn', tSec: 1 }], tips: [] }],
    partialAttempts: [{ tSec: 1.8, cue: 'Go lower to count the rep' }],
    faults: [{ rep: 1, type: 'depth', cue: 'Go a little deeper', severity: 'warn', tSec: 1 }],
    tips: [{ rep: 1, type: 'tip', cue: 'Brace your core', tSec: 0.5 }],
    framing: { lowVisibilityFrames: 0, noPoseFrames: 0, problemFramePct: 0 },
    thresholdsUsed: { general: {}, exercise: {} },
    disclaimer: 'Coaching aid only.',
    ...over,
  };
}
async function uploadClip(token, id, file) {
  const boundary = '----ff';
  const body = Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="exercise_id"\r\n\r\ngoblet-squat\r\n`),
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="video"; filename="c.mp4"\r\nContent-Type: video/mp4\r\n\r\n`),
    file, Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
  const res = await fetch(`${root}/api/clients/${id}/form-checks`, { method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'multipart/form-data; boundary=' + boundary }, body });
  return { status: res.status, data: await res.json() };
}

describe('Form Forge (beta): coach-only, flag-gated, draft comments', () => {
  before(async () => {
    seedIfEmpty();
    const out = path.join(dir, 'clip.mp4');
    const r = spawnSync('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'color=c=black:s=160x120:d=2', '-movflags', '+faststart', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-t', '2', out], { encoding: 'utf8' });
    if (r.status !== 0) throw new Error('ffmpeg failed');
    const login = S.login(COACH_EMAIL, 'test-coach-pass');
    coach = { ...login.user, token: login.token };
    for (const [n, e] of [['Forge Alpha', 'fa@example.com'], ['Forge Beta', 'fb@example.com']]) {
      F.approveApplication(coach, F.signup(signupBody(n, e)).user.id);
    }
    const la = S.login('fa@example.com', 'clientpass1'); const lb = S.login('fb@example.com', 'clientpass1');
    clientA = { ...la.user, token: la.token }; clientB = { ...lb.user, token: lb.token };
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    root = `http://127.0.0.1:${server.address().port}`;
    const up = await uploadClip(clientA.token, clientA.id, fs.readFileSync(out));
    assert.equal(up.status, 200, up.data.error);
    fcId = up.data.id;
  });
  after(() => new Promise((resolve, reject) => server.close((err) => (err ? reject(err) : resolve()))));

  it('is OFF by default and answers 404 to the coach and everyone else', async () => {
    assert.equal(FF.enabled(), false);
    const st = await api('GET', '/form-tracker/status', { token: coach.token });
    assert.equal(st.status, 200);
    assert.equal(st.data.form_tracker, false);
    for (const [m, p] of [['POST', '/form-tracker/session'], ['GET', '/form-tracker/draft-counts'], ['GET', `/form-checks/${fcId}/analysis`]]) {
      assert.equal((await api(m, p, { token: coach.token })).status, 404, p);
    }
    assert.equal((await api('POST', `/form-checks/${fcId}/analysis`, { token: coach.token, body: { summary: summary() } })).status, 404);
    const me = await api('GET', '/me', { token: coach.token });
    assert.equal(me.data.features.form_tracker, false);
  });

  it('shows clients nothing, even when the flag is on', async () => {
    process.env.FORM_TRACKER_BETA = '1';
    try {
      assert.equal(FF.enabled(), true);
      const me = await api('GET', '/me', { token: clientA.token });
      assert.equal(me.status, 200);
      assert.equal('features' in me.data, false);
      for (const [m, p, b] of [['GET', '/form-tracker/status'], ['PUT', '/form-tracker/setting', { enabled: false }], ['POST', '/form-tracker/session'],
        ['GET', '/form-tracker/draft-counts'], ['GET', `/form-checks/${fcId}/analysis`], ['POST', `/form-checks/${fcId}/analysis`, { summary: summary() }]]) {
        assert.equal((await api(m, p, { token: clientA.token, body: b })).status, 404, m + ' ' + p);
      }
      assert.equal((await api('GET', '/form-tracker/status')).status, 401);
      // a client token used as the asset cookie gets nothing
      assert.equal((await req('GET', '/form-tracker/', { cookie: 'pf_ft=' + clientA.token })).status, 404);
      assert.equal((await req('GET', '/form-tracker/js/app.js')).status, 404);
    } finally { delete process.env.FORM_TRACKER_BETA; }
  });

  it('can be turned on by the coach-only setting, and off again', async () => {
    const on = await api('PUT', '/form-tracker/setting', { token: coach.token, body: { enabled: true } });
    assert.equal(on.status, 200);
    assert.equal(on.data.form_tracker, true);
    assert.equal(on.data.form_tracker_env, false);
    assert.equal((await api('GET', '/me', { token: coach.token })).data.features.form_tracker, true);
    assert.equal((await api('GET', '/me', { token: clientB.token })).data.features, undefined);
    assert.equal((await api('GET', `/form-checks/${fcId}/analysis`, { token: clientA.token })).status, 404);
    const off = await api('PUT', '/form-tracker/setting', { token: coach.token, body: { enabled: false } });
    assert.equal(off.data.form_tracker, false);
    await api('PUT', '/form-tracker/setting', { token: coach.token, body: { enabled: true } });
  });

  it('serves the tracker only to the coach, from a whitelist, and never the test clips', async () => {
    const s = await api('POST', '/form-tracker/session', { token: coach.token });
    assert.equal(s.status, 200);
    assert.match(s.data.url, /^\/form-tracker\/\?embed=1&parentOrigin=/);
    const setCookie = s.headers.get('set-cookie');
    assert.match(setCookie, /pf_ft=/); assert.match(setCookie, /HttpOnly/); assert.match(setCookie, /SameSite=Strict/); assert.match(setCookie, /Path=\/form-tracker/);
    const cookie = setCookie.split(';')[0];
    const idx = await req('GET', '/form-tracker/', { cookie });
    assert.equal(idx.status, 200);
    assert.equal(idx.headers.get('x-frame-options'), 'SAMEORIGIN');
    assert.match(idx.data.text, /Form Forge/);
    const js = await req('GET', '/form-tracker/js/app.js', { cookie });
    assert.equal(js.status, 200);
    assert.match(js.headers.get('content-type'), /javascript/);
    assert.equal((await req('GET', '/form-tracker/js/review.js', { cookie })).status, 200);
    for (const p of ['/form-tracker/package.json', '/form-tracker/test/assets/goblet-squat.webm', '/form-tracker/test/unit.test.mjs', '/form-tracker/js/', '/form-tracker/.git/config']) {
      assert.equal((await req('GET', p, { cookie })).status, 404, p);
    }
    assert.equal((await req('GET', '/form-tracker/')).status, 404, 'no cookie');
    // raw (un-normalized) traversal attempts never reach the file system
    const raw = (p) => new Promise((resolve) => http.get({ host: '127.0.0.1', port: server.address().port, path: p, headers: { Cookie: cookie } }, (res) => { res.resume(); resolve(res.statusCode); }));
    for (const p of ['/form-tracker/..%2fserver.js', '/form-tracker/%2e%2e/package.json', '/form-tracker/js/..%2f..%2fserver.js', '/form-tracker/../server.js']) {
      assert.equal(await raw(p), 404, p);
    }
    // the rest of the app keeps its normal frame protection
    assert.equal((await req('GET', '/api/health')).headers.get('x-frame-options'), 'DENY');
    // not in the public static folder either
    assert.equal(fs.existsSync(path.join(__dirname, '..', 'public', 'form-tracker')), false);
  });

  it('keeps test clips and media out of the shipped tracker folder', () => {
    const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
    const files = walk(FF.DIR).map((f) => path.relative(FF.DIR, f)).filter((f) => !f.startsWith('vendor' + path.sep));
    assert.ok(files.includes(path.join('js', 'config.js')));
    assert.ok(!files.some((f) => /^test[\\/]|\.(webm|mp4|mov|png|wasm|task)$|ATTRIBUTION/i.test(f)), files.join(', '));
    const ignore = fs.readFileSync(path.join(__dirname, '..', '.gitignore'), 'utf8');
    assert.match(ignore, /form-tracker\/test\//);
    assert.match(ignore, /form-tracker\/vendor\//);
  });

  it('turns a clip summary into DRAFT comments the client cannot see', async () => {
    const before = await api('GET', `/form-checks/${fcId}`, { token: clientA.token });
    assert.equal(before.data.comments.length, 0);
    const r = await api('POST', `/form-checks/${fcId}/analysis`, { token: coach.token, body: { summary: summary() } });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.drafts.length, 3);
    assert.deepEqual(r.data.drafts.map((d) => d.at_sec), [0.5, 1, 1.8]);
    assert.ok(r.data.drafts.every((d) => d.status === 'draft'));
    assert.match(r.data.analysis.headline, /Goblet Squat \(side\): 1 rep, 0 clean/);
    assert.match(r.data.analysis.trust_label, /coach to confirm/i);
    assert.equal(r.data.analysis.tool_version, '0.1.0');
    const row = db.prepare('SELECT summary_json FROM form_check_analyses WHERE form_check_id = ?').get(fcId);
    assert.ok(JSON.parse(row.summary_json).thresholdsUsed);
    // the client's view of the same form check is unchanged: no comments, no analysis, no drafts
    const cl = await api('GET', `/form-checks/${fcId}`, { token: clientA.token });
    assert.equal(cl.data.comments.length, 0);
    assert.equal(JSON.stringify(cl.data).includes('Go a little deeper'), false);
    assert.equal('drafts' in cl.data || 'analysis' in cl.data, false);
    const list = await api('GET', `/clients/${clientA.id}/form-checks`, { token: clientA.token });
    assert.equal(JSON.stringify(list.data).includes('Brace your core'), false);
    const counts = await api('GET', '/form-tracker/draft-counts', { token: coach.token });
    assert.equal(counts.data[fcId], 3);
  });

  it('only reaches the client when the coach accepts a draft (optionally edited)', async () => {
    const { data } = await api('GET', `/form-checks/${fcId}/analysis`, { token: coach.token });
    const [d1, d2, d3] = data.drafts;
    const acc = await api('POST', `/form-check-drafts/${d2.id}/accept`, { token: coach.token, body: { text: 'Sit a bit deeper, chest tall.' } });
    assert.equal(acc.status, 200, JSON.stringify(acc.data));
    assert.equal(acc.data.comment.body, 'Sit a bit deeper, chest tall.');
    assert.equal(acc.data.comment.at_sec, 1);
    const cl = await api('GET', `/form-checks/${fcId}`, { token: clientA.token });
    assert.equal(cl.data.comments.length, 1);
    assert.equal(cl.data.comments[0].body, 'Sit a bit deeper, chest tall.');
    assert.equal((await api('POST', `/form-check-drafts/${d2.id}/accept`, { token: coach.token, body: {} })).status, 400, 'already accepted');
    const dis = await api('POST', `/form-check-drafts/${d1.id}/dismiss`, { token: coach.token });
    assert.equal(dis.status, 200);
    assert.equal(dis.data.drafts.find((d) => d.id === d1.id).status, 'dismissed');
    assert.equal((await api('GET', `/form-checks/${fcId}`, { token: clientA.token })).data.comments.length, 1, 'dismissed drafts never reach the client');
    assert.equal((await api('POST', `/form-check-drafts/${d3.id}/accept`, { token: clientA.token, body: {} })).status, 404);
    assert.equal((await api('POST', `/form-check-drafts/${d3.id}/dismiss`, { token: clientB.token })).status, 404);
    // a re-run replaces untouched drafts but keeps accepted/dismissed history
    const again = await api('POST', `/form-checks/${fcId}/analysis`, { token: coach.token, body: { summary: summary() } });
    assert.equal(again.data.drafts.filter((d) => d.status === 'draft').length, 3);
    assert.equal(again.data.drafts.filter((d) => d.status === 'accepted').length, 1);
    assert.equal(again.data.drafts.filter((d) => d.status === 'dismissed').length, 1);
  });

  it('rejects junk, live-camera, wrong-clip and oversized summaries', async () => {
    const post = (s) => api('POST', `/form-checks/${fcId}/analysis`, { token: coach.token, body: { summary: s } });
    assert.equal((await post({ schema: 'nope' })).status, 400);
    assert.equal((await post(undefined)).status, 400);
    assert.equal((await post(summary({ exercise: { id: 'overhead_press', name: 'x', view: 'side' } }))).status, 400);
    const live = await post(summary({ source: { mode: 'live', durationSec: 2 } }));
    assert.equal(live.status, 400); assert.match(live.data.error, /live-camera/i);
    const wrong = await post(summary({ source: { mode: 'upload', durationSec: 40 } }));
    assert.equal(wrong.status, 400); assert.match(wrong.data.error, /different video/i);
    const late = await post(summary({ faults: [{ rep: 1, type: 'depth', cue: 'x', severity: 'warn', tSec: 30 }] }));
    assert.equal(late.status, 400);
    const neg = await post(summary({ faults: [{ rep: 1, type: 'depth', cue: 'x', severity: 'warn', tSec: -1 }] }));
    assert.equal(neg.status, 400);
    const many = await post(summary({ faults: Array.from({ length: 150 }, (_, i) => ({ rep: 1, type: 'd', cue: 'c' + i, severity: 'warn', tSec: 1 })) }));
    assert.equal(many.status, 400);
    const huge = await post(summary({ disclaimer: 'x'.repeat(250000) }));
    assert.equal(huge.status, 400);
    // control characters and markup in a cue are stored as plain text (the UI escapes it) with no control chars
    const odd = await post(summary({ faults: [{ rep: 1, type: 'depth', cue: 'a\u0000b<script>', severity: 'bogus', tSec: 1 }] }));
    assert.equal(odd.status, 200);
    const t = odd.data.drafts.find((d) => d.status === 'draft' && /script/.test(d.text));
    assert.ok(t && !/\u0000/.test(t.text) && t.severity === 'warn');
  });

  it('keeps one coach out of another coach\'s clips and clients out of the draft routes', async () => {
    const other = db.prepare("INSERT INTO users (email, password_hash, role, name) VALUES ('coach2@example.com', ?, 'coach', 'Coach Two')").run(S.hashPassword('coachtwo-pass'));
    const c2 = S.login('coach2@example.com', 'coachtwo-pass');
    assert.ok(other.lastInsertRowid);
    const r = await api('GET', `/form-checks/${fcId}/analysis`, { token: c2.token });
    assert.equal(r.status, 403);
    assert.equal((await api('POST', `/form-checks/${fcId}/analysis`, { token: c2.token, body: { summary: summary() } })).status, 403);
  });

  it('deleting the video removes its analysis and drafts', async () => {
    const del = await api('DELETE', `/form-checks/${fcId}`, { token: coach.token });
    assert.equal(del.status, 200);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM form_check_analyses').get().n, 0);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM form_check_drafts').get().n, 0);
  });
});
