// The playlists, albums and mixes you played lately (#1768), for Home's Jump
// back in: the ones you started and didn't finish, to resume, and the
// playlist you last played. Pure: no window, no React. The record is kept on this
// device under `recent_play_contexts` (hooks/use-recent-contexts.js), newest
// first, at most MAX_ENTRIES, nothing older than MAX_AGE_MS.
//
// An entry:
//   key          contextKey(context): one entry per playlist, album or mix,
//                whichever page played it
//   context      the playback context as the queue had it (an album's gains
//                the track's artist when it had none)
//   lastPlayedAt epoch ms of its last track start
//   total        how many tracks it had when it was first played (the track
//                starting plus those queued behind it with the same context)
//   played       track keys (trackKey) that reached the scrobble
//                threshold, each once
//   resumeKey    the track Play starts on next time: the one playing, or,
//                once that one counts as played, the next one queued
//   nextKey      the next track queued with this context when the playing
//                one started (null: it was the last)
//
// It is finished once its last queued track counts as played, or once 90%
// of its tracks have (which covers shuffle). A finished entry stays in the
// list (Jump back in's playlist tile falls back to the one you last played)
// but is never offered to resume, and playing it again starts it afresh.
// Mobile mirrors this shape and these rules (parachord-mobile#977).

'use strict';

const { normalizeAlbumTitle, normalizeArtistName } = require('./album-catalog');
const { trackPositionKey } = require('./playback-helpers');
const { lbPlaylistIdFromUrl } = require('./playlist-share');

const MAX_ENTRIES = 20;
const MAX_AGE_MS = 14 * 86400000;
const FINISHED_SHARE = 0.9;

const clean = (s) => String(s || '').trim().replace(/\s+/g, ' ').toLowerCase();

// A song's key in the record: its artist and title, never its id. The same
// playlist or album fetched again comes back with other ids (a playlist the
// browser extension scraped gets new ones every time; an album played from
// the Collection and from MusicBrainz has two sets), and the resume point
// has to find the song in either. A track missing its artist or title falls
// back to the queue's key (trackPositionKey).
function trackKey(track) {
  if (!track) return null;
  const artist = normalizeArtistName(track.artist || '');
  const title = clean(track.title);
  return artist && title ? `${artist}|${title}` : trackPositionKey(track);
}

const isWebLink = (v) => typeof v === 'string' && /^https?:\/\//i.test(v);

// The key of a playlist played by its link. A ListenBrainz playlist's link
// gives the same key as its id (`playlist-lb:<mbid>`): Weekly Jams played
// from its own page carries the id, and from Home's mix card the link
// (parachord#1771), and both are one playlist. Null for no link.
function linkKey(url) {
  if (!isWebLink(url)) return null;
  const lb = lbPlaylistIdFromUrl(url);
  return lb ? `playlist-lb:${lb}` : `playlist-url:${url}`;
}

// The key of a playlist you haven't saved, from the reference its context
// carries (lib/playlist-context.js playlistRef: a ListenBrainz playlist by its
// id, a service's playlist by its link). Null for none.
function playlistRefKey(ref) {
  if (!ref || typeof ref !== 'object') return null;
  if (ref.listenbrainzId) return `playlist-lb:${String(ref.listenbrainzId).toLowerCase()}`;
  return linkKey(ref.sourceUrl);
}

// The record's key for a playback context, or null for one it doesn't keep.
//   - A playlist you haven't saved (Weekly Jams, a service's recommended
//     playlist): by its ListenBrainz id or its link, from the reference its
//     context carries, whichever page played it (its own page, a card, the
//     weekly-jam / weekly-exploration contexts).
//   - A saved playlist: by its id; a context with no id, by its link when
//     it has one (an extension-scraped playlist), else by its name. Never by
//     name when there's a link: a played playlist must not lend its progress
//     to a saved one that happens to share its title.
//   - An album: by artist and title, never its id. The album page, an
//     artist's discography and Home's tile play the same album with
//     different ids or none.
//   - A mix: by its link, the same key as that playlist played from its own
//     page, so one playlist is one entry (`mix:<id>` only for a mix context
//     saved before #1592, whose id is the mix's own). A ListenBrainz link
//     keys as its id, `playlist-lb:<mbid>` (linkKey).
function contextKey(context, track = null) {
  if (!context || typeof context !== 'object') return null;
  switch (context.type) {
    case 'playlist':
    case 'weekly-jam':
    case 'weekly-exploration': {
      const fromRef = playlistRefKey(context.playlist);
      if (fromRef || context.type !== 'playlist') return fromRef;
      if (context.id != null && context.id !== '') return `playlist:${context.id}`;
      if (isWebLink(context.url)) return linkKey(context.url);
      return clean(context.name) ? `playlist-name:${clean(context.name)}` : null;
    }
    case 'album': {
      const album = normalizeAlbumTitle(context.name || context.album || '');
      const artist = normalizeArtistName(context.artist || (track && track.artist) || '');
      return album && artist ? `album:${artist}|${album}` : null;
    }
    case 'mix':
      if (isWebLink(context.id)) return linkKey(context.id);
      return context.id ? `mix:${context.id}` : null;
    default:
      return null;
  }
}

const isEntry = (e) => !!(e && typeof e === 'object' && typeof e.key === 'string'
  && e.context && typeof e.lastPlayedAt === 'number' && Array.isArray(e.played));

