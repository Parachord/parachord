/**
 * Which recording a sync push writes for a track with no provider id.
 *
 * A studio cut and a live album's copy can share an artist and a title exactly,
 * so scoring names alone left a tie, and whichever the service listed first was
 * written to the remote playlist. resolveTracks picks with the app's shared
 * matcher (pickTrackMatch): the track's ISRC settles it, then its album breaks
 * the tie, and nothing below MIN_CONFIDENCE_THRESHOLD is written.
 */

const spotify = require('../../sync-providers/spotify');
const applemusic = require('../../sync-providers/applemusic');

const AM_TOKEN = JSON.stringify({ developerToken: 'dev', userToken: 'usr' });
const ok = (bodyObj) => {
  const text = JSON.stringify(bodyObj);
  return { ok: true, status: 200, headers: { get: () => null }, json: async () => bodyObj, text: async () => text };
};

// One catalog, served in each service's own shape. `hit.id` is the provider id.
const SERVICES = {
  Spotify: {
    serve: (hits) => jest.fn(async () => ok({ tracks: { items: hits.map((h) => ({
      uri: `spotify:track:${h.id}`,
      name: h.title,
      artists: [{ name: h.artist }],
      album: { name: h.album },
      external_ids: { isrc: h.isrc },
    })) } })),
    resolve: (track) => spotify.resolveTracks([track], 'tok'),
    idOf: (track) => track.spotifyUri.replace('spotify:track:', ''),
  },
  'Apple Music': {
    // The ISRC lookup answers empty, so the text search decides.
    serve: (hits) => jest.fn(async (url) => {
      if (String(url).includes('/me/storefront')) return ok({ data: [{ id: 'gb' }] });
      if (String(url).includes('filter[isrc]')) return ok({ data: [] });
      return ok({ results: { songs: { data: hits.map((h) => ({
        id: h.id,
        attributes: { name: h.title, artistName: h.artist, albumName: h.album, isrc: h.isrc },
      })) } } });
    }),
    resolve: (track) => applemusic.resolveTracks([track], AM_TOKEN),
    idOf: (track) => track.appleMusicCatalogId,
  },
};

const STUDIO = { id: 'studio', title: 'Leaders', artist: 'Katatonia', album: 'The Great Cold Distance', isrc: 'GBCQV0600001' };
const LIVE = { id: 'live', title: 'Leaders', artist: 'Katatonia', album: 'Live Consternation', isrc: 'GBCQV0700002' };
const ASKED = { title: 'Leaders', artist: 'Katatonia' };

afterEach(() => { jest.restoreAllMocks(); delete global.fetch; });

describe.each(Object.keys(SERVICES))('%s resolveTracks picks the recording asked for', (name) => {
  const { serve, resolve, idOf } = SERVICES[name];
  const pick = async (track, hits) => {
    global.fetch = serve(hits);
    const out = await resolve(track);
    expect(out.unreachable).toEqual([]);
    return out.resolved.length ? idOf(out.resolved[0]) : null;
  };

  test.each([
    ['studio', 'The Great Cold Distance', [LIVE, STUDIO]],
    ['studio', 'The Great Cold Distance', [STUDIO, LIVE]],
    ['live', 'Live Consternation', [STUDIO, LIVE]],
    ['live', 'Live Consternation', [LIVE, STUDIO]],
  ])('the %s copy for album "%s", whatever the order', async (id, album, hits) => {
    expect(await pick({ ...ASKED, album }, hits)).toBe(id);
  });

  test('the ISRC settles it, over the album and the order', async () => {
    const track = { ...ASKED, album: 'Live Consternation', isrc: STUDIO.isrc };
    expect(await pick(track, [LIVE, STUDIO])).toBe('studio');
  });

  test('an ISRC held only by one of the track’s sources counts', async () => {
    const track = { ...ASKED, sources: { qobuz: { isrc: STUDIO.isrc } } };
    expect(await pick(track, [LIVE, STUDIO])).toBe('studio');
  });

  test('another album is still written when it is the only copy', async () => {
    expect(await pick({ ...ASKED, album: 'The Great Cold Distance' }, [LIVE])).toBe('live');
  });

  test('a wrong artist is dropped, even on the album asked for', async () => {
    const cover = { ...STUDIO, id: 'cover', artist: 'Someone Else', isrc: 'USXXX0000001' };
    expect(await pick({ ...ASKED, album: STUDIO.album }, [cover])).toBeNull();
  });

  // Symbol-only titles fold to nothing, so the matcher's exact tier sees them
  // as equal; the floor is what refuses them.
  test('a match below the floor is never written', async () => {
    const other = { ...STUDIO, id: 'other', title: '???' };
    expect(await pick({ ...ASKED, title: '!!!' }, [other])).toBeNull();
  });

  test('a failed lookup is unreachable, not a miss', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    global.fetch = jest.fn(async (url) => {
      if (String(url).includes('/me/storefront')) return ok({ data: [{ id: 'gb' }] });
      throw new TypeError('fetch failed');
    });
    const out = await resolve({ ...ASKED, album: STUDIO.album, isrc: STUDIO.isrc });
    expect(out).toEqual({ resolved: [], unresolved: [], unreachable: [ASKED] });
  });
});

test('Spotify is asked for 10 results, the most it allows, in one request', async () => {
  global.fetch = SERVICES.Spotify.serve([STUDIO]);
  await spotify.resolveTracks([ASKED], 'tok');
  expect(global.fetch).toHaveBeenCalledTimes(1);
  expect(new URL(global.fetch.mock.calls[0][0]).searchParams.get('limit')).toBe('10');
});
