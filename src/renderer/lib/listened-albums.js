// Albums in progress worked out from your recent listens (#1811), so Jump
// back in offers an album you started on another device (or in another
// player that scrobbles) as well as the ones this device played
// (lib/recent-contexts.js). Pure: no window, no React; app.js fetches the
// listens and the track lists, hooks/use-recent-contexts.js merges the
// entries this builds into the record (mergeRecentContexts).
//
// 1. albumRunsFromListens: newest first, a run of listens from one album
//    (same album title, an artist credit that matches). A run counts when it
//    has 2 or more listens, or 1 and the album's next song is playing now.
//    One run per album (its newest), at most `max`, none older than the
//    record keeps.
// 2. runsToLookUp: the runs this device's record doesn't already know as
//    recently (its own plays are scrobbled too), so a track list is fetched
//    only for an album started elsewhere.
// 3. albumEntryFromListens: with the album's track list, the record entry.
//    Its played songs are the newest listens in album order (going back in
//    time, each one an earlier track than the last; a later track ends it,
//    since that's an earlier time through the album). The resume point is
//    the song after the newest one played, or the song playing now. After
//    the album's last track there's nothing to resume: the entry is
//    finished, as a local one is.
//
// Listens don't say which playlist they came from, so only albums are worked
// out this way. Mobile mirrors these rules (parachord-mobile#1034).

'use strict';

const { normalizeAlbumTitle, creditMatches } = require('./album-catalog');
const { normalizeStr } = require('../../../sync-providers/confidence-scoring');
const { contextKey, trackKey, MAX_AGE_MS } = require('./recent-contexts');

const MAX_RUNS = 3;

// A trailing remaster label or bracketed credit comes off a title before it
// is compared: a service scrobbles "Song - 2011 Remaster" or "Song (feat. A)"
// where the album's track list says "Song". Same labels as
// sync-providers/track-match.js and confidence-scoring.js.
const REMASTER_WORDS = '(?:\\d{4} )?(?:digital(?:ly)? )?remaster(?:ed)?(?: \\d{4})?(?: version| edition)?';
const REMASTER_LABEL = new RegExp(` *(?:- *${REMASTER_WORDS}|[(\\[] *${REMASTER_WORDS} *[)\\]]) *$`);
const TRAILING_CREDIT = / *[(\[] *(?:feat|ft|featuring)[. ][^)\]]*[)\]] *$/;

function titleKey(title) {
  const folded = String(title || '').toLowerCase().normalize('NFKD');
  return normalizeStr(folded.replace(REMASTER_LABEL, '').replace(TRAILING_CREDIT, ''));
}

const albumOf = (listen) => normalizeAlbumTitle((listen && listen.album) || '');

// The run's artist: the credit most of its listens carry, the shortest of
// those that tie ("A" rather than "A feat. B").
function runArtist(listens) {
  const counts = new Map();
  for (const l of listens) counts.set(l.artist, (counts.get(l.artist) || 0) + 1);
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].length - b[0].length)[0][0];
}

