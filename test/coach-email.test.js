'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { describe, it, before } = require('node:test');
const assert = require('node:assert/strict');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pf-coach-email-'));
process.env.DB_PATH = path.join(dir, 'test.db');
process.env.UPLOAD_DIR = path.join(dir, 'uploads');
process.env.APP_TZ = 'America/New_York';
process.env.SEED_COACH_PASSWORD = 'test-coach-pass';

const { db } = require('../db');
const S = require('../services');
const { seedIfEmpty, migrateCoachEmail, COACH_EMAIL, LEGACY_COACH_EMAIL } = require('../seed');

describe('seeded coach login email', () => {
  before(() => { seedIfEmpty(); });

  it('seeds the coach as kiel@pantheonfitness.net', () => {
    assert.equal(COACH_EMAIL, 'kiel@pantheonfitness.net');
    const row = db.prepare("SELECT email, role FROM users WHERE role = 'coach'").get();
    assert.ok(row);
    assert.equal(row.email, COACH_EMAIL);
    const login = S.login(COACH_EMAIL, 'test-coach-pass');
    assert.equal(login.user.email, COACH_EMAIL);
    assert.equal(login.user.role, 'coach');
  });

  it('renames a leftover coach@pantheon.example account on startup', () => {
    const coach = db.prepare("SELECT id FROM users WHERE role = 'coach'").get();
    db.prepare('UPDATE users SET email = ? WHERE id = ?').run(LEGACY_COACH_EMAIL, coach.id);
    assert.equal(migrateCoachEmail(), 1);
    const row = db.prepare('SELECT email FROM users WHERE id = ?').get(coach.id);
    assert.equal(row.email, COACH_EMAIL);
    const login = S.login(COACH_EMAIL, 'test-coach-pass');
    assert.equal(login.user.id, coach.id);
    assert.equal(migrateCoachEmail(), 0);
  });
});
