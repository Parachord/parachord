/**
 * usePlaybackQueue Node render probe — the guard for the queue hook's
 * destructure contract (Track 2b slice 2, parachord#1098).
 *
 * Same discipline as use-volume.test.js's probe: the names are derived
 * from src/renderer/app.js's actual usePlaybackQueue destructure (an
 * indent-anchored source scan), NOT a hand-kept list — a hook return that
 * forgets a name silently binds undefined in the bundle (the #1061
 * class), and app.js never executes under jest, so this probe is the only
 * gate. Render is via react-dom/server: the module must load and render
 * through a function component under plain Node; stateful behavior
 * (toggle/addition flows) is out of scope here — setState on a server-
 * rendered component is a no-op, and the suite's effect-bearing tests
 * live in the maintainer's live verification.
 */

const fs = require('fs');
const path = require('path');

const { usePlaybackQueue } = require('../../src/renderer/hooks/use-playback-queue.js');

// Position-based derivation (same reasoning as use-volume.test.js': forward
// regex matching between 'const {' and '} = usePlaybackQueue({' would
// capture whichever sibling destructure sits between them).
function destructureKeysFrom(src, marker) {
  const closeIdx = src.indexOf(marker);
  if (closeIdx === -1) {
    throw new Error(marker + ' not found — the hook call moved or changed shape');
  }
  const openIdx = src.lastIndexOf('\n  const {\n', closeIdx);
  if (openIdx === -1) {
    throw new Error(marker + ' opening not found');
  }
  return src
    .slice(openIdx + '\n  const {\n'.length, closeIdx)
    .split(',')
    .map((s) => s.trim())
    .filter((s) => /^\w+(\s+as\s+\w+)?$/.test(s))
    .map((s) => s.split(/\s+as\s+/).pop());
}

const appSrc = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'renderer', 'app.js'), 'utf8');
const EXPECTED_KEYS = destructureKeysFrom(appSrc, '  } = queueDomain;');
// Guard direction note (review nit): this checks hook-returns-everything-
// destructure-expects — the direction that turned React module-scope
// destructures into runtime #130s. A name dropped from the app.js
// destructure shrinks the derived list, passes silently, and the runtime
// caller ReferenceErrors — caught by the maintainer's live audit instead,
// since the legacy tier carries no no-undef. Same accepted trade-off as the
// useVolume probe; tightening it means parsing call sites, not worth it.

describe('usePlaybackQueue (Node render probe)', () => {
  test('module loads under plain Node and returns every name app.js destructures', () => {
    expect(EXPECTED_KEYS.length).toBeGreaterThan(15);

    global.React = require('react');
    global.ReactDOM = require('react-dom');
    const ReactDOMServer = require('react-dom/server');

    const ref = () => ({ current: null });
    const Probe = () => {
      const out = usePlaybackQueue({
        cacheLoaded: false,
        rememberQueue: false,
        handlePlayRef: ref(),
        enrichTracksWithMbidsRef: ref(),
      });
      for (const key of EXPECTED_KEYS) {
        if (out[key] === undefined) throw new Error('usePlaybackQueue did not return "' + key + '"');
      }
      // Sanity: the queue starts empty + unshuffled, animation idle.
      if (out.currentQueue.length !== 0) throw new Error('currentQueue did not initialize to []');
      if (out.queueAnimating !== false) throw new Error('queueAnimating did not initialize to false');
      return out.currentQueue.length;
    };

    expect(() => ReactDOMServer.renderToStaticMarkup(global.React.createElement(Probe))).not.toThrow();
  });

  test('playTrackCollection safely no-ops on empty input', () => {
    global.React = require('react');
    const ReactDOMServer = require('react-dom/server');
    let out;
    const ref = () => ({ current: null });
    const Probe = () => {
      out = usePlaybackQueue({
        cacheLoaded: false,
        rememberQueue: false,
        handlePlayRef: ref(),
        enrichTracksWithMbidsRef: ref(),
      });
      return 0;
    };
    ReactDOMServer.renderToStaticMarkup(global.React.createElement(Probe));
    expect(() => {
      out.playTrackCollection(null);
      out.playTrackCollection([]);
    }).not.toThrow();
  });

  // #1761: a Play with no track picked starts on a random track when shuffle
  // is on, and every other track (the ones before it included) is queued.
  describe('playTrackCollection with shuffle on (#1761)', () => {
    const tracks = ['a', 'b', 'c', 'd', 'e'].map(id => ({ id, title: id }));
    let out;
    let played;
    let randomSpy;
    const render = () => {
      global.React = require('react');
      const ReactDOMServer = require('react-dom/server');
      played = [];
      const Probe = () => {
        out = usePlaybackQueue({
          cacheLoaded: false,
          rememberQueue: false,
          handlePlayRef: { current: (t) => { played.push(t); } },
          enrichTracksWithMbidsRef: { current: null },
        });
        return 0;
      };
      ReactDOMServer.renderToStaticMarkup(global.React.createElement(Probe));
    };
    afterEach(() => { if (randomSpy) randomSpy.mockRestore(); randomSpy = null; });

    test('starts on the randomly picked track, not the first', () => {
      render();
      out.shuffleModeRef.current = true;
      // 0.5 * 5 tracks → index 2 ('c'), for the start; the queue's own shuffle draws too.
      randomSpy = jest.spyOn(Math, 'random').mockReturnValue(0.5);
      const start = out.playTrackCollection(tracks, { type: 'playlist', name: 'P' });
      expect(played).toHaveLength(1);
      expect(played[0].id).toBe('c');
      expect(played[0]._playbackContext).toEqual({ type: 'playlist', name: 'P' });
      expect(start).toBe(2);
    });

    test('keeps every other track, in the list order, to restore when shuffle goes off', () => {
      render();
      out.shuffleModeRef.current = true;
      randomSpy = jest.spyOn(Math, 'random').mockReturnValue(0.5);
      out.playTrackCollection(tracks, { type: 'playlist', name: 'P' });
      // Not "everything after track 1": that held the playing track and lost 'a'.
      expect(out.originalQueueRef.current.map(t => t.id)).toEqual(['a', 'b', 'd', 'e']);
    });

    test('with shuffle off it plays the first track and leaves the order alone', () => {
      render();
      out.shuffleModeRef.current = false;
      const start = out.playTrackCollection(tracks, { type: 'album', name: 'A' });
      expect(played[0].id).toBe('a');
      expect(start).toBe(0);
      expect(out.originalQueueRef.current).toBeNull();
    });

    // #1768: Jump back in's Play on something you started picks up where
    // you left off.
    test('resume, shuffle off: starts at the resume point', () => {
      render();
      out.shuffleModeRef.current = false;
      out.playTrackCollection(tracks, { type: 'album', name: 'A' }, { resume: { resumeKey: 'c', played: ['a', 'b'] } });
      expect(played[0].id).toBe('c');
    });

    test('resume, shuffle on: picks only from the tracks not yet played', () => {
      render();
      out.shuffleModeRef.current = true;
      randomSpy = jest.spyOn(Math, 'random').mockReturnValue(0);
      out.playTrackCollection(tracks, { type: 'album', name: 'A' }, { resume: { resumeKey: 'e', played: ['a', 'c', 'd'] } });
      expect(['b', 'e']).toContain(played[0].id);
      expect(out.originalQueueRef.current.map(t => t.id).sort()).toEqual(['b', 'e'].filter(id => id !== played[0].id));
    });
  });
});
