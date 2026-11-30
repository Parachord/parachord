/**
 * Subsonic 0.6.0 returns its search results, unfiltered (parachord#1258 step 2).
 *
 * The plug-in used to pick one result with a copy of the platform's artist and
 * title rules. Now the app picks, with the shared matcher, because only the app
 * can prefer the album the request names — and a studio cut and a live album's
 * copy of one song share an artist and a title exactly. Katatonia's "Leaders"
 * (The Great Cold Distance) played from Live Consternation while the studio
 * album sat on the same server.
 *
 * What the plug-in still owns is how to ask a Subsonic server, which is
 * service-specific: Navidrome requires every word of the query.
 */

const fs = require('fs');
const path = require('path');
const { pickResolveAnswer } = require('../../sync-providers/resolve-answer');

const ROOT = path.join(__dirname, '..', '..');
const CONFIG = { serverUrl: 'http://navidrome.local:4533', username: 'alice', password: 'sekret' };

function loadAxe() {
  return JSON.parse(fs.readFileSync(path.join(ROOT, 'plugins/subsonic.axe'), 'utf8'));
}

// Builds the resolver the way resolver-loader.js does (_lib materialized, frozen,
// injected as this.lib).
function instantiate(axe) {
  const { _lib: libSource, ...methods } = axe.implementation;
  const resolver = { id: axe.manifest.id, lib: null };
  if (libSource !== undefined) {
    const lib = new Function('return ' + libSource)()();
    resolver.lib = Object.freeze(lib);
  }
  for (const [key, src] of Object.entries(methods)) {
    const fn = new Function('return ' + src)();
    resolver[key] = (...args) => fn.apply(resolver, args);
  }
  return resolver;
}

function subsonicResponse(songs) {
  return {
    ok: true,
    status: 200,
    json: async () => ({ 'subsonic-response': { status: 'ok', searchResult3: { song: songs } } }),
  };
}

// A server that holds `songs`; every query is recorded so the shape it was asked
// in can be asserted.
function serve(songs = []) {
  global.window = { crypto: require('crypto').webcrypto };
  const queries = [];
  global.fetch = jest.fn(async (url) => {
    queries.push(decodeURIComponent(new URL(url).searchParams.get('query')));
    return subsonicResponse(songs);
  });
  return queries;
}

const axe = loadAxe();
const resolve = (artist, title, album = null) =>
  instantiate(axe).resolve(artist, title, album, CONFIG);

