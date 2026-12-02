'use strict';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

describe('serverToday uses APP_TZ, not UTC', () => {
  it('is still Dec 1 in America/New_York at 7:40pm Eastern (00:40 UTC Dec 2)', () => {
    process.env.APP_TZ = 'America/New_York';
    delete require.cache[require.resolve('../dates')];
    const { serverToday } = require('../dates');
    const evening = new Date('2026-12-02T00:40:00Z'); // 7:40pm EST Dec 1
    assert.equal(serverToday(evening), '2026-12-01');
  });

  it('rolls to Dec 2 after midnight Eastern', () => {
    process.env.APP_TZ = 'America/New_York';
    delete require.cache[require.resolve('../dates')];
    const { serverToday } = require('../dates');
    const afterMidnight = new Date('2026-12-02T05:00:00Z'); // midnight EST Dec 2
    assert.equal(serverToday(afterMidnight), '2026-12-02');
  });

  it('can use UTC when APP_TZ=UTC', () => {
    process.env.APP_TZ = 'UTC';
    delete require.cache[require.resolve('../dates')];
    const { serverToday } = require('../dates');
    assert.equal(serverToday(new Date('2026-12-02T00:40:00Z')), '2026-12-02');
  });

  it('addDays works on calendar dates', () => {
    process.env.APP_TZ = 'America/New_York';
    delete require.cache[require.resolve('../dates')];
    const { addDays } = require('../dates');
    assert.equal(addDays('2026-12-01', 1), '2026-12-02');
    assert.equal(addDays('2026-12-01', -7), '2026-11-24');
  });
});
