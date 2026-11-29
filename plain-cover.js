// plain-cover.js: a playlist's cover is a plain image URL.
//
// A playlist record keeps its cover (`coverArt`, and the playlist-level
// <image> of its stored XSPF) for as long as the playlist exists, and the
// cover travels: into exports, share summaries and the queue's "Playing
// from". So it is never a URL that carries an account credential: a user and
// password in the address, a query parameter named for a token, password, API
// key, JWT or session (Plex's X-Plex-Token, Jellyfin's api_key), or
// Subsonic's user-and-token pair (u with t or p). A signed image URL stays:
// its signature grants that one image, not the account (Apple Music's
// playlist covers are signed, with `signature`, `vkey` and `t`). That is
// narrower than Discord's rule (`looksLikeCredentialBearingUrl` in
// discord-presence-logic.js), which refuses anything credential-shaped
// because the activity is public.
//
// The playlist store applies it to every record it writes and to the records
// it loads (main-process/playlist-store.js); the link import never sets one.
// Such a playlist shows its tracks' covers instead.
//
// Pure; loads in the main process, the renderer and plain Node.
'use strict';

// Parameter names: a substring match for these, an exact match for the short
// ones (a `sid` or `pwd` inside another word is something else).
const CREDENTIAL_NAME = /(token|passw|apikey|api_key|api-key|jwt|secret)/i;
const CREDENTIAL_EXACT = new Set(['pwd', 'auth', 'session', 'sessionid', 'sid']);

// True for an http(s) URL that carries an account credential (above).
// Anything that isn't one (a data URI, an empty value) is not.
function isCredentialCoverUrl(url) {
  if (typeof url !== 'string' || !url.trim()) return false;
  let parsed;
  try { parsed = new URL(url.trim()); } catch (_e) { return false; }
  if (!/^https?:$/i.test(parsed.protocol)) return false;
  if (parsed.username || parsed.password) return true;
  const names = [...parsed.searchParams.keys()].map((n) => n.toLowerCase());
  if (names.some((n) => CREDENTIAL_NAME.test(n) || CREDENTIAL_EXACT.has(n))) return true;
  // Subsonic's auth: the user with a token (t, and its salt s) or a password.
  return names.includes('u') && (names.includes('t') || names.includes('p'));
}

const unescapeXml = (s) => s
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');

// The playlist-level <image> lines of an XSPF document (before its
// <trackList>; a track's own <image> is album art and stays) that carry a
// credential, removed.
function withoutCredentialImage(xspf) {
  if (typeof xspf !== 'string') return xspf;
  const listAt = xspf.search(/<trackList[\s>]/);
  const head = listAt === -1 ? xspf : xspf.slice(0, listAt);
  const cleaned = head.replace(/[ \t]*<image>([^<]*)<\/image>[ \t]*\r?\n?/g, (line, url) => (isCredentialCoverUrl(unescapeXml(url.trim())) ? '' : line));
  return cleaned === head ? xspf : cleaned + (listAt === -1 ? '' : xspf.slice(listAt));
}

// The record without a credential-bearing cover: the same object when there
// is none, else a copy without `coverArt` (when it was one) and without such
// an <image> in its `xspf`. Never mutates.
function withoutCredentialCover(playlist) {
  if (!playlist || typeof playlist !== 'object') return playlist;
  const badCover = isCredentialCoverUrl(playlist.coverArt);
  const xspf = withoutCredentialImage(playlist.xspf);
  if (!badCover && xspf === playlist.xspf) return playlist;
  const out = { ...playlist };
  if (badCover) delete out.coverArt;
  if (xspf !== playlist.xspf) out.xspf = xspf;
  return out;
}

module.exports = { isCredentialCoverUrl, withoutCredentialCover };
