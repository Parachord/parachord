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
  // plug-in happened to hand back, and none skips the plug-in's confirm step.
  // resolveAndPick is the one place that calls a plug-in's `resolve`, so a
  // renderer path never does it itself.
  test('no renderer path calls a plug-in\'s resolve itself: they all go through resolveAndPick', () => {
    const files = [];
    for (const dir of ['src/renderer', 'tools']) {
      const walk = (d) => {
        for (const entry of fs.readdirSync(path.join(ROOT, d), { withFileTypes: true })) {
          const rel = path.join(d, entry.name);
          if (entry.isDirectory()) walk(rel);
          else if (/\.js$/.test(entry.name) && !/\.generated\.js$/.test(entry.name)) files.push(path.join(ROOT, rel));
        }
      };
      walk(dir);
    }
    // Any `<receiver>.resolve(...)` — a short alias like `r.resolve(...)` would
    // slip past a name list — minus the receivers that are something else in the
    // renderer: a Promise, a deferred/job/waiter, a path, or a `*.current` ref.
    const CALL = /\b([\w$]+(?:\.[\w$]+)*)\.resolve\(|\[(?:'|")resolve(?:'|")\]\(/;
    const NOT_A_RESOLVER = /^(?:Promise|ask|job|waiter|w|path|deferred|_deferred)$/;
    const isOtherResolve = (receiver) => NOT_A_RESOLVER.test(receiver) || /\.current$/.test(receiver);
    const direct = [];
    let asked = 0;
    for (const file of files) {
      fs.readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
        if (/^\s*(?:\*|\/\/)/.test(line)) return;
        if (/await resolveAndPick\(/.test(line)) asked++;
        const hit = line.match(CALL);
        if (!hit || (hit[1] && isOtherResolve(hit[1]))) return;
        direct.push(`${path.relative(ROOT, file)}:${i + 1}: ${line.trim()}`);
      });
    }
    expect(direct).toEqual([]);
    // Every path that asked one when #1740 was built.
    expect(asked).toBeGreaterThanOrEqual(12);
  });

  // A pick from one plug-in's search is the app's pick too.
  test('a pick from one plug-in\'s own search is confirmed', () => {
    const unconfirmed = [];
    let seen = 0;
    for (const rel of ['src/renderer/app.js', 'src/renderer/hooks/use-playback-engine.js']) {
      const lines = fs.readFileSync(path.join(ROOT, rel), 'utf8').split('\n');
      lines.forEach((line, i) => {
        if (!/await resolver\.search\(/.test(line)) return;
        const block = lines.slice(i + 1, i + 5).join('\n');
        if (!/pickTrackMatch\(|findBestMatch\(/.test(block)) return;
        seen++;
        if (!/confirmPick\(/.test(block)) unconfirmed.push(`${rel}:${i + 1}`);
      });
    }
    expect(seen).toBe(3);
    expect(unconfirmed).toEqual([]);
  });

  test('the detector sees a short alias, and ignores another kind of resolve', () => {
    const CALL = /\b([\w$]+(?:\.[\w$]+)*)\.resolve\(|\[(?:'|")resolve(?:'|")\]\(/;
    const NOT_A_RESOLVER = /^(?:Promise|ask|job|waiter|w|path|deferred|_deferred)$/;
    const sees = (line) => {
      const hit = line.match(CALL);
      if (!hit) return false;
      if (hit[1] && (NOT_A_RESOLVER.test(hit[1]) || /\.current$/.test(hit[1]))) return false;
      return true;
    };
    expect(sees('const r = await conflict.resolve(artist, title, album, config);')).toBe(true);
    expect(sees("result = await resolver['resolve'](a, b, c, cfg);")).toBe(true);
    expect(sees('return Promise.resolve(null);')).toBe(false);
    expect(sees('const p = path.resolve(file);')).toBe(false);
    expect(sees('for (const w of waiters) w.resolve();')).toBe(false);
    expect(sees('playReadyRef.current.resolve();')).toBe(false);
  });
});
