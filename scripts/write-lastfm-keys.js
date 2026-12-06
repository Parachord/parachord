#!/usr/bin/env node
// scripts/write-lastfm-keys.js: the release build's step that puts the app's
// built-in Last.fm key and secret into resources/keys/lastfm.json, from the
// LASTFM_API_KEY / LASTFM_API_SECRET secrets (and, after a key rotation, the
// previous pair from LASTFM_LEGACY_API_KEY / _SECRET). electron-builder
// bundles the file as keys/ (package.json extraResources); .gitignore keeps it
// out of the repo; main-process/lastfm-credentials.js reads it.
//
// With LASTFM_REQUIRED=1 (release tags) a missing pair fails the build, rather
// than ship an app with no built-in Last.fm key. Otherwise (a PR from a fork,
// which gets no secrets) it only warns. Never prints a value.

'use strict';

const fs = require('fs');
const path = require('path');

const clean = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);

function lastfmKeysFile(env) {
  const apiKey = clean(env.LASTFM_API_KEY);
  const apiSecret = clean(env.LASTFM_API_SECRET);
  if (!apiKey || !apiSecret) return null;
  const out = { apiKey, apiSecret };
  const oldKey = clean(env.LASTFM_LEGACY_API_KEY);
  const oldSecret = clean(env.LASTFM_LEGACY_API_SECRET);
  if (oldKey && oldSecret && oldKey !== apiKey) out.legacy = { apiKey: oldKey, apiSecret: oldSecret };
  return out;
}

function main(env = process.env, root = path.join(__dirname, '..')) {
  const file = lastfmKeysFile(env);
  if (!file) {
    if (env.LASTFM_REQUIRED === '1') {
      console.error('::error::LASTFM_API_KEY and LASTFM_API_SECRET secrets are missing; a release must carry the built-in Last.fm key');
      return 1;
    }
    console.warn('::warning::No Last.fm secrets: this build has no built-in Last.fm key');
    return 0;
  }
  const dir = path.join(root, 'resources', 'keys');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'lastfm.json'), JSON.stringify(file), { mode: 0o600 });
  console.log(`Wrote the built-in Last.fm key${file.legacy ? ' and the previous one' : ''}`);
  return 0;
}

if (require.main === module) process.exit(main());

module.exports = { lastfmKeysFile, main };
