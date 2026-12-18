// main-process/secret-redaction.js: credentials never reach a log line (#1737).
//
// The main process logs to stdout, which people see when Parachord runs from a
// terminal and paste into bug reports. proxy-fetch printed every request's full
// URL (Last.fm's api_key, auth.getSession's token), shell-open-external every
// sign-in link it opened, and the protocol handlers every parachord:// link,
// OAuth redirects (?code=…&state=…) included.
//
// A port of mobile's SecretRedaction (shared/src/commonMain/kotlin/com/
// parachord/shared/api/SecretRedaction.kt, parachord-mobile#910): the same
// lists and the same rules, so the two apps hide the same things; its test
// vectors are in tests/main-process/secret-redaction.test.js. Change both
// together.
//
// Pure; loads under plain Node.

'use strict';

/** Request headers whose values are credentials (compared case-insensitively). */
const SECRET_HEADERS = Object.freeze([
  'Authorization',
  'x-api-key',
  'x-goog-api-key',
  'api-key',
  'Music-User-Token',
  'X-Plex-Token',
]);

/**
 * Query parameters whose values are credentials. `code` and `state` are an
 * OAuth redirect's (the code is exchanged for a token; the state guards it),
 * `sk` a Last.fm session key, `t` / `s` Subsonic's token and salt,
 * `X-Plex-Token` the Plex sign-in, which plex.tv and every Plex server take in
 * the link, `p` Subsonic's password (`enc:` hex).
 */
const SECRET_QUERY_PARAMS = Object.freeze([
  'key', 'api_key', 'apikey', 'access_token', 'refresh_token', 'token', 't', 's', 'sk',
  'code', 'state', 'client_secret', 'code_verifier', 'X-Plex-Token', 'p',
]);

/** JSON fields whose string values are credentials (a token endpoint's answer, a session). */
const SECRET_JSON_FIELDS = Object.freeze([
  'access_token', 'refresh_token', 'id_token', 'token', 'key', 'api_key', 'session_key', 'client_secret', 'code',
  'authToken', 'accessToken',
]);

const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\-]/g, '\\$&');

// A name only counts after ? or & (a fragment's "#?…&code=" too), so
// "artist=" or "format=" never match "t=" or "s=".
const QUERY_SECRET = new RegExp(`([?&](?:${SECRET_QUERY_PARAMS.map(escapeRegExp).join('|')})=)[^&\\s\\]"'#]+`, 'gi');
const JSON_SECRET = new RegExp(`("(?:${SECRET_JSON_FIELDS.map(escapeRegExp).join('|')})"\\s*:\\s*")[^"]*`, 'gi');
const BEARER = /(Bearer\s+)[A-Za-z0-9._-]+/gi;
const KEY_LITERAL = /\b(sk-(?:ant-)?)[A-Za-z0-9_-]{8,}|\bAIza[A-Za-z0-9_-]{20,}/g;

function isSecretHeader(name) {
  const n = String(name || '').toLowerCase();
  return SECRET_HEADERS.some((h) => h.toLowerCase() === n);
}

/** `text` with credentials replaced by REDACTED; anything that isn't a string comes back as it was. */
function redactSecrets(text) {
  if (typeof text !== 'string' || !text) return text;
  return text
    .replace(QUERY_SECRET, '$1REDACTED')
    .replace(JSON_SECRET, '$1REDACTED')
    .replace(BEARER, '$1REDACTED')
    .replace(KEY_LITERAL, 'REDACTED');
}

module.exports = { redactSecrets, isSecretHeader, SECRET_HEADERS, SECRET_QUERY_PARAMS, SECRET_JSON_FIELDS };
