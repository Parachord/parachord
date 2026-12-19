/**
 * Spotify 1.3.0 returns its search results, unfiltered (parachord#1258 step 2,
 * parachord#1739): the app picks, with the shared matcher. The plug-in used to
 * hand over the first one, so a live cut or a solo version played whenever
 * Spotify listed it first.
 *
 * What it still owns is how to ask: the artist:"…" track:"…" search, then plain
 * words when that finds nothing.
 */
const fs = require('fs');
const path = require('path');
const { ARTIST_CREDIT_VECTORS } = require('../helpers/artist-credit-vectors');
const { pickResolveAnswer } = require('../../sync-providers/resolve-answer');
const { calculateConfidence, MIN_CONFIDENCE_THRESHOLD } = require('../../sync-providers/confidence-scoring');

const axe = JSON.parse(fs.readFileSync(path.join(__dirname, '../../plugins/spotify.axe'), 'utf8'));
const build = (name) => new Function('return ' + axe.implementation[name])();
const config = { token: 'tok' };

// What GET /v1/search answers for one track.
let nextId = 0;
const item = (artists, title, album = '', isrc) => ({
  id: `t${++nextId}`,
  name: title,
  artists: [].concat(artists).map((name) => ({ name })),
  album: { id: `al${nextId}`, name: album, images: [] },
  duration_ms: 180000,
  uri: `spotify:track:t${nextId}`,
  ...(isrc ? { external_ids: { isrc } } : {}),
});

// The real search and resolve over a scripted API: a list of tracks, or a
// function of the query.
function plugin(items) {
  const self = { search: build('search'), resolve: build('resolve') };
  const urls = [];
  const queries = [];
  global.fetch = jest.fn(async (url) => {
    const q = new URL(url).searchParams.get('q');
    urls.push(url);
    queries.push(q);
    return { ok: true, status: 200, json: async () => ({ tracks: { items: typeof items === 'function' ? items(q) : items } }) };
  });
  return { urls, queries, resolve: (artist, title, album = null) => self.resolve(artist, title, album, config) };
}
const pick = async (p, artist, title, album, ids = {}) =>
  pickResolveAnswer(await p.resolve(artist, title, album), { artist, title, album, ...ids });

beforeEach(() => {
  ['log', 'warn', 'error'].forEach((m) => jest.spyOn(console, m).mockImplementation(() => {}));
});
afterEach(() => {
  delete global.fetch;
  jest.restoreAllMocks();
});