// The saved list made safe to use: entries only, newest first, none older
// than MAX_AGE_MS, at most MAX_ENTRIES.
function pruneRecentContexts(list, now = Date.now()) {
  if (!Array.isArray(list)) return [];
  return list
    .filter(isEntry)
    .filter((e) => now - e.lastPlayedAt <= MAX_AGE_MS)
    .sort((a, b) => b.lastPlayedAt - a.lastPlayedAt)
    .slice(0, MAX_ENTRIES);
}

const finished = (e) => e.resumeKey == null
  || (e.total > 0 && e.played.length >= Math.ceil(e.total * FINISHED_SHARE));

// A track of `context` started; `upcoming` are the tracks queued behind it
// with the same context, in queue order. Returns a new list, or `list`
// itself when the context isn't one the record keeps.
function noteTrackStart(list, { context, track, upcoming = [] } = {}, now = Date.now()) {
  const key = contextKey(context, track);
  const songKey = trackKey(track);
  if (!key || !songKey) return list;
  const rest = (Array.isArray(list) ? list : []).filter((e) => e.key !== key);
  const old = (Array.isArray(list) ? list : []).find((e) => e.key === key);
  const queued = (upcoming || []).map(trackKey).filter(Boolean);
  const ctx = context.type === 'album' && !context.artist && track.artist
    ? { ...context, artist: track.artist } : context;
  // A finished one played again starts afresh: its old plays would finish it
  // again at once.
  const carried = old && !finished(old) ? old : null;
  const played = carried ? carried.played : [];
  const entry = {
    key,
    context: ctx,
    lastPlayedAt: now,
    // A resumed context starts partway, so its first size stands; one that
    // grew since (a playlist with tracks added) takes the larger.
    total: Math.max(carried ? carried.total : 0, played.length + 1 + queued.length),
    played,
    resumeKey: songKey,
    nextKey: queued[0] || null,
  };
  return pruneRecentContexts([entry, ...rest], now);
}

// A track of `context` reached the scrobble threshold. Its entry counts it
// and moves the resume point to the next track; one that finishes it stays,
// finished (no longer offered to resume).
function noteTrackPlayed(list, { context, track } = {}, now = Date.now()) {
  const key = contextKey(context, track);
  const songKey = trackKey(track);
  const old = key && songKey && Array.isArray(list) ? list.find((e) => e.key === key) : null;
  if (!old) return Array.isArray(list) ? list : [];
  const played = old.played.includes(songKey) ? old.played : [...old.played, songKey];
  const entry = { ...old, played, lastPlayedAt: now, resumeKey: old.nextKey };
  const rest = list.filter((e) => e.key !== key);
  return pruneRecentContexts([entry, ...rest], now);
}

// Entries from somewhere else (albums worked out from your listens,
// lib/listened-albums.js; #1811) merged into the record, one per key. For a
// key both have, the newer one (by lastPlayedAt; the record's own on a tie)
// gives the context, resume point and time, and the played songs are both
// sides' together, with the larger total. When the older side is finished,
// the newer is a fresh time through and stands alone, as a finished one
// played again starts afresh here (noteTrackStart).
function mergeRecentContexts(list, incoming, now = Date.now()) {
  const merged = new Map((Array.isArray(list) ? list : []).filter(isEntry).map((e) => [e.key, e]));
  for (const inc of Array.isArray(incoming) ? incoming : []) {
    if (!isEntry(inc)) continue;
    const old = merged.get(inc.key);
    if (!old) { merged.set(inc.key, inc); continue; }
    const [newer, older] = inc.lastPlayedAt > old.lastPlayedAt ? [inc, old] : [old, inc];
    merged.set(inc.key, finished(older) ? newer : {
      ...newer,
      total: Math.max(newer.total || 0, older.total || 0),
      played: [...new Set([...newer.played, ...older.played])],
    });
  }
  return pruneRecentContexts([...merged.values()], now);
}

// What Jump back in can offer: unfinished entries with at least one track
// played (one you only skipped through isn't "started"), newest first.
function unfinishedContexts(list, now = Date.now()) {
  return pruneRecentContexts(list, now).filter((e) => e.played.length > 0 && !finished(e));
}

// The unfinished entry for the context a tile would play, or null.
function findRecentContext(list, context, now = Date.now()) {
  const key = contextKey(context);
  if (!key) return null;
  return unfinishedContexts(list, now).find((e) => e.key === key) || null;
}

// The tracks Play resumes with. In order: from the resume point on (matched
// by track, so a playlist that changed since still resumes at the right
// song). With shuffle on: every track not yet played. With nothing to
// resume, or a resume point that's gone, the list as it is.
function resumeTracks(tracks, entry, { shuffle = false } = {}) {
  if (!entry || !Array.isArray(tracks) || tracks.length === 0) return tracks;
  if (shuffle) {
    const played = new Set(entry.played || []);
    const left = tracks.filter((tr) => !played.has(trackKey(tr)));
    return left.length > 0 ? left : tracks;
  }
  const at = tracks.findIndex((tr) => trackKey(tr) === entry.resumeKey);
  return at > 0 ? tracks.slice(at) : tracks;
}

module.exports = {
  contextKey, isWebLink, trackKey, noteTrackStart, noteTrackPlayed, unfinishedContexts, pruneRecentContexts,
  resumeTracks, findRecentContext, mergeRecentContexts, MAX_ENTRIES, MAX_AGE_MS,
};
