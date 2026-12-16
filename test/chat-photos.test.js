'use strict';
// Chat photos (meal photos for Apollo): upload, display, private access, assistant fetch, webhook fields.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pf-chat-photos-'));
process.env.DB_PATH = path.join(dir, 'test.db');
process.env.UPLOAD_DIR = path.join(dir, 'uploads');
process.env.APP_TZ = 'America/New_York';
process.env.SEED_COACH_PASSWORD = 'test-coach-pass';
delete process.env.APOLLO_WEBHOOK_URL;
delete process.env.APOLLO_WEBHOOK_SECRET;
delete process.env.APOLLO_DIRECT_SEND;

const TOKEN = 'apl_' + crypto.randomBytes(32).toString('base64url');
process.env.APOLLO_TOKEN_HASH = crypto.createHash('sha256').update(TOKEN).digest('hex');
const SECRET = 'whsec_test_' + crypto.randomBytes(8).toString('hex');

const S = require('../services');
const { db } = require('../db');
const media = require('../media');
const { seedIfEmpty, COACH_EMAIL } = require('../seed');
const { app } = require('../server');

// 1x1 PNG and a JPEG-looking buffer (the server sniffs magic bytes).
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1]), crypto.randomBytes(2000), Buffer.from([0xff, 0xd9])]);
const HEIC = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypheic'), Buffer.alloc(200)]);
const dataUrl = (buf, mime) => 'data:' + mime + ';base64,' + buf.toString('base64');

let coach, coachTok, server, base, hook, hookUrl, received = [];
let alice, bob;

async function call(token, method, url, body) {
  const headers = { 'content-type': 'application/json' };
  if (token) headers.authorization = 'Bearer ' + token;
  const r = await fetch(base + url, { method, headers, body: body ? JSON.stringify(body) : undefined });
  let j = null; try { j = await r.json(); } catch { /* ignore */ }
  return { status: r.status, body: j };
}
async function raw(url, token) {
  const r = await fetch(base + url, { headers: token ? { authorization: 'Bearer ' + token } : {} });
  return { status: r.status, type: r.headers.get('content-type'), cache: r.headers.get('cache-control'), buf: Buffer.from(await r.arrayBuffer()) };
}
function mkClient(name, email) {
  S.createClient(coach, { name, email, password: 'client-pass-1' });
  const l = S.login(email, 'client-pass-1');
  return { id: l.user.id, tok: l.token };
}
const waitHook = async () => { for (let i = 0; i < 100 && !received.length; i++) await new Promise((r) => setTimeout(r, 20)); };

