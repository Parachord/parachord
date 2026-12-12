/**
 * Amazon Music 1.26.0 returns its search results, unfiltered (parachord#1258
 * step 2).
 *
 * The plug-in used to pick one result with a copy of the platform's artist and
 * title rules — 129 lines, a PASS-1/2/3 ranking it had to keep in step with
 * `validateResolvedTrack`, plus its own version-word list. The app picks now,
 * with the shared matcher, where the album is a tie-break between two
 * recordings of one song and the gate runs once, in one place.
 *
 * What stays in the plug-in is the search itself, which is service-specific:
 * the quoted by-form over the songs spec page, the plan gate, the not-ready
 * throws. The OR-union brings noise rows matching the literal "or"/"by"
 * keywords; the app's gate drops them.
 */

const fs = require('fs');
const path = require('path');
const { pickResolveAnswer } = require('../../sync-providers/resolve-answer');

function loadAxe(id) {
  return JSON.parse(fs.readFileSync(path.join(__dirname, `../../plugins/${id}.axe`), 'utf8'));
}

// Builds the resolver the way resolver-loader.js does, the #1402 plugin library
// included (_lib materialized and CALLED once, frozen, injected as this.lib).
function instantiate(axe, RegExpImpl = RegExp) {
  const { _lib: libSource, ...methods } = axe.implementation;
  const resolver = { id: axe.manifest.id, lib: null };
  if (libSource !== undefined) {
    const factory = new Function('return ' + libSource)();
    const lib = factory();
    if (!lib || typeof lib !== 'object') throw new Error('_lib must return the library (an object)');
    resolver.lib = Object.freeze(lib);
  }
  for (const [key, src] of Object.entries(methods)) {
    const fn = new Function('RegExp', 'return ' + src)(RegExpImpl);
    resolver[key] = (...args) => fn.apply(resolver, args);
  }
  return resolver;
}

const axe = loadAxe('amazonmusic');

// #1356 M5: the plug-in's own spec-search runner answers through the
// window.electron.webSession bridge (signed in, Music Unlimited, and the page
// flow's load/pageFetch pair serving the rows as a spec envelope).
function serve(rows) {
  const tracks = rows.map((row, i) => ({
    asin: row.asin || `song-${i}`,
    title: row.title,
    artist: row.artist,
    album: row.album || 'Album',
    duration: row.duration || 200,
  }));
  const envelope = {
    data: {
      specificationSearch: {
        result: [{
          edges: tracks.map((t) => ({
            node: {
              __typename: 'Track',
              id: t.asin,
              title: t.title,
              contributingArtists: { edges: [{ role: 'PRIMARY', node: { name: t.artist } }] },
              album: { shortTitle: t.album },
              duration: t.duration,
            },
          })),
        }],
      },
    },
  };
  const captureFor = (url) => {
    // The flow's own searchText comes out of the URL (the builder put it
    // there) — the matcher keys on variables.searchText.
    const m = decodeURIComponent(String(url)).match(/\/search\/(.+)\/songs$/);
    const searchText = m ? m[1] : '';
    return [{
      url: 'https://gql.music.amazon.com/',
      method: 'POST',
      body: JSON.stringify({
        operationName: 'SpecSearchSeeMorePage',
        variables: { searchText, specType: 'track', firstLimit: 30 },
        extensions: { persistedQuery: { version: 1, sha256Hash: 'hash' } },
      }),
      headers: { 'x-api-key': 'k', 'csrf-token': 't', 'csrf-rnd': 'r', 'csrf-ts': '1' },
    }];
  };
  const load = jest.fn().mockImplementation(async (_id, url) => ({
    success: true, finalUrl: url, captures: captureFor(url),
  }));
  global.window = {
    electron: {
      webSession: {
        state: jest.fn().mockResolvedValue({
          success: true,
          url: 'https://music.amazon.com/search/x/songs',
          signInUrl: null,
          cookieNames: ['at-main', 'sess-at-main'],
        }),
        fetch: jest.fn().mockResolvedValue({
          success: true, status: 200, headers: {},
          text: JSON.stringify({ tier: 'UNLIMITED_AUDIO', customerId: 'A1' }),
        }),
        load,
        pageFetch: jest.fn().mockResolvedValue({
          success: true, status: 200, text: JSON.stringify(envelope),
        }),
      },
    },
  };
  return { load };
}

const resolve = (artist, title, album = null) =>
  instantiate(axe).resolve(artist, title, album, {});

beforeEach(() => {
  jest.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
  jest.restoreAllMocks();
  delete global.window;
});

