/**
 * MPRIS Linux media-key + DE-widget integration (parachord#848).
 *
 * Exposes a small wrapper around @jellybrick/mpris-service that
 *   - Initializes the org.mpris.MediaPlayer2.parachord bus name on Linux
 *   - Forwards desktop-environment control events (play/pause/skip/seek
 *     from playerctl, KDE Plasma media widget, GNOME, etc.) to the
 *     renderer via the `onControl` callback
 *   - Pushes renderer-side state updates (track metadata, playback state,
 *     shuffle/loop, position) out via D-Bus
 *
 * No-op on non-Linux platforms. If the underlying dep can't load for any
 * reason (missing D-Bus on the system, dep not installed, etc.) the
 * factory returns null rather than throwing — main.js gates on the
 * return value.
 *
 * Position handling is event-driven, not polled: @jellybrick/mpris-service
 * serves the D-Bus `Position` property by calling `player.getPosition()`.
 * We override `getPosition()` to interpolate elapsed wall-clock time from
 * the last anchor while Playing (and hold steady while Paused), so we only
 * push from the renderer on state changes (play / pause / track change /
 * explicit seek) without continuous D-Bus traffic.
 */

'use strict';

let MprisPlayer = null;
let loadError = null;
try {
  MprisPlayer = require('@jellybrick/mpris-service');
} catch (err) {
  // Fall through — factory will return null. Loading can fail on
  // platforms without dbus development headers or systems without a
  // running session bus. Logged once at init time.
  MprisPlayer = null;
  loadError = err.message;
}

/**
 * Build an mpris:trackid D-Bus object path from an arbitrary track id.
 * The spec requires a valid D-Bus object path; anything non-alphanumeric
 * gets normalized to `_`.
 */
const buildTrackId = (rawId) => {
  const safe = String(rawId || 'unknown')
    .replace(/[^A-Za-z0-9]/g, '_')
    .slice(0, 100);
  return `/com/parachord/track/${safe || 'unknown'}`;
};

/**
 * Convert a length in seconds (renderer-side native unit) to MPRIS
 * microseconds (spec's native unit).
 */
const secondsToMicros = (seconds) => {
  if (typeof seconds !== 'number' || !isFinite(seconds) || seconds < 0) return 0;
  return Math.round(seconds * 1_000_000);
};

const microsToSeconds = (micros) => {
  if (typeof micros !== 'number' || !isFinite(micros)) return 0;
  return micros / 1_000_000;
};

/**
 * Map renderer-side loop mode strings to MPRIS LoopStatus values.
 * Renderer uses: 'none' | 'track' | 'playlist'
 * MPRIS spec uses: 'None' | 'Track' | 'Playlist' (capitalized)
 */
const mapLoopToMpris = (value) => {
  switch (value) {
    case 'track': return 'Track';
    case 'playlist': return 'Playlist';
    default: return 'None';
  }
};

const mapLoopFromMpris = (value) => {
  switch (value) {
    case 'Track': return 'track';
    case 'Playlist': return 'playlist';
    default: return 'none';
  }
};

/**
 * Create the MPRIS player wrapper. Returns null on non-Linux or if the
 * dep failed to load.
 *
 * @param {Object} opts
 * @param {function({action, position?, value?}): void} opts.onControl
 *   Called when a DE control event arrives. Renderer dispatches to its
 *   own handlers via the existing handle{Play,Pause,Next,Previous,Seek}
 *   refs.
 * @returns {Object|null}
 */
