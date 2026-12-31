/**
 * Small error-path helper trio, module-scope everywhere (extracted during the
 * slice-3 review per maintainer feedback: the extraction had copied them into
 * the hook and left the app.js originals in place, and two copies of a pure
 * helper are two chances to drift). Both the hook and app.js now require()
 * this single source.
 */

const { isFoundSource, isPlayableSource } = require('./playable-source');
const { sourceBlockId } = require('./bad-match-report');

const unsupportedAudioMessage = (ext) => {
  const e = (ext || '').toLowerCase();
  if (e === 'flac' || e === 'wav') {
    return `This ${e.toUpperCase()} file could not be decoded. It may be damaged, incompletely downloaded, or an unusual variant of the format. Hi-res files (24-bit, up to 192 kHz) are supported, so there is no need to downsample; try re-ripping or re-downloading it.`;
  }
  if (e === 'mp3') {
    return 'This MP3 file appears corrupted or uses an unsupported variant. Try re-encoding it with a standard MP3 encoder.';
  }
  if (e === 'ogg' || e === 'oga' || e === 'opus' || e === 'aac' || e === 'm4a') {
    return `This ${e.toUpperCase()} file is corrupted or uses an unsupported variant. Try converting it to FLAC or MP3.`;
  }
  if (e === 'wma' || e === 'aiff' || e === 'aif' || e === 'alac' || e === 'ape' || e === 'dsf' || e === 'dff') {
    return `${e.toUpperCase()} is not supported by the built-in player. Convert it to FLAC (lossless) or MP3.`;
  }
  return `This ${e ? e.toUpperCase() : 'audio'} file uses an unsupported format. Try converting it to FLAC or MP3.`;
};

function dropSubsonicSecrets(record) {
  if (!record || typeof record !== 'object') return;
  delete record.subsonicStreamUrl;
  if (typeof record.albumArt === 'string' && record.albumArt.includes('/rest/getCoverArt')) {
    delete record.albumArt;
  }
};

function playbackDurationSeconds(source, track) {
  const sDur = Number(source && source.duration);
  const tDur = Number(track && track.duration);
  const direct = (Number.isFinite(sDur) && sDur > 0 ? sDur : 0)
    || (Number.isFinite(tDur) && tDur > 0 ? tDur : 0);
  if (direct > 0) return direct;
  const tLen = Number(track && track.length);
  const sLen = Number(source && source.length);
  const length = (Number.isFinite(tLen) && tLen > 0 ? tLen : 0)
    || (Number.isFinite(sLen) && sLen > 0 ? sLen : 0);
  return length > 0 ? Math.max(1, Math.round(length / 1000)) : 0;
}

// Candidate order for handlePlay's source selection (candidates are
// { resolverId, source, priority, confidence }): the preferred resolver (an
// explicit pick) first, then sources the plugin did NOT flag
// `limitedPlayback`, then resolver priority (lower index first), then
// confidence. `limitedPlayback` is a plugin's own forecast that its player
// will probably refuse the source or play only a preview of it (SoundCloud:
// the API's `access` is 'preview' or 'blocked', which the widget plays in full
// 0 of 7 and 1 of 14 times). It never removes a source: with nothing else, it
// still plays, and a refusal takes the usual failure path.
function compareCandidateSources(a, b, preferredResolver) {
  if (preferredResolver) {
    if (a.resolverId === preferredResolver && b.resolverId !== preferredResolver) return -1;
    if (b.resolverId === preferredResolver && a.resolverId !== preferredResolver) return 1;
  }
  const aLimited = !!(a.source && a.source.limitedPlayback);
  const bLimited = !!(b.source && b.source.limitedPlayback);
  if (aLimited !== bLimited) return aLimited ? 1 : -1;
  if (a.priority !== b.priority) return a.priority - b.priority;
  return b.confidence - a.confidence;
}

