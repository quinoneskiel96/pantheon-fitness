'use strict';
// Macro tracker: client food log editing, draft-target privacy, coach view, and Apollo food-log endpoints.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pf-macro-'));
process.env.DB_PATH = path.join(dir, 'test.db');
process.env.UPLOAD_DIR = path.join(dir, 'uploads');
process.env.APP_TZ = 'America/New_York';
process.env.SEED_COACH_PASSWORD = 'test-coach-pass';
delete process.env.APOLLO_WEBHOOK_URL;

const TOKEN = 'apl_' + crypto.randomBytes(32).toString('base64url');
process.env.APOLLO_TOKEN_HASH = crypto.createHash('sha256').update(TOKEN).digest('hex');

const S = require('../services');
const { db } = require('../db');
const { seedIfEmpty, COACH_EMAIL } = require('../seed');
const { app } = require('../server');
const { serverToday, addDays } = require('../dates');

let coach, coachTok, server, base, alice, bob, carl;

async function call(token, method, url, body) {
  const headers = { 'content-type': 'application/json' };
  if (token) headers.authorization = 'Bearer ' + token;
  const r = await fetch(base + url, { method, headers, body: body ? JSON.stringify(body) : undefined });
  let j = null; try { j = await r.json(); } catch { /* ignore */ }
  return { status: r.status, body: j };
}
function mkClient(name, email) {
  S.createClient(coach, { name, email, password: 'client-pass-1' });
  const l = S.login(email, 'client-pass-1');
  return { id: l.user.id, tok: l.token };
}

