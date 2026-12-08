/**
 * #1761: with shuffle on, a Play with no track picked (a playlist card, an
 * album's Play, an artist's or a listener's top tracks) started on the list's
 * first track every time, because each Play handler split off tracks[0]
 * before setQueueWithContext shuffled the rest. Every such Play goes through
 * the queue hook's playTrackCollection, which picks a random start when
 * shuffle is on. Collection Station shuffles its own list first and keeps its
 * own path.
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const componentsDir = path.join(ROOT, 'src', 'renderer', 'components');
const files = {
  'src/renderer/app.js': read('src/renderer/app.js'),
  ...Object.fromEntries(fs.readdirSync(componentsDir)
    .filter(f => f.endsWith('.js'))
    .map(f => [`src/renderer/components/${f}`, read(`src/renderer/components/${f}`)])),
};

describe('a Play with no track picked respects shuffle (#1761)', () => {
  test('no Play handler splits off the first track and shuffles only the rest', () => {
    const offenders = [];
    for (const [file, src] of Object.entries(files)) {
      const re = /setQueueWithContext\(([^,()]+), [^()]*?, true\)/g;
      let m;
      while ((m = re.exec(src))) {
        // Collection Station shuffles the whole list itself, then plays shuffled[0].
        const before = src.slice(Math.max(0, m.index - 600), m.index);
        if (/const remainingTracks = shuffled\.slice\(1\);/.test(before)) continue;
        offenders.push(`${file}: ${m[0]}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  test('the Play paths named in the issue use playTrackCollection', () => {
    const app = files['src/renderer/app.js'];
    const body = (marker, len = 1600) => {
      const i = app.indexOf(marker);
      expect(i).toBeGreaterThan(-1);
      return app.slice(i, i + len);
    };
    expect(body('const playListenerTopTracks = async')).toContain('playTrackCollection(tracks, context)');
    expect(body('const playlistCardActions = (playlist) => ({', 700)).toContain('playTrackCollection(tracks, context)');
    expect(body('const playArtistTopTracks = async')).toContain('playTrackCollection(tracks, context)');
  });

  test('artist top tracks resolves the track that actually starts as the playing one', () => {
    const app = files['src/renderer/app.js'];
    const i = app.indexOf('const playArtistTopTracks = async');
    const fn = app.slice(i, app.indexOf('\n  };', i));
    expect(fn).toMatch(/const start = playTrackCollection\(tracks, context\);/);
    expect(fn).toMatch(/resolveTopTracks\(startFirst\(tracks, start\), name, \{ includeFirst: false \}\)/);
  });
});
