// Similar artists and tracks from every plug-in that names them (#1539):
// which plug-ins are asked, in what order, what counts as a failure, and how
// the answers merge.

const fs = require('fs');
const path = require('path');
const {
  similarProviders,
  askEach,
  askInTurn,
  firstAnswer,
  mergeSimilarArtists,
  mergeSimilarTracks,
  sourcesIn,
} = require('../../src/renderer/lib/similar-music');
const ResolverLoader = require('../../resolver-loader');

const fakeLoader = (resolvers) => ({
  getSimilarArtistsResolvers: () => resolvers.filter((r) => r.capabilities.similarArtists),
  getSimilarTracksResolvers: () => resolvers.filter((r) => r.capabilities.similarTracks),
  getArtistTopTracksResolvers: () => resolvers.filter((r) => r.capabilities.artistTopTracks),
  getBiographyResolvers: () => resolvers.filter((r) => r.capabilities.biography),
  getArtistReleasesResolvers: () => resolvers.filter((r) => r.capabilities.artistReleases),
});

describe('similarProviders', () => {
  const loader = fakeLoader([
    { id: 'lastfm', capabilities: { similarArtists: true, similarTracks: true, artistTopTracks: true, biography: true } },
    { id: 'listenbrainz', capabilities: { similarArtists: true, artistTopTracks: true } },
    { id: 'wikipedia', capabilities: { biography: true } },
    { id: 'spotify', capabilities: { similarArtists: true, artistReleases: true } },
    { id: 'stray', capabilities: { similarArtists: true } },
  ]);
  const base = { activeIds: ['spotify'], order: ['spotify', 'listenbrainz', 'lastfm'], metaIds: ['lastfm', 'listenbrainz'] };

  test('active plug-ins and meta-services, in the user’s order', () => {
    const ids = similarProviders(loader, 'similarArtists', base).map((r) => r.id);
    // The inactive content plug-in is left out; active ones lead.
    expect(ids).toEqual(['spotify', 'listenbrainz', 'lastfm']);
  });

  test('a plug-in switched off is left out', () => {
    const ids = similarProviders(loader, 'similarArtists', { ...base, isOff: (id) => id === 'lastfm' }).map((r) => r.id);
    expect(ids).toEqual(['spotify', 'listenbrainz']);
  });

  test('by capability', () => {
    expect(similarProviders(loader, 'similarTracks', base).map((r) => r.id)).toEqual(['lastfm']);
    expect(similarProviders(loader, 'artistTopTracks', base).map((r) => r.id)).toEqual(['listenbrainz', 'lastfm']);
    expect(similarProviders(loader, 'artistReleases', base).map((r) => r.id)).toEqual(['spotify']);
    // Bios (#1539 step 6): a meta-service missing from metaIds isn't asked.
    expect(similarProviders(loader, 'biography', base).map((r) => r.id)).toEqual(['lastfm']);
    expect(similarProviders(loader, 'biography', { ...base, metaIds: ['wikipedia', 'lastfm'], order: ['wikipedia', 'lastfm'] }).map((r) => r.id)).toEqual(['wikipedia', 'lastfm']);
    expect(similarProviders(loader, 'nope', base)).toEqual([]);
    expect(similarProviders(null, 'similarArtists', base)).toEqual([]);
  });

  test('artistTopTracks puts meta-services before content plug-ins (only this capability)', () => {
    // Last.fm (built-in key) and ListenBrainz answer artistTopTracks before
    // active content plug-ins like Amazon Music, so Amazon is only asked as
    // fallback when neither answers (e.g. Last.fm switched off). Other
    // capabilities (such as artistReleases) keep active content plug-ins first.
    const content = fakeLoader([
      { id: 'amazonmusic', capabilities: { artistTopTracks: true, artistReleases: true } },
      { id: 'lastfm', capabilities: { artistTopTracks: true, artistReleases: true } },
      { id: 'listenbrainz', capabilities: { artistTopTracks: true } },
    ]);
    const opts = {
      activeIds: ['amazonmusic'],
      order: ['amazonmusic', 'listenbrainz', 'lastfm'],
      metaIds: ['lastfm', 'listenbrainz'],
    };
    expect(similarProviders(content, 'artistTopTracks', opts).map((r) => r.id)).toEqual(['listenbrainz', 'lastfm', 'amazonmusic']);
    // When meta-services aren't listed in `order` (as in the app's resolverOrder),
    // they still lead in loader order ahead of active content plug-ins.
    expect(similarProviders(content, 'artistTopTracks', { ...opts, order: ['amazonmusic'] }).map((r) => r.id))
      .toEqual(['lastfm', 'listenbrainz', 'amazonmusic']);
    // With Last.fm and ListenBrainz switched off, Amazon answers.
    expect(similarProviders(content, 'artistTopTracks', {
      ...opts,
      isOff: (id) => id === 'lastfm' || id === 'listenbrainz',
    }).map((r) => r.id)).toEqual(['amazonmusic']);
    // Switched off by its "Use metadata from" switch (#1505): not asked.
    expect(similarProviders(content, 'artistTopTracks', {
      ...opts,
      isOff: (id) => id === 'amazonmusic',
    }).map((r) => r.id)).toEqual(['listenbrainz', 'lastfm']);
    // A music plug-in that isn't on is not asked (it can't play or search).
    expect(similarProviders(content, 'artistTopTracks', { ...opts, activeIds: [] }).map((r) => r.id))
      .toEqual(['listenbrainz', 'lastfm']);
    // artistReleases keeps content plug-ins ahead of meta-services.
    expect(similarProviders(content, 'artistReleases', opts).map((r) => r.id)).toEqual(['amazonmusic', 'lastfm']);
  });
});

