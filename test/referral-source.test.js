'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pf-referrals-'));
process.env.DB_PATH = path.join(dir, 'test.db');
process.env.UPLOAD_DIR = path.join(dir, 'uploads');
process.env.APP_TZ = 'America/New_York';
process.env.SEED_COACH_PASSWORD = 'test-coach-pass';

const {
  SOURCES, PARTNERS, partnerFor, canonicalRefCode, parseRefParam, decorateReferral, sourceForRef,
} = require('../referral-source');
const S = require('../services');
const F = require('../features');
const { seedIfEmpty, COACH_EMAIL } = require('../seed');
const { app } = require('../server');
const { db } = require('../db');

let coach, server, base;

function signupBody(name, email, extra = {}) {
  return {
    name, email, password: 'clientpass1',
    age: 28, height_in: 70, weight: 180,
    goal: 'Get stronger', experience: 'Intermediate', days_per_week: 3,
    training_history: 'A year of gym work.', equipment: ['Full gym'],
    injuries: '', medical: '',
    parq: { heart: false, chest_pain: false, dizzy: false, chronic: false, meds: false, joint: false, supervised: false },
    waiver_accept: true, waiver_name: name,
    source: 'Friend or family',
    ...extra,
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

describe('referral ref parsing and partners list', () => {
  it('loads the 11 partners from the growth CSV codes plus 5 social codes', () => {
    assert.equal(PARTNERS.length, 16);
    const codes = PARTNERS.map((p) => p.code);
    assert.deepEqual(codes, [
      'selectpt', 'corapt', 'sportscare', 'verte', 'iwc', 'ochw',
      'trackshack', 'fit2run', 'balanceorl', 'specbody', 'balancedbody',
      'x', 'instagram', 'tiktok', 'facebook', 'google',
    ]);
    assert.equal(partnerFor('trackshack').name, 'Track Shack');
    assert.equal(partnerFor('TRACKSHACK').name, 'Track Shack');
    assert.equal(partnerFor('ochw').name, 'Orlando City Health and Wellness');
    assert.equal(partnerFor('not-a-partner'), null);
    assert.equal(canonicalRefCode(' TrackShack '), 'trackshack');
    assert.equal(canonicalRefCode('mystery-clinic'), 'mystery-clinic');
    assert.equal(canonicalRefCode(''), null);
    assert.ok(SOURCES.includes('Referral partner'));
    assert.ok(SOURCES.includes('Event or park workout'));
  });

  it('reads ref from the hash route and tolerates ?ref= before the hash', () => {
    assert.equal(parseRefParam('https://app.pantheonfitness.net/#/join?ref=trackshack'), 'trackshack');
    assert.equal(parseRefParam('https://app.pantheonfitness.net/?ref=selectpt#/join'), 'selectpt');
    assert.equal(parseRefParam('https://app.pantheonfitness.net/?ref=other#/join?ref=ochw'), 'ochw');
    assert.equal(parseRefParam('/#/join?ref=iwc'), 'iwc');
    assert.equal(parseRefParam('#/join?ref=verte'), 'verte');
    assert.equal(parseRefParam({ hash: '#/join?ref=fit2run', search: '' }), 'fit2run');
    assert.equal(parseRefParam({ hash: '#/join', search: '?ref=corapt' }), 'corapt');
    assert.equal(parseRefParam({ href: 'https://app.pantheonfitness.net/?ref=sportscare#/join' }), 'sportscare');
    assert.equal(parseRefParam('https://app.pantheonfitness.net/#/join'), null);
    assert.equal(parseRefParam({ hash: '#/join?ref=', search: '' }), null);
    assert.equal(parseRefParam('https://app.pantheonfitness.net/#/join?ref=  balancedbody  '), 'balancedbody');
    assert.equal(parseRefParam('https://app.pantheonfitness.net/#/join?ref=unknown-shop'), 'unknown-shop');
  });
});

describe('referral persistence and tally', () => {
  before(async () => {
    seedIfEmpty();
    const login = S.login(COACH_EMAIL, 'test-coach-pass');
    coach = { ...login.user, token: login.token };
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    base = `http://127.0.0.1:${port}/api`;
  });
  after(() => new Promise((resolve, reject) => server.close((err) => err ? reject(err) : resolve())));

  it('requires a source on sign-up', () => {
    const body = signupBody('No Source', 'nosource@example.com');
    delete body.source;
    assert.throws(() => F.signup(body), { status: 400, message: /how you heard/i });
  });

  it('stores source, detail and ref_code and resolves a known partner', () => {
    const created = F.signup(signupBody('Track Lead', 'track.lead@example.com', {
      source: 'Referral partner',
      source_detail: 'Picked up a card at the shop',
      ref_code: 'TrackShack',
    }));
    assert.equal(created.pending, true);
    const apps = F.listApplications(coach);
    const app = apps.find((a) => a.id === created.user.id);
    assert.ok(app);
    assert.equal(app.source, 'Referral partner');
    assert.equal(app.source_detail, 'Picked up a card at the shop');
    assert.equal(app.ref_code, 'trackshack');
    assert.equal(app.partner_name, 'Track Shack');
    const row = db.prepare('SELECT source, source_detail, ref_code FROM profiles WHERE user_id = ?').get(created.user.id);
    assert.equal(row.source, 'Referral partner');
    assert.equal(row.ref_code, 'trackshack');
  });

  it('stores an unknown ref code raw and still accepts Referral partner', () => {
    const created = F.signup(signupBody('Unknown Lead', 'unknown.lead@example.com', {
      source: 'Referral partner',
      ref_code: 'mystery-clinic',
    }));
    const apps = F.listApplications(coach);
    const app = apps.find((a) => a.id === created.user.id);
    assert.equal(app.ref_code, 'mystery-clinic');
    assert.equal(app.partner_name, null);
    assert.equal(app.source, 'Referral partner');
  });

  it('carries source fields onto the client profile after approval', () => {
    const created = F.signup(signupBody('Approved Lead', 'approved.lead@example.com', {
      source: 'Referral partner',
      source_detail: 'After PT at Select',
      ref_code: 'selectpt',
    }));
    const approved = F.approveApplication(coach, created.user.id);
    assert.equal(approved.status, 'active');
    const profile = S.getProfile(coach, created.user.id);
    assert.equal(profile.source, 'Referral partner');
    assert.equal(profile.source_detail, 'After PT at Select');
    assert.equal(profile.ref_code, 'selectpt');
    assert.equal(profile.partner_name, 'Select Physical Therapy - Winter Park');
    const remaining = F.listApplications(coach).some((a) => a.id === created.user.id);
    assert.equal(remaining, false);
  });

  it('tallies sign-ups and approved clients by source and partner code', () => {
    // Additional Instagram signup (pending) plus a declined Reddit signup so the mix is clear.
    F.signup(signupBody('Insta Lead', 'insta.lead@example.com', { source: 'Instagram', ref_code: null }));
    const reddit = F.signup(signupBody('Reddit Lead', 'reddit.lead@example.com', { source: 'Reddit' }));
    F.declineApplication(coach, reddit.user.id);

    const tally = F.referralTally(coach);
    const bySource = Object.fromEntries(tally.by_source.map((r) => [r.source, r]));
    const byPartner = Object.fromEntries(tally.by_partner.map((r) => [r.ref_code, r]));

    assert.equal(bySource['Referral partner'].signups, 3); // track pending, unknown pending, select approved
    assert.equal(bySource['Referral partner'].approved, 1);
    assert.equal(bySource.Instagram.signups, 1);
    assert.equal(bySource.Instagram.approved, 0);
    assert.equal(bySource.Reddit.signups, 1);
    assert.equal(bySource.Reddit.approved, 0);
    assert.equal(byPartner.trackshack.signups, 1);
    assert.equal(byPartner.trackshack.approved, 0);
    assert.equal(byPartner.trackshack.partner_name, 'Track Shack');
    assert.equal(byPartner.selectpt.signups, 1);
    assert.equal(byPartner.selectpt.approved, 1);
    assert.equal(byPartner['mystery-clinic'].signups, 1);
    assert.equal(byPartner['mystery-clinic'].partner_name, null);
    // Seeded Amari has no applied_at / source and must not appear as Unknown.
    assert.ok(!tally.by_source.some((r) => r.source === 'Unknown'));
    assert.equal(tally.total_signups, 3 + 1 + 1);
    assert.equal(tally.total_approved, 1);
  });

  it('exposes partners on config and serves tally to the coach over HTTP', async () => {
    const cfg = await request('GET', '/config');
    assert.equal(cfg.status, 200);
    assert.equal(cfg.data.referral_partners.length, 16);
    assert.equal(cfg.data.referral_partners.find((p) => p.code === 'tiktok').source, 'TikTok');
    assert.equal(cfg.data.referral_partners[6].source, 'Referral partner');
    assert.equal(cfg.data.referral_partners[6].code, 'trackshack');
    assert.ok(cfg.data.referral_sources.includes('Referral partner'));

    const denied = await request('GET', '/referrals/tally');
    assert.equal(denied.status, 401);

    const ok = await request('GET', '/referrals/tally', { token: coach.token });
    assert.equal(ok.status, 200);
    assert.ok(ok.data.by_source.length);
    assert.ok(ok.data.by_partner.some((p) => p.ref_code === 'trackshack'));

    const apps = await request('GET', '/applications', { token: coach.token });
    assert.equal(apps.status, 200);
    const track = apps.data.find((a) => a.email === 'track.lead@example.com');
    assert.equal(track.ref_code, 'trackshack');
    assert.equal(track.partner_name, 'Track Shack');
    assert.equal(decorateReferral({ ref_code: 'ochw', source: 'Referral partner' }).partner_name, 'Orlando City Health and Wellness');
  });
});

describe('social ref codes', () => {
  it('maps each social code to its platform source', () => {
    assert.equal(sourceForRef('x'), 'X');
    assert.equal(sourceForRef('Instagram'), 'Instagram');
    assert.equal(sourceForRef('tiktok'), 'TikTok');
    assert.equal(sourceForRef('facebook'), 'Facebook');
    assert.equal(sourceForRef('google'), 'Google');
    assert.equal(sourceForRef('trackshack'), 'Referral partner');
    assert.equal(sourceForRef('mystery-clinic'), 'Referral partner');
    assert.equal(sourceForRef(''), null);
    for (const s of ['X', 'Instagram', 'TikTok', 'Facebook', 'Google']) assert.ok(SOURCES.includes(s));
    assert.equal(partnerFor('instagram').type, 'Social');
  });

  it('credits a ?ref=instagram sign-up to Instagram in the tally', () => {
    const created = F.signup(signupBody('Gram Lead', 'gram.lead@example.com', { source: 'Instagram', ref_code: 'INSTAGRAM' }));
    const row = db.prepare('SELECT source, ref_code FROM profiles WHERE user_id = ?').get(created.user.id);
    assert.equal(row.source, 'Instagram');
    assert.equal(row.ref_code, 'instagram');
    const tally = F.referralTally(coach);
    const ig = tally.by_partner.find((r) => r.ref_code === 'instagram');
    assert.equal(ig.signups, 1);
    assert.equal(ig.partner_name, 'Instagram');
  });
});