describe('amazonmusic resolve hands its results to the app', () => {
  const STUDIO = { asin: 'STUDIO', title: 'Around the World', artist: 'Daft Punk', album: 'Homework' };
  const LIVE = { asin: 'LIVE', title: 'Around the World (Live)', artist: 'Daft Punk', album: 'Alive 2007' };
  const NOISE = { asin: 'NOISE', title: 'Or By', artist: 'Somebody Else', album: 'X' };

  test('is a list, in the service’s order, not one pick', async () => {
    serve([LIVE, STUDIO]);
    const answer = await resolve('Daft Punk', 'Around the World');
    expect(Array.isArray(answer)).toBe(true);
    expect(answer.map((t) => t.amazonAsin)).toEqual(['LIVE', 'STUDIO']);
  });

  test('is unfiltered: the OR-union noise is the gate’s to drop, not the plug-in’s', async () => {
    serve([NOISE, STUDIO]);
    const answer = await resolve('Daft Punk', 'Around the World');
    expect(answer).toHaveLength(2);
    expect(pickResolveAnswer(answer, { artist: 'Daft Punk', title: 'Around the World' }).amazonAsin)
      .toBe('STUDIO');
  });

  test('the app prefers the studio cut over a live version ranked above it', async () => {
    serve([LIVE, STUDIO]);
    const answer = await resolve('Daft Punk', 'Around the World', 'Homework');
    expect(pickResolveAnswer(answer, { artist: 'Daft Punk', title: 'Around the World', album: 'Homework' }).amazonAsin)
      .toBe('STUDIO');
  });

  // The picking rules that used to live in this plug-in's PASS-1/2/3 ranking
  // (and in plugin-credit-match.test.js), now asserted against the picker that
  // owns them, over Amazon's own rows.
  const pickAmong = async (rows, artist, title, album = null) => {
    serve(rows);
    return pickResolveAnswer(await resolve(artist, title, album), { artist, title, album });
  };

  test('a live or remixed version never beats the exact title', async () => {
    const hit = await pickAmong([
      { asin: 'L', artist: 'Daft Punk', title: 'Around the World (Live 2007)' },
      { asin: 'R', artist: 'Daft Punk', title: 'Around the World (Remix)' },
      { asin: 'E', artist: 'Daft Punk', title: 'Around the World' },
    ], 'Daft Punk', 'Around the World');
    expect(hit.amazonAsin).toBe('E');
  });

  test('without an exact match, a non-variant containment match beats a variant', async () => {
    const hit = await pickAmong([
      { asin: 'K', artist: 'Daft Punk', title: 'Around the World (Karaoke Version)' },
      { asin: 'M', artist: 'Daft Punk', title: 'Around the World - Remastered' },
    ], 'Daft Punk', 'Around the World');
    expect(hit.amazonAsin).toBe('M');
  });

  test('a variant is still used when it is the only containment match', async () => {
    const hit = await pickAmong([
      { asin: 'L', artist: 'Daft Punk', title: 'Around the World (Live)' },
    ], 'Daft Punk', 'Around the World');
    expect(hit.amazonAsin).toBe('L');
  });

  test('a version word the request names is not held against a result', async () => {
    expect((await pickAmong([
      { asin: 'S', artist: 'Oasis', title: 'Live Forever' },
    ], 'Oasis', 'Live Forever')).amazonAsin).toBe('S');
    // Asked for the live cut, both rows are candidates and the asked-for one wins.
    expect((await pickAmong([
      { asin: 'P', artist: 'Daft Punk', title: 'Around the World' },
      { asin: 'L', artist: 'Daft Punk', title: 'Around the World (Live)' },
    ], 'Daft Punk', 'Around the World (Live)')).amazonAsin).toBe('L');
  });

  test('a joint credit is the same artist however it is joined', async () => {
    const hit = await pickAmong([
      { asin: 'SOLO', artist: 'Erykah Badu', title: 'Breezy' },
      { asin: 'JOINT', artist: 'Erykah Badu & The Alchemist', title: 'Breezy' },
    ], 'Erykah Badu and The Alchemist', 'Breezy');
    expect(hit.amazonAsin).toBe('JOINT');
  });

  test('a non-Latin title stays intact through the pick', async () => {
    serve([{ asin: 'B9', title: 'На рахунок три', artist: 'Tember Blanche', album: 'На рахунок три' }]);
    expect(pickResolveAnswer(await resolve('Tember Blanche', 'На рахунок три'),
      { artist: 'Tember Blanche', title: 'На рахунок три' }).amazonAsin).toBe('B9');
  });

  test('the search is the field-scoped query first, over the songs page', async () => {
    const { load } = serve([STUDIO]);
    await resolve('Daft Punk', 'Around the World');
    expect(load).toHaveBeenCalledTimes(1);
    // The first of the search's two queries (amazonSongSearchUrls): the one
    // that loads the page; the quoted title-first pair replays its template.
    expect(decodeURIComponent(load.mock.calls[0][1])).toContain('track:"Around the World" artist:"Daft Punk"');
  });

  test('an empty answer is a list too', async () => {
    serve([]);
    expect(await resolve('Nobody', 'Nothing')).toEqual([]);
    expect(pickResolveAnswer([], { artist: 'Nobody', title: 'Nothing' })).toBeNull();
  });

  test('a signed-out search still throws not-signed-in, never a miss', async () => {
    serve([STUDIO]);
    global.window.electron.webSession.state = jest.fn().mockResolvedValue({
      success: true, url: 'https://music.amazon.com/', signInUrl: null, cookieNames: [],
    });
    await expect(resolve('Daft Punk', 'Around the World')).rejects.toMatchObject({ notReady: true });
  });
});

describe('amazonmusic resolve keeps working without unicode property escapes', () => {
  // An engine without them: the plug-in has no regex that needs one now, and
  // the list it returns is judged by the app, so nothing can miss here.
  function NoPropertyEscapes(pattern, flags) {
    if (/\\p\{/.test(String(pattern))) throw new SyntaxError('Invalid regular expression');
    return new RegExp(pattern, flags);
  }

  test('has no property-escape regex literal in resolve', () => {
    expect(axe.implementation.resolve).not.toMatch(/(?<!\\)\\p\{/);
  });

  test('returns the same list on such an engine', async () => {
    serve([{ asin: 'A1', title: 'Song', artist: 'Björk & José González' }]);
    const answer = await instantiate(axe, NoPropertyEscapes).resolve('Bjork and Jose Gonzalez', 'Song', null, {});
    expect(answer.map((t) => t.title)).toEqual(['Song']);
  });
});
