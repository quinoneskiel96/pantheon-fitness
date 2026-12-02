'use strict';
// Referral partners and "How did you hear about us?" helpers.
const fs = require('node:fs');
const path = require('node:path');

const SOURCES = [
  'Referral partner',
  'Friend or family',
  'Instagram',
  'TikTok',
  'Facebook',
  'X',
  'Google',
  'Reddit',
  'Event or park workout',
  'Other',
];

const PARTNERS = JSON.parse(fs.readFileSync(path.join(__dirname, 'library', 'referral-partners.json'), 'utf8'));
const BY_CODE = new Map(PARTNERS.map((p) => [String(p.code).toLowerCase(), p]));

function normalizeRefCode(raw) {
  if (raw === undefined || raw === null) return null;
  const s = String(raw).trim();
  return s || null;
}

function partnerFor(code) {
  const raw = normalizeRefCode(code);
  if (!raw) return null;
  return BY_CODE.get(raw.toLowerCase()) || null;
}

/** Known codes are stored under the official slug; unknown codes are kept as typed. */
function canonicalRefCode(raw) {
  const trimmed = normalizeRefCode(raw);
  if (!trimmed) return null;
  const partner = partnerFor(trimmed);
  return partner ? partner.code : trimmed;
}

/**
 * Read `ref` from a hash route (/#/join?ref=trackshack) or a search param
 * before the hash (/?ref=trackshack#/join). Hash wins when both are present.
 * Accepts a URL string or a location-like { href, hash, search } object.
 */
function parseRefParam(input) {
  let search = '';
  let hash = '';
  if (input && typeof input === 'object') {
    search = input.search || '';
    hash = input.hash || '';
    if (!search && !hash && input.href) return parseRefParam(input.href);
  } else {
    const s = String(input || '');
    try {
      const u = new URL(s, 'http://local.test');
      search = u.search;
      hash = u.hash;
    } catch {
      const hashIdx = s.indexOf('#');
      const qIdx = s.indexOf('?');
      if (hashIdx >= 0) {
        hash = s.slice(hashIdx);
        if (qIdx >= 0 && qIdx < hashIdx) search = s.slice(qIdx, hashIdx);
      } else if (qIdx >= 0) {
        search = s.slice(qIdx);
      }
    }
  }
  const hashQuery = hash.includes('?') ? hash.slice(hash.indexOf('?')) : '';
  const fromHash = new URLSearchParams(hashQuery).get('ref');
  const fromSearch = new URLSearchParams(search).get('ref');
  return normalizeRefCode(fromHash || fromSearch);
}

function decorateReferral(row) {
  if (!row) return row;
  const partner = partnerFor(row.ref_code);
  return { ...row, partner_name: partner ? partner.name : null };
}

/** The "How did you hear about us?" answer a ref code implies (social codes map to their platform). */
function sourceForRef(code) {
  const partner = partnerFor(code);
  if (partner && partner.source && SOURCES.includes(partner.source)) return partner.source;
  return normalizeRefCode(code) ? 'Referral partner' : null;
}

function publicPartners() {
  return PARTNERS.map((p) => ({ code: p.code, name: p.name, source: sourceForRef(p.code) }));
}

module.exports = {
  SOURCES, PARTNERS, normalizeRefCode, partnerFor, canonicalRefCode, parseRefParam,
  decorateReferral, publicPartners, sourceForRef,
};
