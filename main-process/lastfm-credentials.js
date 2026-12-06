// main-process/lastfm-credentials.js: where the app's built-in Last.fm API key
// and secret come from.
//
// They used to be written in main.js, and the repository is public. Now:
//   1. a developer's .env (LASTFM_API_KEY + LASTFM_API_SECRET, or the older
//      LASTFM_SHARED_SECRET name for the secret);
//   2. else lastfm.json, which the release build (.github/workflows/build.yml)
//      writes from GitHub secrets into resources/keys/. electron-builder
//      bundles that folder as keys/ in the packaged app (package.json
//      extraResources), and .gitignore keeps the file out of the repo.
// A build with neither (a fork, a PR from one) has no built-in key: Last.fm
// then works only with a key of the person's own (the plug-in's Advanced
// settings), and lib/lastfm-key.js says so rather than failing quietly.
//
// The older pair (`legacy`, or LASTFM_LEGACY_API_KEY / _SECRET) is the
// previous built-in key after a rotation. A Last.fm session belongs to the key
// it was made with, so the scrobbler keeps signing those sessions with it
// (lib/lastfm-key.js pairForKey) until the old key is deleted on Last.fm.
// Nothing new is ever made with it.
//
// A desktop app can't keep a key secret: whatever it bundles can be read back
// out of the installed app. This keeps the key out of the public repo (and its
// scrapers), and lets it be rotated without a code change.
//
// Pure apart from the injected readFile; never throws.

'use strict';

const LASTFM_CREDENTIALS_FILE = 'lastfm.json';

const clean = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);

// { apiKey, apiSecret } when both are there, else null.
function pairOf(apiKey, apiSecret) {
  const key = clean(apiKey);
  const secret = clean(apiSecret);
  return key && secret ? { apiKey: key, apiSecret: secret } : null;
}

// The built-in pair and the older one: { current: { apiKey, apiSecret, source }
// | null, legacy: { apiKey, apiSecret } | null }.
//   env:      process.env (or a stand-in)
//   paths:    candidate lastfm.json paths, in order
//   readFile: (path) => string; throws when the file isn't there
function loadLastfmCredentials({ env = {}, paths = [], readFile } = {}) {
  let current = null;
  let legacy = pairOf(env.LASTFM_LEGACY_API_KEY, env.LASTFM_LEGACY_API_SECRET);

  const fromEnv = pairOf(env.LASTFM_API_KEY, env.LASTFM_API_SECRET || env.LASTFM_SHARED_SECRET);
  if (fromEnv) current = { ...fromEnv, source: 'environment' };

  if (!current || !legacy) {
    for (const p of paths) {
      let parsed;
      try {
        parsed = JSON.parse(readFile(p));
      } catch (_e) {
        continue;
      }
      if (!parsed || typeof parsed !== 'object') continue;
      const filePair = pairOf(parsed.apiKey, parsed.apiSecret);
      if (!filePair) continue;
      if (!current) current = { ...filePair, source: p };
      if (!legacy && parsed.legacy && typeof parsed.legacy === 'object') {
        legacy = pairOf(parsed.legacy.apiKey, parsed.legacy.apiSecret);
      }
      break;
    }
  }

  // An older pair that is the current one is no older pair.
  if (legacy && current && legacy.apiKey === current.apiKey) legacy = null;
  return { current, legacy };
}

module.exports = { loadLastfmCredentials, LASTFM_CREDENTIALS_FILE };
