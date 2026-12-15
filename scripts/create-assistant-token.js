#!/usr/bin/env node
'use strict';
// Creates the Apollo assistant token WITHOUT printing it.
//   node scripts/create-assistant-token.js [outfile]
// Writes the plaintext token to outfile (default /workspace/pantheon-secrets/apollo-app-token, mode 600)
// and prints only the outfile path and the sha256 hash (APOLLO_TOKEN_HASH) to set on the server.
// The server stores only the hash (assistant_tokens) and activates it when APOLLO_TOKEN_HASH is set.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const out = path.resolve(process.argv[2] || '/workspace/pantheon-secrets/apollo-app-token');
if (fs.existsSync(out)) {
  console.error('Refusing to overwrite existing token file: ' + out);
  process.exit(1);
}
const token = 'apl_' + crypto.randomBytes(32).toString('base64url');
fs.mkdirSync(path.dirname(out), { recursive: true, mode: 0o700 });
fs.writeFileSync(out, token, { mode: 0o600, flag: 'wx' });
fs.chmodSync(out, 0o600);
console.log('token written to ' + out);
console.log('APOLLO_TOKEN_HASH=' + crypto.createHash('sha256').update(token).digest('hex'));