// A plugin's config from what its settings panel saved. `inMemory` is its entry
// in the app's copy of meta_service_configs, which is empty until the startup
// bulk load has run; a deep link at launch can ask before that, so an empty copy
// falls back to the store rather than answer "not configured".
async function savedPluginConfig(resolverId, inMemory, readStored) {
  if (inMemory) return inMemory;
  try {
    const stored = await readStored();
    return (stored && stored[resolverId]) || {};
  } catch (e) {
    return {};
  }
}

// The resolvers a sources object can actually play. It also holds two things
// that are not sources: `{ noMatch: true }` sentinels (asked, found nothing) and
// the UI's `__noMatchAll: true` marker (every resolver said so, gray the row),
// which reaches handlePlay because rows pass trackSources[id] as track.sources.
// Counting the marker as a source skipped the on-demand resolve and ended at
// "No Enabled Source". A purchase-only source (`streamable: false`, a buy-only
// Bandcamp track) is found but not playable (lib/playable-source.js).
function playableSourceIds(sources) {
  return Object.keys(sources || {}).filter((id) => isPlayableSource(sources[id]));
}

// What is left to try when the source `failedId` can't play (a local file
// that's gone or won't read): `ids`, the other sources that aren't no-match
// markers, and `sources`, the track's sources without the failed one, for the
// retry. Keyed on the resolver that failed, never on a named one (#1520).
function fallbackAfter(sources, failedId) {
  const rest = Object.fromEntries(Object.entries(sources || {}).filter(([id]) => id !== failedId));
  const ids = Object.keys(rest).filter((id) => isPlayableSource(rest[id]));
  return { ids, sources: rest };
}

// Whether the background re-check of a cached entry found something new. Only
// real sources count on either side: a sentinel holds the resolver's id, so
// comparing raw keys read `{ a: noMatch }` against a fresh `{ a: real }` as
// unchanged, kept the sentinel and refreshed its timestamp, and a track rejected
// under older scoring rules stayed that way for as long as it kept being viewed.
// What the re-check leaves (2026-11-29): `answered` holds each
// service that answered, its source or null for "no match"; any other service
// (it threw, timed out, was rate-limited, or wasn't asked) keeps what was
// saved. The re-check used to keep only what came back, so a service that
// couldn't answer lost its source from the cache and the row: an error read
// as "no results". Never mutates.
function recheckedSources(cachedSources, answered) {
  const out = Object.assign({}, cachedSources || {});
  for (const [id, source] of Object.entries(answered || {})) {
    if (source) out[id] = source;
    else delete out[id];
  }
  return out;
}

// What names a found source: the id the app knows it by — `sourceBlockId`
// (`lib/bad-match-report.js`), the same id the blocklist and source selection
// compare: a service's own track id, an id field, a URL, a local path. A
// source none of those name falls back to the fields that name the song. '' for
// a no-match sentinel (not a source at all) or a source with no identity.
function sourceIdentity(source) {
  if (!isFoundSource(source)) return '';
  const id = sourceBlockId(source);
  if (id !== undefined && id !== null && String(id) !== '') return String(id);
  if (!source.title) return '';
  return JSON.stringify([source.title, source.artist || '', source.album || '']);
}

// Whether an update REPLACES a track's saved source for one plug-in: nothing
// saved for it, or the plug-in now names a different source — a re-indexed
// library's new song id (2026-12-16). A no-match sentinel never replaces a
// saved source: a service that answered "no match" this time does not overrule
// a source the track (and the user) already has. The Collection and playlist
// flushers used to only ADD a plug-in that was absent, so a fresh answer for a
// plug-in that already had a (dead) source was silently dropped and the saved
// row kept the old id forever.
function replacesSavedSource(savedSource, update) {
  if (!update) return false;
  // Nothing saved for that plug-in: the update is added, a no-match answer
  // included (the entry is what keeps the plug-in from being asked again for
  // the track).
  if (!savedSource) return true;
  const identity = sourceIdentity(update);
  return !!identity && sourceIdentity(savedSource) !== identity;
}

