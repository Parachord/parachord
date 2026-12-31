/**
 * MPRIS seek & position-sync tests for the renderer:
 *   - `playbackDurationSeconds` (reused shared duration helper)
 *   - `resolveMprisSeek` (MPRIS 2.2 bounds + 1µs rounding tolerance)
 *   - `handleMprisSeekControl` (executable dispatch + browser/external gating)
 *   - `createMprisPositionSync` (anchor-only state/metadata pushes + drift re-anchor)
 *   - Wiring checks against `src/renderer/app.js` and `src/renderer/components/playbar.js`
 */

'use strict';

const {
  playbackDurationSeconds,
  resolveMprisSeek,
  handleMprisSeekControl,
  MPRIS_DRIFT_THRESHOLD_SECONDS,
  createMprisPositionSync,
} = require('../../src/renderer/lib/playback-helpers');
const { secondsToMicros, microsToSeconds } = require('../../mpris-player');
const app = require('../helpers/renderer-source').appWithPages();

describe('playbackDurationSeconds', () => {
  test('prefers duration (seconds), falls back to length (ms), and rejects non-finite/negative values', () => {
    expect(playbackDurationSeconds(null, { duration: 205 })).toBe(205);
    expect(playbackDurationSeconds(null, { duration: 0, length: 205_400 })).toBe(205);
    expect(playbackDurationSeconds(null, { length: 180_000 })).toBe(180);
    expect(playbackDurationSeconds(null, { duration: -5, length: 180_000 })).toBe(180);
    expect(playbackDurationSeconds(null, { duration: Infinity })).toBe(0);
    expect(playbackDurationSeconds(null, { duration: 0, length: 0 })).toBe(0);
    expect(playbackDurationSeconds(null, null)).toBe(0);
  });
});

describe('resolveMprisSeek', () => {
  describe('absolute SetPosition (action: "seek")', () => {
    test('accepts positions within [0, duration]', () => {
      expect(resolveMprisSeek({ action: 'seek', position: 0 }, { position: 30, duration: 200 }))
        .toEqual({ type: 'seek', position: 0 });
      expect(resolveMprisSeek({ action: 'seek', position: 75.5 }, { position: 30, duration: 200 }))
        .toEqual({ type: 'seek', position: 75.5 });
      expect(resolveMprisSeek({ action: 'seek', position: 200 }, { position: 30, duration: 200 }))
        .toEqual({ type: 'seek', position: 200 });
    });

    test('ignores negative, out-of-range, or non-finite positions', () => {
      expect(resolveMprisSeek({ action: 'seek', position: -1 }, { position: 30, duration: 200 })).toBeNull();
      expect(resolveMprisSeek({ action: 'seek', position: 200.1 }, { position: 30, duration: 200 })).toBeNull();
      expect(resolveMprisSeek({ action: 'seek', position: NaN }, { position: 30, duration: 200 })).toBeNull();
      expect(resolveMprisSeek({ action: 'seek', position: Infinity }, { position: 30, duration: 200 })).toBeNull();
    });

    test('allows non-negative positions when track duration is unknown (0)', () => {
      expect(resolveMprisSeek({ action: 'seek', position: 42 }, { position: 10, duration: 0 }))
        .toEqual({ type: 'seek', position: 42 });
    });

    test('accepts exact-end SetPosition(trackId, mpris:length) after microsecond rounding on fractional durations', () => {
      const fractionalDuration = 200.1234567;
      const advertisedMicros = secondsToMicros(fractionalDuration); // 200_123_457 (rounds up by 0.3µs)
      const roundTrippedSec = microsToSeconds(advertisedMicros);    // 200.123457 > fractionalDuration
      expect(roundTrippedSec).toBeGreaterThan(fractionalDuration);
      expect(resolveMprisSeek({ action: 'seek', position: roundTrippedSec }, { position: 10, duration: fractionalDuration }))
        .toEqual({ type: 'seek', position: fractionalDuration });
      // Genuinely past the end (> 1µs over) is still dropped
      expect(resolveMprisSeek({ action: 'seek', position: fractionalDuration + 0.01 }, { position: 10, duration: fractionalDuration }))
        .toBeNull();
    });
  });

  describe('relative Seek (action: "seek-relative")', () => {
    test('seeks forward and backward from current position', () => {
      expect(resolveMprisSeek({ action: 'seek-relative', delta: 10 }, { position: 30, duration: 200 }))
        .toEqual({ type: 'seek', position: 40 });
      expect(resolveMprisSeek({ action: 'seek-relative', delta: -15 }, { position: 30, duration: 200 }))
        .toEqual({ type: 'seek', position: 15 });
      expect(resolveMprisSeek({ action: 'seek-relative', delta: 0 }, { position: 30, duration: 200 }))
        .toEqual({ type: 'seek', position: 30 });
    });

    test('clamps seeks before start of track to 0', () => {
      expect(resolveMprisSeek({ action: 'seek-relative', delta: -50 }, { position: 12, duration: 200 }))
        .toEqual({ type: 'seek', position: 0 });
    });

    test('acts like Next when seeking strictly beyond a known duration', () => {
      expect(resolveMprisSeek({ action: 'seek-relative', delta: 10 }, { position: 195, duration: 200 }))
        .toEqual({ type: 'next' });
      // Seeking to exact duration stays a seek rather than skipping
      expect(resolveMprisSeek({ action: 'seek-relative', delta: 5 }, { position: 195, duration: 200 }))
        .toEqual({ type: 'seek', position: 200 });
    });

    test('does not skip to Next when duration is unknown (0)', () => {
      expect(resolveMprisSeek({ action: 'seek-relative', delta: 30 }, { position: 10, duration: 0 }))
        .toEqual({ type: 'seek', position: 40 });
    });

    test('ignores non-finite deltas and treats missing/negative base position as 0', () => {
      expect(resolveMprisSeek({ action: 'seek-relative', delta: NaN }, { position: 30, duration: 200 })).toBeNull();
      expect(resolveMprisSeek({ action: 'seek-relative', delta: 10 }, { position: -5, duration: 200 }))
        .toEqual({ type: 'seek', position: 10 });
    });
  });

  test('returns null for unknown or missing events', () => {
    expect(resolveMprisSeek(null)).toBeNull();
    expect(resolveMprisSeek({ action: 'play' })).toBeNull();
  });
});

