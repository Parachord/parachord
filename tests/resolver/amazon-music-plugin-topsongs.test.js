/**
 * An artist's top tracks from the Amazon plug-in (capabilities.artistTopTracks,
 * docs/architecture/plugins.md "An artist's top tracks", amazon-music.md
 * "Artist top tracks").
 *
 * Why this exists: the capability already had two implementors (Last.fm,
 * ListenBrainz) and BOTH are opt-in accounts — a person with neither a Last.fm
 * key nor a ListenBrainz sign-in had no plug-in to ask, so "Play top tracks"
 * on an artist (and Add Top 10 to Queue, Spinoff's top-up, an artist radio
 * seed) answered "No top tracks found". A music plug-in can answer it from its
 * own catalogue: Amazon's Popular Songs for the artist, which the artist page
 * reads with ONE gql operation (TopSongsPage), live-captured 2026-12:
 *   variables { id: <artist ASIN>, firstLimit: 20, isAuthenticated }
 *   answer    data.artist.tracks { edges[] of Track nodes, pageInfo }
 *
 * Pinned here:
 *   - the manifest declares the capability and the method exists (the loader
 *     only hands a plug-in to the app's provider list when both do)
 *   - the two hops: name → artist ASIN (the artists tab's one name matcher,
 *     shared with the artist photo) → the popular-songs page's own
 *     TopSongsPage capture, replayed verbatim (the "replay verbatim" rule)
 *   - the list is NOT plan-gated (discovery, like the album catalog and the
 *     recommendations) and rows carry no source (so what plays is the app's
 *     per-track resolution, never a promise a Prime account can't keep)
 *   - a miss is [] and every readiness failure THROWS notReady — signed out
 *     asks for the sign-in, it never reads as "no top tracks"
 *   - paging by pageInfo.token as afterCursor, the no-advance guard, the page
 *     cap; the 30-minute list cache and the week-long name → ASIN map, both
 *     dropped on a session generation change
 */

const {
  loadAmazonAxe,
  instantiateAmazonPlugin,
  amazonWebSessionMock,
  amazonSearchCapture,
  amazonArtistSpecEnvelope,
  amazonTopSongsCapture,
  amazonTopSongsData
} = require('../helpers/amazon-plugin-bridge');

const axe = loadAmazonAxe();

const ARTIST = { asin: 'B000QJPQK4', name: 'Pink Floyd', images: [{ url: 'https://m.media-amazon.com/images/I/71rGf-BOhvL.jpg', width: 500, imageType: 'PROFILE' }] };

// Two rows in the live shape (Pink Floyd's list, 2026-12): the nodes carry no
// duration, the album title carries Amazon's trailing [Explicit] marker, and
// each node's own id is the catalogue ASIN.
const SONGS = [
  { asin: 'B019HKJW4S', title: 'Wish You Were Here', artist: 'Pink Floyd', album: 'Wish You Were Here', albumAsin: 'B019HKJTTQ', albumArt: 'https://m.media-amazon.com/images/I/61LCktPFEVL.jpg' },
  { asin: 'B019HKKQXE', title: 'Comfortably Numb', artist: 'Pink Floyd', album: 'The Wall', albumAsin: 'B019HKJTTQ', albumArt: 'https://m.media-amazon.com/images/I/41nHZQETcqL.jpg', explicit: true }
];

const TOP_SONGS_URL = 'https://music.amazon.com/browse/tracks/artist/' + ARTIST.asin + '/popular-songs';

