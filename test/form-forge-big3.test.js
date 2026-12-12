'use strict';
// Form Forge v0.2.0 (back squat, deadlift, bench press): backward compatibility, client-safe wording, coach-only.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { spawnSync } = require('node:child_process');
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pf-forge3-'));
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
const fixtures = require('./fixtures/form-forge-big3-summaries.json');

let coach, client, server, root, fcId;
const REPO = path.join(__dirname, '..');
const BACK_CLAIM = /round(ed|ing)? back|back is round|your back (is|was|looks?) round|spine|neutral back/i;

async function api(method, p, { token, body } = {}) {
  const res = await fetch(root + '/api' + p, {
    method,
    headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data = {}; try { data = JSON.parse(text); } catch { data = { text }; }
  return { status: res.status, data, text };
}
function signupBody(name, email) {
  return {
    name, email, password: 'clientpass1', age: 26, height_in: 70, weight: 180,
    goal: 'Strength', experience: 'Intermediate', days_per_week: 3,
    training_history: 'Years.', equipment: ['Full gym'], injuries: '', medical: '',
    parq: { heart: false, chest_pain: false, dizzy: false, chronic: false, meds: false, joint: false, supervised: false },
    waiver_accept: true, waiver_name: name, source: 'Other',
  };
}
async function uploadClip(token, id, file, exerciseId) {
  const boundary = '----ff3';
  const body = Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="exercise_id"\r\n\r\n${exerciseId}\r\n`),
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="video"; filename="c.mp4"\r\nContent-Type: video/mp4\r\n\r\n`),
    file, Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
  const res = await fetch(`${root}/api/clients/${id}/form-checks`, { method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'multipart/form-data; boundary=' + boundary }, body });
  return { status: res.status, data: await res.json() };
}
const post = (s) => api('POST', `/form-checks/${fcId}/analysis`, { token: coach.token, body: { summary: s } });
const setClipLen = (sec) => db.prepare('UPDATE form_checks SET duration_sec = ? WHERE id = ?').run(sec, fcId);