describe('handleMprisSeekControl', () => {
  test('dispatches absolute and relative seeks and calls syncPosition immediately', () => {
    const seek = jest.fn();
    const next = jest.fn();
    const syncPosition = jest.fn();
    const track = { id: 't1', duration: 200 };

    expect(handleMprisSeekControl(
      { action: 'seek', position: 45 },
      { track, position: 10, seek, next, syncPosition }
    )).toBe(true);
    expect(seek).toHaveBeenCalledWith(45);
    expect(syncPosition).toHaveBeenCalledWith(45);
    expect(next).not.toHaveBeenCalled();

    expect(handleMprisSeekControl(
      { action: 'seek-relative', delta: -20 },
      { track, position: 15, seek, next, syncPosition }
    )).toBe(true);
    expect(seek).toHaveBeenLastCalledWith(0);
    expect(syncPosition).toHaveBeenLastCalledWith(0);
  });

  test('advances via next when relative seek exceeds track length (including ms length fallback)', () => {
    const seek = jest.fn();
    const next = jest.fn();
    const syncPosition = jest.fn();

    expect(handleMprisSeekControl(
      { action: 'seek-relative', delta: 20 },
      { track: { id: 't1', length: 180_000 }, position: 170, seek, next, syncPosition }
    )).toBe(true);
    expect(next).toHaveBeenCalledTimes(1);
    expect(seek).not.toHaveBeenCalled();
    expect(syncPosition).not.toHaveBeenCalled();
  });

  test('refuses seeks during browserPlaybackActive, isExternalPlayback, or when no track/seek handler exists', () => {
    const seek = jest.fn();
    const next = jest.fn();
    const syncPosition = jest.fn();
    const track = { id: 't1', duration: 200 };

    expect(handleMprisSeekControl(
      { action: 'seek', position: 30 },
      { track, browserPlaybackActive: true, seek, next, syncPosition }
    )).toBe(false);
    expect(handleMprisSeekControl(
      { action: 'seek', position: 30 },
      { track, isExternalPlayback: true, seek, next, syncPosition }
    )).toBe(false);
    expect(handleMprisSeekControl(
      { action: 'seek-relative', delta: 10 },
      { track, isExternalPlayback: true, position: 195, seek, next, syncPosition }
    )).toBe(false);
    expect(handleMprisSeekControl(
      { action: 'seek', position: 30 },
      { track: null, seek, next, syncPosition }
    )).toBe(false);
    expect(handleMprisSeekControl(
      { action: 'seek', position: 30 },
      { track, seek: null, next, syncPosition }
    )).toBe(false);

    expect(seek).not.toHaveBeenCalled();
    expect(next).not.toHaveBeenCalled();
    expect(syncPosition).not.toHaveBeenCalled();
  });
});

