/**
 * An artist's top tracks from the Amazon plug-in (capabilities.artistTopTracks,
 * docs/architecture/plugins.md "An artist's top tracks", amazon-music.md
 * "Artist top tracks").
 *
 * Why this exists: the capability had two implementors (Last.fm,
 * ListenBrainz) and BOTH are opt-in accounts — a person with neither a Last.fm
 * key nor a ListenBrainz sign-in had no plug-in to ask, so "Play top tracks"
 * on an artist (and Add Top 10 to Queue, Spinoff's top-up, an artist radio
 * seed) could not be answered at all. A music plug-in can answer it from its
 * own catalogue: Amazon's Popular Songs for the artist, which the artist page
 * reads with ONE gql operation (TopSongsPage), live-captured 2026-12:
 *   variables { id: <artist ASIN>, firstLimit: 20, isAuthenticated }
 *   answer    data.artist.tracks { edges[] of Track nodes, pageInfo }
 *
 * Pinned here:
 *   - the manifest declares the capability and the method exists (the loader
 *     only hands a plug-in to the app's provider list when both do)
 *   - the two hops: name → artist ASIN through the artists tab's STRICT
 *     identity fold (a namesake Amazon ranks first must never answer), then
 *     the popular-songs page's own TopSongsPage capture, replayed verbatim
 *   - the result is NOT plan-gated (discovery, like the album catalog and the
 *     recommendations) and rows carry no source (what plays is the app's own
 *     per-track resolution, never a promise a Prime account can't keep)
 *   - a miss is [] and every readiness failure THROWS notReady; the answer is
 *     the capability contract's own fields only (title, artist, album — these
 *     nodes carry no length), the same shape from the cache as from a read
 *   - paging by pageInfo.token as afterCursor, the no-advance guard, the page
 *     cap; the 30-minute list cache (served when the walk ran the connection
 *     out, or when it covers the caller's limit) and the week-long name → ASIN
 *     map, both dropped on a session generation change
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

// The same two rows as the capability answers them on Music Unlimited: each
// carries its own source record, so Play starts at once (see the source tests
// at the bottom for the plan-dependent half).
const sourceFor = (song) => ({
  id: 'amazonmusic-' + song.asin,
  title: song.title,
  artist: song.artist,
  album: song.album,
  duration: 0,
  sources: ['amazonmusic'],
  amazonAsin: song.asin,
  albumAsin: song.albumAsin || null,
  albumArt: song.albumArt || null,
  explicit: !!song.explicit,
  confidence: 0.95
});
const CONTRACT_ROWS = [
  { title: 'Wish You Were Here', artist: 'Pink Floyd', album: 'Wish You Were Here', source: sourceFor(SONGS[0]) },
  { title: 'Comfortably Numb', artist: 'Pink Floyd', album: 'The Wall', source: sourceFor(SONGS[1]) }
];
// A row without a playable source (off Music Unlimited, or an unread plan).
const bareRows = (rows) => (rows || []).map((row) => ({ title: row.title, artist: row.artist, album: row.album }));

// A bridge whose two hops answer separately: the artists tab with the artist
// spec envelope, the popular-songs page with TopSongsPage. `pageFor(variables,
// nth)` serves the connection's pages — keyed on the afterCursor the plug-in
// actually sent, so a walk that drops the cursor answers page 1 again and the
// test sees it in ws.replayedPages.
function bridge(opts = {}) {
  const ws = amazonWebSessionMock({
    artists: [ARTIST],
    tracks: [],
    ...opts.mock,
    capturesFor: (url) => {
      if (url.includes('/popular-songs')) {
        return opts.topSongsCaptures === undefined
          ? [amazonTopSongsCapture(opts.asin || ARTIST.asin, { csrfTs: opts.csrfTs })]
          : opts.topSongsCaptures;
      }
      const m = decodeURIComponent(String(url)).match(/\/search\/(.+)\/artists$/);
      if (!m) return [];
      return [amazonSearchCapture(m[1], { specType: 'artist' })];
    }
  });
  ws.replayedPages = [];
  const pageFor = opts.pageFor || (() => amazonTopSongsData(SONGS, { hasNextPage: false, token: null }));
  ws.pageFetch.mockImplementation(async (id, request) => {
    if (id !== 'amazon-music') throw new Error('the plugin must drive its own session id');
    const body = JSON.parse(request.body);
    if (body.operationName === 'SpecSearchSeeMorePage') {
      return { success: true, status: 200, text: JSON.stringify(amazonArtistSpecEnvelope(opts.searchArtists || [ARTIST])) };
    }
    if (body.operationName === 'TopSongsPage') {
      ws.replayedPages.push(body.variables);
      const page = pageFor(body.variables, ws.replayedPages.length);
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

  test('topSongsFromGql separates the one empty answer from a renamed connection', () => {
    // artist.tracks null: a real "nothing popular to list" — the only empty
    // answer there is.
    expect(lib.topSongsFromGql({ artist: { id: 'B1', tracks: null } })).toEqual({ tracks: [], nextCursor: null, envelope: true, empty: true });
    // artist null: an id Amazon doesn't know. With the strict name hop that
    // means our own ASIN is wrong, so it is structural — and a partial
    // answer's null is never memoized as a real empty.
    expect(lib.topSongsFromGql({ artist: null }).envelope).toBe(false);
    // A missing tracks KEY or edges ARRAY is a renamed connection: reading it
    // as "no top tracks" would cache that for 30 minutes.
    expect(lib.topSongsFromGql({ artist: { id: 'B1' } }).envelope).toBe(false);
    expect(lib.topSongsFromGql({ artist: { id: 'B1', tracks: { pageInfo: {} } } }).envelope).toBe(false);
    expect(lib.topSongsFromGql({}).envelope).toBe(false);
    expect(lib.topSongsFromGql(null).envelope).toBe(false);
    // An Album/Artist edge in the track slot never becomes a song.
    const wrong = lib.topSongsFromGql({
      artist: { tracks: { edges: [{ node: { __typename: 'Album', id: 'B1', title: 'X' } }] } }
    });
    expect(wrong.tracks).toEqual([]);
    expect(wrong.envelope).toBe(true);
  });

  test('the identity fold keeps a leading "The" and "&", the photo fold does not', () => {
    // The photo matcher's lenient fold is unchanged (#1135/#1356 M6).
    expect(lib.amazonNormalizeArtistName('The Warning')).toBe(lib.amazonNormalizeArtistName('Warning'));
    expect(lib.amazonNormalizeArtistName('Cure')).toBe(lib.amazonNormalizeArtistName('The Cure'));
    expect(lib.amazonNormalizeArtistName('Band')).toBe(lib.amazonNormalizeArtistName('The Band'));
    // The identity fold — whose match decides WHOSE CATALOGUE is read — never
    // folds two different artists into one key.
    expect(lib.amazonArtistIdentityKey('The  Warning!')).toBe('thewarning');
    expect(lib.amazonArtistIdentityKey('Cure')).not.toBe(lib.amazonArtistIdentityKey('The Cure'));
    expect(lib.amazonArtistIdentityKey('Band & Co')).not.toBe(lib.amazonArtistIdentityKey('Band and Co'));
    // Diacritics and case still fold: "Björk" is "bjork".
    expect(lib.amazonArtistIdentityKey('BJÖRK')).toBe(lib.amazonArtistIdentityKey('bjork'));
  });

  test('artistMatchFromGqlSearch matches the name, strictly on request, and the photo lookup still answers through it', () => {
    const data = amazonArtistSpecEnvelope([
      { asin: 'B00V07PBMY', name: 'The Warning', images: [] },
      { asin: ARTIST.asin, name: 'Pink Floyd', images: ARTIST.images }
    ]).data;
    const out = lib.artistMatchFromGqlSearch(data, 'pink floyd');
    expect(out.envelope).toBe(true);
    expect(out.artist).toEqual({ asin: ARTIST.asin, name: 'Pink Floyd', imageUrl: ARTIST.images[0].url });
    expect(lib.artistMatchFromGqlSearch(data, 'Fates Warning').artist).toBeNull();
    // Amazon ranks "The Warning" first for a search of "Warning": the lenient
    // (photo) match takes it, the strict (identity) match refuses it.
    expect(lib.artistMatchFromGqlSearch(data, 'Warning').artist.name).toBe('The Warning');
    expect(lib.artistMatchFromGqlSearch(data, 'Warning', { strict: true }).artist).toBeNull();
    // The artist-image parser is the same matcher (one copy, #1451's rule).
    expect(lib.searchArtistImageFromGql(data, 'Pink Floyd')).toEqual({ url: ARTIST.images[0].url, envelope: true });
    expect(lib.searchArtistImageFromGql(data, 'Nobody Known').url).toBeNull();
  });
});

describe('getArtistTopTracks', () => {
  test('signed out is notReady(not-signed-in) — never an empty list, and no request', async () => {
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
    expect(ws.load.mock.calls.map((c) => c[1]).some((u) => u.includes('/popular-songs'))).toBe(false);
  });

  test('a namesake Amazon ranks first never answers for the artist asked about', async () => {
    // The search ranks "The Warning" over "Warning"; the strict fold means the
    // former's popular songs are never read for the latter.
    const ws = bridge({ searchArtists: [{ asin: 'B00V07PBMY', name: 'The Warning', images: [] }], asin: 'B00V07PBMY' });
    const resolver = instantiateAmazonPlugin(axe);
    await expect(resolver.getArtistTopTracks({ name: 'Warning' }, {})).resolves.toEqual([]);
    expect(ws.load.mock.calls.map((c) => c[1]).some((u) => u.includes('/popular-songs'))).toBe(false);
    // Asked about the artist Amazon knows, the same page answers.
    await expect(resolver.getArtistTopTracks({ name: 'The Warning' }, {})).resolves.toEqual(CONTRACT_ROWS);
  });

  test('name → artist ASIN → the page’s own TopSongsPage, replayed verbatim, mapped to the capability contract', async () => {
    const ws = bridge();
    const resolver = instantiateAmazonPlugin(axe);
    const rows = await resolver.getArtistTopTracks({ name: 'Pink Floyd', mbid: '83d91898-7763-47d7-b03b-b92132375c47', limit: 10 }, {});

    // The contract's fields only: no source (the app resolves each track
    // itself), no duration (these nodes carry none), no internal ASINs.
    expect(rows).toEqual(CONTRACT_ROWS);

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

  test('a node that DOES carry a duration is not passed on (the unit would be the search’s, not the contract’s)', async () => {
    bridge({
      pageFor: () => ({ data: { artist: { tracks: { edges: [{ node: { __typename: 'Track', id: 'B1', title: 'X', duration: 240, contributingArtists: { edges: [{ role: 'PRIMARY', node: { name: 'Pink Floyd' } }] }, album: { shortTitle: 'A' } } }] } } } })
    });
    const resolver = instantiateAmazonPlugin(axe);
    const rows = await resolver.getArtistTopTracks({ name: 'Pink Floyd' }, {});
    expect(bareRows(rows)).toEqual([{ title: 'X', artist: 'Pink Floyd', album: 'A' }]);
    expect('duration' in rows[0]).toBe(false);
    // The source record reports the length as UNKNOWN (0), never the node's
    // seconds dressed up as ms.
    expect(rows[0].source.duration).toBe(0);
  });

  test('the freshest csrf-ts mints the template, and an echo never mints at all', async () => {
    // Two of the page's own captures: the replay must ride the newer headers.
    const ws = bridge({
      topSongsCaptures: [
        amazonTopSongsCapture(ARTIST.asin, { csrfTs: '100' }),
        amazonTopSongsCapture(ARTIST.asin, { csrfTs: '900' })
      ]
    });
    const resolver = instantiateAmazonPlugin(axe);
    await resolver.getArtistTopTracks({ name: 'Pink Floyd' }, {});
    const topSongsReplay = ws.pageFetch.mock.calls.find((c) => JSON.parse(c[1].body).operationName === 'TopSongsPage');
    expect(String(topSongsReplay[1].headers['csrf-ts'])).toBe('900');
  });

  test('an echo-only capture is a structural not-ready — our own replay never mints a template', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    bridge({ topSongsCaptures: [amazonTopSongsCapture(ARTIST.asin, { echo: true })] });
    const resolver = instantiateAmazonPlugin(axe);
    const err = await resolver.getArtistTopTracks({ name: 'Pink Floyd' }, {}).catch((e) => e);
    expect(err.notReady).toBe(true);
    expect(resolver._topSongsTemplate).toBeFalsy();
    expect(warn).toHaveBeenCalled();
  });

  test('a second ask is answered from the 30-minute cache without a read', async () => {
    const ws = bridge();
    const resolver = instantiateAmazonPlugin(axe);
    await resolver.getArtistTopTracks({ name: 'Pink Floyd' }, {});
    const replaysAfterFirst = ws.pageFetch.mock.calls.length;
    expect(await resolver.getArtistTopTracks({ name: 'Pink Floyd' }, {})).toEqual(CONTRACT_ROWS);
    // Neither a load NOR a replay: the answer came out of the list cache.
    expect(ws.pageFetch.mock.calls.length).toBe(replaysAfterFirst);
  });

  test('a short-but-final list is served from the cache too (the walk ran out)', async () => {
    const ws = bridge({ pageFor: () => amazonTopSongsData([SONGS[0]], { hasNextPage: false, token: null }) });
    const resolver = instantiateAmazonPlugin(axe);
    // One row against Play's limit 10: without the completeness flag this
    // artist would re-walk on every press.
    expect(await resolver.getArtistTopTracks({ name: 'Pink Floyd', limit: 10 }, {})).toHaveLength(1);
    const replays = ws.pageFetch.mock.calls.length;
    expect(await resolver.getArtistTopTracks({ name: 'Pink Floyd', limit: 10 }, {})).toHaveLength(1);
    expect(ws.pageFetch.mock.calls.length).toBe(replays);
    expect(resolver._topSongsCache.get(ARTIST.asin).complete).toBe(true);
  });

  test('the cache answers only when it covers the limit — a bigger ask re-reads', async () => {
    const many = Array.from({ length: 20 }, (_, i) => ({ asin: 'B0000000' + String(i).padStart(2, '0'), title: 'Song ' + i, artist: 'Pink Floyd', album: 'Album' }));
    const ws = bridge({ pageFor: () => amazonTopSongsData(many, { hasNextPage: false, token: null }) });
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
    expect(ws.replayedPages[ws.replayedPages.length - 1].firstLimit).toBe(50);
  });

  test('with a warm template the flow replays from the view and loads nothing', async () => {
    const ws = bridge();
    const resolver = instantiateAmazonPlugin(axe);
    await resolver.getArtistTopTracks({ name: 'Pink Floyd' }, {});
    // Drop only the parsed list: the minted template must carry the answer.
    resolver._topSongsCache = null;
    const loadsBefore = ws.load.mock.calls.length;
    const replaysBefore = ws.pageFetch.mock.calls.length;
    expect(await resolver.getArtistTopTracks({ name: 'Pink Floyd' }, {})).toEqual(CONTRACT_ROWS);
    expect(ws.load.mock.calls.length).toBe(loadsBefore);
    expect(ws.pageFetch.mock.calls.length).toBe(replaysBefore + 1);
    expect(ws.replayedPages[ws.replayedPages.length - 1].id).toBe(ARTIST.asin);
  });

  test('a capped page is followed by pageInfo.token as afterCursor, and a repeated cursor ends the walk', async () => {
    const cap = (prefix, i) => ({ asin: prefix + String(i).padStart(2, '0'), title: prefix + ' ' + i, artist: 'Pink Floyd', album: 'Album' });
    const rowsFor = (from) => [0, 1, 2, 3, 4].map((i) => cap('B000000', from + i));
    // Cursor-keyed pages: page 1 → token A, A → token B, B → token C (never
    // served, the page cap is 3). A walk that dropped the cursor would be
    // served page 1 every time and ws.replayedPages would show it.
    const ws = bridge({
      pageFor: (vars) => {
        if (!vars.afterCursor) return amazonTopSongsData(rowsFor(0), { hasNextPage: true, token: 'A' });
        if (vars.afterCursor === 'A') return amazonTopSongsData(rowsFor(5), { hasNextPage: true, token: 'B' });
        if (vars.afterCursor === 'B') return amazonTopSongsData(rowsFor(10), { hasNextPage: true, token: 'C' });
        return amazonTopSongsData(rowsFor(15), { hasNextPage: true, token: 'D' });
      }
    });
    const resolver = instantiateAmazonPlugin(axe);
    const rows = await resolver.getArtistTopTracks({ name: 'Pink Floyd', limit: 50 }, {});
    expect(rows).toHaveLength(15);
    expect(ws.replayedPages.map((v) => v.afterCursor)).toEqual([undefined, 'A', 'B']);
  });

  test('a null page MID-walk is not the list running out — its answer is not cached as final', async () => {
    const row = (i) => ({ asin: 'B00000' + String(i).padStart(2, '0'), title: 'Song ' + i, artist: 'Pink Floyd', album: 'Album' });
    const ws = bridge({
      pageFor: (vars) => (vars.afterCursor
        ? { data: { artist: { tracks: null } } }
        : amazonTopSongsData([0, 1, 2, 3, 4].map(row), { hasNextPage: true, token: 'A' }))
    });
    const resolver = instantiateAmazonPlugin(axe);
    const rows = await resolver.getArtistTopTracks({ name: 'Pink Floyd', limit: 50 }, {});
    expect(rows).toHaveLength(5);
    expect(ws.replayedPages).toHaveLength(2);
    // Short and NOT final: the next press re-reads rather than reporting that
    // this artist has five popular songs.
    expect(resolver._topSongsCache.get(ARTIST.asin)).toMatchObject({ complete: false });
  });

  test('a page that hands back the cursor it was sent ends the walk (no advance)', async () => {
    const row = (i) => ({ asin: 'B00000' + String(i).padStart(2, '0'), title: 'Song ' + i, artist: 'Pink Floyd', album: 'Album' });
    const ws = bridge({
      pageFor: () => amazonTopSongsData([0, 1, 2, 3, 4].map(row), { hasNextPage: true, token: 'same' })
    });
    const resolver = instantiateAmazonPlugin(axe);
    const rows = await resolver.getArtistTopTracks({ name: 'Pink Floyd', limit: 50 }, {});
    expect(rows).toHaveLength(10);
    expect(ws.replayedPages).toHaveLength(2);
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
    bridge({ pageFor: () => ({ data: {} }) });
    const resolver = instantiateAmazonPlugin(axe);
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const err = await resolver.getArtistTopTracks({ name: 'Pink Floyd' }, {}).catch((e) => e);
    expect(err.notReady).toBe(true);
    expect(warn).toHaveBeenCalled();
  });

  test('a failed page load and a sign-in wall are readiness failures, not misses', async () => {
    const failed = bridge({ mock: { loadResult: { success: false, reason: 'load-failed', error: 'nope' } } });
    let resolver = instantiateAmazonPlugin(axe);
    let err = await resolver.getArtistTopTracks({ name: 'Pink Floyd' }, {}).catch((e) => e);
    expect([err.notReady, err.code]).toEqual([true, 'load-failed']);
    expect(failed.load).toHaveBeenCalled();

    delete global.window;
    bridge({ mock: { finalUrl: 'https://www.amazon.com/ap/signin' } });
    resolver = instantiateAmazonPlugin(axe);
    err = await resolver.getArtistTopTracks({ name: 'Pink Floyd' }, {}).catch((e) => e);
    expect([err.notReady, err.code]).toEqual([true, 'not-signed-in']);
  });

  test('a busy gate on the replay is ridden out, not reported as a failure', async () => {
    const ws = bridge();
    const pageFetch = ws.pageFetch.getMockImplementation();
    let busyOnce = true;
    ws.pageFetch.mockImplementation(async (id, request) => {
      if (busyOnce && JSON.parse(request.body).operationName === 'TopSongsPage') {
        busyOnce = false;
        return { success: true, error: 'busy' };
      }
      return pageFetch(id, request);
    });
    const resolver = instantiateAmazonPlugin(axe);
    await expect(resolver.getArtistTopTracks({ name: 'Pink Floyd' }, {})).resolves.toEqual(CONTRACT_ROWS);
  });

  test('a job queued past the page-flow budget is skipped, and stores nothing', async () => {
    const ws = bridge();
    const resolver = instantiateAmazonPlugin(axe);
    // A first page flow holds the queue; the top-tracks job waits behind it
    // and is already useless when it gets its turn (Spinoff's top-up queues a
    // similar-artist set's worth of flows at once).
    let release;
    const held = new Promise((resolve) => { release = resolve; });
    const blocker = resolver.enqueuePageFlow(() => held);
    const realNow = Date.now;
    let offset = 0;
    const now = jest.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    // topSongs stamps the budget before it queues, so the clock can move while
    // it waits — the copy at the ask level would measure after the name search.
    const ask = resolver.topSongs(ARTIST.asin, 10);
    await new Promise((r) => setImmediate(r));
    offset = 20000;
    release(null);
    await blocker;
    await expect(ask).resolves.toBeNull();
    // Skipped, not answered: no page load, no replay.
    expect(ws.load).not.toHaveBeenCalled();
    expect(ws.pageFetch).not.toHaveBeenCalled();
    now.mockRestore();
  });

  test('a skipped job reaches the app as “no list” and caches nothing', async () => {
    bridge();
    const resolver = instantiateAmazonPlugin(axe);
    // An entry already in the map, so "caches nothing" is about THIS artist
    // rather than about a map that never existed.
    resolver.rememberTopSongs('B000OTHER1', [{ title: 'other' }], true);
    // The budget's skip (above) must never land in the list cache: an empty
    // answer kept for 30 minutes would tell every surface this artist has no
    // popular songs.
    resolver.topSongs = async () => null;
    await expect(resolver.getArtistTopTracks({ name: 'Pink Floyd' }, {})).resolves.toEqual([]);
    expect(resolver._topSongsCache.has('B000OTHER1')).toBe(true);
    expect(resolver._topSongsCache.has(ARTIST.asin)).toBe(false);
  });

  test('a successful empty answer is kept as an answer, and an artist with no name asks nothing', async () => {
    const ws = bridge({ pageFor: () => amazonTopSongsData([], null) });
    const resolver = instantiateAmazonPlugin(axe);
    await expect(resolver.getArtistTopTracks({ name: 'Pink Floyd' }, {})).resolves.toEqual([]);
    const replays = ws.pageFetch.mock.calls.length;
    // Cached — and marked final — so the empty answer is not re-asked on every
    // press.
    await expect(resolver.getArtistTopTracks({ name: 'Pink Floyd' }, {})).resolves.toEqual([]);
    expect(ws.pageFetch.mock.calls.length).toBe(replays);
    expect(resolver._topSongsCache.get(ARTIST.asin)).toMatchObject({ rows: [], complete: true });
    // No name, nothing to ask.
    await expect(resolver.getArtistTopTracks({}, {})).resolves.toEqual([]);
    await expect(resolver.getArtistTopTracks(null, {})).resolves.toEqual([]);
  });

  test('not plan-gated: a Prime account still gets the artist’s popular songs — just no sources it can’t play', async () => {
    bridge({ mock: { tier: 'PRIME' } });
    const resolver = instantiateAmazonPlugin(axe);
    // The purchases read is the real flow, which this bridge can't serve: it
    // fails, so no source is attached — and the LIST still comes back, which
    // is the point (discovery isn't gated).
    const rows = await resolver.getArtistTopTracks({ name: 'Pink Floyd' }, {});
    expect(bareRows(rows)).toEqual(bareRows(CONTRACT_ROWS));
    expect(rows.every((r) => !('source' in r))).toBe(true);
  });

  test('on Unlimited every row carries its own source record', async () => {
    bridge();
    const resolver = instantiateAmazonPlugin(axe);
    const rows = await resolver.getArtistTopTracks({ name: 'Pink Floyd' }, {});
    expect(rows).toEqual(CONTRACT_ROWS);
    // The app's own source shape, so the row plays without a resolution pass.
    expect(rows[0].source).toMatchObject({
      amazonAsin: SONGS[0].asin,
      albumAsin: SONGS[0].albumAsin,
      albumArt: SONGS[0].albumArt,
      confidence: 0.95,
      duration: 0
    });
    expect(rows[0].source.title).toBe('Wish You Were Here');
    expect(rows[1].source.explicit).toBe(true);
  });

  test('off Music Unlimited only the bought rows carry a source', async () => {
    bridge({ mock: { tier: 'PRIME' } });
    const resolver = instantiateAmazonPlugin(axe);
    resolver.getOwnedTracks = async () => ({ byAsin: new Set([SONGS[1].asin]) });
    const rows = await resolver.getArtistTopTracks({ name: 'Pink Floyd' }, {});
    expect(bareRows(rows)).toEqual(bareRows(CONTRACT_ROWS));
    expect('source' in rows[0]).toBe(false);
    expect(rows[1].source.amazonAsin).toBe(SONGS[1].asin);
  });

  test('each source describes the row it rides on', async () => {
    bridge();
    const resolver = instantiateAmazonPlugin(axe);
    const rows = await resolver.getArtistTopTracks({ name: 'Pink Floyd' }, {});
    for (const row of rows) {
      // The contract's rule (a pin, not a regression guard): a mismatched
      // record is worse than none, because the app re-scores it and the row is
      // then left with nothing.
      expect(row.source.title).toBe(row.title);
      expect(row.source.artist).toBe(row.artist);
      expect(row.source.album).toBe(row.album);
    }
  });

  test('a purchases failure is remembered, not re-paid on the next Play', async () => {
    bridge({ mock: { tier: 'PRIME' } });
    const resolver = instantiateAmazonPlugin(axe);
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    const read = jest.fn(async () => { throw new Error('purchases unavailable'); });
    resolver.getOwnedTracks = read;
    // The list cache is cleared between asks, so the second one really does
    // try the purchases again — and must not re-pay the read.
    await resolver.getArtistTopTracks({ name: 'Pink Floyd' }, {});
    resolver._topSongsCache = null;
    resolver._artistAsinCache = null;
    await resolver.getArtistTopTracks({ name: 'Pink Floyd' }, {});
    expect(read).toHaveBeenCalledTimes(1);
    expect(resolver._topSongsOwnedFailedAt).toEqual(expect.any(Number));
  });

  test('a plan or purchases read that fails attaches no source, and still answers the list', async () => {
    bridge({ mock: { tier: 'PRIME' } });
    const resolver = instantiateAmazonPlugin(axe);
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    resolver.getOwnedTracks = async () => { throw new Error('purchases unavailable'); };
    let rows = await resolver.getArtistTopTracks({ name: 'Pink Floyd' }, {});
    expect(bareRows(rows)).toEqual(bareRows(CONTRACT_ROWS));
    expect(rows.every((r) => !('source' in r))).toBe(true);
    // A plan that can't be read is not a licence to promise plays either.
    resolver.getOwnedTracks = async () => ({ byAsin: new Set([SONGS[0].asin]) });
    resolver.getPlan = async () => { throw new Error('config.json down'); };
    rows = await resolver.getArtistTopTracks({ name: 'Pink Floyd' }, {});
    expect(rows.every((r) => !('source' in r))).toBe(true);
    expect(warn).toHaveBeenCalled();
  });

  test('the limit is the caller’s, floored at the page’s own 20 and capped at 100', async () => {
    const ws = bridge({ pageFor: () => amazonTopSongsData(SONGS, { hasNextPage: false, token: null }) });
    const resolver = instantiateAmazonPlugin(axe);
    await resolver.getArtistTopTracks({ name: 'Pink Floyd', limit: 3 }, {});
    expect(ws.replayedPages[0].firstLimit).toBe(20);
    resolver._topSongsCache = null;
    await resolver.getArtistTopTracks({ name: 'Pink Floyd', limit: 500 }, {});
    expect(ws.replayedPages[ws.replayedPages.length - 1].firstLimit).toBe(100);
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
    // The next state read IS the drop: the generation check runs inside
    // sessionState, before anything is served or replayed.
    await resolver.sessionState();
    expect(resolver._topSongsCache).toBeNull();
    expect(resolver._artistAsinCache).toBeNull();
    expect(resolver._topSongsTemplate).toBeNull();
    // And the next ask starts over: a name search and a page flow again.
    const loadsBefore = ws.load.mock.calls.length;
    await resolver.getArtistTopTracks({ name: 'Pink Floyd' }, {});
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