// The key a track's one stale-source recovery is remembered under: per track
// and plug-in, for the session. NOT per dead source id — a plug-in that
// answers a different id on every call would then be asked again and again,
// one search and one failed stream per cycle; and a retry that fails must stop
// at the dialog. Null when there is nothing to ask about: no track id (the
// sources are keyed by it), or no artist/title to search for.
function staleSourceAttemptKey(track, owner) {
  if (!track || !owner || !track.id || !track.artist || !track.title) return null;
  return `${track.id}|${owner}`;
}

// The source to play after re-asking a plug-in whose saved source is dead: its
// answer, but only when that is a playable source other than the one that just
// failed. Null means there is nothing new to try (the caller stops on the
// track): an answer that is a no-match sentinel, that is the dead source
// again, or that has no identity at all.
function recoveredStreamSource(failedSource, answeredSource) {
  if (!isPlayableSource(answeredSource)) return null;
  const identity = sourceIdentity(answeredSource);
  if (!identity || identity === sourceIdentity(failedSource)) return null;
  return answeredSource;
}

function sourcesChangedOnRecheck(cachedSources, freshSources) {
  // Two things are a change: which plug-ins have a found source (purchase-only
  // ones included, they are cached too), and WHICH source each one holds. The
  // second is the re-indexed library (2026-12-16): a Subsonic server that
  // rescans hands every song a new id, so its plug-in answers the same song
  // under a different id. The resolver set was identical, this read as
  // "unchanged", the re-check's fresh answer was thrown away and the dead id
  // was re-stamped for another TTL — the track kept failing every 24 hours it
  // was looked at, for as long as its row was on screen. Comparing identities
  // only; a confidence-only difference (the re-check re-scores every source)
  // is not a change.
  const found = (sources) => Object.keys(sources || {})
    .filter((id) => isFoundSource(sources[id]))
    .sort()
    .map((id) => id + '=' + sourceIdentity(sources[id]))
    .join('\n');
  return found(cachedSources) !== found(freshSources);
}

// The track a failed play leaves in the playbar for Play to load again
// (#1295), without the markers of the attempt that failed: the engine it was
// on, the element's owner tag, the fallback flags that strip a source for the
// rest of one attempt, and the placeholder's status. The retry then picks its
// source afresh. A single-source pick has none of these and stays as it was,
// so a manual pick plays the same source again.
function trackToHoldAfterFailure(track) {
  if (!track || typeof track !== 'object') return null;
  const {
    _activeResolver, _streamOwner, _spotifyFallback, _appleMusicFallback, _fallbackExcluded, _liveResolved, status,
    ...held
  } = track;
  return held;
}

// What a self-hosted server's dead source reads as, when the track has no other
// source to play (#1770, #1775): the server answered with an error document
// rather than audio, which is what a removed song or a rescanned library's new
// ids look like. The same words on mobile (staleStreamSourceMessage).
function staleStreamSourceMessage(label) {
  return `The ${label} server answered without audio. The track may have been removed from the server, or the server may have rescanned its library since this track was saved. If it keeps failing, check the server's details in Settings › Plug-Ins.`;
}

// Offline, a failed play stops on its track instead of skipping (#1297): the
// next track fails the same way, so skipping only runs the queue to its end.
// The signal is the OS's "no network" (navigator.onLine === false). A failed
// request is not: a single service being down rejects with the same "Failed to
// fetch" (see musicbrainz-fetch.js), and the queue should still move past it.
// navigator.onLine can say true behind a dead network, so this catches the
// common case (Wi-Fi off, cable out, Airplane Mode), not every one.
// The same words as any play that couldn't start (lib/play-failure.js).
const OFFLINE_PLAY_MESSAGE = require('./play-failure').PLAY_START_FAILED_MESSAGE;
function isDeviceOffline(nav) {
  return !!nav && nav.onLine === false;
}