// listens: recent listens from every history source, as
// lib/listening-history.js mergeRecentListens gives them ({ title, artist,
// album?, playedAt (ms, null while playing), nowPlaying, mbid? }). A listen
// marked nowPlaying is the song playing now; `nowPlaying` passes one a
// source answers apart from its listens (ListenBrainz's playing-now).
// Returns [{ key, artist, album, listens (newest first), nowPlaying,
// lastPlayedAt }], newest first.
function albumRunsFromListens(listens, { nowPlaying = null, now = Date.now(), max = MAX_RUNS } = {}) {
  const all = Array.isArray(listens) ? listens.filter((l) => l && l.title && l.artist) : [];
  const playing = nowPlaying || all.find((l) => l.nowPlaying) || null;
  const played = all
    .filter((l) => !l.nowPlaying && typeof l.playedAt === 'number' && now - l.playedAt <= MAX_AGE_MS)
    .sort((a, b) => b.playedAt - a.playedAt);

  const runs = [];
  let run = null;
  for (const listen of played) {
    const album = albumOf(listen);
    if (run && album && album === run.albumKey && creditMatches(run.listens[0].artist, listen.artist)) {
      run.listens.push(listen);
      continue;
    }
    run = album ? { albumKey: album, listens: [listen] } : null;
    if (run) runs.push(run);
  }

  const playingAlbum = playing && albumOf(playing);
  const seen = new Set();
  const out = [];
  runs.forEach((r, i) => {
    const artist = runArtist(r.listens);
    const albumName = r.listens[0].album;
    const key = contextKey({ type: 'album', name: albumName, artist });
    if (!key || seen.has(key)) return;
    seen.add(key);
    // Only the newest run can be continuing into the song playing now.
    const withPlaying = i === 0 && playingAlbum && playingAlbum === r.albumKey
      && creditMatches(artist, playing.artist) ? playing : null;
    if (r.listens.length < 2 && !withPlaying) return;
    out.push({
      key,
      artist,
      album: albumName,
      listens: r.listens,
      nowPlaying: withPlaying,
      lastPlayedAt: withPlaying ? now : r.listens[0].playedAt,
    });
  });
  return out.slice(0, max);
}

// The runs to fetch a track list for: those the record doesn't know, or
// knows only from before the run's newest listen.
function runsToLookUp(runs, recent) {
  const known = new Map((Array.isArray(recent) ? recent : []).map((e) => [e.key, e]));
  return (runs || []).filter((r) => {
    const local = known.get(r.key);
    return !local || local.lastPlayedAt < r.lastPlayedAt;
  });
}

// Where a listen sits on the album: by recording id, else by title.
function indexOnAlbum(listen, tracks) {
  if (listen.mbid) {
    const byId = tracks.findIndex((t) => t && t.recordingId && t.recordingId === listen.mbid);
    if (byId >= 0) return byId;
  }
  const want = titleKey(listen.title);
  return want ? tracks.findIndex((t) => t && titleKey(t.title) === want) : -1;
}

// The record entry for a run, given the album's track list in order (each
// { title, artist, recordingId? }, as app.js's loadAlbumTrackList gives it).
// Null when too little of the run matches the track list (another edition,
// or not this album).
function albumEntryFromListens(run, tracks, now = Date.now()) {
  if (!run || !Array.isArray(tracks) || tracks.length === 0) return null;
  // Newest first: each listen an earlier track than the one after it. A
  // listen not on this track list is passed over; a later track (or the same
  // one again) is an earlier time through the album, and ends the chain.
  const chain = [];
  let newestAt = null;
  for (const listen of run.listens) {
    const at = indexOnAlbum(listen, tracks);
    if (at < 0) continue;
    if (chain.length > 0 && at >= chain[chain.length - 1]) break;
    if (chain.length === 0) newestAt = listen.playedAt;
    chain.push(at);
  }
  if (chain.length === 0) return null;
  const newest = chain[0];
  const playingAt = run.nowPlaying ? indexOnAlbum(run.nowPlaying, tracks) : -1;
  const playing = playingAt > newest ? playingAt : -1;
  if (chain.length < 2 && playing < 0) return null;

  const keyAt = (i) => (i >= 0 && i < tracks.length ? trackKey(tracks[i]) : null);
  const resumeAt = playing >= 0 ? playing : newest + 1;
  return {
    key: run.key,
    context: { type: 'album', name: run.album, artist: run.artist },
    lastPlayedAt: playing >= 0 ? now : newestAt,
    total: tracks.length,
    played: [...new Set(chain.map(keyAt).filter(Boolean))],
    resumeKey: keyAt(resumeAt),
    nextKey: keyAt(resumeAt + 1),
  };
}

module.exports = { albumRunsFromListens, runsToLookUp, albumEntryFromListens, titleKey, MAX_RUNS };
