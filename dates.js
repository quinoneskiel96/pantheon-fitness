'use strict';
// Calendar dates for the business timezone. Timestamps stay in UTC (datetime('now'), ISO strings).
const APP_TZ = process.env.APP_TZ || 'America/New_York';

function serverToday(now = new Date()) {
  return now.toLocaleDateString('en-CA', { timeZone: APP_TZ });
}

function addDays(date, n) {
  const d = new Date(date + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

module.exports = { APP_TZ, serverToday, addDays };