describe('askEach', () => {
  const providers = [{ id: 'a' }, { id: 'b' }];

  test('one failing plug-in leaves the others’ answers', async () => {
    const out = await askEach(providers, async (p) => {
      if (p.id === 'a') throw new Error('refused');
      return [{ name: 'X' }];
    });
    expect(out).toEqual({ answers: [{ id: 'b', items: [{ name: 'X' }] }], failed: false });
  });

  test('an empty answer is an answer, not a failure', async () => {
    const out = await askEach(providers, async () => []);
    expect(out.failed).toBe(false);
    expect(out.answers).toHaveLength(2);
  });

  test('failed when none answered, or there was nobody to ask', async () => {
    expect((await askEach(providers, async () => { throw new Error('down'); })).failed).toBe(true);
    expect(await askEach([], async () => [])).toEqual({ answers: [], failed: true });
  });

  test('a synchronous throw is a failure too', async () => {
    const out = await askEach([{ id: 'a' }], () => { throw new Error('boom'); });
    expect(out.failed).toBe(true);
  });
});

describe('askInTurn', () => {
  const providers = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];

  test('asks one at a time and stops at the first accepted answer', async () => {
    const asked = [];
    const out = await askInTurn(providers, async (p) => { asked.push(p.id); return p.id === 'a' ? null : { n: p.id }; });
    expect(asked).toEqual(['a', 'b']);
    expect(out).toEqual({ answer: { id: 'b', value: { n: 'b' } }, first: null, stopped: false, failed: false });
  });

  test('a throw is skipped; a turned-down answer is kept as `first`', async () => {
    const out = await askInTurn(providers, async (p) => {
      if (p.id === 'a') throw new Error('down');
      return { releases: p.id === 'b' ? [] : [1] };
    }, { accept: (v) => v.releases.length > 0 });
    expect(out.answer).toEqual({ id: 'c', value: { releases: [1] } });
    expect(out.first).toEqual({ id: 'b', value: { releases: [] } });
  });

  test('stop() ends it before the next ask', async () => {
    const asked = [];
    let done = false;
    const out = await askInTurn(providers, async (p) => { asked.push(p.id); done = true; return null; }, { stop: () => done });
    expect(asked).toEqual(['a']);
    expect(out.stopped).toBe(true);
  });

  test('askInTurn with non-empty accept stops before Amazon when Last.fm answers, and falls back when it does not', async () => {
    const providers = [{ id: 'lastfm' }, { id: 'listenbrainz' }, { id: 'amazonmusic' }];
    const called = [];
    const hit = await askInTurn(providers, async (p) => {
      called.push(p.id);
      if (p.id === 'lastfm') return [{ title: 'Creep', artist: 'Radiohead' }];
      return [{ title: 'Karma Police', artist: 'Radiohead' }];
    }, { accept: (v) => Array.isArray(v) && v.length > 0 });
    expect(called).toEqual(['lastfm']);
    expect(hit.answer.id).toBe('lastfm');

    const fallbackCalled = [];
    const fallback = await askInTurn(providers, async (p) => {
      fallbackCalled.push(p.id);
      if (p.id === 'lastfm') return [];
      if (p.id === 'listenbrainz') throw new Error('signed out');
      return [{ title: 'Time', artist: 'Pink Floyd' }];
    }, { accept: (v) => Array.isArray(v) && v.length > 0 });
    expect(fallbackCalled).toEqual(['lastfm', 'listenbrainz', 'amazonmusic']);
    expect(fallback.answer).toEqual({ id: 'amazonmusic', value: [{ title: 'Time', artist: 'Pink Floyd' }] });
    expect(fallback.failed).toBe(false);
  });

  test('failed only when nobody answered at all', async () => {
    expect((await askInTurn(providers, async () => { throw new Error('x'); })).failed).toBe(true);
    expect((await askInTurn([], async () => null)).failed).toBe(true);
    expect((await askInTurn(providers, async () => null)).failed).toBe(false);
  });
});

describe('firstAnswer', () => {
  test('the first plug-in with any items wins; lists are never merged', () => {
    const lists = [
      { id: 'listenbrainz', items: [] },
      { id: 'lastfm', items: [{ title: 'Creep' }] },
      { id: 'other', items: [{ title: 'Nude' }] },
    ];
    expect(firstAnswer(lists)).toEqual({ id: 'lastfm', items: [{ title: 'Creep' }] });
    expect(firstAnswer([{ id: 'a', items: [] }])).toBeNull();
    expect(firstAnswer(undefined)).toBeNull();
  });
});

