/**
 * pickResolveAnswer: which track, if any, a plug-in's `resolve` answer is.
 *
 * A plug-in is moving from returning one track to returning its service's
 * results as an unfiltered list (parachord#1258, step 2), so both shapes arrive
 * on the same call. Every path that resolves a named track goes through this
 * one function: the pick then lives in one place instead of being re-decided
 * per call site.
 */

const fs = require('fs');
const path = require('path');
const { pickResolveAnswer } = require('../../sync-providers/resolve-answer');

const ROOT = path.join(__dirname, '..', '..');

describe('pickResolveAnswer', () => {
  const studio = { artist: 'Katatonia', title: 'Leaders', album: 'The Great Cold Distance' };
  const live = { artist: 'Katatonia', title: 'Leaders', album: 'Live Consternation' };
  const target = { artist: 'Katatonia', title: 'Leaders', album: 'The Great Cold Distance' };

  describe('a list (a plug-in that stopped picking)', () => {
    test('is ranked with the shared matcher, album included', () => {
      expect(pickResolveAnswer([live, studio], target)).toBe(studio);
    });

    test('the plug-in order is the tie-break among hits the matcher cannot separate', () => {
      const a = { artist: 'Katatonia', title: 'Leaders', album: 'X' };
      const b = { artist: 'Katatonia', title: 'Leaders', album: 'Y' };
      expect(pickResolveAnswer([b, a], target)).toBe(b);
    });

    test('a list holding nothing that is the track is a miss', () => {
      expect(pickResolveAnswer([{ artist: 'Someone', title: 'Leaders' }], target)).toBeNull();
      expect(pickResolveAnswer([], target)).toBeNull();
    });

    test('ids a service supplies decide before the names do', () => {
      const byMbid = { artist: 'Katatonia', title: 'Leaders', album: 'Live Consternation', mbid: 'abc-123' };
      expect(pickResolveAnswer([studio, byMbid], { ...target, mbid: 'abc-123' })).toBe(byMbid);
    });
  });

  describe('a single track (a plug-in that picked itself)', () => {
    test('is gated exactly as before: the platform rule has the last word', () => {
      expect(pickResolveAnswer(studio, target)).toBe(studio);
      expect(pickResolveAnswer({ artist: 'Someone', title: 'Leaders' }, target)).toBeNull();
      expect(pickResolveAnswer({ artist: 'Katatonia', title: 'Leaders (Live)', album: 'Live Consternation' }, target))
        .toEqual({ artist: 'Katatonia', title: 'Leaders (Live)', album: 'Live Consternation' });
    });

    test('is not refused for its album alone', () => {
      expect(pickResolveAnswer(live, target)).toBe(live);
    });
  });

  describe('nothing at all', () => {
    test('null, undefined and a non-track shape are a miss, never a throw', () => {
      expect(pickResolveAnswer(null, target)).toBeNull();
      expect(pickResolveAnswer(undefined, target)).toBeNull();
      expect(pickResolveAnswer('a track name', target)).toBeNull();
      expect(pickResolveAnswer(undefined, undefined)).toBeNull();
    });
  });

  // The invariant this module exists for: no play path scores whatever a
  // plug-in happened to hand back. A new `resolver.resolve(` call has to go
  // through the helper, or a list comes back and is validated as one object.
  test('every resolve call on a renderer path is wrapped in the helper', () => {
    const files = [
      path.join(ROOT, 'src/renderer/app.js'),
      path.join(ROOT, 'src/renderer/hooks/use-playback-engine.js'),
    ];
    const unwrapped = [];
    for (const file of files) {
      const lines = fs.readFileSync(file, 'utf8').split('\n');
      lines.forEach((line, i) => {
        if (!/resolver\.resolve\(/.test(line)) return;
        // The call may sit inside the helper's arguments (app.js) or be
        // assigned first and handed over on the next line (the engine).
        const around = lines.slice(Math.max(0, i - 4), i + 5).join('\n');
        if (!/pickResolveAnswer\(/.test(around)) {
          unwrapped.push(`${path.relative(ROOT, file)}:${i + 1}: ${line.trim()}`);
        }
      });
    }
    expect(unwrapped).toEqual([]);
  });
});