// What Previous does (parachord#1319, the mobile apps' shared rule):
//   'restart'  — start the current track over: more than
//                PREVIOUS_RESTART_AFTER_SECONDS in, or nothing played before it;
//   'previous' — go back to the last track in the play history (also when no
//                track is current: the end of the queue cleared it, and it
//                went to history first, so Previous brings it back);
//   'none'     — nothing to go back to or restart.
const PREVIOUS_RESTART_AFTER_SECONDS = 3;
function previousAction({ hasCurrentTrack, positionSeconds, historyLength }) {
  const hasHistory = historyLength > 0;
  if (!hasCurrentTrack) return hasHistory ? 'previous' : 'none';
  if (!hasHistory) return 'restart';
  return (Number(positionSeconds) || 0) > PREVIOUS_RESTART_AFTER_SECONDS ? 'restart' : 'previous';
}

// Shuffle during a spinoff or Listen Along (parachord#1319, the mobile apps'
// shared rule): refused everywhere, not only on the playbar button. A spinoff
// plays its own pool in order and a Listen Along session plays the friend's
// tracks, so there is no queue of ours to shuffle. The wording is mobile's
// (PlaybackMessages.SHUFFLE_UNAVAILABLE).
const SHUFFLE_UNAVAILABLE_MESSAGE = "Shuffle isn't available during a spinoff or Listen Along";
function shuffleAllowed({ spinoff, listenAlong }) {
  return !spinoff && !listenAlong;
}

// A radio link must have something that plays before it replaces what's
// playing (parachord#1319, the mobile apps' shared rule): the artist-seed path
// probes the first RADIO_SEED_PROBE_COUNT tracks of the similar pool, and with
// none playable it refuses with mobile's wording
// (PlaybackMessages.noPlayableSimilarTracks) and leaves the queue alone.
const RADIO_SEED_PROBE_COUNT = 5;
const noPlayableSimilarTracksMessage = (title) => `Couldn't find a playable track similar to "${title}"`;
// A track the resolver pipeline found somewhere to play (a noMatch entry is a
// lookup that came back empty, not a source; a purchase-only one can't play).
function hasPlayableSource(track) {
  const sources = (track && track.sources) || {};
  return Object.keys(sources).some(id => isPlayableSource(sources[id]));
}

// Listen Along (parachord#1319), the mobile apps' shared rules
// (parachord-mobile ListenAlongSession):
//   - a poll that fails (offline, rate limit, bad response) is not "the
//     friend stopped": LISTEN_ALONG_FAILED_POLLS_LIMIT failed polls in a row
//     (about a minute at 15 s) count as stopped;
//   - when our song ends and nothing is held, the session waits for the next
//     poll, which decides (listenAlongWaitDecision).
const LISTEN_ALONG_FAILED_POLLS_LIMIT = 4;
const friendTrackKey = (t) => (t ? `${String(t.name || t.title || '').toLowerCase()}|${String(t.artist || '').toLowerCase()}` : null);
// What a poll that finds the friend listening does while the session waits.
// waiting: 'song-ended' (our song finished and the friend's position wasn't
// known) or 'unplayable' (the friend's track couldn't play here).
//   'play'          — the friend is on another track: play it;
//   'not-moved-on'  — our song ended and they're still on it: end the session
//                     ("X hasn't moved on - resuming your queue");
//   'keep-waiting'  — still the track that couldn't play: wait for a change.
function listenAlongWaitDecision({ waiting, playedTrack, polledTrack }) {
  const same = friendTrackKey(playedTrack) === friendTrackKey(polledTrack);
  if (!same) return 'play';
  return waiting === 'song-ended' ? 'not-moved-on' : 'keep-waiting';
}

