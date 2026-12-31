/**
 * MPRIS seek handling in the renderer: pure MPRIS 2.2 bounds/advance helper
 * (`resolveMprisSeek`) and source-wiring checks against `src/renderer/app.js`.
 */

'use strict';

const { resolveMprisSeek, trackDurationSeconds } = require('../../src/renderer/lib/playback-helpers');
const { secondsToMicros, microsToSeconds } = require('../../mpris-player');
const app = require('../helpers/renderer-source').appWithPages();

describe('trackDurationSeconds', () => {
  test('prefers track.duration (seconds) and falls back to track.length (ms)', () => {
    expect(trackDurationSeconds({ duration: 205 })).toBe(205);
    expect(trackDurationSeconds({ duration: 0, length: 205_400 })).toBe(205);
    expect(trackDurationSeconds({ length: 180_000 })).toBe(180);
    expect(trackDurationSeconds({ duration: 0, length: 0 })).toBe(0);
    expect(trackDurationSeconds(null)).toBe(0);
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

describe('MPRIS seek wiring in src/renderer/app.js', () => {
  test('mpris.onControl routes seek and seek-relative through resolveMprisSeek and handleSeekRef', () => {
    const start = app.indexOf("case 'seek':");
    const end = app.indexOf("case 'set-shuffle':", start);
    expect(start).toBeGreaterThan(-1);
    const block = app.slice(start, end);

    expect(block).toMatch(/if \(!track \|\| browserPlaybackActiveRef\.current \|\| !handleSeekRef\.current\) break;/);
    expect(block).toMatch(/resolveMprisSeek\(event,/);
    expect(block).toMatch(/if \(plan\.type === 'next'\)/);
    expect(block).toMatch(/handleNextRef\.current\(\)/);
    expect(block).toMatch(/mprisSeekPendingRef\.current = true;/);
    expect(block).toMatch(/handleSeekRef\.current\(plan\.position\);/);
    expect(block).toMatch(/window\.electron\.mpris\.updatePosition\?\.\(plan\.position\)/);
  });

  test('mpris.updateTrack advertises canSeek based on browserPlaybackActive', () => {
    const start = app.indexOf('window.electron.mpris.updateTrack({');
    const end = app.indexOf('}, [currentTrack, browserPlaybackActive]);', start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const block = app.slice(start, end);
    expect(block).toMatch(/canSeek: !browserPlaybackActive/);
  });

  test('handleSeek skips the 1s MPRIS settle re-push when originated from MPRIS', () => {
    const start = app.indexOf('const handleSeek = useCallback(async (newPosition) => {');
    const end = app.indexOf('handleSeekRef.current = handleSeek;', start);
    expect(start).toBeGreaterThan(-1);
    const block = app.slice(start, end);

    expect(block).toMatch(/const fromMpris = mprisSeekPendingRef\.current;\s*mprisSeekPendingRef\.current = false;/);
    expect(block).toMatch(/if \(!fromMpris && currentTrackRef\.current === currentTrack && window\.electron\?\.mpris\?\.updatePosition\)/);
  });
});