// A bridge whose two hops answer separately: the artists tab with the artist
// spec envelope, the popular-songs page with TopSongsPage. `pages` is the
// connection's page sequence, served in order (the afterCursor the plugin sent
// is recorded on ws.replayedPages for the paging assertions).
function bridge(opts = {}) {
  const ws = amazonWebSessionMock({
    artists: opts.artists === undefined ? [ARTIST] : opts.artists,
    tracks: [],
    ...opts.mock,
    capturesFor: (url) => {
      if (url.includes('/popular-songs')) {
        return opts.topSongsCaptures === undefined
          ? [amazonTopSongsCapture(ARTIST.asin)]
          : opts.topSongsCaptures;
      }
      const m = decodeURIComponent(String(url)).match(/\/search\/(.+)\/artists$/);
      if (!m) return [];
      return [amazonSearchCapture(m[1], { specType: 'artist' })];
    }
  });
  ws.replayedPages = [];
  const pages = opts.pages || [amazonTopSongsData(SONGS, { hasNextPage: false, token: null })];
  ws.pageFetch.mockImplementation(async (id, request) => {
    if (id !== 'amazon-music') throw new Error('the plugin must drive its own session id');
    const body = JSON.parse(request.body);
    if (body.operationName === 'SpecSearchSeeMorePage') {
      return { success: true, status: 200, text: JSON.stringify(amazonArtistSpecEnvelope(opts.searchArtists || [ARTIST])) };
    }
    if (body.operationName === 'TopSongsPage') {
      ws.replayedPages.push(body.variables);
      const page = pages[Math.min(ws.replayedPages.length - 1, pages.length - 1)];
      return { success: true, status: 200, text: JSON.stringify(page) };
    }
    return { success: true, status: 200, text: JSON.stringify({ data: {} }) };
  });
  return ws;
}

afterEach(() => {
  delete global.window;
  jest.restoreAllMocks();
});

describe('the capability is declared', () => {
  test('the manifest declares artistTopTracks and the plug-in implements it', () => {
    const resolver = instantiateAmazonPlugin(axe);
    expect(axe.capabilities.artistTopTracks).toBe(true);
    expect(typeof resolver.getArtistTopTracks).toBe('function');
    // The loader's own filter (resolver-loader.js getArtistTopTracksResolvers).
    const asked = [resolver].filter((r) => r.capabilities?.artistTopTracks && typeof r.getArtistTopTracks === 'function');
    expect(asked.map((r) => r.id)).toEqual(['amazonmusic']);
  });
});