// Where a restored queue's first track starts (parachord#1319, the mobile
// apps' rule): the position saved beside the queue, unless it's in the first
// RESUME_MIN_SECONDS (barely started) or the last RESUME_END_MARGIN_SECONDS
// (as good as finished), when it starts over. duration is in seconds, and an
// unknown duration only applies the first rule.
const RESUME_MIN_SECONDS = 5;
const RESUME_END_MARGIN_SECONDS = 10;
// The key a saved position belongs to: the track's id, or for a track
// without one (a friend's track from Listen Along, some link plays) its
// artist, title and album. null when there's nothing to key on, so an id-less
// position never matches some other id-less track.
function trackPositionKey(track) {
  if (!track) return null;
  if (track.id) return String(track.id);
  if (!track.artist || !track.title) return null;
  return `${String(track.artist).toLowerCase()}|${String(track.title).toLowerCase()}|${String(track.album || '').toLowerCase()}`;
}
// Where a play of `track` starts: the pending position (a restored queue's
// resume, or a seek before Play) when it belongs to this track, else 0.
function pendingStartAt(pending, track) {
  if (!pending || !(pending.position > 0)) return 0;
  const key = trackPositionKey(track);
  return key && key === pending.trackKey ? pending.position : 0;
}
function resumeStartPosition({ position, duration }) {
  const at = Number(position);
  if (!Number.isFinite(at) || at < RESUME_MIN_SECONDS) return 0;
  const length = Number(duration);
  if (Number.isFinite(length) && length > 0 && at > length - RESUME_END_MARGIN_SECONDS) return 0;
  return at;
}

// Repeat off / all / one (parachord#1319 item 1), the mobile apps' shared
// rule (parachord-mobile QueueAdvancePolicy and QueueManager.wrapToStart).
// The button cycles off, all, one, off.
const REPEAT_MODES = ['off', 'all', 'one'];
const REPEAT_UNAVAILABLE_MESSAGE = "Repeat isn't available during a spinoff or Listen Along";
const normalizeRepeatMode = (mode) => (REPEAT_MODES.includes(mode) ? mode : 'off');
function nextRepeatMode(mode) {
  const current = normalizeRepeatMode(mode);
  return REPEAT_MODES[(REPEAT_MODES.indexOf(current) + 1) % REPEAT_MODES.length];
}
// MPRIS LoopStatus, as mpris-player.js passes it: 'none' | 'track' | 'playlist'.
const repeatModeFromLoop = (loop) => (loop === 'track' ? 'one' : loop === 'playlist' ? 'all' : 'off');
const loopFromRepeatMode = (mode) => (mode === 'one' ? 'track' : mode === 'all' ? 'playlist' : 'none');

// Resolve an inbound MPRIS seek control ({ action: 'seek', position } from
// SetPosition or { action: 'seek-relative', delta } from Seek) against the
// current track's position and duration (both in seconds).
// Follows MPRIS 2.2 semantics:
//   - SetPosition: ignore < 0 or > duration (when duration > 0); tolerates up
//     to 1µs rounding from mpris:length microsecond conversion by clamping to
//     knownDuration so an exact-end SetPosition(trackId, mpris:length) succeeds.
//   - Seek: clamp below 0 to 0; seeking strictly beyond duration (> 0) acts
//     like Next.
function resolveMprisSeek(event, { position = 0, duration = 0 } = {}) {
  if (!event || typeof event !== 'object') return null;
  const knownDuration = typeof duration === 'number' && Number.isFinite(duration) && duration > 0 ? duration : 0;
  if (event.action === 'seek') {
    if (typeof event.position !== 'number' || !Number.isFinite(event.position) || event.position < 0) return null;
    if (knownDuration > 0 && event.position > knownDuration) {
      if (event.position - knownDuration <= 1e-6) return { type: 'seek', position: knownDuration };
      return null;
    }
    return { type: 'seek', position: event.position };
  }
  if (event.action === 'seek-relative') {
    if (typeof event.delta !== 'number' || !Number.isFinite(event.delta)) return null;
    const base = typeof position === 'number' && Number.isFinite(position) && position >= 0 ? position : 0;
    const target = base + event.delta;
    if (knownDuration > 0 && target > knownDuration) return { type: 'next' };
    return { type: 'seek', position: Math.max(0, target) };
  }
  return null;
}