describe('createMprisPositionSync', () => {
  test('anchors silently ({ emitSeeked: false }) on play/pause and same-track metadata churn', () => {
    let clock = 10_000;
    const pushes = [];
    const sync = createMprisPositionSync({
      pushPosition: (pos, opts) => pushes.push({ pos, opts }),
      now: () => clock,
    });
    const track = { id: 't1', duration: 200 };

    sync.onTrackChange(track);
    sync.onPlaybackStateChange({ track, isPlaying: true, position: 0 });
    expect(pushes).toEqual([{ pos: 0, opts: { emitSeeked: false } }]);

    // Cover/sources backfill (same track id, new object) refreshes anchor without Seeked
    clock += 5_000;
    const updatedTrack = { id: 't1', duration: 200, albumArt: 'https://example.com/a.jpg' };
    sync.onTrackChange(updatedTrack);
    sync.onPlaybackStateChange({ track: updatedTrack, isPlaying: true, position: 5 });
    expect(pushes).toEqual([
      { pos: 0, opts: { emitSeeked: false } },
      { pos: 5, opts: { emitSeeked: false } },
    ]);

    // Pause anchors silently without Seeked
    clock += 10_000;
    sync.onPlaybackStateChange({ track: updatedTrack, isPlaying: false, position: 15 });
    expect(pushes).toHaveLength(3);
    expect(pushes[2]).toEqual({ pos: 15, opts: { emitSeeked: false } });
  });

  test('ignores normal playback jitter and re-anchors with Seeked once after a buffer stall', () => {
    let clock = 10_000;
    const pushes = [];
    const sync = createMprisPositionSync({
      pushPosition: (pos, opts) => pushes.push({ pos, opts }),
      now: () => clock,
    });
    const track = { id: 't1', duration: 200 };

    sync.onTrackChange(track);
    sync.onPlaybackStateChange({ track, isPlaying: true, position: 0 });
    pushes.length = 0;

    // Steady playback within threshold (< 2s): zero IPC
    clock += 5_000;
    expect(sync.onProgressTick({ track, position: 5.1, isPlaying: true })).toBe(false);
    clock += 5_000;
    expect(sync.onProgressTick({ track, position: 9.8, isPlaying: true })).toBe(false);
    expect(pushes).toEqual([]);

    // 8-second buffer stall: wall clock reaches 18s while stream resumes at 10.2s
    clock += 8_000;
    expect(MPRIS_DRIFT_THRESHOLD_SECONDS).toBe(2);
    expect(sync.onProgressTick({ track, position: 10.2, isPlaying: true })).toBe(true);
    expect(pushes).toEqual([{ pos: 10.2, opts: { emitSeeked: true } }]);

    // Subsequent steady playback from the new anchor produces zero IPC
    clock += 4_000;
    expect(sync.onProgressTick({ track, position: 14.2, isPlaying: true })).toBe(false);
    expect(pushes).toHaveLength(1);
  });

  test('catches external Spotify Connect seek while playing or paused', () => {
    let clock = 1_000;
    const pushes = [];
    const sync = createMprisPositionSync({
      pushPosition: (pos, opts) => pushes.push({ pos, opts }),
      now: () => clock,
    });
    const track = { id: 'sp-1', duration: 240 };

    sync.onTrackChange(track);
    sync.onPlaybackStateChange({ track, isPlaying: true, position: 20 });
    pushes.length = 0;

    // Phone seeks forward to 110s while playing
    clock += 5_000;
    expect(sync.onProgressTick({ track, position: 110, isPlaying: true })).toBe(true);
    expect(pushes).toEqual([{ pos: 110, opts: { emitSeeked: true } }]);

    // Phone seeks backward to 30s while paused
    sync.onPlaybackStateChange({ track, isPlaying: false, position: 110 });
    expect(sync.onProgressTick({ track, position: 30, isPlaying: false })).toBe(true);
    expect(pushes[pushes.length - 1]).toEqual({ pos: 30, opts: { emitSeeked: true } });
  });

  test('ignores ticks while seeking, loading, blocked, mismatched track, or clamped at track end', () => {
    let clock = 1_000;
    const pushes = [];
    const sync = createMprisPositionSync({
      pushPosition: (pos, opts) => pushes.push({ pos, opts }),
      now: () => clock,
    });
    const track = { id: 't1', duration: 100 };

    sync.onTrackChange(track);
    sync.onPlaybackStateChange({ track, isPlaying: true, position: 95 });
    pushes.length = 0;

    clock += 10_000;
    // Gated states never emit
    expect(sync.onProgressTick({ track, position: 10, isPlaying: true, seeking: true })).toBe(false);
    expect(sync.onProgressTick({ track, position: 10, isPlaying: true, loading: true })).toBe(false);
    expect(sync.onProgressTick({ track, position: 10, isPlaying: true, blocked: true })).toBe(false);
    expect(sync.onProgressTick({ track: { id: 'other', duration: 100 }, position: 0, isPlaying: true })).toBe(false);

    // At track end: expected clamps to 100, actual 100 -> 0 drift -> no spurious Seeked
    expect(sync.onProgressTick({ track, position: 100, isPlaying: true })).toBe(false);
    expect(pushes).toEqual([]);
  });

  test('ignores ticks when isPlaying transitioned before onPlaybackStateChange flushes (no spurious Seeked on pause)', () => {
    let clock = 10_000;
    const pushes = [];
    const sync = createMprisPositionSync({
      pushPosition: (pos, opts) => pushes.push({ pos, opts }),
      now: () => clock,
    });
    const track = { id: 't1', duration: 200 };

    sync.onTrackChange(track);
    sync.onPlaybackStateChange({ track, isPlaying: true, position: 0 });
    pushes.length = 0;

    // 30s into playback, pause sets isPlayingRef.current = false synchronously
    // before React commits onPlaybackStateChange({ isPlaying: false }).
    clock += 30_000;
    expect(sync.onProgressTick({ track, position: 30, isPlaying: false })).toBe(false);
    expect(pushes).toEqual([]);

    // Once onPlaybackStateChange flushes, it anchors silently without Seeked.
    sync.onPlaybackStateChange({ track, isPlaying: false, position: 30 });
    expect(pushes).toEqual([{ pos: 30, opts: { emitSeeked: false } }]);
  });

  test('explicit seek updates anchor and emits Seeked', () => {
    let clock = 1_000;
    const pushes = [];
    const sync = createMprisPositionSync({
      pushPosition: (pos, opts) => pushes.push({ pos, opts }),
      now: () => clock,
    });
    const track = { id: 't1', duration: 200 };

    sync.onTrackChange(track);
    sync.onPlaybackStateChange({ track, isPlaying: true, position: 10 });
    pushes.length = 0;

    sync.onExplicitSeek(80);
    expect(pushes).toEqual([{ pos: 80, opts: { emitSeeked: true } }]);

    // Clock advances from 80s with no drift re-anchor
    clock += 5_000;
    expect(sync.onProgressTick({ track, position: 85, isPlaying: true })).toBe(false);
  });
});

