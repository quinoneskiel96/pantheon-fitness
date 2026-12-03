'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { describe, it, before } = require('node:test');
const assert = require('node:assert/strict');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pf-username-'));
process.env.DB_PATH = path.join(dir, 'test.db');
process.env.UPLOAD_DIR = path.join(dir, 'uploads');
process.env.APP_TZ = 'America/New_York';
process.env.SEED_COACH_PASSWORD = 'test-coach-pass';

const { db } = require('../db');
const S = require('../services');
const { seedIfEmpty, COACH_EMAIL } = require('../seed');

describe('username login', () => {
  let coach;

  before(() => {
    seedIfEmpty();
    coach = db.prepare("SELECT * FROM users WHERE role = 'coach'").get();
  });

  it('seeds Amari with username THEGOAT and age 22', () => {
    const amari = db.prepare("SELECT u.*, p.age FROM users u JOIN profiles p ON p.user_id = u.id WHERE lower(u.email) = 'amari@pantheon.example'").get();
    assert.ok(amari);
    assert.equal(amari.username, 'THEGOAT');
    assert.equal(amari.age, 22);
  });

  it('lets a client sign in with username, any case, or email', () => {
    const created = S.createClient(coach, {
      name: 'Jordan', email: 'jordan@example.com', username: 'TheGoat2',
      password: 'clientpass1', age: 24,
    });
    assert.equal(created.client.username, 'TheGoat2');
    assert.equal(created.profile.username, 'TheGoat2');

    const byUser = S.login('TheGoat2', 'clientpass1');
    assert.equal(byUser.user.id, created.client.id);
    assert.equal(byUser.user.username, 'TheGoat2');

    const byLower = S.login('thegoat2', 'clientpass1');
    assert.equal(byLower.user.id, created.client.id);

    const byEmail = S.login('jordan@example.com', 'clientpass1');
    assert.equal(byEmail.user.id, created.client.id);
  });

  it('still lets the coach sign in with email', () => {
    const login = S.login(COACH_EMAIL, 'test-coach-pass');
    assert.equal(login.user.role, 'coach');
    assert.equal(login.user.email, COACH_EMAIL);
  });

  it('rejects a wrong password and an unknown login', () => {
    assert.throws(() => S.login('TheGoat2', 'wrong-password'), (err) => err.status === 401);
    assert.throws(() => S.login('no-such-user', 'clientpass1'), (err) => err.status === 401);
  });

  it('rejects a duplicate username, ignoring case, and a username that matches an email', () => {
    assert.throws(() => S.createClient(coach, {
      name: 'Copy', email: 'copy@example.com', username: 'thegoat2', password: 'clientpass1',
    }), (err) => err.status === 400 && /username is already in use/i.test(err.message));

    // createClient does not require an @ in the email, so a bare email must not be usable as someone else's username
    S.createClient(coach, { name: 'Plain', email: 'PlainIdent', password: 'clientpass1' });
    assert.throws(() => S.createClient(coach, {
      name: 'Collision', email: 'collision@example.com', username: 'plainident', password: 'clientpass1',
    }), (err) => err.status === 400 && /already in use/i.test(err.message));
  });

  it('rejects an invalid username', () => {
    assert.throws(() => S.createClient(coach, {
      name: 'Bad', email: 'baduser@example.com', username: 'ab', password: 'clientpass1',
    }), (err) => err.status === 400 && /3-30/i.test(err.message));
  });

  it('lets the coach set a username later on an existing client', () => {
    const created = S.createClient(coach, { name: 'Sam', email: 'sam@example.com', password: 'clientpass1' });
    assert.equal(created.client.username, null);
    const updated = S.setClientLogin(coach, created.client.id, {
      email: 'sam@example.com', username: 'SAM_1', password: 'newpass12',
    });
    assert.equal(updated.username, 'SAM_1');
    const login = S.login('sam_1', 'newpass12');
    assert.equal(login.user.id, created.client.id);
    assert.throws(() => S.login('sam@example.com', 'clientpass1'), (err) => err.status === 401);
  });
});
