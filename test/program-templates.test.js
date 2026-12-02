'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pf-templates-'));
process.env.DB_PATH = path.join(dir, 'test.db');
process.env.UPLOAD_DIR = path.join(dir, 'uploads');
process.env.APP_TZ = 'America/New_York';
process.env.SEED_COACH_PASSWORD = 'test-coach-pass';

const {
  validateTemplates, listTemplates, getTemplate, buildProgramDescription, daysForProgram,
} = require('../program-templates');
const S = require('../services');
const F = require('../features');
const { seedIfEmpty, COACH_EMAIL } = require('../seed');
const { app } = require('../server');

let coach, client, server, base;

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

async function request(method, urlPath, { token, body } = {}) {
  const res = await fetch(base + urlPath, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

describe('starter programs', () => {
  before(async () => {
    seedIfEmpty();
    const login = S.login(COACH_EMAIL, 'test-coach-pass');
    coach = { ...login.user, token: login.token };
    const created = F.signup(signupBody('Template Test Client', 'tpl.client@example.com'));
    F.approveApplication(coach, created.user.id);
    const cl = S.login('tpl.client@example.com', 'clientpass1');
    client = { ...cl.user, token: cl.token };
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    base = `http://127.0.0.1:${port}/api`;
  });
  after(() => new Promise((resolve, reject) => server.close((err) => err ? reject(err) : resolve())));

  it('validates all 12 templates against the exercise library', () => {
    const errors = validateTemplates();
    assert.deepEqual(errors, []);
    const list = listTemplates();
    assert.equal(list.length, 12);
    const slugs = new Set(list.map((t) => t.slug));
    assert.equal(slugs.size, 12);
    for (const t of list) {
      assert.ok(t.name);
      assert.ok(['fat-loss', 'muscle-gain', 'gen-strength'].includes(t.goal));
      assert.ok(['beginner', 'intermediate'].includes(t.level));
      assert.ok([3, 4].includes(t.days_per_week));
      const full = getTemplate(t.slug);
      assert.ok(full);
      assert.equal(full.days.length, full.days_per_week);
      for (const d of full.days) {
        assert.equal(typeof d.day_order, 'number');
        assert.ok(['lift', 'cardio'].includes(d.type));
        assert.ok(d.exercises.length);
      }
    }
  });

  it('filters the catalog by goal, level and days per week', () => {
    const fat = listTemplates({ goal: 'fat-loss' });
    assert.equal(fat.length, 4);
    assert.ok(fat.every((t) => t.goal === 'fat-loss'));
    const mid3 = listTemplates({ level: 'intermediate', days_per_week: 3 });
    assert.equal(mid3.length, 3);
    assert.ok(mid3.every((t) => t.level === 'intermediate' && t.days_per_week === 3));
    const one = listTemplates({ goal: 'muscle-gain', level: 'beginner', days_per_week: 4 });
    assert.equal(one.length, 1);
    assert.equal(one[0].slug, 'muscle-gain-beginner-4day');
    assert.equal(listTemplates({ goal: 'not-a-goal' }).length, 0);
  });

  it('keeps hidden templates out of the catalog and will not apply them', () => {
    const slug = 'after-pt-back-beginner-3day';
    const raw = getTemplate(slug);
    assert.ok(raw, 'after-PT template is in the library');
    assert.equal(raw.hidden, true);
    assert.equal(raw.goal, 'return-to-training');
    const visible = listTemplates();
    assert.equal(visible.length, 12);
    assert.ok(!visible.some((t) => t.slug === slug));
    assert.equal(listTemplates({ goal: 'return-to-training' }).length, 0);

    const all = listTemplates({}, { includeHidden: true });
    assert.equal(all.length, 13);
    const hidden = all.find((t) => t.slug === slug);
    assert.ok(hidden);
    assert.equal(hidden.goal, 'return-to-training');
    const byGoal = listTemplates({ goal: 'return-to-training' }, { includeHidden: true });
    assert.equal(byGoal.length, 1);
    assert.equal(byGoal[0].slug, slug);

    assert.throws(() => S.getProgramTemplate(coach, slug), (e) => e.status === 404);
    assert.throws(() => S.applyStarterProgram(coach, client.id, slug), (e) => e.status === 404);
  });

  it('applies a template as a draft program with days, exercises, progression and home substitutions', () => {
    const slug = 'fat-loss-beginner-3day';
    const tmpl = getTemplate(slug);
    const before = S.listPrograms(coach, client.id);
    const prog = S.applyStarterProgram(coach, client.id, slug);
    assert.equal(prog.name, tmpl.name);
    assert.equal(prog.status, 'draft');
    assert.equal(prog.days.length, tmpl.days_per_week);
    assert.match(prog.description, /A 4-week beginner fat loss block/);
    assert.match(prog.description, /Progression:/);
    assert.ok(prog.description.includes(tmpl.progression.slice(0, 40)));
    assert.match(prog.description, /Home substitutions:/);
    assert.match(prog.description, /Seated Cable Row/);
    assert.match(prog.description, /Weekly plan:/);
    assert.match(prog.description, /Phase:/);

    const byOrder = [...tmpl.days].sort((a, b) => a.day_order - b.day_order);
    prog.days.forEach((d, i) => {
      const src = byOrder[i];
      assert.equal(d.day_order, i + 1);
      assert.equal(d.name, src.name);
      assert.equal(d.type, src.type);
      assert.ok(d.notes && d.notes.includes('Week 1'));
      assert.equal(d.exercises.length, src.exercises.length);
      const exs = [...src.exercises].sort((a, b) => Number(a.ord) - Number(b.ord));
      d.exercises.forEach((e, j) => {
        assert.equal(e.name, exs[j].name);
        assert.equal(e.sets, exs[j].sets);
        assert.equal(e.reps, exs[j].reps);
        assert.equal(e.load, exs[j].load);
        assert.equal(e.rest, exs[j].rest);
        assert.equal(e.notes, exs[j].notes);
      });
    });

    const after = S.listPrograms(coach, client.id);
    assert.equal(after.length, before.length + 1);
    assert.equal(after[0].id, prog.id);
    // Existing programs (if any) are left alone; a draft apply does not archive an active program.
    const activeBefore = before.filter((p) => p.status === 'active').map((p) => p.id).sort();
    const activeAfter = after.filter((p) => p.status === 'active').map((p) => p.id).sort();
    assert.deepEqual(activeAfter, activeBefore);

    const asClient = S.listPrograms(client, client.id);
    assert.ok(!asClient.some((p) => p.id === prog.id), 'draft stays hidden from the client');
  });

  it('rejects an unknown slug and forbids a client from applying a template', () => {
    assert.throws(() => S.applyStarterProgram(coach, client.id, 'no-such-program'), (e) => e.status === 404);
    assert.throws(() => S.listProgramTemplates(client), (e) => e.status === 403);
    assert.throws(() => S.getProgramTemplate(client, 'fat-loss-beginner-3day'), (e) => e.status === 403);
    assert.throws(() => S.applyStarterProgram(client, client.id, 'fat-loss-beginner-3day'), (e) => e.status === 403);
  });

  it('builds a description the coach can read without dropping the original text', () => {
    const t = getTemplate('gen-strength-intermediate-4day');
    const desc = buildProgramDescription(t);
    assert.ok(desc.startsWith(t.description));
    assert.ok(desc.includes(t.progression));
    assert.ok(desc.includes(t.home_substitutions));
    const days = daysForProgram(t);
    assert.equal(days.length, 4);
    assert.ok(days[0].notes.includes('Week 1'));
    assert.equal(days[0].exercises[0].name, t.days[0].exercises[0].name);
  });

  describe('API', () => {
  it('lets the coach list and filter templates', async () => {
    const all = await request('GET', '/program-templates', { token: coach.token });
    assert.equal(all.status, 200);
    assert.equal(all.data.length, 12);
    const filtered = await request('GET', '/program-templates?goal=fat-loss&level=beginner&days_per_week=3', { token: coach.token });
    assert.equal(filtered.status, 200);
    assert.equal(filtered.data.length, 1);
    assert.equal(filtered.data[0].slug, 'fat-loss-beginner-3day');
    const one = await request('GET', '/program-templates/muscle-gain-intermediate-3day', { token: coach.token });
    assert.equal(one.status, 200);
    assert.equal(one.data.slug, 'muscle-gain-intermediate-3day');
    assert.ok(Array.isArray(one.data.days));
    assert.ok(one.data.days.length);
    assert.ok(one.data.progression);
    assert.ok(one.data.home_substitutions);
  });

  it('does not list or apply a hidden template', async () => {
    const slug = 'after-pt-back-beginner-3day';
    const all = await request('GET', '/program-templates', { token: coach.token });
    assert.equal(all.status, 200);
    assert.equal(all.data.length, 12);
    assert.ok(!all.data.some((t) => t.slug === slug));
    const one = await request('GET', '/program-templates/' + slug, { token: coach.token });
    assert.equal(one.status, 404);
    const applied = await request('POST', `/clients/${client.id}/programs/from-template`, {
      token: coach.token, body: { slug },
    });
    assert.equal(applied.status, 404);
  });

  it('creates a draft via POST /clients/:id/programs/from-template', async () => {
    const r = await request('POST', `/clients/${client.id}/programs/from-template`, {
      token: coach.token, body: { slug: 'muscle-gain-beginner-3day' },
    });
    assert.equal(r.status, 200);
    assert.equal(r.data.name, 'Beginner Muscle Gain, 3-Day');
    assert.equal(r.data.status, 'draft');
    assert.equal(r.data.days.length, 3);
    assert.ok(r.data.days[0].exercises.length >= 4);
    assert.match(r.data.description, /Home substitutions:/);
    const missing = await request('POST', `/clients/${client.id}/programs/from-template`, {
      token: coach.token, body: { slug: 'missing-slug' },
    });
    assert.equal(missing.status, 404);
  });

  it('requires the coach and a sign-in', async () => {
    const anon = await request('GET', '/program-templates');
    assert.equal(anon.status, 401);
    const asClient = await request('GET', '/program-templates', { token: client.token });
    assert.equal(asClient.status, 403);
    const apply = await request('POST', `/clients/${client.id}/programs/from-template`, {
      token: client.token, body: { slug: 'fat-loss-beginner-3day' },
    });
    assert.equal(apply.status, 403);
  });
});

});