describe('the pure helpers', () => {
  const lib = instantiateAmazonPlugin(axe).lib;

  test('amazonTopSongsUrl builds the artist route and refuses a junk id', () => {
    expect(lib.amazonTopSongsUrl('b000qjpqk4')).toBe(TOP_SONGS_URL);
    expect(lib.amazonTopSongsUrl('')).toBeNull();
    expect(lib.amazonTopSongsUrl(null)).toBeNull();
    expect(lib.amazonTopSongsUrl('not an id')).toBeNull();
  });

  test('amazonTopSongsRequest takes the page’s own TopSongsPage for the artist, never a write or another artist’s read', () => {
    const mine = JSON.stringify({ operationName: 'TopSongsPage', variables: { id: 'B000QJPQK4', firstLimit: 20 } });
    const other = JSON.stringify({ operationName: 'TopSongsPage', variables: { id: 'B000OTHER1', firstLimit: 20 } });
    const write = JSON.stringify({ operationName: 'trackLikeState', variables: { id: 'B000QJPQK4' } });
    const readWithId = JSON.stringify({ operationName: 'ArtistHeaderQuery', variables: { id: 'B000QJPQK4' } });
    const found = lib.amazonTopSongsRequest([other, write, mine], 'b000qjpqk4');
    expect(found.operationName).toBe('TopSongsPage');
    expect(found.variables.id).toBe('B000QJPQK4');
    // The hornet-rename hedge: a read carrying the artist id is the fallback.
    expect(lib.amazonTopSongsRequest([write, readWithId], 'B000QJPQK4').operationName).toBe('ArtistHeaderQuery');
    // Nothing about this artist → null (the flow then reports a rename).
    expect(lib.amazonTopSongsRequest([other], 'B000QJPQK4')).toBeNull();
    expect(lib.amazonTopSongsRequest([write], 'B000QJPQK4')).toBeNull();
    expect(lib.amazonTopSongsRequest(['not json'], 'B000QJPQK4')).toBeNull();
  });

  test('topSongsBodyWithVars patches the artist, page size and cursor and keeps everything else verbatim', () => {
    const template = JSON.parse(amazonTopSongsCapture('B000QJPQK4').body);
    const body = lib.topSongsBodyWithVars(template, { artistAsin: 'b000other1', firstLimit: 30, afterCursor: 'tok' });
    expect(body.variables).toEqual({ id: 'B000OTHER1', firstLimit: 30, isAuthenticated: true, afterCursor: 'tok' });
    expect(body.extensions.persistedQuery.sha256Hash).toBe(template.extensions.persistedQuery.sha256Hash);
    expect(body.operationName).toBe('TopSongsPage');
    // The cursor is dropped for page 1 (the page's own request has none).
    const first = lib.topSongsBodyWithVars({ ...template, variables: { ...template.variables, afterCursor: 'stale' } }, { artistAsin: 'B000QJPQK4', afterCursor: null });
    expect('afterCursor' in first.variables).toBe(false);
    // The input is never mutated.
    expect(template.variables.id).toBe('B000QJPQK4');
  });

  test('topSongsFromGql maps the live connection and reads its cursor', () => {
    const page = lib.topSongsFromGql(amazonTopSongsData(SONGS, { hasNextPage: true, token: 'tcs-1' }).data);
    expect(page.envelope).toBe(true);
    expect(page.tracks.map((t) => [t.asin, t.title, t.artist, t.album])).toEqual([
      ['B019HKJW4S', 'Wish You Were Here', 'Pink Floyd', 'Wish You Were Here'],
      ['B019HKKQXE', 'Comfortably Numb', 'Pink Floyd', 'The Wall']
    ]);
    // The explicit marker came off the TITLE and onto the row.
    expect(page.tracks[1].explicit).toBe(true);
    expect(page.tracks[1].title).toBe('Comfortably Numb');
    expect(page.tracks[0].albumArt).toBe('https://m.media-amazon.com/images/I/61LCktPFEVL.jpg');
    expect(page.nextCursor).toBe('tcs-1');
  });

  test('topSongsFromGql separates an empty answer from a renamed connection', () => {
    // artist.tracks null: a real "nothing popular to list".
    expect(lib.topSongsFromGql({ artist: { id: 'B1', tracks: null } })).toEqual({ tracks: [], nextCursor: null, envelope: true });
    // The KEY absent is what a renamed connection looks like — structural.
    expect(lib.topSongsFromGql({ artist: { id: 'B1' } }).envelope).toBe(false);
    expect(lib.topSongsFromGql({}).envelope).toBe(false);
    expect(lib.topSongsFromGql(null).envelope).toBe(false);
    // An Album/Artist edge in the track slot never becomes a song.
    const wrong = lib.topSongsFromGql({
      artist: { tracks: { edges: [{ node: { __typename: 'Album', id: 'B1', title: 'X' } }] } }
    });
    expect(wrong.tracks).toEqual([]);
    expect(wrong.envelope).toBe(true);
  });

  test('artistMatchFromGqlSearch matches the name exactly, and the photo lookup still answers through it', () => {
    const data = amazonArtistSpecEnvelope([
      { asin: 'B00V07PBMY', name: 'The Warning', images: [] },
      { asin: ARTIST.asin, name: 'Pink Floyd', images: ARTIST.images }
    ]).data;
    const out = lib.artistMatchFromGqlSearch(data, 'pink floyd');
    expect(out.envelope).toBe(true);
    expect(out.artist).toEqual({ asin: ARTIST.asin, name: 'Pink Floyd', imageUrl: ARTIST.images[0].url });
    expect(lib.artistMatchFromGqlSearch(data, 'Fates Warning').artist).toBeNull();
    // The artist-image parser is the same matcher (one copy, #1451's rule).
    expect(lib.searchArtistImageFromGql(data, 'Pink Floyd')).toEqual({ url: ARTIST.images[0].url, envelope: true });
    expect(lib.searchArtistImageFromGql(data, 'Nobody Known').url).toBeNull();
  });

  test('amazonArtistAsinFromUrl reads the id out of an artist link', () => {
    expect(lib.amazonArtistAsinFromUrl('https://music.amazon.com/artists/b000qjpqk4?ref=x')).toBe('B000QJPQK4');
    expect(lib.amazonArtistAsinFromUrl('https://music.amazon.com/artists/B000QJPQK4')).toBe('B000QJPQK4');
    expect(lib.amazonArtistAsinFromUrl('https://music.amazon.com/albums/B019HKJW4S')).toBeNull();
  });
});