// Dispatch an inbound MPRIS seek event against the current playback state.
// Gates out browser-extension and external-browser playback (neither has a
// seekable engine) and reads duration through playbackDurationSeconds.
function handleMprisSeekControl(event, {
  track,
  position = 0,
  browserPlaybackActive = false,
  isExternalPlayback = false,
  seek,
  next,
  syncPosition,
} = {}) {
  if (!track || browserPlaybackActive || isExternalPlayback || typeof seek !== 'function') return false;
  const plan = resolveMprisSeek(event, {
    position,
    duration: playbackDurationSeconds(null, track),
  });
  if (!plan) return false;
  if (plan.type === 'next') {
    if (typeof next === 'function') next();
    return true;
  }
  seek(plan.position);
  if (typeof syncPosition === 'function') syncPosition(plan.position);
  return true;
}

// Minimum gap (seconds) between real playback progress and the renderer's last
// MPRIS anchor before re-anchoring and emitting Seeked (catches buffer stalls,
// external Spotify Connect phone seeks, and DJ/MCP seeks without spamming IPC).
const MPRIS_DRIFT_THRESHOLD_SECONDS = 2;

const mprisTrackKey = (track) => (track ? String(track.id || 'unknown') : null);

// Stateful controller for pushing position anchors to MPRIS:
//   - Play/pause and same-track metadata refreshes anchor silently
//     (`{ emitSeeked: false }`), avoiding spurious Seeked signals.
//   - Explicit seeks (UI slider settle, inbound MPRIS seek) push immediately
//     with `{ emitSeeked: true }`.
//   - Live progress ticks compare against the anchored clock and re-anchor
//     with `{ emitSeeked: true }` only when drift >= driftThresholdSeconds
//     (e.g. after a buffer stall or an external Spotify Connect seek).
function createMprisPositionSync({
  pushPosition,
  now = Date.now,
  driftThresholdSeconds = MPRIS_DRIFT_THRESHOLD_SECONDS,
} = {}) {
  let trackKey = null;
  let duration = 0;
  let position = 0;
  let timestamp = now();
  let isPlaying = false;

  const clamp = (pos, dur) => {
    const safe = typeof pos === 'number' && Number.isFinite(pos) && pos >= 0 ? pos : 0;
    return dur > 0 ? Math.min(safe, dur) : safe;
  };

  const push = (pos, opts) => {
    if (typeof pushPosition === 'function') pushPosition(pos, opts);
  };

  return {
    onTrackChange(track) {
      if (!track) {
        trackKey = null;
        duration = 0;
        position = 0;
        timestamp = now();
        isPlaying = false;
        return;
      }
      const nextKey = mprisTrackKey(track);
      const nextDuration = playbackDurationSeconds(null, track);
      if (nextKey !== trackKey) {
        trackKey = nextKey;
        position = 0;
        timestamp = now();
      }
      duration = nextDuration;
    },

    onPlaybackStateChange({ track, isPlaying: nextPlaying, position: pos }) {
      if (!track) {
        trackKey = null;
        duration = 0;
        position = 0;
        timestamp = now();
        isPlaying = false;
        return;
      }
      trackKey = mprisTrackKey(track);
      duration = playbackDurationSeconds(null, track);
      position = clamp(pos, duration);
      timestamp = now();
      isPlaying = !!nextPlaying;
      push(position, { emitSeeked: false });
    },

    onExplicitSeek(pos) {
      if (!trackKey || typeof pos !== 'number' || !Number.isFinite(pos) || pos < 0) return;
      position = clamp(pos, duration);
      timestamp = now();
      push(position, { emitSeeked: true });
    },

    onProgressTick({
      track,
      position: actualPos,
      isPlaying: playing = false,
      seeking = false,
      loading = false,
      blocked = false,
    } = {}) {
      if (seeking || loading || blocked || !track || !trackKey) return false;
      if (mprisTrackKey(track) !== trackKey) return false;
      // Ignore ticks while playback state is mid-transition (e.g. pause mutated
      // isPlayingRef synchronously before onPlaybackStateChange flushes).
      if (Boolean(playing) !== isPlaying) return false;
      if (typeof actualPos !== 'number' || !Number.isFinite(actualPos) || actualPos < 0) return false;
      const currentNow = now();
      const activeDuration = playbackDurationSeconds(null, track) || duration;
      const elapsed = isPlaying ? Math.max(0, (currentNow - timestamp) / 1000) : 0;
      const expected = clamp(position + elapsed, activeDuration);
      const actual = clamp(actualPos, activeDuration);
      if (Math.abs(actual - expected) < driftThresholdSeconds) return false;
      duration = activeDuration;
      position = actual;
      timestamp = currentNow;
      push(position, { emitSeeked: true });
      return true;
    },
  };
}