describe('spotify resolve hands its results to the app', () => {
  const LIVE = item('Katatonia', 'Leaders', 'Live Consternation');
  const STUDIO = item('Katatonia', 'Leaders', 'The Great Cold Distance', 'GBCQV0600012');

  test('is the whole list, unfiltered, in Spotify’s order', async () => {
    const rows = [LIVE, item('A Tribute Band', 'Leaders'), item('Katatonia', 'Other Song'), STUDIO];
    const answer = await plugin(rows).resolve('Katatonia', 'Leaders');
    expect(answer.map((r) => r.spotifyId)).toEqual(rows.map((r) => r.id));
  });

  test('a row carries what the app picks by: album, ISRC, every artist', async () => {
    const [r] = await plugin([item(['Erykah Badu', 'The Alchemist'], 'Breezy', 'Abi & Alan', 'usabc2500001')]).resolve('Erykah Badu', 'Breezy');
    expect(r).toMatchObject({ artist: 'Erykah Badu, The Alchemist', album: 'Abi & Alan', isrc: 'USABC2500001' });
  });

  test('no results, or nothing to ask, is an empty list', async () => {
    expect(await plugin([]).resolve('Nobody', 'Nothing')).toEqual([]);
    const p = plugin([LIVE]);
    expect(await p.resolve('', '')).toEqual([]);
    expect(p.queries).toEqual([]);
  });

  test('the app takes the album asked for, whatever came first', async () => {
    expect(await pick(plugin([LIVE, STUDIO]), 'Katatonia', 'Leaders', 'The Great Cold Distance')).toMatchObject({ spotifyId: STUDIO.id });
    expect(await pick(plugin([STUDIO, LIVE]), 'Katatonia', 'Leaders', 'Live Consternation')).toMatchObject({ spotifyId: LIVE.id });
  });

  test('a row’s ISRC settles it without the album', async () => {
    expect(await pick(plugin([LIVE, STUDIO]), 'Katatonia', 'Leaders', null, { isrc: 'gbcqv0600012' })).toMatchObject({ spotifyId: STUDIO.id });
  });

  test('a joint credit beats one of its names ranked above it', async () => {
    const joint = item(['Erykah Badu', 'The Alchemist'], 'Breezy');
    expect(await pick(plugin([item('Erykah Badu', 'Breezy'), joint]), 'Erykah Badu and The Alchemist', 'Breezy')).toMatchObject({ spotifyId: joint.id });
  });

  test('a wrong first result no longer hides the right one', async () => {
    const right = item('Artist', 'Stay With Me');
    expect(await pick(plugin([item('Artist', 'Stay'), right]), 'Artist', 'Stay With Me')).toMatchObject({ spotifyId: right.id });
    expect(await pick(plugin([item('Someone Else', 'Stay With Me'), right]), 'Artist', 'Stay With Me')).toMatchObject({ spotifyId: right.id });
  });

  test('the remastered studio track beats a live one ranked below it', async () => {
    const studio = item('Ramones', 'Judy Is a Punk - 2016 Remaster', 'Ramones (40th Anniversary Deluxe Edition)');
    const live = item('Ramones', 'Judy Is a Punk', 'It’s Alive');
    expect(await pick(plugin([studio, live]), 'Ramones', 'Judy Is a Punk', 'Ramones')).toMatchObject({ spotifyId: studio.id });
  });

  test('only the wrong artist is no match', async () => {
    expect(await pick(plugin([item('Erykah Badu & Madlib', 'Breezy')]), 'Erykah Badu and The Alchemist', 'Breezy')).toBeNull();
  });

  test.each(ARTIST_CREDIT_VECTORS)(
    'behind a wrong result, %s / %s takes %s / %s exactly when the gate accepts it',
    async (artist, title, resultArtist, resultTitle) => {
      const result = item(resultArtist, resultTitle);
      const accepted = calculateConfidence({ artist, title }, { artist: resultArtist, title: resultTitle }) >= MIN_CONFIDENCE_THRESHOLD;
      const picked = await pick(plugin([item('Nobody At All', 'Nothing Alike'), result]), artist, title);
      expect(picked && picked.spotifyId).toBe(accepted ? result.id : null);
    },
  );
});

describe('how spotify is asked', () => {
  test('by artist and track fields, and once when that finds something', async () => {
    const p = plugin([item('Muse', 'Uprising')]);
    await p.resolve('Muse', 'Up"rising ', 'The Resistance');
    expect(p.queries).toEqual(['artist:"Muse" track:"Uprising"']);
  });

  test('by plain words when the fields find nothing', async () => {
    const found = item('Muse', 'Uprising');
    const p = plugin((q) => (q.startsWith('artist:') ? [] : [found]));
    expect((await p.resolve('Muse', 'Uprising')).map((r) => r.spotifyId)).toEqual([found.id]);
    expect(p.queries).toEqual(['artist:"Muse" track:"Uprising"', 'Muse Uprising']);
  });

  test('for the 10 rows Spotify allows, not the 5 it answers by default', async () => {
    const p = plugin([item('Muse', 'Uprising')]);
    await p.resolve('Muse', 'Uprising');
    expect(new URL(p.urls[0]).searchParams.get('limit')).toBe('10');
  });

  test('a refused search throws, never an empty list', async () => {
    const self = { search: build('search'), resolve: build('resolve') };
    global.fetch = jest.fn(async () => ({ ok: false, status: 503, text: async () => '' }));
    await expect(self.resolve('Muse', 'Uprising', null, config)).rejects.toThrow('refused: 503');
  });
});

describe('the manifest', () => {
  test('asks for the first apps that accept a list', () => {
    expect(axe.manifest.minAppVersion).toEqual({ desktop: '0.9.15', android: '0.9.14', ios: '0.3.1' });
  });
});