function createMprisPlayer({
  onControl,
  PlayerClass = MprisPlayer,
  platform = process.platform,
  now = Date.now,
} = {}) {
  if (platform !== 'linux') return null;
  if (!PlayerClass) {
    console.warn('[MPRIS] @jellybrick/mpris-service not loaded; skipping init');
    return null;
  }
  if (typeof onControl !== 'function') {
    throw new Error('createMprisPlayer: onControl callback is required');
  }

  let player;
  try {
    // @jellybrick/mpris-service exports a Player class (not a factory).
    // Forgetting `new` here used to throw `TypeError: Class constructor
    // Player cannot be invoked without 'new'`, which the catch below
    // silently swallowed — the service registered nothing on DBus and
    // moop250's KDE Plasma widget was reading metadata from a different
    // player entirely (e.g. Spotify desktop). Initial v0.9.4 ship had
    // this bug; #848 follow-up.
    player = new PlayerClass({
      name: 'parachord',
      identity: 'Parachord',
      supportedUriSchemes: ['parachord', 'spotify', 'file', 'https'],
      supportedMimeTypes: ['audio/mpeg', 'audio/flac', 'audio/ogg', 'audio/mp4', 'audio/aac', 'audio/wav', 'audio/x-wav'],
      supportedInterfaces: ['player']
    });
  } catch (err) {
    console.warn('[MPRIS] Failed to initialize player:', err.message);
    return null;
  }

  let currentTrackId = null;
  let currentTrackLengthMicros = 0;
  let trackCanSeek = false;
  let playbackStatus = 'Stopped';
  let positionAnchorMicros = 0;
  let anchorTimestampMs = now();

  const clampPosition = (micros) => {
    const floored = Math.max(0, Math.round(micros));
    return currentTrackLengthMicros > 0 ? Math.min(floored, currentTrackLengthMicros) : floored;
  };

  // @jellybrick/mpris-service serves the D-Bus `Position` property by calling
  // `player.getPosition()` (its default returns 0; writing `player.position`
  // has no effect). Interpolate elapsed wall-clock time while Playing so
  // `playerctl position` and DE widgets read the live position without
  // continuous renderer-to-main polling.
  player.getPosition = () => {
    if (playbackStatus === 'Stopped' || !currentTrackId) return 0;
    if (playbackStatus === 'Playing') {
      const elapsedMicros = Math.max(0, (now() - anchorTimestampMs) * 1000);
      return clampPosition(positionAnchorMicros + elapsedMicros);
    }
    return clampPosition(positionAnchorMicros);
  };

  // Capability flags — what the DE widget should offer.
  // canSeek starts false (no track loaded yet) and flips true when
  // updateTrack receives a seekable track (false for browser-extension
  // playback or when cleared).
  player.canPlay = true;
  player.canPause = true;
  player.canSeek = false;
  player.canGoNext = true;
  player.canGoPrevious = true;
  player.canControl = true;

  // Initialize shuffle + loop properties explicitly so DE widgets see
  // them as supported. The MPRIS spec has no canShuffle / canLoop
  // capability flag, so widgets infer support from whether the
  // properties have been written. Without these writes, KDE Plasma
  // greys out the shuffle and repeat controls (parachord#848 follow-
  // up). loopStatus starts at 'None'; the renderer pushes its repeat
  // mode (off/all/one → None/Playlist/Track) through updateLoop() once
  // it has loaded (parachord#1319).
  player.shuffle = false;
  player.loopStatus = 'None';

  // ── Inbound: forward DE control events to renderer ───────────────
  // Each event is forwarded as a structured object so the renderer-side
  // switch can route by action name. Logs every received event for
  // remote-debug-friendliness — Linux-only feature with limited local
  // verification, so external testers' terminal output is the main
  // diagnostic surface.
  const safeControl = (event) => {
    console.log(`[MPRIS] received control: ${event?.action || JSON.stringify(event)}`);
    try { onControl(event); }
    catch (err) { console.warn('[MPRIS] onControl threw:', err.message); }
  };

  player.on('play', () => safeControl({ action: 'play' }));
  player.on('pause', () => safeControl({ action: 'pause' }));
  player.on('playpause', () => safeControl({ action: 'playpause' }));
  player.on('next', () => safeControl({ action: 'next' }));
  player.on('previous', () => safeControl({ action: 'previous' }));
  player.on('stop', () => safeControl({ action: 'stop' }));

  // Absolute SetPosition(TrackId, Position) — Position is microseconds.
  // MPRIS 2.2 spec: ignore if CanSeek is false, TrackId doesn't match the
  // current track, Position < 0, or Position > mpris:length (when known).
  player.on('position', (e) => {
    if (!player.canSeek || !currentTrackId) return;
    if (!e || e.trackId !== currentTrackId) return;
    if (typeof e.position !== 'number' || !Number.isFinite(e.position)) return;
    if (e.position < 0) return;
    if (currentTrackLengthMicros > 0 && e.position > currentTrackLengthMicros) return;
    safeControl({ action: 'seek', position: microsToSeconds(e.position) });
  });

  // Relative Seek(Offset) — Offset is signed microseconds (positive = forward).
  // MPRIS 2.2 spec: ignore if CanSeek is false or no track is loaded.
  player.on('seek', (deltaMicros) => {
    if (!player.canSeek || !currentTrackId) return;
    if (typeof deltaMicros !== 'number' || !Number.isFinite(deltaMicros)) return;
    safeControl({ action: 'seek-relative', delta: microsToSeconds(deltaMicros) });
  });

  player.on('shuffle', (shuffle) => safeControl({ action: 'set-shuffle', value: !!shuffle }));
  player.on('loopStatus', (status) => safeControl({ action: 'set-loop', value: mapLoopFromMpris(status) }));

  console.log('[MPRIS] Registered as org.mpris.MediaPlayer2.parachord');

  // ── Outbound: state update helpers ───────────────────────────────

  /**
   * Update the track metadata. Pass null to clear (no track playing).
   *
   * @param {Object|null} track - { id, title, artist, album, albumArt, duration, canSeek? }
   */
  const updateTrack = (track) => {
    if (!track) {
      currentTrackId = null;
      currentTrackLengthMicros = 0;
      trackCanSeek = false;
      positionAnchorMicros = 0;
      anchorTimestampMs = now();
      player.canSeek = false;
      player.metadata = {};
      return;
    }
    const nextTrackId = buildTrackId(track.id);
    const nextLengthMicros = secondsToMicros(track.duration);
    if (nextTrackId !== currentTrackId) {
      positionAnchorMicros = 0;
      anchorTimestampMs = now();
    }
    currentTrackId = nextTrackId;
    currentTrackLengthMicros = nextLengthMicros;
    trackCanSeek = track.canSeek !== false;
    player.canSeek = trackCanSeek;
    const metadata = {
      'mpris:trackid': nextTrackId,
      'mpris:length': nextLengthMicros,
    };
    if (track.albumArt && typeof track.albumArt === 'string') {
      metadata['mpris:artUrl'] = track.albumArt;
    }
    if (track.title) metadata['xesam:title'] = String(track.title);
    if (track.album) metadata['xesam:album'] = String(track.album);
    if (track.artist) metadata['xesam:artist'] = [String(track.artist)];
    player.metadata = metadata;
  };

  /**
   * Update playback state. Accepts renderer-side strings:
   *   'playing' / 'paused' / 'stopped'
   */
  const updatePlaybackState = (state) => {
    switch (state) {
      case 'playing':
        if (playbackStatus !== 'Playing') {
          anchorTimestampMs = now();
        }
        playbackStatus = 'Playing';
        player.playbackStatus = 'Playing';
        if (currentTrackId) player.canSeek = trackCanSeek;
        break;
      case 'paused':
        if (playbackStatus === 'Playing') {
          positionAnchorMicros = player.getPosition();
          anchorTimestampMs = now();
        }
        playbackStatus = 'Paused';
        player.playbackStatus = 'Paused';
        if (currentTrackId) player.canSeek = trackCanSeek;
        break;
      case 'stopped':
        positionAnchorMicros = 0;
        anchorTimestampMs = now();
        playbackStatus = 'Stopped';
        player.canSeek = false;
        player.playbackStatus = 'Stopped';
        break;
      default: /* leave unchanged */ break;
    }
  };

  /**
   * Push current position (seconds). Updates the position anchor and, by
   * default, emits the MPRIS Seeked signal so DE widgets re-read the progress
   * bar. Pass `{ emitSeeked: false }` for anchor-only refreshes (play/pause,
   * metadata churn) where playback position did not jump.
   */
  const updatePosition = (positionSeconds, options) => {
    if (!currentTrackId) return;
    if (typeof positionSeconds !== 'number' || !Number.isFinite(positionSeconds)) return;
    const emitSeeked = !options || options.emitSeeked !== false;
    positionAnchorMicros = clampPosition(secondsToMicros(positionSeconds));
    anchorTimestampMs = now();
    if (emitSeeked) {
      try { player.seeked(positionAnchorMicros); } catch { /* ignore */ }
    }
  };

  const updateShuffle = (shuffle) => {
    player.shuffle = !!shuffle;
  };

  const updateLoop = (loop) => {
    player.loopStatus = mapLoopToMpris(loop);
  };

  const destroy = () => {
    try {
      // mpris-service doesn't expose a clean destroy; the D-Bus
      // connection tears down with the process. No-op for now.
    } catch { /* ignore */ }
  };

  return {
    updateTrack,
    updatePlaybackState,
    updatePosition,
    updateShuffle,
    updateLoop,
    destroy,
  };
}

createMprisPlayer.createMprisPlayer = createMprisPlayer;
createMprisPlayer.buildTrackId = buildTrackId;
createMprisPlayer.secondsToMicros = secondsToMicros;
createMprisPlayer.microsToSeconds = microsToSeconds;
createMprisPlayer.mapLoopToMpris = mapLoopToMpris;
createMprisPlayer.mapLoopFromMpris = mapLoopFromMpris;
if (loadError) createMprisPlayer._loadError = loadError;

module.exports = createMprisPlayer;