// What the queue does when it moves. trigger: 'ended' (the track finished),
// 'next' (Next, from anywhere) or 'unplayable' (a track that couldn't play
// was skipped). Returns:
//   'replay' — repeat one and the track ended (Next still moves on, and a
//              track that fails is never replayed);
//   'next'   — play the queue's next playable track;
//   'wrap'   — repeat all at the end of the queue: start the lap again. An
//              unplayable skip wraps only when something played since the
//              queue was set or last wrapped (playedSinceWrap), so a queue
//              where nothing plays can't loop forever;
//   'stop'   — the end of the queue: stop and clear the track.
// The spinoff pool and Listen Along are handled before this is asked.
function advanceAction({ trigger, repeatMode, hasNext, hasCurrent, playedSinceWrap }) {
  if (trigger === 'ended' && repeatMode === 'one' && hasCurrent) return 'replay';
  if (hasNext) return 'next';
  if (repeatMode === 'all' && (trigger !== 'unplayable' || playedSinceWrap)) return 'wrap';
  return 'stop';
}
// Leaving a spinoff or Listen Along goes back to the queue: the track that
// ended was the spinoff's or the friend's, so repeat one doesn't replay it.
const leaveSessionTrigger = (trigger) => (trigger === 'ended' ? 'next' : trigger);

// The lap repeat all wraps is this queue's tracks. A track out of it carries
// _offLap: history from before the queue was replaced, spinoff pool tracks
// and Listen Along tracks. The mark rides with the track between the history,
// the playbar and the queue (Previous moves it there), and comes off when the
// track joins a new queue.
const markOffLap = (track) => (track && !track._offLap ? { ...track, _offLap: true } : track);
function withoutLapMark(track) {
  if (!track || !track._offLap) return track;
  const { _offLap, ...rest } = track;
  return rest;
}
// The wrap: history, the current track and the queue, in that order, minus
// the tracks out of the lap; a track that failed before gets another try.
// With shuffle on the set is shuffled and originalOrder is the rest in played
// order (what turning shuffle off restores). null when there's nothing to wrap.
function repeatLap({ history, current, queue, shuffle, random = Math.random }) {
  const inLap = (t) => t && !t._offLap;
  const fresh = (t) => {
    if (t.status !== 'error') return t;
    const { status, ...rest } = t;
    return rest;
  };
  const all = [
    ...(history || []).filter(inLap),
    ...(inLap(current) ? [current] : []),
    ...(queue || []).filter(inLap),
  ].map(fresh);
  if (all.length === 0) return null;
  const ordered = [...all];
  if (shuffle) {
    for (let i = ordered.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [ordered[i], ordered[j]] = [ordered[j], ordered[i]];
    }
  }
  const [first, ...rest] = ordered;
  return {
    first,
    rest,
    originalOrder: shuffle && rest.length > 1 ? all.filter(t => t !== first) : null,
  };
}

// Play history (#1329, mobile's QueueManager after parachord-mobile#630).
// History is capped at this many entries: it now outlives each queue, so the
// oldest entries from earlier queues are dropped first, and the current lap
// (what repeat all wraps) is never trimmed.
const PLAY_HISTORY_MAX = 200;

// Two tracks are the same play when their ids match; tracks without ids
// compare by title and artist.
function isSameTrack(a, b) {
  if (!a || !b) return false;
  if (a.id || b.id) return a.id === b.id;
  return String(a.title || '').toLowerCase() === String(b.title || '').toLowerCase()
    && String(a.artist || '').toLowerCase() === String(b.artist || '').toLowerCase();
}