describe('getArtistTopTracks', () => {
  test('signed out asks for the sign-in — never an empty list', async () => {
    const ws = bridge({ mock: { signedIn: false } });
    const resolver = instantiateAmazonPlugin(axe);
    const err = await resolver.getArtistTopTracks({ name: 'Pink Floyd' }, {}).catch((e) => e);
    expect(err.notReady).toBe(true);
    expect(err.code).toBe('not-signed-in');
    expect(ws.load).not.toHaveBeenCalled();
    expect(ws.pageFetch).not.toHaveBeenCalled();
  });

  test('an artist Amazon doesn’t know is a miss, with no popular-songs load', async () => {
    const ws = bridge({ searchArtists: [{ asin: 'B000OTHER1', name: 'Someone Else', images: [] }] });
    const resolver = instantiateAmazonPlugin(axe);
    await expect(resolver.getArtistTopTracks({ name: 'Pink Floyd' }, {})).resolves.toEqual([]);
    const loads = ws.load.mock.calls.map((c) => c[1]);
    expect(loads.some((u) => u.includes('/popular-songs'))).toBe(false);
  });

  test('name → artist ASIN → the page’s own TopSongsPage, replayed verbatim, mapped to the capability contract', async () => {
    const ws = bridge();
    const resolver = instantiateAmazonPlugin(axe);
    const rows = await resolver.getArtistTopTracks({ name: 'Pink Floyd', mbid: '83d91898-7763-47d7-b03b-b92132375c47', limit: 10 }, {});

    // Rows are the contract's fields only: no source (the app resolves each
    // track itself), and no duration the page never sent.
    expect(rows).toEqual([
      { title: 'Wish You Were Here', artist: 'Pink Floyd', album: 'Wish You Were Here' },
      { title: 'Comfortably Numb', artist: 'Pink Floyd', album: 'The Wall' }
    ]);

    // Hop 1: the artists tab, quoted name (the artist-image search's own URL).
    expect(ws.load.mock.calls[0][1]).toBe('https://music.amazon.com/search/' + encodeURIComponent('"Pink Floyd"') + '/artists');
    // Hop 2: the artist's popular-songs page.
    expect(ws.load.mock.calls[1][1]).toBe(TOP_SONGS_URL);
    expect(ws.load.mock.calls[1][2].capture.urlPrefixes).toEqual(['https://gql.music.amazon.com/*']);

    // The replay is the page's own request with the artist, and nothing else,
    // changed: the session's isAuthenticated and the APQ hash ride verbatim.
    expect(ws.replayedPages).toHaveLength(1);
    expect(ws.replayedPages[0]).toMatchObject({ id: ARTIST.asin, firstLimit: 20, isAuthenticated: true });
    const body = JSON.parse(ws.pageFetch.mock.calls[1][1].body);
    expect(body.extensions.persistedQuery.sha256Hash).toBe('topsongshash');
  });

  test('a second ask is answered from the 30-minute cache without another page load', async () => {
    const ws = bridge();
    const resolver = instantiateAmazonPlugin(axe);
    await resolver.getArtistTopTracks({ name: 'Pink Floyd' }, {});
    const loadsAfterFirst = ws.load.mock.calls.length;
    await resolver.getArtistTopTracks({ name: 'Pink Floyd' }, {});
    expect(ws.load.mock.calls.length).toBe(loadsAfterFirst);
  });

  test('the cache answers only when it covers the limit — a bigger ask re-reads', async () => {
    const many = Array.from({ length: 20 }, (_, i) => ({ asin: 'B0000000' + String(i).padStart(2, '0'), title: 'Song ' + i, artist: 'Pink Floyd', album: 'Album' }));
    const ws = bridge({ pages: [amazonTopSongsData(many, { hasNextPage: false, token: null })] });
    const resolver = instantiateAmazonPlugin(axe);
    // Play's 10: the request asks the page's own 20, so the cache holds 20.
    expect(await resolver.getArtistTopTracks({ name: 'Pink Floyd', limit: 10 }, {})).toHaveLength(10);
    expect(resolver._topSongsCache.get(ARTIST.asin).rows).toHaveLength(20);
    const replaysAfterFirst = ws.pageFetch.mock.calls.length;
    // A second 10 is covered — no read at all.
    expect(await resolver.getArtistTopTracks({ name: 'Pink Floyd', limit: 10 }, {})).toHaveLength(10);
    expect(ws.pageFetch.mock.calls.length).toBe(replaysAfterFirst);
    // A 50 is NOT covered by the cached 20: it re-reads (the template is warm,
    // so that is a replay, not a page load) rather than reporting a short list
    // as the whole answer.
    expect(await resolver.getArtistTopTracks({ name: 'Pink Floyd', limit: 50 }, {})).toHaveLength(20);
    expect(ws.pageFetch.mock.calls.length).toBeGreaterThan(replaysAfterFirst);
  });

  test('with a warm template the flow replays from the view and loads nothing', async () => {
    const ws = bridge();
    const resolver = instantiateAmazonPlugin(axe);
    await resolver.getArtistTopTracks({ name: 'Pink Floyd' }, {});
    // Drop only the parsed list: the minted template must carry the answer.
    resolver._topSongsCache = null;
    const loadsBefore = ws.load.mock.calls.length;
    const replaysBefore = ws.pageFetch.mock.calls.length;
    const rows = await resolver.getArtistTopTracks({ name: 'Pink Floyd' }, {});
    expect(rows).toHaveLength(2);
    expect(ws.load.mock.calls.length).toBe(loadsBefore);
    expect(ws.pageFetch.mock.calls.length).toBe(replaysBefore + 1);
    // The fast path replays the warm template with the artist patched in.
    expect(ws.replayedPages[ws.replayedPages.length - 1].id).toBe(ARTIST.asin);
  });

  test('the caller’s limit rides one request (firstLimit is honored, live-verified), with no cursor', async () => {
    const many = Array.from({ length: 20 }, (_, i) => ({ asin: 'B0000000' + String(i).padStart(2, '0'), title: 'Song ' + i, artist: 'Pink Floyd', album: 'Album' }));
    const ws = bridge({ pages: [amazonTopSongsData(many, { hasNextPage: true, token: 'tcs-page-2' })] });
    const resolver = instantiateAmazonPlugin(axe);
    const rows = await resolver.getArtistTopTracks({ name: 'Pink Floyd', limit: 10 }, {});
    expect(rows).toHaveLength(10);
    // The page's own 20 is the floor: the app's usual 10 costs one request.
    expect(ws.replayedPages).toHaveLength(1);
    expect(ws.replayedPages[0].firstLimit).toBe(20);
    expect('afterCursor' in ws.replayedPages[0]).toBe(false);
  });

  test('a server that caps a page is followed by pageInfo.token as afterCursor, and the walk stops at a repeated cursor', async () => {
    // A capped page: 5 rows and a token, though 20 were asked for. The walk
    // follows it until the limit is met — and a page that hands back the
    // cursor it was sent would loop forever, so that ends the walk.
    const cap = (prefix, i) => ({ asin: prefix + String(i).padStart(2, '0'), title: prefix + ' ' + i, artist: 'Pink Floyd', album: 'Album' });
    const ws = bridge({
      pages: [
        amazonTopSongsData([0, 1, 2, 3, 4].map((i) => cap('B000000', i)), { hasNextPage: true, token: 'tcs-page-2' }),
        amazonTopSongsData([5, 6, 7, 8, 9].map((i) => cap('B000000', i)), { hasNextPage: true, token: 'tcs-page-2' }),
        amazonTopSongsData([10, 11, 12, 13, 14].map((i) => cap('B000000', i)), { hasNextPage: true, token: 'tcs-page-4' })
      ]
    });
    const resolver = instantiateAmazonPlugin(axe);
    const rows = await resolver.getArtistTopTracks({ name: 'Pink Floyd', limit: 50 }, {});
    // Page 1 (5) + page 2 (5, then the cursor repeats → stop): 10 rows, no
    // third request, and never an infinite walk.
    expect(rows).toHaveLength(10);
    expect(ws.replayedPages).toHaveLength(2);
    expect(ws.replayedPages[1]).toMatchObject({ afterCursor: 'tcs-page-2' });
  });

  test('a page that never fires its top-songs read is a structural not-ready, with the ops logged', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    // The page fired only some other read: a hornet rename, not "no songs".
    bridge({ topSongsCaptures: [amazonSearchCapture('"Pink Floyd"', { specType: 'artist' })] });
    const resolver = instantiateAmazonPlugin(axe);
    const err = await resolver.getArtistTopTracks({ name: 'Pink Floyd' }, {}).catch((e) => e);
    expect(err.notReady).toBe(true);
    expect(err.code).toBe('not-ready');
    expect(warn.mock.calls.some((c) => String(c[0]).includes('SpecSearchSeeMorePage'))).toBe(true);
  });

  test('a response that isn’t the connection is not-ready, never an empty list', async () => {
    bridge({ pages: [{ data: {} }] });
    const resolver = instantiateAmazonPlugin(axe);
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const err = await resolver.getArtistTopTracks({ name: 'Pink Floyd' }, {}).catch((e) => e);
    expect(err.notReady).toBe(true);
    expect(warn).toHaveBeenCalled();
  });

  test('a successful empty answer is kept as an answer (not a failure), and an artist with no name asks nothing', async () => {
    const ws = bridge({ pages: [amazonTopSongsData([], null)] });
    const resolver = instantiateAmazonPlugin(axe);
    await expect(resolver.getArtistTopTracks({ name: 'Pink Floyd' }, {})).resolves.toEqual([]);
    const loads = ws.load.mock.calls.length;
    // Cached: the empty answer is not re-asked on every press.
    await expect(resolver.getArtistTopTracks({ name: 'Pink Floyd' }, {})).resolves.toEqual([]);
    expect(ws.load.mock.calls.length).toBe(loads);
    // No name, nothing to ask.
    await expect(resolver.getArtistTopTracks({}, {})).resolves.toEqual([]);
    await expect(resolver.getArtistTopTracks(null, {})).resolves.toEqual([]);
  });

  test('not plan-gated: a Prime account still gets the artist’s popular songs', async () => {
    bridge({ mock: { tier: 'PRIME' } });
    const resolver = instantiateAmazonPlugin(axe);
    const rows = await resolver.getArtistTopTracks({ name: 'Pink Floyd' }, {});
    expect(rows).toHaveLength(2);
  });

  test('a sign-out drops the list, the name map and the template', async () => {
    const ws = bridge();
    const resolver = instantiateAmazonPlugin(axe);
    await resolver.getArtistTopTracks({ name: 'Pink Floyd' }, {});
    expect(resolver._topSongsCache.size).toBe(1);
    expect(resolver._artistAsinCache.size).toBe(1);
    expect(resolver._topSongsTemplate).toBeTruthy();
    // The next state read reports a new session generation (the sign-out).
    ws.state.mockResolvedValue({
      success: true,
      url: 'https://music.amazon.com/search/x/songs',
      signInUrl: null,
      cookieNames: ['at-main', 'sess-at-main'],
      generation: 1
    });
    const loadsBefore = ws.load.mock.calls.length;
    await resolver.getArtistTopTracks({ name: 'Pink Floyd' }, {});
    // Everything is re-read under the new session rather than replayed from
    // the old account's headers.
    expect(ws.load.mock.calls.length).toBeGreaterThan(loadsBefore);
  });

  test('the list cache is bounded and keys on the artist', async () => {
    const lib = instantiateAmazonPlugin(axe).lib;
    const resolver = instantiateAmazonPlugin(axe);
    for (let i = 0; i < lib.TOP_SONGS_CACHE_MAX + 5; i++) resolver.rememberTopSongs('B' + i, [{ title: 't' }]);
    expect(resolver._topSongsCache.size).toBe(lib.TOP_SONGS_CACHE_MAX);
    // The oldest went first, the newest stayed.
    expect(resolver._topSongsCache.has('B0')).toBe(false);
    expect(resolver._topSongsCache.has('B' + (lib.TOP_SONGS_CACHE_MAX + 4))).toBe(true);
  });
});
