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
// A single track is the plug-in having picked already: the platform's gate
// (validateResolvedTrack) has the last word, exactly as before. A list is
// ranked here with pickTrackMatch, and the plug-in's own order is the
// tie-break among hits its scorer cannot separate (same artist and title, same
// or an unknown album), so a service's relevance still counts.
//
// This does not score anything: the caller computes confidence on the pick and
// applies MIN_CONFIDENCE_THRESHOLD as it always did, so a list and a single
// track reach that floor by the same rule.
//
// Pure, no browser or Node API, loads under plain Node: the desktop renderer,
// the main process (tools/dj-tools.js) and the tests share it, and it is the
// reference the mobile hosts port (`selectBestMatch`).

const { pickTrackMatch } = require('./track-match');
const { validateResolvedTrack } = require('./confidence-scoring');

// `target` names the track that was asked for: { artist, title, album?, mbid?,
// isrc? }. Returns the track to use, or null when the answer holds none that
// is the track asked for. A null/undefined answer, an empty list, and a shape
// that is neither (a string, a number) are all "nothing" — callers record a
// miss, and a plug-in that failed must have thrown instead.
function pickResolveAnswer(answer, target = {}) {
  const { artist, title, album, mbid, isrc } = target || {};
  if (Array.isArray(answer)) {
    return pickTrackMatch(answer, artist, title, { mbid, isrc, album });
  }
  if (!answer || typeof answer !== 'object') return null;
  return validateResolvedTrack(answer, artist, title) ? answer : null;
}

module.exports = { pickResolveAnswer };
