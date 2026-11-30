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
// Pure, no browser or Node API, loads under plain Node: the desktop renderer,
// the main process (tools/dj-tools.js) and the tests share it, and it is the
// reference the mobile hosts port (`selectBestMatch`).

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

module.exports = { pickResolveAnswer };