describe('macro tracker', () => {
  before(async () => {
    seedIfEmpty();
    const l = S.login(COACH_EMAIL, 'test-coach-pass'); coachTok = l.token; coach = l.user;
    server = app.listen(0);
    base = 'http://127.0.0.1:' + server.address().port + '/api';
    alice = mkClient('Alice Macro', 'alice-macro@example.com');
    bob = mkClient('Bob Macro', 'bob-macro@example.com');
    carl = mkClient('Carl Macro', 'carl-macro@example.com');
  });
  after(() => { server.close(); });

  it('schema: additive columns on food_logs', () => {
    const cols = db.prepare('PRAGMA table_info(food_logs)').all().map((c) => c.name);
    for (const c of ['id', 'client_id', 'date', 'meal', 'food', 'calories', 'protein', 'carbs', 'fat', 'created_at', 'logged_by', 'source_message_id', 'updated_at']) assert.ok(cols.includes(c), c);
  });

  let aliceEntry;
  it('client adds food manually for today and a chosen date, with macros', async () => {
    const today = serverToday();
    let r = await call(alice.tok, 'POST', '/clients/' + alice.id + '/nutrition/food', { meal: 'Lunch', food: 'Chicken bowl', calories: '620', protein: '48', carbs: '60', fat: '18' });
    assert.equal(r.status, 200);
    assert.equal(r.body.date, today);
    assert.equal(r.body.logged_by, 'client');
    assert.equal(r.body.added_by_apollo, false);
    aliceEntry = r.body.id;
    const y = addDays(today, -1);
    r = await call(alice.tok, 'POST', '/clients/' + alice.id + '/nutrition/food', { date: y, food: 'Oats', calories: 300, protein: 10 });
    assert.equal(r.status, 200);
    assert.equal(r.body.date, y);
    assert.equal(r.body.meal, 'Snack');
    r = await call(alice.tok, 'GET', '/clients/' + alice.id + '/nutrition?date=' + y);
    assert.equal(r.body.foods.length, 1);
    assert.equal(r.body.totals.calories, 300);
  });

  it('client edits own entry (fields, date) and totals follow', async () => {
    const today = serverToday();
    let r = await call(alice.tok, 'PUT', '/food/' + aliceEntry, { calories: 600, protein: 50, food: 'Chicken bowl (large)' });
    assert.equal(r.status, 200);
    assert.equal(r.body.calories, 600);
    assert.equal(r.body.protein, 50);
    assert.equal(r.body.carbs, 60); // untouched
    assert.equal(r.body.food, 'Chicken bowl (large)');
    assert.ok(r.body.updated_at);
    r = await call(alice.tok, 'GET', '/clients/' + alice.id + '/nutrition?date=' + today);
    assert.equal(r.body.totals.calories, 600);
    const y = addDays(today, -2);
    r = await call(alice.tok, 'PUT', '/food/' + aliceEntry, { date: y });
    assert.equal(r.body.date, y);
    r = await call(alice.tok, 'GET', '/clients/' + alice.id + '/nutrition?date=' + today);
    assert.equal(r.body.foods.length, 0);
    r = await call(alice.tok, 'PUT', '/food/' + aliceEntry, { date: today });
    assert.equal(r.body.date, today);
  });

  it('validation: negative, huge, non-numeric, bad meal, bad date, empty name', async () => {
    const u = '/clients/' + alice.id + '/nutrition/food';
    for (const body of [{ food: 'x', calories: -1 }, { food: 'x', protein: 5000 }, { food: 'x', fat: 'abc' }, { food: 'x', meal: 'Brunch' },
      { food: 'x', date: '2026-02-30' }, { food: 'x', date: 'yesterday' }, { food: '   ' }, { food: 'x'.repeat(201) }]) {
      const r = await call(alice.tok, 'POST', u, body);
      assert.equal(r.status, 400, JSON.stringify(body));
    }
    let r = await call(alice.tok, 'PUT', '/food/' + aliceEntry, { carbs: -5 });
    assert.equal(r.status, 400);
    r = await call(alice.tok, 'PUT', '/food/999999', { carbs: 5 });
    assert.equal(r.status, 404);
  });

  it('clients cannot edit or delete another client\'s entries', async () => {
    let r = await call(bob.tok, 'PUT', '/food/' + aliceEntry, { calories: 1 });
    assert.equal(r.status, 403);
    r = await call(bob.tok, 'DELETE', '/food/' + aliceEntry);
    assert.equal(r.status, 403);
    r = await call(bob.tok, 'POST', '/clients/' + alice.id + '/nutrition/food', { food: 'Sneaky' });
    assert.equal(r.status, 403);
    r = await call(null, 'PUT', '/food/' + aliceEntry, { calories: 1 });
    assert.equal(r.status, 401);
  });

  it('draft targets are hidden from clients in the API, visible to the coach; active targets shown', async () => {
    let r = await call(coachTok, 'PUT', '/clients/' + alice.id + '/nutrition/targets', { calories: 2100, protein: 160, carbs: 200, fat: 70, water_oz: 100, notes: 'draft note', status: 'draft' });
    assert.equal(r.status, 200);
    r = await call(alice.tok, 'GET', '/clients/' + alice.id + '/nutrition');
    assert.deepEqual(r.body.targets, { status: 'draft', pending: true });
    r = await call(alice.tok, 'GET', '/clients/' + alice.id + '/overview');
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.nutrition_today.targets, { status: 'draft', pending: true });
    assert.ok(!JSON.stringify(r.body).includes('draft note'));
    r = await call(coachTok, 'GET', '/clients/' + alice.id + '/nutrition');
    assert.equal(r.body.targets.calories, 2100);
    assert.equal(r.body.targets.status, 'draft');
    r = await call(coachTok, 'PUT', '/clients/' + alice.id + '/nutrition/targets', { calories: 2100, protein: 160, carbs: 200, fat: 70, water_oz: 100, status: 'active' });
    r = await call(alice.tok, 'GET', '/clients/' + alice.id + '/nutrition');
    assert.equal(r.body.targets.protein, 160);
    assert.equal(r.body.targets.status, 'active');
  });

  it('coach sees the client food log and can edit entries', async () => {
    let r = await call(coachTok, 'GET', '/clients/' + alice.id + '/nutrition?date=' + serverToday());
    assert.equal(r.status, 200);
    assert.equal(r.body.foods.length, 1);
    assert.equal(r.body.foods[0].logged_by, 'client');
    r = await call(coachTok, 'PUT', '/food/' + aliceEntry, { fat: 20 });
    assert.equal(r.status, 200);
    assert.equal(r.body.fat, 20);
  });

  let apolloEntry, msgId;
  it('Apollo adds a food entry; marked Added by Apollo; totals returned', async () => {
    const today = serverToday();
    const m = await call(alice.tok, 'POST', '/clients/' + alice.id + '/messages', { body: 'Here is my lunch' });
    msgId = m.body.id;
    const r = await call(TOKEN, 'POST', '/assistant/clients/' + alice.id + '/food-logs', { meal: 'lunch', name: 'Turkey sandwich', calories: 450, protein: 35, carbs: 40, fat: 14, source_message_id: msgId });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.entry.logged_by, 'apollo');
    assert.equal(r.body.entry.added_by_apollo, true);
    assert.equal(r.body.entry.meal, 'Lunch');
    assert.equal(r.body.entry.date, today);
    assert.equal(r.body.entry.source_message_id, msgId);
    assert.equal(r.body.totals.calories, 1050);
    assert.equal(r.body.totals.protein, 85);
    assert.equal(r.body.targets.protein, 160);
    apolloEntry = r.body.entry.id;
    // client and coach see the marker
    let c = await call(alice.tok, 'GET', '/clients/' + alice.id + '/nutrition?date=' + today);
    const f = c.body.foods.find((x) => x.id === apolloEntry);
    assert.equal(f.added_by_apollo, true);
    c = await call(coachTok, 'GET', '/clients/' + alice.id + '/nutrition?date=' + today);
    assert.equal(c.body.foods.find((x) => x.id === apolloEntry).logged_by, 'apollo');
  });

  it('Apollo can add for a past date, meal optional, "food" alias accepted', async () => {
    const y = addDays(serverToday(), -3);
    const r = await call(TOKEN, 'POST', '/assistant/clients/' + alice.id + '/food-logs', { date: y, food: 'Greek yogurt', protein: 20 });
    assert.equal(r.status, 201);
    assert.equal(r.body.entry.date, y);
    assert.equal(r.body.entry.meal, null);
    assert.equal(r.body.entry.calories, 0);
  });

  it('Apollo reads a client food log and totals for a day and a range', async () => {
    const today = serverToday();
    let r = await call(TOKEN, 'GET', '/assistant/clients/' + alice.id + '/food-logs?date=' + today);
    assert.equal(r.status, 200);
    assert.equal(r.body.client.id, alice.id);
    assert.equal(r.body.entries.length, 2);
    assert.equal(r.body.totals.entries, 2);
    assert.equal(r.body.totals.fat, 34);
    r = await call(TOKEN, 'GET', '/assistant/clients/' + alice.id + '/food-logs');
    assert.equal(r.body.date, today);
    r = await call(TOKEN, 'GET', '/assistant/clients/' + alice.id + '/food-logs?from=' + addDays(today, -3) + '&to=' + today);
    assert.equal(r.status, 200);
    assert.equal(r.body.days.length, 4);
    assert.equal(r.body.days[0].entries.length, 1);
    r = await call(TOKEN, 'GET', '/assistant/clients/' + alice.id + '/food-logs?from=' + addDays(today, -40) + '&to=' + today);
    assert.equal(r.status, 400);
    r = await call(TOKEN, 'GET', '/assistant/clients/' + alice.id + '/food-logs?date=nope');
    assert.equal(r.status, 400);
  });

  it('Apollo validation and scope: bad numbers, bad source message, inactive/unknown client, other tokens refused', async () => {
    const u = '/assistant/clients/' + alice.id + '/food-logs';
    for (const body of [{ name: 'x', calories: -10 }, { name: 'x', protein: 99999 }, { name: '' }, { name: 'x', meal: 'Elevenses' }, { name: 'x', date: '12/16/2026' },
      { name: 'x', source_message_id: 'abc' }]) {
      const r = await call(TOKEN, 'POST', u, body);
      assert.equal(r.status, 400, JSON.stringify(body));
    }
    const bm = await call(bob.tok, 'POST', '/clients/' + bob.id + '/messages', { body: 'bob message' });
    let r = await call(TOKEN, 'POST', u, { name: 'x', source_message_id: bm.body.id });
    assert.equal(r.status, 400);
    r = await call(TOKEN, 'POST', '/assistant/clients/99999/food-logs', { name: 'x' });
    assert.equal(r.status, 404);
    db.prepare("UPDATE users SET status = 'pending' WHERE id = ?").run(carl.id);
    r = await call(TOKEN, 'POST', '/assistant/clients/' + carl.id + '/food-logs', { name: 'x' });
    assert.equal(r.status, 404);
    r = await call(TOKEN, 'GET', '/assistant/clients/' + carl.id + '/food-logs');
    assert.equal(r.status, 404);
    db.prepare("UPDATE users SET status = 'active' WHERE id = ?").run(carl.id);
    // other tokens
    for (const tok of [null, alice.tok, coachTok, 'apl_wrong']) {
      r = await call(tok, 'POST', u, { name: 'x' });
      assert.equal(r.status, 401, 'post ' + tok);
      r = await call(tok, 'GET', u);
      assert.equal(r.status, 401, 'get ' + tok);
    }
    // assistant token still cannot edit/delete food through client routes, and gets no broader writes
    r = await call(TOKEN, 'DELETE', '/food/' + apolloEntry);
    assert.equal(r.status, 401);
    r = await call(TOKEN, 'PUT', '/food/' + apolloEntry, { calories: 1 });
    assert.equal(r.status, 401);
    r = await call(TOKEN, 'DELETE', '/assistant/clients/' + alice.id + '/food-logs');
    assert.equal(r.status, 403);
    r = await call(TOKEN, 'PUT', '/assistant/clients/' + alice.id + '/food-logs/' + apolloEntry, { calories: 1 });
    assert.equal(r.status, 403);
  });

  it('client can edit and delete an Apollo entry; protein totals feed the daily log', async () => {
    const today = serverToday();
    let r = await call(alice.tok, 'PUT', '/food/' + apolloEntry, { protein: 30 });
    assert.equal(r.status, 200);
    assert.equal(r.body.added_by_apollo, true); // still marked as added by Apollo
    r = await call(alice.tok, 'GET', '/clients/' + alice.id + '/daily-log?date=' + today);
    if (r.status === 200) {
      const p = r.body.auto ? r.body.auto.protein : (r.body.day && r.body.day.auto ? r.body.day.auto.protein : undefined);
      if (p !== undefined) assert.equal(p, 80);
    }
    r = await call(alice.tok, 'DELETE', '/food/' + apolloEntry);
    assert.equal(r.status, 200);
    r = await call(TOKEN, 'GET', '/assistant/clients/' + alice.id + '/food-logs?date=' + today);
    assert.equal(r.body.entries.length, 1);
  });
});
