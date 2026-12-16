'use strict';
// Macro tracker for Apollo (added 2026-12-16): read a client's food log and daily totals, and add a food entry.
// The assistant token's only new write power is adding food entries. It cannot edit or delete them.
const { db } = require('./db');
const S = require('./services');
const { serverToday, addDays } = require('./dates');

const { HttpError } = S;
const bad = (m) => new HttpError(400, m);
const H = S.foodHelpers();

function activeClient(id) {
  const c = db.prepare("SELECT * FROM users WHERE id = ? AND role = 'client' AND status = 'active'").get(Number(id));
  if (!c) throw new HttpError(404, 'Client not found');
  return c;
}
const round1 = (x) => Math.round((x || 0) * 10) / 10;

function entryOut(f) {
  const o = H.foodOut(f);
  return { id: o.id, date: o.date, meal: o.meal, name: o.food, calories: o.calories || 0, protein: o.protein || 0, carbs: o.carbs || 0, fat: o.fat || 0,
    logged_by: o.logged_by, added_by_apollo: o.added_by_apollo, source_message_id: o.source_message_id ?? null,
    created_at: o.created_at, updated_at: o.updated_at ?? null };
}
function dayTotals(clientId, date) {
  const t = db.prepare('SELECT COALESCE(SUM(calories),0) calories, COALESCE(SUM(protein),0) protein, COALESCE(SUM(carbs),0) carbs,' +
    ' COALESCE(SUM(fat),0) fat, COUNT(*) entries FROM food_logs WHERE client_id = ? AND date = ?').get(clientId, date);
  return { calories: round1(t.calories), protein: round1(t.protein), carbs: round1(t.carbs), fat: round1(t.fat), entries: t.entries };
}
function targetsFor(clientId) {
  // Includes draft targets with status "draft", same as the context endpoint.
  return db.prepare('SELECT calories, protein, carbs, fat, water_oz, status, updated_at FROM nutrition_targets WHERE client_id = ?').get(clientId) || null;
}

/** GET /api/assistant/clients/:id/food-logs?date=YYYY-MM-DD  or  ?from=&to= (range up to 31 days). Default: today (New York). */
function foodLogsForAssistant(id, q = {}) {
  const c = activeClient(id);
  const client = { id: c.id, name: c.name, is_test: !!c.is_test };
  if (q.from !== undefined || q.to !== undefined) {
    const to = q.to === undefined || q.to === '' ? serverToday() : q.to;
    const from = q.from === undefined || q.from === '' ? addDays(to, -6) : q.from;
    if (!H.validDate(from) || !H.validDate(to)) throw bad('from and to must be YYYY-MM-DD');
    if (from > to) throw bad('from must not be after to');
    if (addDays(from, 31) < to) throw bad('Range is limited to 31 days');
    const days = [];
    for (let d = from; d <= to; d = addDays(d, 1)) {
      const entries = db.prepare('SELECT * FROM food_logs WHERE client_id = ? AND date = ? ORDER BY id').all(c.id, d).map(entryOut);
      days.push({ date: d, entries, totals: dayTotals(c.id, d) });
    }
    return { client, from, to, days, targets: targetsFor(c.id) };
  }
  const date = q.date === undefined || q.date === '' ? serverToday() : q.date;
  if (!H.validDate(date)) throw bad('date must be YYYY-MM-DD');
  const entries = db.prepare('SELECT * FROM food_logs WHERE client_id = ? AND date = ? ORDER BY id').all(c.id, date).map(entryOut);
  return { client, date, entries, totals: dayTotals(c.id, date), targets: targetsFor(c.id) };
}

/** POST /api/assistant/clients/:id/food-logs  { date?, meal?, name (or food), calories?, protein?, carbs?, fat?, source_message_id? } */
function addFoodForAssistant(id, b = {}) {
  const c = activeClient(id);
  b = b || {};
  const date = H.foodDate(b.date, serverToday());
  const name = H.foodName(b.name ?? b.food);
  const meal = H.foodMeal(b.meal, null);
  const nums = {};
  for (const k of ['calories', 'protein', 'carbs', 'fat']) nums[k] = H.foodNum(b[k], k);
  let src = null;
  if (b.source_message_id !== undefined && b.source_message_id !== null && b.source_message_id !== '') {
    src = Number(b.source_message_id);
    if (!Number.isInteger(src) || src <= 0) throw bad('source_message_id must be a message id');
    const m = db.prepare('SELECT id FROM messages WHERE id = ? AND (sender_id = ? OR recipient_id = ?)').get(src, c.id, c.id);
    if (!m) throw bad("source_message_id must be a message in this client's chat");
  }
  const info = db.prepare("INSERT INTO food_logs (client_id, date, meal, food, calories, protein, carbs, fat, logged_by, source_message_id)" +
    " VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'apollo', ?)")
    .run(c.id, date, meal, name, nums.calories, nums.protein, nums.carbs, nums.fat, src);
  const entry = entryOut(db.prepare('SELECT * FROM food_logs WHERE id = ?').get(Number(info.lastInsertRowid)));
  return { entry, date, totals: dayTotals(c.id, date), targets: targetsFor(c.id) };
}

module.exports = { foodLogsForAssistant, addFoodForAssistant };