describe('subsonic resolve hands its results to the app', () => {
  const STUDIO = { id: '1', title: 'Leaders', artist: 'Katatonia', album: 'The Great Cold Distance', duration: 259 };
  const LIVE = { id: '2', title: 'Leaders', artist: 'Katatonia', album: 'Live Consternation', duration: 340 };

  test('is a list, not the server’s first hit', async () => {
    serve([LIVE, STUDIO]);
    const answer = await resolve('Katatonia', 'Leaders', 'The Great Cold Distance');
    expect(Array.isArray(answer)).toBe(true);
    expect(answer.map((t) => t.subsonicId)).toEqual(['2', '1']);
    expect(answer[0].album).toBe('Live Consternation');
  });

  test('is unfiltered: the plug-in no longer drops what its own copy refused', async () => {
    // A cover of the requested song by another artist used to be dropped here,
    // which is how a plug-in narrower than the platform's gate lost a track.
    serve([
      { id: '1', title: 'Leaders', artist: 'Katatonia', album: 'The Great Cold Distance' },
      { id: '2', title: 'Leaders', artist: 'A Tribute Band', album: 'Tributes' },
      { id: '3', title: 'Other Song', artist: 'Katatonia', album: 'The Great Cold Distance' },
    ]);
    const answer = await resolve('Katatonia', 'Leaders');
    expect(answer).toHaveLength(3);
  });

  test('the app’s picker takes the album asked for, whatever order the server used', async () => {
    serve([LIVE, STUDIO]);
    const answer = await resolve('Katatonia', 'Leaders', 'The Great Cold Distance');
    const picked = pickResolveAnswer(answer, {
      artist: 'Katatonia', title: 'Leaders', album: 'The Great Cold Distance',
    });
    expect(picked.album).toBe('The Great Cold Distance');
  });

  test('a recording MBID the server tags settles it without the album', async () => {
    // The live copy carries no id: the requested recording's id must be what
    // decides, not a second tag.
    serve([
      { ...LIVE },
      { ...STUDIO, musicBrainzId: 'a1b2c3d4-1111-4222-8333-444455556666' },
    ]);
    const answer = await resolve('Katatonia', 'Leaders', null);
    const picked = pickResolveAnswer(answer, {
      artist: 'Katatonia', title: 'Leaders', mbid: 'A1B2C3D4-1111-4222-8333-444455556666',
    });
    expect(picked.subsonicId).toBe('1');
  });

  test('an empty answer is a list too: nothing to pick', async () => {
    serve([]);
    expect(await resolve('Katatonia', 'Leaders')).toEqual([]);
    const picked = pickResolveAnswer([], { artist: 'Katatonia', title: 'Leaders' });
    expect(picked).toBeNull();
  });

  test('a server that fails throws, so the host records no miss', async () => {
    global.window = { crypto: require('crypto').webcrypto };
    global.fetch = jest.fn(async () => ({ ok: false, status: 503, json: async () => ({}) }));
    await expect(resolve('Katatonia', 'Leaders')).rejects.toThrow(/Subsonic search failed: HTTP 503/);
  });

  test('an unconfigured plug-in is an empty list, without a request', async () => {
    global.window = { crypto: require('crypto').webcrypto };
    global.fetch = jest.fn();
    const answer = await instantiate(axe).resolve('Katatonia', 'Leaders', null, {});
    expect(answer).toEqual([]);
    expect(global.fetch).not.toHaveBeenCalled();
  });
});

describe('subsonic search keeps the recording MBID the server tags', () => {
  const song = { id: '1', title: 'Leaders', artist: 'Katatonia', album: 'The Great Cold Distance' };

  const mbidOf = async (extra) => {
    serve([{ ...song, ...extra }]);
    const [hit] = await resolve('Katatonia', 'Leaders');
    return hit && (hit.mbid || null);
  };

  test.each([
    ['musicBrainzId', 'a1b2c3d4-1111-4222-8333-444455556666'],
    ['mbzRecordingId', 'a1b2c3d4-1111-4222-8333-444455556666'],
    ['recordingMbid', 'a1b2c3d4-1111-4222-8333-444455556666'],
  ])('%s is normalized to a lowercase mbid', async (field, id) => {
    expect(await mbidOf({ [field]: id.toUpperCase() })).toBe(id);
  });

  test.each([
    ['an id of another MusicBrainz entity, which no shape check can tell apart', 'a1b2c3d4-1111-4222-8333-444455556667'],
    ['garbage', 'not-a-uuid'],
    ['an empty string', ''],
    ['a non-string', 42],
  ])('%s → kept as it is only when it is a UUID', async (_label, value) => {
    const got = await mbidOf({ musicBrainzId: value });
    const isUuid = typeof value === 'string' && /^[0-9a-f]{8}-/i.test(value);
    expect(got).toBe(isUuid ? value : null);
  });

  test('the first field holding a valid UUID wins, so a malformed one hides nothing', async () => {
    expect(await mbidOf({
      mbzRecordingId: 'not-a-uuid',
      musicBrainzId: 'a1b2c3d4-1111-4222-8333-444455556666',
    })).toBe('a1b2c3d4-1111-4222-8333-444455556666');
  });
});