describe('MPRIS wiring in renderer', () => {
  test('mpris.onControl delegates seek/seek-relative to handleMprisSeekControl with external playback gated', () => {
    const start = app.indexOf("case 'seek':");
    const end = app.indexOf("case 'set-shuffle':", start);
    expect(start).toBeGreaterThan(-1);
    const block = app.slice(start, end);

    expect(block).toMatch(/handleMprisSeekControl\(event,/);
    expect(block).toMatch(/browserPlaybackActive: browserPlaybackActiveRef\.current/);
    expect(block).toMatch(/isExternalPlayback: isExternalPlaybackRef\.current/);
    expect(block).toMatch(/mprisSeekPendingRef\.current = true;/);
    expect(block).toMatch(/mprisPositionSyncRef\.current\.onExplicitSeek\(pos\)/);
  });

  test('mpris.updateTrack advertises canSeek gated on both browserPlaybackActive and isExternalPlayback and reuses playbackDurationSeconds', () => {
    const start = app.indexOf('window.electron.mpris.updateTrack({');
    const end = app.indexOf('}, [currentTrack, browserPlaybackActive, isExternalPlayback]);', start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const block = app.slice(start, end);

    expect(block).toMatch(/duration: playbackDurationSeconds\(null, currentTrack\)/);
    expect(block).toMatch(/canSeek: !browserPlaybackActive && !isExternalPlayback/);
  });

  test('handleSeek and playbar both gate seeking on browserPlaybackActive || isExternalPlayback', () => {
    const start = app.indexOf('const handleSeek = useCallback(async (newPosition) => {');
    const end = app.indexOf('handleSeekRef.current = handleSeek;', start);
    expect(start).toBeGreaterThan(-1);
    const block = app.slice(start, end);

    expect(block).toMatch(/if \(browserPlaybackActive \|\| isExternalPlayback \|\| !currentTrack\) return;/);
    expect(block).toMatch(/const fromMpris = mprisSeekPendingRef\.current;\s*mprisSeekPendingRef\.current = false;/);
    expect(block).toMatch(/mprisPositionSyncRef\.current\.onExplicitSeek\(settledPos\);/);
    expect(app).toMatch(/const isSeekDisabled = !currentTrack \|\| browserPlaybackActive \|\| isExternalPlayback;/);
  });
});
