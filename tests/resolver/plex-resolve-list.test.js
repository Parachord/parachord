/**
 * Plex 0.6.0 returns its results, unfiltered (parachord#1258 step 2,
 * parachord#1739): the app picks, with the shared matcher. The plug-in used to
 * pick the first row whose title and any one credited artist matched, so a live
 * album's copy won whenever the server listed it first, and its ids (MBID,
 * ISRC) never counted.
 *
 * What it still owns is how to ask: the in-memory index when every library is
 * ready (no request), else the live search by title and by artist + title.
 */
const fs = require('fs');
const path = require('path');
const { ARTIST_CREDIT_VECTORS } = require('../helpers/artist-credit-vectors');
const { pickResolveAnswer } = require('../../sync-providers/resolve-answer');
const { calculateConfidence, MIN_CONFIDENCE_THRESHOLD } = require('../../sync-providers/confidence-scoring');
const plex = require('../../plugins-src/plex/implementation');

const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '../../plugins-src/plex/manifest.json'), 'utf8'));
const BASE = 'http://192.168.1.5:32400';
const library = (key) => ({ serverId: 'srv1', serverName: 'Attic', accessToken: 'TOKEN-1', connections: [BASE], key, title: `Music ${key}` });
const CONFIG = { libraries: [library('3')] };

let nextKey = 0;
// A track as Plex's API lists it.
const meta = (artist, title, album = '', { mbid, isrc, section = 3 } = {}) => ({
  ratingKey: String(++nextKey), title, grandparentTitle: artist, parentTitle: album, duration: 200000,
  librarySectionID: section,
  Guid: [mbid && { id: `mbid://${mbid}` }, isrc && { id: `isrc://${isrc}` }].filter(Boolean),
  Media: [{ Part: [{ key: `/library/parts/${nextKey}/file.flac` }] }],
});

// A server. `rows` is the library (a list, or a function of the search query).
// Live: the index never finishes building, so resolve asks the server.
function server(rows, { live = true } = {}) {
  const queries = [];
  const list = (q) => (typeof rows === 'function' ? rows(q) : rows);
  global.window = { electron: { plex: { fetch: async (url) => {
    const ok = (body) => ({ ok: true, status: 200, text: JSON.stringify(body) });
    if (url.includes('/identity')) return ok({});
    if (url.includes('/library/sections/')) {
      if (live) return new Promise(() => {});
      return ok({ MediaContainer: { Metadata: list(''), totalSize: list('').length } });
    }
    const q = new URL(url).searchParams.get('query');
    queries.push(q);
    return ok({ MediaContainer: { Hub: [{ type: 'artist', Metadata: [{ title: 'Nope' }] }, { type: 'track', Metadata: list(q) }] } });
  } } } };
  return queries;
}
async function indexed(rows) {
  const queries = server(rows, { live: false });
  await plex._buildLibraryIndex(CONFIG.libraries[0], '3', 'Music 3');
  expect(plex._allIndexed(CONFIG)).toBe(true);
  return queries;
}
const resolve = (artist, title, album = null, config = CONFIG) => plex.resolve(artist, title, album, config);
const pick = async (artist, title, album, ids = {}) =>
  pickResolveAnswer(await resolve(artist, title, album), { artist, title, album, ...ids });

beforeEach(() => { jest.spyOn(console, 'log').mockImplementation(() => {}); });
afterEach(() => { jest.restoreAllMocks(); delete global.window; });

const MBID = '2c6cf4f6-1a4f-4b8b-9b67-4c6c6a2f1c11';
const LIVE = meta('Katatonia', 'Leaders', 'Live Consternation');
const STUDIO = meta('Katatonia', 'Leaders', 'The Great Cold Distance', { mbid: MBID, isrc: 'GBCQV0600012' });