describe('mergeSimilarArtists', () => {
  test('one entry per name: the higher match, the first mbid, every source', () => {
    const merged = mergeSimilarArtists([
      { id: 'lastfm', items: [{ name: 'Muse', match: 80, url: 'u' }, { name: 'Thom Yorke', match: 60 }] },
      { id: 'listenbrainz', items: [{ name: 'muse ', match: 95, mbid: 'm-1' }, { name: 'Nirvana', match: 100, mbid: 'n' }] },
    ]);
    expect(merged).toEqual([
      { name: 'Muse', mbid: 'm-1', url: 'u', match: 95, sources: ['lastfm', 'listenbrainz'] },
      { name: 'Thom Yorke', mbid: undefined, url: undefined, match: 60, sources: ['lastfm'] },
      { name: 'Nirvana', mbid: 'n', url: undefined, match: 100, sources: ['listenbrainz'] },
    ]);
    expect(sourcesIn(merged)).toEqual(['lastfm', 'listenbrainz']);
  });

  test('skips rows without a name', () => {
    expect(mergeSimilarArtists([{ id: 'a', items: [null, { name: '' }, { match: 3 }] }])).toEqual([]);
  });
});

describe('mergeSimilarTracks', () => {
  test('one entry per artist and title, matched loosely', () => {
    const merged = mergeSimilarTracks([
      { id: 'a', items: [{ artist: 'Radiohead', title: 'Karma Police', match: 40 }] },
      { id: 'b', items: [{ artist: 'radiohead', title: 'Karma Police ', match: 70, mbid: 'r' }, { artist: 'Muse', title: 'Uprising', match: 10 }] },
    ]);
    expect(merged).toEqual([
      { artist: 'Radiohead', title: 'Karma Police', mbid: 'r', match: 70, sources: ['a', 'b'] },
      { artist: 'Muse', title: 'Uprising', mbid: undefined, match: 10, sources: ['b'] },
    ]);
  });
});

describe('resolver-loader', () => {
  const loader = new ResolverLoader();
  const register = (id, capabilities, impl) => loader.resolvers.set(id, { id, capabilities, config: { saved: true }, ...impl });

  beforeEach(() => loader.resolvers.clear());

  test('lists plug-ins by capability and method', () => {
    register('a', { similarArtists: true }, { getSimilarArtists: async () => [] });
    register('b', { similarArtists: true }, {}); // an older install without the method
    register('c', { similarTracks: true }, { getSimilarTracks: async () => [] });
    expect(loader.getSimilarArtistsResolvers().map((r) => r.id)).toEqual(['a']);
    expect(loader.getSimilarTracksResolvers().map((r) => r.id)).toEqual(['c']);
  });

  test('passes the query and config, drops nameless rows', async () => {
    const seen = [];
    register('a', { similarArtists: true }, {
      getSimilarArtists: async (q, config) => { seen.push([q, config]); return [{ name: 'Muse' }, { name: ' ' }, null]; },
    });
    await expect(loader.getSimilarArtists('a', { name: 'Radiohead', limit: 3 }, { apiKey: 'k' })).resolves.toEqual([{ name: 'Muse' }]);
    expect(seen).toEqual([[{ name: 'Radiohead', limit: 3 }, { apiKey: 'k' }]]);
  });

  test('a plug-in that throws rejects, never answers []', async () => {
    const spy = jest.spyOn(console, 'error').mockImplementation(() => {});
    register('a', { similarTracks: true }, { getSimilarTracks: async () => { throw new Error('refused'); } });
    await expect(loader.getSimilarTracks('a', { artist: 'A', title: 'B' })).rejects.toThrow('refused');
    spy.mockRestore();
  });

  test('artist top tracks: by capability and method, dropping untitled rows, rejecting on a throw', async () => {
    register('a', { artistTopTracks: true }, { getArtistTopTracks: async (q) => [{ title: 'Creep', artist: q.name }, { title: ' ' }, null] });
    register('b', { artistTopTracks: true }, {});
    register('c', { artistTopTracks: true }, { getArtistTopTracks: async () => { throw new Error('refused'); } });
    expect(loader.getArtistTopTracksResolvers().map((r) => r.id)).toEqual(['a', 'c']);
    await expect(loader.getArtistTopTracks('a', { name: 'Radiohead' })).resolves.toEqual([{ title: 'Creep', artist: 'Radiohead' }]);
    const spy = jest.spyOn(console, 'error').mockImplementation(() => {});
    await expect(loader.getArtistTopTracks('c', { name: 'Radiohead' })).rejects.toThrow('refused');
    spy.mockRestore();
    await expect(loader.getArtistTopTracks('b', { name: 'Radiohead' })).resolves.toEqual([]);
  });

  test('artist releases: the artist and titled releases, null for a miss, rejecting on a throw', async () => {
    register('a', { artistReleases: true }, {
      getArtistReleases: async (q) => ({ artist: { name: q.name }, releases: [{ id: 'x1', title: 'Kid A' }, { id: '', title: 'No id' }, { id: 7, title: ' ' }, null] }),
    });
    register('b', { artistReleases: true }, { getArtistReleases: async () => ({ artist: {}, releases: [] }) });
    register('c', { artistReleases: true }, { getArtistReleases: async () => { throw new Error('refused'); } });
    register('d', { artistReleases: true }, {});
    expect(loader.getArtistReleasesResolvers().map((r) => r.id)).toEqual(['a', 'b', 'c']);
    await expect(loader.getArtistReleases('a', { name: 'Radiohead' })).resolves.toEqual({
      artist: { name: 'Radiohead' }, releases: [{ id: 'x1', title: 'Kid A' }],
    });
    await expect(loader.getArtistReleases('b', { name: 'Radiohead' })).resolves.toBeNull();
    const spy = jest.spyOn(console, 'error').mockImplementation(() => {});
    await expect(loader.getArtistReleases('c', { name: 'Radiohead' })).rejects.toThrow('refused');
    spy.mockRestore();
    await expect(loader.getArtistReleases('d', { name: 'Radiohead' })).resolves.toBeNull();
  });

  test('a missing plug-in or capability answers []', async () => {
    register('a', {}, { getSimilarTracks: async () => [{ artist: 'A', title: 'B' }] });
    await expect(loader.getSimilarTracks('a', {})).resolves.toEqual([]);
    await expect(loader.getSimilarArtists('nope', {})).resolves.toEqual([]);
  });
});