describe('Form Forge v0.2.0: back squat, deadlift, bench press', () => {
  before(async () => {
    seedIfEmpty();
    const out = path.join(dir, 'clip.mp4');
    const r = spawnSync('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'color=c=black:s=160x120:d=2', '-movflags', '+faststart', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-t', '2', out], { encoding: 'utf8' });
    if (r.status !== 0) throw new Error('ffmpeg failed');
    const login = S.login(COACH_EMAIL, 'test-coach-pass');
    coach = { ...login.user, token: login.token };
    F.approveApplication(coach, F.signup(signupBody('Big Three', 'big3@example.com')).user.id);
    const lc = S.login('big3@example.com', 'clientpass1');
    client = { ...lc.user, token: lc.token };
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    root = `http://127.0.0.1:${server.address().port}`;
    const up = await uploadClip(client.token, client.id, fs.readFileSync(out), 'barbell-deadlift');
    assert.equal(up.status, 200, up.data.error);
    fcId = up.data.id;
    FF.setEnabled(coach, true);
  });
  after(() => new Promise((resolve, reject) => server.close((err) => (err ? reject(err) : resolve()))));

  it('ships v0.2.0 of the tracker with all six exercises and the same schema string', async () => {
    const ex = await import(path.join(REPO, 'form-tracker', 'js', 'exercises.js'));
    assert.deepEqual(Object.keys(ex.EXERCISES).sort(), ['back_squat', 'bench_press', 'deadlift', 'glute_bridge', 'goblet_squat', 'split_squat']);
    assert.deepEqual(ex.EXERCISES.back_squat.views.map((v) => v.id), ['side', 'front']);
    assert.deepEqual(ex.EXERCISES.deadlift.views.map((v) => v.id), ['side']);
    assert.deepEqual(ex.EXERCISES.bench_press.views.map((v) => v.id), ['side']);
    const eng = await import(path.join(REPO, 'form-tracker', 'js', 'engine.js'));
    assert.equal(eng.SCHEMA, 'pantheon.formcheck.v1');
    const cfg = await import(path.join(REPO, 'form-tracker', 'js', 'config.js'));
    assert.equal(cfg.CONFIG.version, '0.2.0');
  });

  it('is still backward compatible: v0.1.0 summaries (no schemaMinor) and v0.2.0 summaries both import', async () => {
    setClipLen(2);
    const old = {
      schema: 'pantheon.formcheck.v1', tool: { name: 'Pantheon Form Forge', version: '0.1.0' },
      source: { mode: 'upload', fileName: 'x.mp4', durationSec: 2 },
      exercise: { id: 'glute_bridge', name: 'Glute Bridge', view: 'side' },
      totals: { reps: 1, partialAttempts: 0, faults: 1, mildNotes: 0, tips: 0, cleanReps: 0, faultsByType: { top_hold: 1 } },
      reps: [{ n: 1, startSec: 0.2, endSec: 1.8, metrics: {}, faults: [{ type: 'top_hold', cue: 'Squeeze at the top', severity: 'warn', tSec: 1 }], tips: [] }],
      faults: [{ rep: 1, type: 'top_hold', cue: 'Squeeze at the top', severity: 'warn', tSec: 1 }], tips: [], partialAttempts: [],
      framing: {}, thresholdsUsed: { general: {}, exercise: {} },
    };
    assert.equal(old.schemaMinor, undefined);
    const r = await post(old);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.analysis.tool_version, '0.1.0');
    assert.equal(r.data.drafts.length, 1);
  });

  it('accepts back squat, deadlift and bench press summaries from the real v0.2.0 engine', async () => {
    for (const id of ['back_squat', 'deadlift', 'bench_press']) {
      const s = fixtures[id];
      assert.equal(s.schema, 'pantheon.formcheck.v1');
      assert.equal(s.schemaMinor, 1);
      assert.equal(s.tool.version, '0.2.0');
      setClipLen(s.source.durationSec);
      const r = await post(s);
      assert.equal(r.status, 200, id + ': ' + JSON.stringify(r.data));
      assert.equal(r.data.analysis.exercise_id, id);
      assert.equal(r.data.analysis.tool_version, '0.2.0');
      assert.equal(r.data.analysis.totals.reps, 3);
    }
  });

  it('never words the deadlift proxy as a finding about the back: coach label, neutral client draft', async () => {
    const s = fixtures.deadlift;
    assert.ok(s.faults.some((f) => f.type === 'back_rounding_proxy'), 'fixture has proxy notes');
    setClipLen(s.source.durationSec);
    const r = await post(s);
    assert.equal(r.status, 200);
    const proxies = r.data.drafts.filter((d) => d.proxy);
    assert.equal(proxies.length, 3);
    for (const d of proxies) {
      assert.equal(d.coach_label, 'Possible back position change, review video');
      assert.match(d.text, /^Rep \d: Brace and stay tall through the pull$/);
      assert.doesNotMatch(d.text, BACK_CLAIM);
    }
    // coach-facing analysis uses the coach wording everywhere it is shown
    // (internal ids such as the fault type and metric keys stay as they are; only displayed text is checked)
    const shown = JSON.stringify({ headline: r.data.analysis.headline, byType: r.data.analysis.totals.faultsByType, cues: r.data.analysis.reps.flatMap((rep) => rep.faults.map((f) => f.cue)) });
    assert.match(r.data.analysis.headline, /possible back position change/i);
    assert.doesNotMatch(shown, /back rounding|back_rounding|round(ed|ing)? back|neutral back/i);
    assert.ok(r.data.analysis.reps.every((rep) => rep.faults.every((f) => f.cue === 'Possible back position change, review video')));
    // accept as-is: the client sees only the neutral cue, nothing about their back
    const acc = await api('POST', `/form-check-drafts/${proxies[0].id}/accept`, { token: coach.token, body: {} });
    assert.equal(acc.status, 200, JSON.stringify(acc.data));
    const cl = await api('GET', `/form-checks/${fcId}`, { token: client.token });
    assert.equal(cl.data.comments.length, 1);
    assert.doesNotMatch(cl.text, BACK_CLAIM);
    assert.doesNotMatch(cl.text, /back_rounding|proxy|Possible back position/i);
    assert.equal('analysis' in cl.data || 'drafts' in cl.data, false);
    // the coach cannot accidentally send the proxy as a claim about the back
    const bad = await api('POST', `/form-check-drafts/${proxies[1].id}/accept`, { token: coach.token, body: { text: 'Your back is rounding' } });
    assert.equal(bad.status, 400);
    assert.match(bad.data.error, /proxy/i);
    const okEdit = await api('POST', `/form-check-drafts/${proxies[1].id}/accept`, { token: coach.token, body: { text: 'Brace harder off the floor.' } });
    assert.equal(okEdit.status, 200);
  });

  it('does not accept checks the tool does not measure (bench elbow flare, uneven lockout)', async () => {
    const s = structuredClone(fixtures.bench_press);
    setClipLen(s.source.durationSec);
    for (const type of ['elbow_flare', 'uneven_lockout']) {
      const bad = { ...s, faults: [{ rep: 1, type, cue: 'x', severity: 'warn', tSec: 1 }] };
      const r = await post(bad);
      assert.equal(r.status, 400, type);
      assert.match(r.data.error, /does not measure/i);
    }
    // the bench exercise has no flare / uneven-lockout check to show; its camera note says they are not checked
    const ex = await import(path.join(REPO, 'form-tracker', 'js', 'exercises.js'));
    const { CONFIG } = await import(path.join(REPO, 'form-tracker', 'js', 'config.js'));
    const live = ex.EXERCISES.bench_press.live({ metrics: {}, cfg: CONFIG });
    assert.doesNotMatch(JSON.stringify(live.map((c) => c.type)), /flare|uneven/i);
    assert.match(ex.EXERCISES.bench_press.setup.side, /Not checked.*elbow flare.*uneven lockout/i);
  });

  it('rejects the old deadlift-is-invalid assumption and unknown lifts', async () => {
    setClipLen(2);
    const s = structuredClone(fixtures.deadlift); s.exercise = { id: 'overhead_press', name: 'x', view: 'side' };
    assert.equal((await post(s)).status, 400);
  });

  it('keeps the tracker coach-only with the client flag off, and shows clients nothing', async () => {
    FF.setEnabled(coach, false);
    assert.equal(FF.enabled(), false);
    const me = await api('GET', '/me', { token: client.token });
    assert.equal(me.status, 200);
    assert.equal('features' in me.data, false);
    for (const p of [`/form-checks/${fcId}/analysis`, '/form-tracker/status', '/form-tracker/draft-counts']) {
      assert.equal((await api('GET', p, { token: client.token })).status, 404, p);
    }
    assert.equal((await api('GET', `/form-checks/${fcId}/analysis`, { token: coach.token })).status, 404, 'flag off hides it from the coach too');
  });

  it('keeps test clips and CC-licensed media out of the repo and the shipped tracker folder', () => {
    const tracked = spawnSync('git', ['ls-files', 'form-tracker'], { cwd: REPO, encoding: 'utf8' }).stdout.split('\n').filter(Boolean);
    assert.ok(tracked.length >= 8);
    assert.ok(!tracked.some((f) => /\/test\/|\.(webm|mp4|mov|png|wasm|task)$|ATTRIBUTION/i.test(f)), tracked.join(', '));
    assert.ok(!fs.existsSync(path.join(REPO, 'form-tracker', 'test')));
    const ignore = fs.readFileSync(path.join(REPO, '.gitignore'), 'utf8');
    assert.match(ignore, /form-tracker\/test\//);
  });

  it('has no client-facing "back is rounding" wording anywhere in the client app source', () => {
    const app = fs.readFileSync(path.join(REPO, 'public', 'app.js'), 'utf8');
    // the client views never mention the proxy; the only occurrences are in the coach-only Form Forge section
    const idx = app.indexOf('// ---------- Form Forge (beta, coach only) ----------');
    assert.ok(idx > 0);
    assert.doesNotMatch(app.slice(0, idx), /back_rounding|rounding|Possible back position/i);
    assert.doesNotMatch(app, /your back is round|rounded back|back rounding/i);
    assert.match(app, /id === 'barbell-back-squat' \? 'back_squat'/);
    assert.match(app, /id === 'barbell-deadlift' \? 'deadlift'/);
    assert.match(app, /id === 'barbell-bench-press' \? 'bench_press'/);
  });
});
