// src/renderer/lib/known-sources.js: the matches a track arrives with (#1808).
//
// A track from an Apple Music or Spotify playlist, library or chart carries
// that service's own id, so its match there is known before anyone is asked.
// This is the one place that turns those ids into sources, at confidence 1:
//   - resolveTrack starts from them and asks only the other services;
//   - a track row draws them while nothing has come back yet
//     (lib/visible-sources.js), so it shows an icon rather than a shimmer;
//   - a click on that icon plays it (the playback engine, preferredResolver).
// They never choose the service for a plain play: that waits for every
// service and follows the user's source order. Mobile's copy of the rule is
// the shared KnownIds (parachord-mobile#1026).
//
// Pure, loads under plain Node.

// `artist`: the artist the lookup asks for, when the track's own is missing.
function knownSources(track, artist) {
  if (!track) return {};
  const source = (id, fields) => Object.assign({
    id,
    title: track.title,
    artist: artist || track.artist,
    album: track.album || '',
    duration: track.duration || 0,
  }, fields, { albumArt: track.albumArt, confidence: 1.0 });
  const known = {};
  if (track.spotifyUri && track.spotifyId) {
    known.spotify = source(`spotify-${track.spotifyId}`, { spotifyUri: track.spotifyUri, spotifyId: track.spotifyId });
  }
  if (track.appleMusicId) {
    known.applemusic = source(`applemusic-${track.appleMusicId}`, {
      appleMusicId: track.appleMusicId, appleMusicUrl: track.appleMusicUrl || null,
    });
  }
  return known;
}

module.exports = { knownSources };