// Drop the oldest out-of-lap entries until the history fits; lap entries stay.
function trimPlayHistory(history, max = PLAY_HISTORY_MAX) {
  let excess = (history || []).length - max;
  if (excess <= 0) return history;
  return history.filter((t) => {
    if (excess > 0 && t && t._offLap) { excess--; return false; }
    return true;
  });
}

// The queue moves on: the outgoing track goes on top of history as it is
// (it keeps its lap mark), within the cap.
function pushPlayHistory(history, track, max = PLAY_HISTORY_MAX) {
  if (!track) return history;
  return trimPlayHistory([...(history || []), track], max);
}

// A play from outside the queue's order replaces outgoing with next (a track
// row, a link, the DJ, a new queue): outgoing goes on top of history, out of
// the lap, so Previous reaches it but repeat all doesn't wrap it. Nothing when
// it is the same track played again (a restart, repeat one, a source fallback).
function historyForReplacedTrack(history, outgoing, next, max = PLAY_HISTORY_MAX) {
  // A link's loading placeholder ("Loading album…") was never a track: the
  // play replaces the one it stands in front of (#1343). On history, Previous
  // tried to play the placeholder.
  const replaced = trackBehindPlaceholder(outgoing);
  if (!replaced || isSameTrack(replaced, next)) return history;
  return pushPlayHistory(history, markOffLap(replaced), max);
}

// An album or playlist link shows a loading placeholder in the playbar while
// it looks the release up; the track that was there rides on it (_replaces),
// still playing underneath, since nothing stops the engine until handlePlay
// runs. The play records that track, and a link that fails puts it back.
// A second link during the first's lookup stacks a placeholder on one.
function trackBehindPlaceholder(track) {
  let t = track;
  while (t && t._protocolLoading) t = t._replaces || null;
  return t || null;
}

// The saved queue is restored at launch only when nothing is playing and no
// play has started in this run (#1287, mobile's QueueRestorePolicy.shouldApply
// from parachord-mobile#557). The restore runs after the store read; a play
// that started before that used to be replaced by last session's track,
// paused. Desktop passes playRequested only for a play that started (see the
// restore in app.js for why not a mere request).
function shouldRestoreQueue({ hasCurrentTrack, playRequested }) {
  return !hasCurrentTrack && !playRequested;
}

module.exports = {
  fallbackAfter,
  shouldRestoreQueue,
  PLAY_HISTORY_MAX,
  isSameTrack,
  trimPlayHistory,
  pushPlayHistory,
  historyForReplacedTrack,
  trackBehindPlaceholder,
  REPEAT_MODES,
  REPEAT_UNAVAILABLE_MESSAGE,
  normalizeRepeatMode,
  nextRepeatMode,
  repeatModeFromLoop,
  loopFromRepeatMode,
  resolveMprisSeek,
  handleMprisSeekControl,
  MPRIS_DRIFT_THRESHOLD_SECONDS,
  createMprisPositionSync,
  advanceAction,
  leaveSessionTrigger,
  markOffLap,
  withoutLapMark,
  repeatLap,
  LISTEN_ALONG_FAILED_POLLS_LIMIT,
  friendTrackKey,
  listenAlongWaitDecision,
  RESUME_MIN_SECONDS,
  RESUME_END_MARGIN_SECONDS,
  resumeStartPosition,
  trackPositionKey,
  pendingStartAt,
  RADIO_SEED_PROBE_COUNT,
  noPlayableSimilarTracksMessage,
  hasPlayableSource,
  shuffleAllowed,
  SHUFFLE_UNAVAILABLE_MESSAGE,
  previousAction,
  PREVIOUS_RESTART_AFTER_SECONDS,
  trackToHoldAfterFailure,
  staleStreamSourceMessage,
  OFFLINE_PLAY_MESSAGE,
  isDeviceOffline,
  unsupportedAudioMessage,
  dropSubsonicSecrets,
  playbackDurationSeconds,
  compareCandidateSources,
  playableSourceIds,
  recheckedSources, sourcesChangedOnRecheck, sourceIdentity, replacesSavedSource,
  staleSourceAttemptKey, recoveredStreamSource,
  savedPluginConfig,
};
