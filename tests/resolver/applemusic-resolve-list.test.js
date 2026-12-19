/**
 * Apple Music 1.6.0 returns its search results, unfiltered (parachord#1258 step
 * 2, parachord#1739): the app picks, with the shared matcher. The plug-in used
 * to pick one with its own copy of the artist-credit rules.
 *
 * What it still owns is how to ask: one "artist + album" search serves every
 * track on an album for a minute, and the "artist + title" search runs only when
 * that list doesn't plainly hold the track on that album. When in doubt it asks,
 * and hands over both lists.
 */
const fs = require('fs');
const path = require('path');
const { ARTIST_CREDIT_VECTORS } = require('../helpers/artist-credit-vectors');
const { pickResolveAnswer } = require('../../sync-providers/resolve-answer');
const { calculateConfidence, MIN_CONFIDENCE_THRESHOLD } = require('../../sync-providers/confidence-scoring');

const axe = JSON.parse(fs.readFileSync(path.join(__dirname, '../../plugins/applemusic.axe'), 'utf8'));

// resolve the way resolver-loader.js builds it, over a stubbed search (a list of
// rows, or a function of the query) that records what it was asked.
function plugin(rows) {
  const fn = new Function('return ' + axe.implementation.resolve)();
  const queries = [];
  const self = {
    search: async (query) => {
      queries.push(query);
      return typeof rows === 'function' ? rows(query) : rows;
    },
  };
  return { queries, resolve: (artist, title, album = null) => fn.call(self, artist, title, album, {}) };
}

let nextId = 0;
const row = (artist, title, album = '', extra = {}) =>
  ({ id: `applemusic-${++nextId}`, artist, title, album, ...extra });
const pick = async (p, artist, title, album, ids = {}) =>
  pickResolveAnswer(await p.resolve(artist, title, album), { artist, title, album, ...ids });

beforeEach(() => {
  global.window = {};
  // The album cache expires on a 60s timer, which would hold jest open.
  jest.spyOn(global, 'setTimeout').mockImplementation(() => 0);
});
afterEach(() => {
  jest.restoreAllMocks();
  delete global.window;
});

describe('applemusic resolve hands its results to the app', () => {
  const LIVE = row('Katatonia', 'Leaders', 'Live Consternation');
  const STUDIO = row('Katatonia', 'Leaders', 'The Great Cold Distance');

  test('is the whole list, unfiltered, in the service’s order', async () => {
    const rows = [LIVE, row('A Tribute Band', 'Leaders'), row('Katatonia', 'Other Song'), STUDIO];
    expect(await plugin(rows).resolve('Katatonia', 'Leaders')).toEqual(rows);
  });

  test('no results is an empty list', async () => {
    expect(await plugin([]).resolve('Nobody', 'Nothing')).toEqual([]);
    expect(await plugin([]).resolve('Nobody', 'Nothing', 'No Album')).toEqual([]);
  });

  test('the app takes the album asked for, whatever came first', async () => {
    expect(await pick(plugin([LIVE, STUDIO]), 'Katatonia', 'Leaders', 'The Great Cold Distance')).toBe(STUDIO);
    expect(await pick(plugin([STUDIO, LIVE]), 'Katatonia', 'Leaders', 'Live Consternation')).toBe(LIVE);
  });

  test('a row’s ISRC settles it without the album', async () => {
    const byIsrc = { ...STUDIO, isrc: 'GBCQV0600012' };
    expect(await pick(plugin([LIVE, byIsrc]), 'Katatonia', 'Leaders', null, { isrc: 'gbcqv0600012' })).toBe(byIsrc);
  });

  test('a joint credit beats one of its names ranked above it', async () => {
    const joint = row('Erykah Badu, The Alchemist', 'Breezy');
    expect(await pick(plugin([row('Erykah Badu', 'Breezy'), joint]), 'Erykah Badu and The Alchemist', 'Breezy')).toBe(joint);
  });

  test('the requested title beats a shorter one the gate would also accept', async () => {
    const right = row('Artist', 'Stay With Me');
    expect(await pick(plugin([row('Artist', 'Stay'), right]), 'Artist', 'Stay With Me')).toBe(right);
  });

  test('only the wrong artist is no match', async () => {
    expect(await pick(plugin([row('Erykah Badu & Madlib', 'Breezy')]), 'Erykah Badu and The Alchemist', 'Breezy')).toBeNull();
  });

  // What the plug-in's own copy of the credit rules was held to, now the app's.
  test.each(ARTIST_CREDIT_VECTORS)(
    'behind a wrong result, %s / %s takes %s / %s exactly when the gate accepts it',
    async (artist, title, resultArtist, resultTitle) => {
      const result = row(resultArtist, resultTitle);
      const accepted = calculateConfidence({ artist, title }, result) >= MIN_CONFIDENCE_THRESHOLD;
      expect(await pick(plugin([row('Nobody At All', 'Nothing Alike'), result]), artist, title))
        .toBe(accepted ? result : null);
    },
  );
});