describe('chat photos', () => {
  before(async () => {
    seedIfEmpty();
    const l = S.login(COACH_EMAIL, 'test-coach-pass'); coachTok = l.token; coach = l.user;
    alice = mkClient('Alice Photo', 'alice-photo@example.com');
    bob = mkClient('Bob Photo', 'bob-photo@example.com');
    server = app.listen(0); await new Promise((r) => server.once('listening', r));
    base = 'http://127.0.0.1:' + server.address().port + '/api';
    hook = http.createServer((req, res) => {
      let b = ''; req.on('data', (c) => { b += c; });
      req.on('end', () => { received.push({ raw: b, sig: req.headers['x-hub-signature-256'], body: JSON.parse(b) }); res.end('ok'); });
    });
    hook.listen(0); await new Promise((r) => hook.once('listening', r));
    hookUrl = 'http://127.0.0.1:' + hook.address().port + '/hook';
  });
  after(() => { server && server.close(); hook && hook.close(); delete process.env.APOLLO_WEBHOOK_URL; delete process.env.APOLLO_WEBHOOK_SECRET; });

  let photoMsg, photoOnlyMsg;

  it('client sends a photo with text; webhook carries has_image, image_url and content type with a valid HMAC', async () => {
    process.env.APOLLO_WEBHOOK_URL = hookUrl; process.env.APOLLO_WEBHOOK_SECRET = SECRET;
    received = [];
    const r = await call(alice.tok, 'POST', '/clients/' + alice.id + '/messages', { body: 'Lunch, macros?', image: dataUrl(JPEG, 'image/jpeg') });
    assert.equal(r.status, 200);
    photoMsg = r.body;
    assert.equal(photoMsg.body, 'Lunch, macros?');
    assert.deepEqual(photoMsg.image, { url: '/api/messages/' + photoMsg.id + '/image', content_type: 'image/jpeg', bytes: JPEG.length });
    assert.equal(photoMsg.image_filename, undefined);
    await waitHook();
    assert.equal(received.length, 1);
    const got = received[0];
    assert.equal(got.sig, 'sha256=' + crypto.createHmac('sha256', SECRET).update(got.raw).digest('hex'));
    assert.equal(got.body.event, 'client_message');
    assert.equal(got.body.message_id, photoMsg.id);
    assert.equal(got.body.text, 'Lunch, macros?');
    assert.equal(got.body.has_image, true);
    assert.equal(got.body.image_content_type, 'image/jpeg');
    assert.equal(got.body.image_bytes, JPEG.length);
    assert.equal(got.body.image_path, '/api/assistant/messages/' + photoMsg.id + '/image');
    assert.equal(got.body.image_url, 'https://app.pantheonfitness.net/api/assistant/messages/' + photoMsg.id + '/image');
    assert.ok('context_url' in got.body && 'flags' in got.body && 'is_test' in got.body);
  });

  it('allows a photo-only message (empty text) and still fires the webhook', async () => {
    received = [];
    const r = await call(alice.tok, 'POST', '/clients/' + alice.id + '/messages', { body: '', image: dataUrl(PNG, 'image/png') });
    assert.equal(r.status, 200);
    photoOnlyMsg = r.body;
    assert.equal(photoOnlyMsg.body, '');
    assert.equal(photoOnlyMsg.image.content_type, 'image/png');
    await waitHook();
    assert.equal(received[0].body.text, '');
    assert.equal(received[0].body.has_image, true);
    assert.equal(received[0].body.image_content_type, 'image/png');
  });

  it('text-only messages still work and the webhook reports has_image false', async () => {
    received = [];
    const r = await call(alice.tok, 'POST', '/clients/' + alice.id + '/messages', { body: 'Just text' });
    assert.equal(r.status, 200);
    assert.equal(r.body.image, null);
    await waitHook();
    assert.equal(received[0].body.text, 'Just text');
    assert.equal(received[0].body.has_image, false);
    assert.equal(received[0].body.image_url, null);
    assert.equal(received[0].body.image_content_type, null);
    delete process.env.APOLLO_WEBHOOK_URL; delete process.env.APOLLO_WEBHOOK_SECRET;
  });

  it('rejects empty messages, non-images, HEIC that was not converted and photos over 10 MB', async () => {
    const send = (b) => call(alice.tok, 'POST', '/clients/' + alice.id + '/messages', b);
    assert.equal((await send({ body: '' })).status, 400);
    assert.equal((await send({ body: '   ', image: '' })).status, 400);
    let r = await send({ body: 'x', image: 'data:application/pdf;base64,' + Buffer.from('%PDF-1.4 hello world').toString('base64') });
    assert.equal(r.status, 400); assert.match(r.body.error, /JPEG, PNG or WebP/);
    r = await send({ body: 'x', image: dataUrl(Buffer.from('not really an image at all'), 'image/jpeg') });
    assert.equal(r.status, 400);
    r = await send({ body: '', image: dataUrl(HEIC, 'image/heic') });
    assert.equal(r.status, 400); assert.match(r.body.error, /HEIC/);
    r = await send({ body: '', image: { data: 'x' } });
    assert.equal(r.status, 400);
    const big = Buffer.concat([JPEG.subarray(0, 12), Buffer.alloc(media.CHAT_IMAGE_MAX_BYTES + 10)]);
    r = await send({ body: '', image: dataUrl(big, 'image/jpeg') });
    assert.equal(r.status, 400); assert.match(r.body.error, /10 MB/);
    const files = fs.readdirSync(process.env.UPLOAD_DIR).filter((f) => f.includes('-msg-'));
    assert.equal(files.length, 2, 'only the two accepted photos are on disk');
  });

  it('shows the photo in the thread for the client and the coach', async () => {
    const mine = (await call(alice.tok, 'GET', '/clients/' + alice.id + '/messages')).body.messages;
    const m = mine.find((x) => x.id === photoMsg.id);
    assert.equal(m.image.content_type, 'image/jpeg');
    assert.equal(mine.find((x) => x.body === 'Just text').image, null);
    const theirs = (await call(coachTok, 'GET', '/clients/' + alice.id + '/messages')).body.messages;
    assert.ok(theirs.find((x) => x.id === photoOnlyMsg.id).image);
  });

  it('owner client and coach can fetch the bytes; other clients, anonymous and the assistant token cannot use the member route', async () => {
    let r = await raw('/messages/' + photoMsg.id + '/image', alice.tok);
    assert.equal(r.status, 200); assert.equal(r.type, 'image/jpeg'); assert.ok(r.buf.equals(JPEG));
    assert.match(r.cache, /private/);
    r = await raw('/messages/' + photoMsg.id + '/image?token=' + encodeURIComponent(coachTok));
    assert.equal(r.status, 200); assert.ok(r.buf.equals(JPEG));
    assert.equal((await raw('/messages/' + photoMsg.id + '/image', bob.tok)).status, 403);
    assert.equal((await raw('/messages/' + photoMsg.id + '/image')).status, 401);
    assert.equal((await raw('/messages/' + photoMsg.id + '/image', TOKEN)).status, 401);
    const textOnly = (await call(alice.tok, 'GET', '/clients/' + alice.id + '/messages')).body.messages.find((x) => x.body === 'Just text');
    assert.equal((await raw('/messages/' + textOnly.id + '/image', alice.tok)).status, 404);
  });

  it('assistant token: message list has image info and the image endpoint returns the bytes', async () => {
    const list = await call(TOKEN, 'GET', '/assistant/clients/' + alice.id + '/messages');
    assert.equal(list.status, 200);
    const m = list.body.messages.find((x) => x.id === photoMsg.id);
    assert.deepEqual(m.image, { url: 'https://app.pantheonfitness.net/api/assistant/messages/' + photoMsg.id + '/image',
      path: '/api/assistant/messages/' + photoMsg.id + '/image', content_type: 'image/jpeg', bytes: JPEG.length });
    assert.equal(list.body.messages.find((x) => x.body === 'Just text').image, null);
    let r = await raw('/assistant/messages/' + photoMsg.id + '/image', TOKEN);
    assert.equal(r.status, 200); assert.equal(r.type, 'image/jpeg'); assert.ok(r.buf.equals(JPEG));
    r = await raw('/assistant/messages/' + photoOnlyMsg.id + '/image', TOKEN);
    assert.equal(r.status, 200); assert.equal(r.type, 'image/png'); assert.ok(r.buf.equals(PNG));
  });

  it('assistant image endpoint refuses missing/invalid tokens, member sessions, query tokens and non-photo messages', async () => {
    assert.equal((await raw('/assistant/messages/' + photoMsg.id + '/image')).status, 401);
    assert.equal((await raw('/assistant/messages/' + photoMsg.id + '/image', 'apl_wrong')).status, 401);
    assert.equal((await raw('/assistant/messages/' + photoMsg.id + '/image', alice.tok)).status, 401);
    assert.equal((await raw('/assistant/messages/' + photoMsg.id + '/image', coachTok)).status, 401);
    assert.equal((await raw('/assistant/messages/' + photoMsg.id + '/image?token=' + TOKEN)).status, 401);
    assert.equal((await raw('/assistant/messages/999999/image', TOKEN)).status, 404);
    const textOnly = (await call(TOKEN, 'GET', '/assistant/clients/' + alice.id + '/messages')).body.messages.find((x) => x.body === 'Just text');
    assert.equal((await raw('/assistant/messages/' + textOnly.id + '/image', TOKEN)).status, 404);
    // other assistant paths stay refused
    assert.equal((await raw('/assistant/messages/' + photoMsg.id, TOKEN)).status, 403);
  });

  it('assistant cannot read photos of an inactive client', async () => {
    const r = await call(bob.tok, 'POST', '/clients/' + bob.id + '/messages', { body: '', image: dataUrl(PNG, 'image/png') });
    assert.equal(r.status, 200);
    assert.equal((await raw('/assistant/messages/' + r.body.id + '/image', TOKEN)).status, 200);
    db.prepare("UPDATE users SET status = 'declined' WHERE id = ?").run(bob.id);
    assert.equal((await raw('/assistant/messages/' + r.body.id + '/image', TOKEN)).status, 404);
    db.prepare("UPDATE users SET status = 'active' WHERE id = ?").run(bob.id);
  });

  it('coach can attach a photo too, and the webhook does not fire for coach messages', async () => {
    process.env.APOLLO_WEBHOOK_URL = hookUrl; process.env.APOLLO_WEBHOOK_SECRET = SECRET;
    received = [];
    const r = await call(coachTok, 'POST', '/clients/' + alice.id + '/messages', { body: 'Example plate', image: dataUrl(PNG, 'image/png') });
    assert.equal(r.status, 200); assert.ok(r.body.image);
    assert.equal((await raw('/messages/' + r.body.id + '/image', alice.tok)).status, 200);
    await new Promise((res) => setTimeout(res, 150));
    assert.equal(received.length, 0);
    delete process.env.APOLLO_WEBHOOK_URL; delete process.env.APOLLO_WEBHOOK_SECRET;
  });

  it('Apollo replies to a photo message as text through POST /assistant/messages', async () => {
    const r = await call(TOKEN, 'POST', '/assistant/messages', { client_id: alice.id, body: 'Roughly 600 kcal, 40 g protein, 60 g carbs, 20 g fat. Estimates from a photo are approximate.', in_reply_to_message_id: photoOnlyMsg.id });
    assert.equal(r.status, 201);
    assert.equal(r.body.in_reply_to_message_id, photoOnlyMsg.id);
  });

  it('deleting a client removes their chat photo files', async () => {
    const before = fs.readdirSync(process.env.UPLOAD_DIR).filter((f) => f.startsWith(bob.id + '-msg-'));
    assert.equal(before.length, 1);
    S.deleteClient(coach, bob.id);
    assert.equal(fs.readdirSync(process.env.UPLOAD_DIR).filter((f) => f.startsWith(bob.id + '-msg-')).length, 0);
  });
});