describe('no similar-music call by service name in the renderer', () => {
  const read = (...p) => fs.readFileSync(path.join(__dirname, '../../src/renderer', ...p), 'utf8');

  test('app.js and spinoff-pool.js ask the plug-ins', () => {
    for (const src of [read('app.js'), read('lib', 'spinoff-pool.js'), read('hooks', 'use-playback-engine.js')]) {
      expect(src).not.toMatch(/method=(artist|track)\.getsimilar|['"](artist|track)\.getsimilar['"]|labs\.api\.listenbrainz\.org\/similar-artists/);
      expect(src).not.toMatch(/method=artist\.gettoptracks|top-recordings-for-artist/);
      expect(src).not.toMatch(/method=artist\.gettopalbums|api\.discogs\.com\/artists\/\$\{|\/artists\/\$\{artist\.id\}\/albums/);
    }
    const app = read('app.js');
    expect(app).not.toMatch(/getLastfmSimilarArtists|getListenBrainzSimilarArtists/);
    expect(app).toMatch(/similarProviders\(resolverLoaderRef\.current, capability/);
    expect(app).toMatch(/askInTurn\(similarProvidersFor\('artistTopTracks'\)/);
    // A plug-in that ranks its own catalogue may hand back each row's source
    // (the capability contract's optional `source`): the app attaches it under
    // that plug-in's id and still runs every row through resolveTrack so the
    // remaining active services are queried too.
    expect(app).toMatch(/sources: t\.source && typeof t\.source === 'object'/);
    expect(app).toMatch(/\(t\.source\b[^)]*\)\s*\n?\s*\? \{ \[answer\.id\]: \{ \.\.\.t\.source \} \}/);
    // Every row, the one a shuffled Play started on first (#1761).
    expect(app).toMatch(/const playArtistTopTracks[\s\S]{0,800}resolveTopTracks\(startFirst\(tracks, start\), name/);
    expect(app).toMatch(/queue-artist-top-tracks[\s\S]{0,400}resolveTopTracksRef\.current\?\.\(tracks, name/);
    // The artist page's discography fallback asks the plug-ins in turn (#1539)
    expect(app).toMatch(/askInTurn\(similarProvidersFor\('artistReleases'\)/);
    expect(app).not.toMatch(/fetchArtistFrom(Spotify|MusicKit|Lastfm|Discogs)\b/);
    // A plug-in whose "Use metadata from" switch is off is not asked
    expect(app).toMatch(/\|\| \(metadataOffRef\.current \|\| \[\]\)\.includes\(id\)/);
  });

  test('the meta-service load gate includes both capabilities', () => {
    const app = read('app.js');
    expect(app.match(/axe\.capabilities\?\.similarArtists && axe\.implementation\?\.getSimilarArtists/g)).toHaveLength(2);
    expect(app.match(/axe\.capabilities\?\.similarTracks && axe\.implementation\?\.getSimilarTracks/g)).toHaveLength(2);
    expect(app.match(/axe\.capabilities\?\.artistTopTracks && axe\.implementation\?\.getArtistTopTracks/g)).toHaveLength(2);
    expect(app.match(/axe\.capabilities\?\.artistReleases && axe\.implementation\?\.getArtistReleases/g)).toHaveLength(2);
    expect(app.match(/axe\.capabilities\?\.biography && axe\.implementation\?\.getArtistBio/g)).toHaveLength(2);
  });
});

describe('top-tracks row with an Amazon source resolves missing active services and plays by source order (#1753)', () => {
  const scoring = require('../../sync-providers/confidence-scoring');
  const { isMiss, newMiss, isStaleMiss } = require('../../src/renderer/lib/cached-miss');
  const { resolversToAskAgain, nextUnanswered } = require('../../src/renderer/lib/unanswered-resolvers');
  const { skipsLocalFill } = require('../../src/renderer/lib/enrichment-gate');
  const { usePlaybackEngine } = require('../../src/renderer/hooks/use-playback-engine');

  const appSrc = fs.readFileSync(path.join(__dirname, '../../src/renderer/app.js'), 'utf8');
  const start = appSrc.indexOf('const resolveTrack = async');
  const end = appSrc.indexOf('// Keep resolveTrackRef in sync', start);
  const fnText = appSrc.slice(start, end).replace(/^const resolveTrack = /, '').trim().replace(/;$/, '');

  beforeAll(() => {
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterAll(() => jest.restoreAllMocks());

  test('asks only the two other active services, merges all three, and plays in resolverOrder', async () => {
    const amazonSource = {
      id: 'amz-track-1', artist: 'Pink Floyd', title: 'Wish You Were Here',
      album: 'Wish You Were Here', amazonAsin: 'B00AMZ001', confidence: 0.95,
    };
    const row = {
      id: 'amazonmusic-pinkfloyd-wishyouwerehere-0',
      title: 'Wish You Were Here',
      artist: 'Pink Floyd',
      album: 'Wish You Were Here',
      sources: { amazonmusic: amazonSource },
    };

    const amazonmusic = {
      id: 'amazonmusic', name: 'Amazon Music', version: '1.29.0',
      capabilities: { resolve: true, widevine: true },
      resolve: jest.fn(async () => null),
      play: jest.fn(async () => true),
      getPlaybackManifest: jest.fn(async () => ({ manifest: '<MPD/>', type: 'dash', drm: 'widevine', context: {} })),
      relayLicense: () => 'x',
    };
    const applemusic = {
      id: 'applemusic', name: 'Apple Music', version: '1.5.0',
      capabilities: { resolve: true, stream: true },
      resolve: jest.fn(async () => ({
        id: 'am-1', artist: 'Pink Floyd', title: 'Wish You Were Here', album: 'Wish You Were Here', appleMusicId: 'am-1',
      })),
      play: jest.fn(async () => true),
    };
    const spotify = {
      id: 'spotify', name: 'Spotify', version: '1.3.0',
      capabilities: { resolve: true, stream: true },
      resolve: jest.fn(async () => ({
        id: 'sp-1', artist: 'Pink Floyd', title: 'Wish You Were Here', album: 'Wish You Were Here', spotifyUri: 'spotify:track:1', spotifyId: '1',
      })),
      play: jest.fn(async () => true),
    };
    const resolvers = [applemusic, spotify, amazonmusic];
    const order = ['applemusic', 'spotify', 'amazonmusic'];
    const ref = (current) => ({ current });
    const DAY = 24 * 60 * 60 * 1000;
    const emitted = {};
    const scope = {
      trackSourcesCache: ref({}),
      markTrackSourcesDirty: jest.fn(),
      isStaleLocalSource: () => false,
      withoutStaleLocalSource: (s) => s,
      libraryFilePathsRef: ref(new Set()),
      getResolverSettingsHash: () => 'hash',
      activeResolversRef: ref(order),
      resolverOrderRef: ref(order),
      loadedResolversRef: ref(resolvers),
      playbackResolversRef: ref(order),
      isLocalResolver: () => false,
      CACHE_TTL: { trackSources: 7 * DAY, persistedSources: 30 * DAY },
      CACHE_SCHEMA_VERSION: 2,
      resolversToAskAgain, nextUnanswered, isMiss, newMiss, isStaleMiss, skipsLocalFill,
      DEBUG_RESOLUTION: false,
      queueTrackSources: jest.fn((id, srcs) => { emitted[id] = srcs; }),
      whileLooking: (_id, _n, work) => work,
      noteFound: () => {},
      knownSources: require('../../src/renderer/lib/known-sources').knownSources,
      confidenceForSource: (target, source) => scoring.calculateConfidence(target, source),
      validateCachedSources: jest.fn(),
      ...require('../../sync-providers/resolve-answer'),
      pickTrackIsrc: () => null,
      collectionTracksRef: ref([]),
      queueCollectionSourceUpdate: jest.fn(),
      selectedPlaylistRef: ref(null),
      queuePlaylistSourceUpdate: jest.fn(),
      getResolverConfig: async () => ({}),
      calculateConfidence: scoring.calculateConfidence,
      MIN_CONFIDENCE_THRESHOLD: scoring.MIN_CONFIDENCE_THRESHOLD,
      sourceFromUrlHint: async () => null,
      resolverLoaderRef: ref(null),
      resolverBlocklistRef: ref([]),
      sourceBlockId: () => null,
      setCurrentQueue: jest.fn(),
      window: {},
    };
    const resolveTrack = new Function('scope', `with (scope) { return (${fnText}); }`)(scope);

    const resolved = await resolveTrack(row, 'Pink Floyd', { isQueueResolution: true });
    // Amazon was already counted; only Apple Music and Spotify are queried.
    expect(amazonmusic.resolve).not.toHaveBeenCalled();
    expect(applemusic.resolve).toHaveBeenCalledTimes(1);
    expect(spotify.resolve).toHaveBeenCalledTimes(1);
    expect(Object.keys(resolved).sort()).toEqual(['amazonmusic', 'applemusic', 'spotify']);
    expect(emitted[row.id]).toEqual(expect.objectContaining({
      amazonmusic: expect.objectContaining({ amazonAsin: 'B00AMZ001' }),
      applemusic: expect.objectContaining({ appleMusicId: 'am-1' }),
      spotify: expect.objectContaining({ spotifyId: '1' }),
    }));

    // Real handlePlay plays according to the user's resolverOrder (Apple Music #1),
    // not Amazon's list.
    global.React = require('react');
    global.ReactDOM = require('react-dom');
    const ReactDOMServer = require('react-dom/server');
    global.window = global.window || {};
    global.window.ConfidenceScoring = scoring;
    global.window.resolverLabelById = (id) => ({ applemusic: 'Apple Music', spotify: 'Spotify', amazonmusic: 'Amazon Music' }[id] || id);
    const noop = () => {};
    const setCurrentTrack = jest.fn();
    const audioEl = { volume: 1, currentTime: 0, duration: 0, play: jest.fn(async () => {}), pause: jest.fn(), load: jest.fn(), addEventListener: jest.fn(), removeEventListener: jest.fn() };
    let handlePlay;
    const Probe = () => {
      handlePlay = usePlaybackEngine({
        volume: { volumeRef: ref(80), isMutedRef: ref(false), resolverVolumeOffsets: {}, getEffectiveVolume: (x) => x, setSpotifyVolume: noop },
        queue: {
          currentTrack: null, currentTrackRef: ref(null), currentQueueRef: ref([]), setCurrentTrack, setCurrentQueue: noop,
          playbackContext: null, setPlaybackContext: noop, playHistoryRef: ref([]), playRequestedRef: ref(false),
          shuffleModeRef: ref(false), originalQueueRef: ref([]), repeatModeRef: ref('off'), playedSinceWrapRef: ref(false),
        },
        ctx: {
          resolvers: {
            loadedResolversRef: ref(resolvers), activeResolversRef: ref(order), resolverOrderRef: ref(order),
            resolverBlocklistRef: ref([]), resolverConfigCache: ref({}), getResolverConfigRef: ref(async () => ({})),
            resolveTrackRef: ref(async () => ({})),
            confidenceForSourceRef: ref((target, source) => scoring.calculateConfidence(target, source)),
            isHtml5StreamResolver: () => false, isWidevineResolver: (id) => id === 'amazonmusic',
            findLoadedResolver: (id) => resolvers.find((r) => r.id === id),
            usesSharedAudio: () => false, embedPlayerKind: () => null,
            resolveTracksInBackground: noop, buildProtocolFetchHeaders: noop,
            findSimilarTracksRef: ref(null), findSimilarArtistsRef: ref(null),
            getArtistTopTracksRef: ref(), keyForSpinoffDedupRef: ref(), refreshSpotifyTokenRef: ref(), startAutoAdvancePollingRef: ref(noop),
          },
          enrichment: {
            trackSources: emitted, queueTrackSources: jest.fn(), lookupMbidMapper: async () => null,
            enrichTrackWithMbid: noop, fetchArtworkViaMbid: noop, getAlbumArtRef: ref(noop),
            getCachedAlbumArtRef: ref(noop), forgetMissingLocalFile: noop, showExternalTrackPromptUIRef: ref(noop),
          },
          ui: { showToastRef: ref(noop), showConfirmDialog: jest.fn(), setActiveView: noop, setSettingsTab: noop, setProgress: jest.fn() },
          scheduling: { updateSchedulerVisibility: noop, abortSchedulerContext: noop, registerPoolContext: noop, setSchedulerPlaybackIndex: noop },
        },
        audioRef: ref(audioEl), localFileSeekTargetRef: ref(), progressRef: ref(0), seekingRef: ref(),
        isPlayingRef: ref(false), streamingPlaybackActiveRef: ref(false), pendingStartPositionRef: ref(null),
        spotifyToken: null, extensionConnected: null, audioContext: null,
        spinoffMode: false, setSpinoffMode: noop, spinoffSourceTrack: null, setSpinoffSourceTrack: noop, setSpinoffLoading: noop,
        spinoffModeRef: ref(false), spinoffSourceTrackRef: ref(),
        handleNextRef: ref(noop), handlePreviousRef: ref(noop), handlePlayPauseRef: ref(noop), handlePlayRef: ref(noop),
        startSpinoffRef: ref(), playbackPollerRef: ref(), pollingRecoveryRef: ref(), externalTrackTimeoutRef: ref(),
        externalTrackIntervalRef: ref(), waitingForBrowserPlaybackRef: ref(), pendingCloseTabIdRef: ref(),
        trackNeedsExplicitStart: ref(false), spotifyProgressBaselineRef: ref(),
        listenAlongFriend: null, setListenAlongFriend: noop, listenAlongFriendRef: ref(), listenAlongLastTrackRef: ref(),
        listenAlongPendingTrackRef: ref(), listenAlongUserPausedRef: ref(), listenAlongEndAfterSongRef: ref(),
      }).handlePlay;
      return null;
    };
    ReactDOMServer.renderToStaticMarkup(global.React.createElement(Probe));
    await handlePlay({ ...row, sources: resolved });
    for (let i = 0; i < 6; i++) await new Promise((r) => setImmediate(r));
    expect(applemusic.play).toHaveBeenCalledTimes(1);
    expect(spotify.play).not.toHaveBeenCalled();
    expect(amazonmusic.getPlaybackManifest).not.toHaveBeenCalled();
    expect(setCurrentTrack.mock.calls.map(([t]) => t).filter((t) => t && typeof t === 'object').pop())
      .toMatchObject({ id: row.id, _activeResolver: 'applemusic' });
  });

  test('cacheValid merges fresh pre-attached amazonmusic over stale cached noMatch without re-asking amazonmusic', async () => {
    const amazonSource = {
      id: 'amz-track-1', artist: 'Pink Floyd', title: 'Wish You Were Here',
      album: 'Wish You Were Here', amazonAsin: 'B00AMZ001', confidence: 0.95,
    };
    const row = {
      id: 'amazonmusic-pinkfloyd-wishyouwerehere-0',
      title: 'Wish You Were Here',
      artist: 'Pink Floyd',
      album: 'Wish You Were Here',
      sources: { amazonmusic: amazonSource },
    };
    const amazonmusic = {
      id: 'amazonmusic', name: 'Amazon Music', version: '1.29.0',
      capabilities: { resolve: true, widevine: true },
      resolve: jest.fn(async () => null), play: jest.fn(async () => true),
    };
    const applemusic = {
      id: 'applemusic', name: 'Apple Music', version: '1.5.0',
      capabilities: { resolve: true, stream: true },
      resolve: jest.fn(async () => ({ id: 'am-1', artist: 'Pink Floyd', title: 'Wish You Were Here', appleMusicId: 'am-1' })),
      play: jest.fn(async () => true),
    };
    const spotify = {
      id: 'spotify', name: 'Spotify', version: '1.3.0',
      capabilities: { resolve: true, stream: true },
      resolve: jest.fn(async () => ({ id: 'sp-1', artist: 'Pink Floyd', title: 'Wish You Were Here', spotifyId: '1' })),
      play: jest.fn(async () => true),
    };
    const order = ['applemusic', 'spotify', 'amazonmusic'];
    const ref = (current) => ({ current });
    const DAY = 24 * 60 * 60 * 1000;
    const emitted = {};
    const whileLooking = jest.fn((_id, _n, work) => work);
    const cache = {
      'pink floyd|wish you were here': {
        sources: {
          applemusic: { id: 'am-1', artist: 'Pink Floyd', title: 'Wish You Were Here', appleMusicId: 'am-1', confidence: 1 },
          spotify: { id: 'sp-1', artist: 'Pink Floyd', title: 'Wish You Were Here', spotifyId: '1', confidence: 1 },
          amazonmusic: { noMatch: true, resolvedAt: Date.now() - 1000, version: '1.29.0' },
        },
        timestamp: Date.now() - 1000,
        resolverHash: 'hash',
        v: 2,
      },
    };
    const markTrackSourcesDirty = jest.fn();
    const scope = {
      trackSourcesCache: ref(cache),
      markTrackSourcesDirty,
      isStaleLocalSource: () => false,
      withoutStaleLocalSource: (s) => s,
      libraryFilePathsRef: ref(new Set()),
      getResolverSettingsHash: () => 'hash',
      activeResolversRef: ref(order),
      resolverOrderRef: ref(order),
      loadedResolversRef: ref([applemusic, spotify, amazonmusic]),
      playbackResolversRef: ref(order),
      isLocalResolver: () => false,
      CACHE_TTL: { trackSources: 7 * DAY, persistedSources: 30 * DAY },
      CACHE_SCHEMA_VERSION: 2,
      resolversToAskAgain, nextUnanswered, isMiss, newMiss, isStaleMiss, skipsLocalFill,
      DEBUG_RESOLUTION: false,
      queueTrackSources: jest.fn((id, srcs) => { emitted[id] = srcs; }),
      whileLooking,
      noteFound: () => {},
      knownSources: require('../../src/renderer/lib/known-sources').knownSources,
      confidenceForSource: (target, source) => scoring.calculateConfidence(target, source),
      validateCachedSources: jest.fn(),
      ...require('../../sync-providers/resolve-answer'),
      pickTrackIsrc: () => null,
      collectionTracksRef: ref([]),
      queueCollectionSourceUpdate: jest.fn(),
      selectedPlaylistRef: ref(null),
      queuePlaylistSourceUpdate: jest.fn(),
      getResolverConfig: async () => ({}),
      calculateConfidence: scoring.calculateConfidence,
      MIN_CONFIDENCE_THRESHOLD: scoring.MIN_CONFIDENCE_THRESHOLD,
      sourceFromUrlHint: async () => null,
      resolverLoaderRef: ref(null),
      resolverBlocklistRef: ref([]),
      sourceBlockId: () => null,
      setCurrentQueue: jest.fn(),
      window: {},
    };
    const resolveTrack = new Function('scope', `with (scope) { return (${fnText}); }`)(scope);
    const result = await resolveTrack(row, 'Pink Floyd', { isQueueResolution: true });
    expect(amazonmusic.resolve).not.toHaveBeenCalled();
    expect(markTrackSourcesDirty).toHaveBeenCalled();
    expect(whileLooking).not.toHaveBeenCalled();
    expect(result.amazonmusic).toMatchObject({ amazonAsin: 'B00AMZ001' });
    expect(emitted[row.id].amazonmusic).toMatchObject({ amazonAsin: 'B00AMZ001' });
  });

  test('in-flight background resolve preserves newly found sources on committed currentTrack', async () => {
    const row = {
      id: 'amazonmusic-pinkfloyd-wishyouwerehere-0',
      title: 'Wish You Were Here',
      artist: 'Pink Floyd',
      sources: {
        amazonmusic: { id: 'amz-track-1', artist: 'Pink Floyd', title: 'Wish You Were Here', amazonAsin: 'B00AMZ001', confidence: 0.95 },
      },
    };
    const trackSources = {};
    const amazonmusic = {
      id: 'amazonmusic', name: 'Amazon Music', version: '1.29.0',
      capabilities: { resolve: true, widevine: true },
      getPlaybackManifest: jest.fn(async () => {
        // Resolve completes while Widevine manifest is being fetched.
        trackSources[row.id] = {
          ...row.sources,
          spotify: { id: 'sp-1', artist: 'Pink Floyd', title: 'Wish You Were Here', spotifyId: '1', confidence: 1 },
        };
        return { manifest: '<MPD/>', type: 'dash', drm: 'widevine', context: {} };
      }),
      relayLicense: () => 'x',
    };
    const spotify = { id: 'spotify', name: 'Spotify', capabilities: { resolve: true, stream: true }, play: jest.fn(async () => true) };
    global.React = require('react');
    global.ReactDOM = require('react-dom');
    const ReactDOMServer = require('react-dom/server');
    global.window = global.window || {};
    global.window.ConfidenceScoring = scoring;
    global.window.__parachordWidevine = {
      claimPlayToken: () => 1,
      playPlugin: async () => ({ token: 1 }),
      untilAudible: () => new Promise(() => {}),
      stop: async () => ({}),
      getState: () => ({ activeResolverId: null }),
    };
    const ref = (current) => ({ current });
    const noop = () => {};
    const setCurrentTrack = jest.fn();
    const audioEl = { volume: 1, currentTime: 0, duration: 0, play: jest.fn(async () => {}), pause: jest.fn(), load: jest.fn(), addEventListener: jest.fn(), removeEventListener: jest.fn() };
    let handlePlay;
    const Probe = () => {
      handlePlay = usePlaybackEngine({
        volume: { volumeRef: ref(80), isMutedRef: ref(false), resolverVolumeOffsets: {}, getEffectiveVolume: (x) => x, setSpotifyVolume: noop },
        queue: {
          currentTrack: null, currentTrackRef: ref(null), currentQueueRef: ref([]), setCurrentTrack, setCurrentQueue: noop,
          playbackContext: null, setPlaybackContext: noop, playHistoryRef: ref([]), playRequestedRef: ref(false),
          shuffleModeRef: ref(false), originalQueueRef: ref([]), repeatModeRef: ref('off'), playedSinceWrapRef: ref(false),
        },
        ctx: {
          resolvers: {
            loadedResolversRef: ref([amazonmusic, spotify]), activeResolversRef: ref(['amazonmusic', 'spotify']),
            resolverOrderRef: ref(['amazonmusic', 'spotify']), resolverBlocklistRef: ref([]), resolverConfigCache: ref({}),
            getResolverConfigRef: ref(async () => ({})), resolveTrackRef: ref(async () => ({})),
            confidenceForSourceRef: ref((target, source) => scoring.calculateConfidence(target, source)),
            isHtml5StreamResolver: () => false, isWidevineResolver: (id) => id === 'amazonmusic',
            findLoadedResolver: (id) => (id === 'amazonmusic' ? amazonmusic : spotify),
            usesSharedAudio: () => false, embedPlayerKind: () => null,
            resolveTracksInBackground: noop, buildProtocolFetchHeaders: noop,
            findSimilarTracksRef: ref(null), findSimilarArtistsRef: ref(null),
            getArtistTopTracksRef: ref(), keyForSpinoffDedupRef: ref(), refreshSpotifyTokenRef: ref(), startAutoAdvancePollingRef: ref(noop),
          },
          enrichment: {
            trackSources, queueTrackSources: jest.fn(), lookupMbidMapper: async () => null,
            enrichTrackWithMbid: noop, fetchArtworkViaMbid: noop, getAlbumArtRef: ref(noop),
            getCachedAlbumArtRef: ref(noop), forgetMissingLocalFile: noop, showExternalTrackPromptUIRef: ref(noop),
          },
          ui: { showToastRef: ref(noop), showConfirmDialog: jest.fn(), setActiveView: noop, setSettingsTab: noop, setProgress: jest.fn() },
          scheduling: { updateSchedulerVisibility: noop, abortSchedulerContext: noop, registerPoolContext: noop, setSchedulerPlaybackIndex: noop },
        },
        audioRef: ref(audioEl), localFileSeekTargetRef: ref(), progressRef: ref(0), seekingRef: ref(),
        isPlayingRef: ref(false), streamingPlaybackActiveRef: ref(false), pendingStartPositionRef: ref(null),
        spotifyToken: null, extensionConnected: null, audioContext: null,
        spinoffMode: false, setSpinoffMode: noop, spinoffSourceTrack: null, setSpinoffSourceTrack: noop, setSpinoffLoading: noop,
        spinoffModeRef: ref(false), spinoffSourceTrackRef: ref(),
        handleNextRef: ref(noop), handlePreviousRef: ref(noop), handlePlayPauseRef: ref(noop), handlePlayRef: ref(noop),
        startSpinoffRef: ref(), playbackPollerRef: ref(), pollingRecoveryRef: ref(), externalTrackTimeoutRef: ref(),
        externalTrackIntervalRef: ref(), waitingForBrowserPlaybackRef: ref(), pendingCloseTabIdRef: ref(),
        trackNeedsExplicitStart: ref(false), spotifyProgressBaselineRef: ref(),
        listenAlongFriend: null, setListenAlongFriend: noop, listenAlongFriendRef: ref(), listenAlongLastTrackRef: ref(),
        listenAlongPendingTrackRef: ref(), listenAlongUserPausedRef: ref(), listenAlongEndAfterSongRef: ref(),
      }).handlePlay;
      return null;
    };
    ReactDOMServer.renderToStaticMarkup(global.React.createElement(Probe));
    await handlePlay(row);
    for (let i = 0; i < 6; i++) await new Promise((r) => setImmediate(r));
    const committed = setCurrentTrack.mock.calls.map(([t]) => t).filter((t) => t && typeof t === 'object').pop();
    expect(committed).toMatchObject({ id: row.id, _activeResolver: 'amazonmusic' });
    expect(Object.keys(committed.sources).sort()).toEqual(['amazonmusic', 'spotify']);
  });
});