describe('applemusic resolve: one search serves an album', () => {
  test('tracks that are plainly on the album cost no second search', async () => {
    const tracks = [
      row('Muse', 'Uprising', 'The Resistance'),
      row('Muse', 'Resistance', 'The Resistance'),
      row('Muse', 'Don’t Stop', 'The Resistance (Deluxe)'),
      row('Muse', 'Guiding Light (2019 Remaster)', 'The Resistance'),
    ];
    const p = plugin(tracks);
    expect(await pick(p, 'Muse', 'Uprising', 'The Resistance')).toBe(tracks[0]);
    expect(await pick(p, 'Muse', 'Resistance', 'The Resistance')).toBe(tracks[1]);
    expect(await pick(p, 'Muse', 'Don\'t Stop', 'The Resistance')).toBe(tracks[2]);
    expect(await pick(p, 'Muse', 'Guiding Light', 'The Resistance')).toBe(tracks[3]);
    expect(p.queries).toEqual(['Muse The Resistance']);
  });

  test('two tracks asked at once share the search', async () => {
    const p = plugin([row('Muse', 'Uprising', 'The Resistance'), row('Muse', 'Resistance', 'The Resistance')]);
    await Promise.all([p.resolve('Muse', 'Uprising', 'The Resistance'), p.resolve('Muse', 'Resistance', 'The Resistance')]);
    expect(p.queries).toEqual(['Muse The Resistance']);
  });

  // Each of these could end the lookup on the wrong recording.
  test.each([
    ['the song from another album', row('Artist', 'Song Part 2', 'Live Album')],
    ['a shorter title', row('Artist', 'Song', 'Album')],
    ['a longer title', row('Artist', 'Song Part 2 Reprise', 'Album')],
    ['another artist', row('Cover Band', 'Song Part 2', 'Album')],
    ['a row with no album', row('Artist', 'Song Part 2', '')],
  ])('%s does not stop the title search', async (_label, albumRow) => {
    const right = row('Artist', 'Song Part 2', 'Album');
    const p = plugin((query) => (query === 'Artist Album' ? [albumRow] : [right]));
    expect(await p.resolve('Artist', 'Song Part 2', 'Album')).toEqual([right, albumRow]);
    expect(p.queries).toEqual(['Artist Album', 'Artist Song Part 2']);
    expect(await pick(p, 'Artist', 'Song Part 2', 'Album')).toBe(right);
  });

  // Live from iTunes: Nirvana's album is "MTV Unplugged In New York (Live
  // Acoustic)" there. Asking on handed the app Nevermind's studio cut, whose
  // plain title it prefers.
  test('an album the service only has under a label is the album asked for', async () => {
    const live = row('Nirvana', 'Come As You Are (Live Acoustic)', 'MTV Unplugged In New York (Live Acoustic)');
    const p = plugin((query) => (query.endsWith('New York') ? [live] : [row('Nirvana', 'Come As You Are', 'Nevermind')]));
    expect(await pick(p, 'Nirvana', 'Come as You Are', 'MTV Unplugged in New York')).toBe(live);
    expect(p.queries).toHaveLength(1);
  });

  // Live from iTunes: two edition labels on one album. Reading only the last one
  // left "The 40th Anniversary Edition" as the only copy of the album, asked on,
  // and the app took "Substitute" from a compilation.
  test('an album with two edition labels is the album asked for', async () => {
    const right = row('The Who', 'Substitute (Live at Leeds 1970)', 'Live at Leeds (Deluxe Edition) [2001 Remaster]');
    const p = plugin((query) => (query.endsWith('Leeds')
      ? [row('The Who', 'Magic Bus (Live)', 'Live At Leeds (40th Anniversary Edition)'), right]
      : [row('The Who', 'Substitute', 'Meaty, Beaty, Big and Bouncy')]));
    expect(await pick(p, 'The Who', 'Substitute', 'Live at Leeds')).toBe(right);
    expect(p.queries).toHaveLength(1);
  });

  test('a labelled album does not stand in for the plain one beside it', async () => {
    const live = row('Muse', 'Uprising (Live)', 'The Resistance (Live)');
    const right = row('Muse', 'Uprising', 'The Resistance');
    const p = plugin((query) => (query.endsWith('Resistance') ? [live, row('Muse', 'Exogenesis', 'The Resistance')] : [right]));
    expect(await pick(p, 'Muse', 'Uprising', 'The Resistance')).toBe(right);
    expect(p.queries).toHaveLength(2);
  });

  test('a track only the album search found is still offered, and one in both lists comes once', async () => {
    const joint = row('Erykah Badu & The Alchemist', 'Breezy', 'Some Album');
    const other = row('Erykah Badu', 'Breezy Blues');
    const p = plugin((query) => (query.endsWith('Some Album') ? [joint, other] : [other]));
    expect(await p.resolve('Erykah Badu and The Alchemist', 'Breezy', 'Some Album')).toEqual([other, joint]);
    expect(await pick(p, 'Erykah Badu and The Alchemist', 'Breezy', 'Some Album')).toBe(joint);
  });

  test('two non-Latin albums do not share a cache entry', async () => {
    const one = row('椎名林檎', '曲一', '一');
    const two = row('宇多田ヒカル', '曲二', '二');
    const p = plugin((query) => (query.includes('一') ? [one] : [two]));
    expect(await pick(p, '椎名林檎', '曲一', '一')).toBe(one);
    expect(await pick(p, '宇多田ヒカル', '曲二', '二')).toBe(two);
    expect(p.queries).toEqual(['椎名林檎 一', '宇多田ヒカル 二']);
  });

  // The stop must only ever end on a list the app can pick from, or a track
  // would be lost (and remembered as a miss) without its own search.
  test.each(ARTIST_CREDIT_VECTORS.flatMap(([ta, tt, ra, rt]) => [[ta, tt, ra, rt], [ra, rt, ta, tt]]))(
    'asked for %s / %s with %s / %s on the album, it stops only if the app accepts that row',
    async (artist, title, resultArtist, resultTitle) => {
      const p = plugin([row(resultArtist, resultTitle, 'Album')]);
      const picked = await pick(p, artist, title, 'Album');
      if (p.queries.length === 1) expect(picked).not.toBeNull();
    },
  );
});

describe('applemusic resolve across engines and app versions', () => {
  test('uses no property escape or RegExp constructor, so it parses the same on Android', () => {
    expect(axe.implementation.resolve).not.toMatch(/\\p\{|RegExp\(/);
  });

  test('declares the first versions that accept a list', () => {
    expect(axe.manifest.minAppVersion).toEqual({ desktop: '0.9.15', android: '0.9.14', ios: '0.3.1' });
  });
});
