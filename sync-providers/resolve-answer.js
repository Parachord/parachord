// sync-providers/resolve-answer.js — which track, if any, a plug-in's
// `resolve` answer is.
//
// A plug-in is moving from returning one track to returning its service's
// results as an unfiltered list (parachord#1258, step 2), and the app picks.
// Until every platform has that, both shapes arrive on the same call, so the
// answer goes through this one function and every path that resolves a named
// track uses it: the pick then lives in one place instead of being re-decided
// per call site.
//
// Both shapes go through the same rule, pickTrackMatch: it is the one matcher
// every other app-side pick uses, and its tiers already encode the platform's
// gate. A single track is the plug-in having picked already, so it is the only
// candidate; ranking a one-item list of it is what keeps the identity tier
// (a matching ISRC or recording MBID is the same recording whatever the names
// say — a "Various Artists / Track 1" rip against a real credit) working on
// this path, which validateResolvedTrack alone would have dropped. A list is
// ranked the same way, and the plug-in's own order is the tie-break among hits
// its scorer cannot separate (same artist and title, same or an unknown
// album), so a service's relevance still counts.
//
// This does not score anything: the caller computes confidence on the pick and
// applies MIN_CONFIDENCE_THRESHOLD as it always did, so a list and a single
// track reach that floor by the same rule.
//
// No browser or Node API, loads under plain Node: the desktop renderer and the
// tests share it, and it is the reference the mobile hosts port
// (`selectBestMatch`).
//
// Every path that resolves a named track calls resolveAndPick, the whole step:
// ask the plug-in, pick, then have the plug-in confirm the pick (#1740).

const { pickTrackMatch } = require('./track-match');

// `target` names the track that was asked for: { artist, title, album?, mbid?,
// isrc? }. Returns the track to use, or null when the answer holds none that
// is the track asked for. A null/undefined answer, an empty list, and a shape
// that is neither (a string, a number) are all "nothing" — callers record a
// miss, and a plug-in that failed must have thrown instead.
function pickResolveAnswer(answer, target = {}) {
  const { artist, title, album, mbid, isrc } = target || {};
  const candidates = Array.isArray(answer) ? answer : null;
  if (!candidates && (!answer || typeof answer !== 'object')) return null;
  return pickTrackMatch(candidates || [answer], artist, title, { mbid, isrc, album });
}

// How long the confirm step may take, and how long after the plug-in was asked
// it may still start: together they are RESOLVE_BUDGET_MS (resolver-limiter.js),
// so confirming never makes a row wait longer than one resolve may.
const CONFIRM_START_BY_MS = 5000;
const CONFIRM_BUDGET_MS = 3000;

// The app's pick, once the plug-in has had its say. A plug-in that returns its
// results unchecked, because checking costs a request per track (whether a
// Bandcamp track streams), implements confirmSources(tracks, config) and
// answers the same tracks in the same order, each unchanged or with details
// added (`streamable: false` on a buy-only one). It takes a list so a later
// version can send more than one; today it gets the pick alone, and there is no
// "not this track" answer. An entry's fields go over the pick's.
//
// The check only adds: one that fails, answers something else, has no time left
// or takes too long leaves the pick as it was. `startedAt` is when the plug-in
// was asked for the track (now, when left out); an aborted `signal` skips it.
async function confirmPick(resolver, pick, config, { startedAt = Date.now(), signal } = {}) {
  if (!pick || !resolver || typeof resolver.confirmSources !== 'function') return pick || null;
  if (signal?.aborted || Date.now() - startedAt > CONFIRM_START_BY_MS) return pick;
  let timer = null;
  try {
    const gaveUp = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`no answer within ${CONFIRM_BUDGET_MS}ms`)), CONFIRM_BUDGET_MS);
    });
    const answer = await Promise.race([resolver.confirmSources([pick], config), gaveUp]);
    const confirmed = Array.isArray(answer) ? answer[0] : null;
    if (!confirmed || typeof confirmed !== 'object' || Array.isArray(confirmed)) return pick;
    return { ...pick, ...confirmed };
  } catch (error) {
    console.warn(`  ⚠️ ${resolver.name || resolver.id}: couldn't confirm its source, keeping it:`, error && error.message);
    return pick;
  } finally {
    clearTimeout(timer);
  }
}

// A named track on one plug-in: asks its `resolve`, picks, confirms. `target`
// is pickResolveAnswer's. Returns the track to use, or null for no match;
// rejects when `resolve` did, so a failure is never recorded as a miss.
//
//   askAlbum  the album to ask with, when it isn't target.album
//   exclude   (row) => true for a source that may not be used (one the user
//             reported as wrong): the next match is picked instead
//   signal    an aborted resolution isn't confirmed
async function resolveAndPick(resolver, target, config, { askAlbum = target.album, exclude, signal } = {}) {
  const startedAt = Date.now();
  const answer = await resolver.resolve(target.artist, target.title, askAlbum, config);
  let pick = pickResolveAnswer(answer, target);
  if (!pick && answer && !Array.isArray(answer)) {
    console.warn(`  ⚠️ ${resolver.name || resolver.id}: Rejecting "${answer.title}" by "${answer.artist}" — does not match "${target.title}" by "${target.artist}"`);
  }
  if (pick && exclude && exclude(pick)) {
    pick = pickResolveAnswer(Array.isArray(answer) ? answer.filter(row => !exclude(row)) : null, target);
  }
  return confirmPick(resolver, pick, config, { startedAt, signal });
}

module.exports = { pickResolveAnswer, resolveAndPick, confirmPick, CONFIRM_START_BY_MS, CONFIRM_BUDGET_MS };
