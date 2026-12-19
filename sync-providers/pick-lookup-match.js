// sync-providers/pick-lookup-match.js: which catalog search result, if any, a
// sync push writes for a track with no id on that service.
//
// Spotify's and Apple Music's resolveTracks both search by title and artist. A
// studio cut and a live album's copy can share both exactly, so scoring the
// names alone left a tie and the service's order decided what was written to the
// remote playlist. The pick is the app's shared matcher (pickTrackMatch: ISRC,
// then names with the album as tie-break), the same one playback uses.
//
// The floor is checked after it and stays the rule for what may be written
// (parachord#911): the matcher's exact tier sees two symbol-only titles ("!!!"
// and "???") as equal, because both fold to nothing.

const { calculateConfidence, MIN_CONFIDENCE_THRESHOLD, pickIsrc } = require('./confidence-scoring');
const { pickTrackMatch } = require('./track-match');

// `candidates` are the service's results, in its order, as
// { title, artist, album?, isrc?, mbid? } plus whatever the caller needs back
// (its id). Returns the candidate itself, or null when none is the track.
function pickLookupMatch(track, candidates) {
  const picked = pickTrackMatch(candidates, track.artist, track.title, {
    mbid: track.mbid || track.recordingMbid,
    isrc: pickIsrc(track),
    album: track.album,
  });
  return picked && calculateConfidence(track, picked) >= MIN_CONFIDENCE_THRESHOLD ? picked : null;
}

module.exports = { pickLookupMatch };