describe.each([
  ['from the index', indexed],
  ['from the live search', async (rows) => server(rows)],
])('plex resolve hands its results to the app, %s', (_label, set) => {
  test('every copy of the song, each with its album and ids', async () => {
    await set([LIVE, STUDIO]);
    const list = await resolve('Katatonia', 'Leaders');
    expect(list.map((t) => t.album)).toEqual(['Live Consternation', 'The Great Cold Distance']);
    expect(list[1]).toMatchObject({ title: 'Leaders', artist: 'Katatonia', mbid: MBID, isrc: 'GBCQV0600012' });
  });

  test('a song by someone else is the app’s to refuse, not the plug-in’s', async () => {
    await set([meta('A Tribute Band', 'Leaders')]);
    expect(await resolve('Katatonia', 'Leaders')).toHaveLength(1);
    expect(await pick('Katatonia', 'Leaders')).toBeNull();
  });

  test('no results is an empty list', async () => {
    await set([]);
    expect(await resolve('Nobody', 'Nothing')).toEqual([]);
  });

  test('the app takes the album asked for, whatever the server lists first', async () => {
    await set([LIVE, STUDIO]);
    expect((await pick('Katatonia', 'Leaders', 'The Great Cold Distance')).album).toBe('The Great Cold Distance');
    await set([STUDIO, LIVE]);
    expect((await pick('Katatonia', 'Leaders', 'Live Consternation')).album).toBe('Live Consternation');
  });

  test('a row’s MBID or ISRC settles it without the album', async () => {
    await set([LIVE, STUDIO]);
    expect((await pick('Katatonia', 'Leaders', null, { mbid: MBID })).album).toBe('The Great Cold Distance');
    expect((await pick('Katatonia', 'Leaders', null, { isrc: 'gbcqv0600012' })).album).toBe('The Great Cold Distance');
  });

  test('a joint credit beats one of its names listed first', async () => {
    await set([meta('Erykah Badu', 'Breezy'), meta('Erykah Badu, The Alchemist', 'Breezy')]);
    expect((await pick('Erykah Badu and The Alchemist', 'Breezy')).artist).toBe('Erykah Badu, The Alchemist');
  });

  test('a credit in the requested title finds the library’s bare title', async () => {
    await set([meta('Shakey Graves', 'Ready or Not')]);
    expect((await pick('Shakey Graves', 'Ready or Not (feat. Sierra Ferrell)')).title).toBe('Ready or Not');
  });

  test('a non-Latin name resolves', async () => {
    await set([meta('宇多田ヒカル', '曲二'), meta('椎名林檎', '曲一')]);
    expect((await pick('椎名林檎', '曲一')).artist).toBe('椎名林檎');
  });
});

describe('plex resolve: how it asks', () => {
  test('a ready index costs no request', async () => {
    const queries = await indexed([LIVE, STUDIO]);
    await resolve('Katatonia', 'Leaders');
    expect(queries).toEqual([]);
  });

  test('live, it asks by title and by artist + title, once each', async () => {
    const queries = server([LIVE]);
    await resolve('Katatonia', 'Leaders');
    expect(queries).toEqual(['Leaders', 'Katatonia Leaders']);
  });

  test('live, the credit is left out, with the title as written asked too', async () => {
    const queries = server([]);
    await resolve('Shakey Graves feat. Sierra Ferrell', 'Ready or Not (feat. Sierra Ferrell)');
    expect(queries).toEqual(['Ready or Not', 'Shakey Graves Ready or Not', 'Ready or Not (feat. Sierra Ferrell)']);
  });

  // The server caps a search at 50 rows, so a common title can fill the first one.
  test('live, a track only the second search holds is offered, and one in both comes once', async () => {
    server((q) => (q === 'Leaders' ? [LIVE] : [LIVE, STUDIO]));
    expect((await resolve('Katatonia', 'Leaders')).map((t) => t.album)).toEqual(['Live Consternation', 'The Great Cold Distance']);
    expect((await pick('Katatonia', 'Leaders', 'The Great Cold Distance')).album).toBe('The Great Cold Distance');
  });

  test('only the chosen libraries answer', async () => {
    server([meta('Katatonia', 'Leaders', 'Elsewhere', { section: 9 }), STUDIO]);
    expect((await resolve('Katatonia', 'Leaders')).map((t) => t.album)).toEqual(['The Great Cold Distance']);
  });

  test('with no library chosen, or no title, it asks nothing', async () => {
    const queries = server([LIVE]);
    expect(await resolve('Katatonia', 'Leaders', null, {})).toEqual([]);
    expect(await resolve('Katatonia', '')).toEqual([]);
    expect(queries).toEqual([]);
  });

  // What the plug-in's own artist rule let through or lost, now the app's call.
  test.each(ARTIST_CREDIT_VECTORS)(
    'behind a wrong result, %s / %s takes %s / %s exactly when the gate accepts it',
    async (artist, title, resultArtist, resultTitle) => {
      server([meta('Nobody At All', 'Nothing Alike'), meta(resultArtist, resultTitle)]);
      const accepted = calculateConfidence({ artist, title }, { artist: resultArtist, title: resultTitle }) >= MIN_CONFIDENCE_THRESHOLD;
      const picked = await pick(artist, title);
      expect(picked && [picked.artist, picked.title]).toEqual(accepted ? [resultArtist, resultTitle] : null);
    },
  );
});

test('declares the first versions that accept a list', () => {
  expect(manifest.manifest.minAppVersion).toEqual({ desktop: '0.9.15', android: '0.9.14', ios: '0.3.1' });
});
