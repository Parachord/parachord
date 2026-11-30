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
    test('passes the platform gate', () => {
      expect(pickResolveAnswer(studio, target)).toBe(studio);
      expect(pickResolveAnswer({ artist: 'Someone', title: 'Leaders' }, target)).toBeNull();
      expect(pickResolveAnswer({ artist: 'Katatonia', title: 'Leaders (Live)', album: 'Live Consternation' }, target))
        .toEqual({ artist: 'Katatonia', title: 'Leaders (Live)', album: 'Live Consternation' });
    });

    test('keeps the identity tier: the same ISRC or recording MBID is the same recording', () => {
      // A self-hosted rip tagged "Various Artists / Track 1" scores 1.0 in
      // calculateConfidence when the ids agree, whatever the names say, and a
      // single-track answer must not be dropped below that.
      const rip = { artist: 'Various Artists', title: 'Track 1', isrc: 'USRC17607839' };
      expect(pickResolveAnswer(rip, { ...target, isrc: 'usrc17607839' })).toBe(rip);
      const byMbid = { artist: 'Katatonia', title: 'Leaders (Live)', album: 'Live Consternation', recordingMbid: 'abc-123' };
      expect(pickResolveAnswer(byMbid, { ...target, mbid: 'abc-123' })).toBe(byMbid);
    });

    test('is not refused for its album alone', () => {
      expect(pickResolveAnswer(live, target)).toBe(live);
    });

    test('a single track and a one-item list answer the same', () => {
      expect(pickResolveAnswer(studio, target)).toBe(pickResolveAnswer([studio], target));
      expect(pickResolveAnswer({ artist: 'Someone', title: 'Leaders' }, target))
        .toBe(pickResolveAnswer([{ artist: 'Someone', title: 'Leaders' }], target));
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
  // plug-in happened to hand back. A new resolve call on a renderer path has to
  // go through the helper, or a list comes back and is handled as one object.
  test('every resolve call on a renderer path is wrapped in the helper', () => {
    const files = [];
    for (const dir of ['src/renderer', 'tools']) {
      const walk = (d) => {
        for (const entry of fs.readdirSync(path.join(ROOT, d), { withFileTypes: true })) {
          const rel = path.join(d, entry.name);
          if (entry.isDirectory()) walk(rel);
          else if (/\.js$/.test(entry.name)) files.push(path.join(ROOT, rel));
        }
      };
      walk(dir);
    }
    const CALL = /(?:\b(resolver|plugin|prov|res)\.resolve|\[(?:'|")resolve(?:'|")\])\(/;
    const unwrapped = [];
    for (const file of files) {
      const lines = fs.readFileSync(file, 'utf8').split('\n');
      lines.forEach((line, i) => {
        if (!CALL.test(line) || /^\s*\*/.test(line)) return;
        // The call may sit inside the helper's arguments (app.js) or be
        // assigned first and handed over on the next line (the engine).
        const around = lines.slice(Math.max(0, i - 6), i + 7).join('\n');
        if (!/pickResolveAnswer\(/.test(around)) {
          unwrapped.push(`${path.relative(ROOT, file)}:${i + 1}: ${line.trim()}`);
        }
      });
    }
    expect(unwrapped).toEqual([]);
  });

  // One wrapper serves one call: a second resolve added inside the same block
  // would otherwise ride on its neighbour's helper call.
  test('the renderer holds at least one helper call per resolve call', () => {
    const count = (file, re) => (fs.readFileSync(path.join(ROOT, file), 'utf8').match(re) || []).length;
    const files = ['src/renderer/app.js', 'src/renderer/hooks/use-playback-engine.js'];
    for (const file of files) {
      expect({ file, helpers: count(file, /pickResolveAnswer\(/g) })
        .toEqual(expect.objectContaining({ file }));
      expect(count(file, /pickResolveAnswer\(/g)).toBeGreaterThanOrEqual(count(file, /\bresolver\.resolve\(/g));
    }
  });
});