// The query shape is the part this plug-in still owns, and it has to stay right
// now that it returns a list. (These vectors came from plugin-credit-match.test.js,
// which Amazon Music's switch retired in the layer above.)
// A self-hosted server's search requires every word of the query (Navidrome ANDs
// its tokens, in both its FTS and legacy backends, after dropping punctuation), so
// a word only the request's credit has finds nothing.
describe('subsonic resolve asks a server that requires every query word', () => {
  const words = (s) => s.toLowerCase().match(/[^\s,&()[\]."']+/g) || [];

  // A library that answers the way Navidrome does: every query word must be a
  // prefix of a word in the row's text.
  const serveLibrary = (rows) => {
    global.window = { crypto: require('crypto').webcrypto };
    const queries = [];
    global.fetch = jest.fn(async (url) => {
      const query = decodeURIComponent(new URL(url).searchParams.get('query'));
      queries.push(query);
      const found = rows.filter((row) => {
        const have = words(`${row.artist} ${row.title} ${row.album || ''}`);
        return words(query).every((w) => have.some((h) => h.startsWith(w)));
      });
      return subsonicResponse(found.map((row, i) => ({ id: `song-${i}`, duration: 200, ...row })));
    });
    return queries;
  };

  test.each([
    ['Erykah Badu and The Alchemist', 'Erykah Badu & The Alchemist'],
    ['Erykah Badu x The Alchemist', 'Erykah Badu & The Alchemist'],
    ['Shakey Graves feat. Sierra Ferrell', 'Shakey Graves, Sierra Ferrell'],
    ['Shakey Graves ft Sierra Ferrell', 'Shakey Graves, Sierra Ferrell'],
    ['Shakey Graves featuring Sierra Ferrell', 'Shakey Graves, Sierra Ferrell'],
    ['Shakey Graves (feat. Sierra Ferrell)', 'Shakey Graves, Sierra Ferrell'],
  ])('asked for %s, finds %s and the app picks it', async (asked, tagged) => {
    serveLibrary([{ artist: tagged, title: 'Song' }]);
    const hits = await resolve(asked, 'Song');
    expect(hits.map((h) => h.artist)).toEqual([tagged]);
    // End to end: the row the server found is the row the app plays.
    expect(pickResolveAnswer(hits, { artist: asked, title: 'Song' }).artist).toBe(tagged);
  });

  test('a credit in the requested title stays out of the query', async () => {
    serveLibrary([{ artist: 'Artist One', title: 'Song (ft. Artist Two)' }]);
    const hits = await resolve('Artist One', 'Song (feat. Artist Two)');
    expect(hits.map((h) => h.title)).toEqual(['Song (ft. Artist Two)']);
    expect(pickResolveAnswer(hits, { artist: 'Artist One', title: 'Song (feat. Artist Two)' }).title)
      .toBe('Song (ft. Artist Two)');
  });

  test('names that contain a join word keep it', async () => {
    const queries = serveLibrary([{ artist: 'Malcolm X', title: 'Song' }]);
    await resolve('Malcolm X', 'Song');
    await resolve('Little Feat', 'Song');
    await resolve('And One', 'Song');
    expect(queries).toEqual(['Malcolm X Song', 'Little Feat Song', 'And One Song']);
  });

  test('a title that is only a credit is still searched for in full', async () => {
    const queries = serveLibrary([]);
    await resolve('Artist One', '(feat. Artist Two)');
    expect(queries).toEqual(['Artist One (feat. Artist Two)']);
  });

  test('a title left as punctuation once the credit comes off is asked that way', async () => {
    // "… (feat. B)": the part before the credit has no words, and searching it
    // with the credit would AND words the library's own tag doesn't carry.
    const queries = serveLibrary([]);
    await resolve('Artist One', '… (feat. Artist Two)');
    expect(queries).toEqual(['Artist One …']);
  });

  test('sends the requested spelling, not a folded one', async () => {
    const queries = serveLibrary([]);
    await resolve('Björk', 'バカンス');
    expect(queries).toEqual(['Björk バカンス']);
  });
});

describe('subsonic resolve stays engine-portable', () => {
  test('has no property-escape regex literal, which would stop the function parsing', () => {
    expect(axe.implementation.resolve).not.toMatch(/(?<!\\)\\p\{/);
  });

  test('builds the query without a RegExp, so no engine difference can reach it', async () => {
    // The guard above is the assertion; this pins why it holds today.
    expect(axe.implementation.resolve).not.toMatch(/new RegExp|RegExp\(/);
    serve([]);
    await expect(resolve('Björk', 'バカンス')).resolves.toEqual([]);
  });
});
