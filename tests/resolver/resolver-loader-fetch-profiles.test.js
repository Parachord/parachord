/**
 * #1810: which fetch a plug-in's code gets (mobile's resolver-loader.js,
 * parachord-mobile#1033). Every method and the plug-in library get the fast
 * profile (window.__parachordFetchFast); the methods on LONG_FETCH_METHODS
 * (AI chat, library and playlist sync, recommendations, artist info,
 * concerts) get the long one (window.__parachordFetchLong). The binding is
 * by method name and lexical: a helper a long method calls through
 * `this.<helper>` gets the fast profile unless it is on the list too.
 *
 * Without the globals (tests, an older host) a plug-in's fetch is the global
 * one, as before.
 */
const ResolverLoader = require('../../resolver-loader');

const axeImplementation = (fns) => Object.fromEntries(
  Object.entries(fns).map(([key, fn]) => [key, String(fn)])
);

function loadPlugin(implementation, id = 'fetchtest') {
  const loader = new ResolverLoader();
  loader.loadResolver({
    manifest: { id, name: 'Fetch Test', version: '1.0.0' },
    capabilities: { resolve: true },
    urlPatterns: [],
    implementation: axeImplementation(implementation),
  });
  return loader.getResolver(id);
}

describe('a plug-in fetch picks its profile by method', () => {
  const saved = {};
  beforeEach(() => {
    saved.fast = global.window && global.window.__parachordFetchFast;
    saved.long = global.window && global.window.__parachordFetchLong;
    global.window = global.window || global;
    global.window.__parachordFetchFast = jest.fn(async (url) => ({ profile: 'fast', url }));
    global.window.__parachordFetchLong = jest.fn(async (url) => ({ profile: 'long', url }));
  });
  afterEach(() => {
    global.window.__parachordFetchFast = saved.fast;
    global.window.__parachordFetchLong = saved.long;
  });

  test('resolve, search and stream calls are fast; chat and library sync are long', async () => {
    const plugin = loadPlugin({
      resolve: async function () { return fetch('https://x/resolve'); },
      search: async function () { return fetch('https://x/search'); },
      getStreamUrl: async function () { return fetch('https://x/stream'); },
      chat: async function () { return fetch('https://x/chat'); },
      getLibrary: async function () { return fetch('https://x/library'); },
      getPlaylists: async function () { return fetch('https://x/playlists'); },
      searchArtistEvents: async function () { return fetch('https://x/concerts'); },
    });
    expect((await plugin.resolve()).profile).toBe('fast');
    expect((await plugin.search()).profile).toBe('fast');
    expect((await plugin.getStreamUrl()).profile).toBe('fast');
    expect((await plugin.chat()).profile).toBe('long');
    expect((await plugin.getLibrary()).profile).toBe('long');
    expect((await plugin.getPlaylists()).profile).toBe('long');
    expect((await plugin.searchArtistEvents()).profile).toBe('long');
  });

  test('the binding holds across awaits', async () => {
    const plugin = loadPlugin({
      chat: async function () {
        await new Promise((resolve) => setTimeout(resolve, 0));
        return fetch('https://x/chat');
      },
    });
    expect((await plugin.chat()).profile).toBe('long');
  });

  test('a helper called from a long method keeps its own (fast) profile, unless it is on the list', async () => {
    const plugin = loadPlugin({
      _helper: async function (url) { return fetch(url); },
      _call: async function (url) { return fetch(url); },
      getLibrary: async function () { return [await this._helper('https://x/a'), await this._call('https://x/b')]; },
    });
    const [viaHelper, viaCall] = await plugin.getLibrary();
    expect(viaHelper.profile).toBe('fast');
    expect(viaCall.profile).toBe('long');
  });

  test("the plug-in library's helpers are fast", async () => {
    const plugin = loadPlugin({
      _lib: function () { return { get: (url) => fetch(url) }; },
      chat: async function () { return this.lib.get('https://x/lib'); },
    });
    expect((await plugin.chat()).profile).toBe('fast');
  });

  test("mobile's long list, verbatim", () => {
    expect([...ResolverLoader.LONG_FETCH_METHODS].sort()).toEqual([
      '_call',
      'chat', 'generate', 'listModels', 'testConnection', 'describeError', 'completionOptions',
      'getLibrary', 'buildIndex', 'getPlaylists', 'lookupPlaylist', 'getLovedPage',
      'getRecommendations', 'expandRecommendationSection', 'getHistoryMixes', 'getCharts',
      'getArtistReleases', 'getArtistTopTracks', 'getArtistBio',
      'getRecentListens', 'getNowPlaying', 'getTopItems',
      'getSimilarUsers', 'getSimilarArtists', 'getSimilarTracks',
      'getFollowing', 'findUser', 'follow', 'unfollow',
      'searchArtistEvents', 'searchArtist', 'lookupWikidataId',
    ].sort());
  });
});

describe('without the host globals', () => {
  test("a plug-in's fetch is the global one", async () => {
    const savedFetch = global.fetch;
    const w = global.window;
    const savedFast = w && w.__parachordFetchFast;
    const savedLong = w && w.__parachordFetchLong;
    if (w) { delete w.__parachordFetchFast; delete w.__parachordFetchLong; }
    global.fetch = jest.fn(async () => ({ profile: 'global' }));
    try {
      const plugin = loadPlugin({
        resolve: async function () { return fetch('https://x/resolve'); },
        chat: async function () { return fetch('https://x/chat'); },
      });
      expect((await plugin.resolve()).profile).toBe('global');
      expect((await plugin.chat()).profile).toBe('global');
    } finally {
      global.fetch = savedFetch;
      if (w) { w.__parachordFetchFast = savedFast; w.__parachordFetchLong = savedLong; }
    }
  });
});

// Plex's page requests go through its own _fetch helper, which is not on the
// list: without a serverFetch bridge (mobile) a big library page would be cut
// off at 12 s, so each asks for the long profile itself.
test("Plex's library, playlist and loved pages ask for the long profile", () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, '../../plugins-src/plex/implementation.js'), 'utf8');
  expect(src.match(/timeoutMs: 30000, timeoutProfile: 'long' \}/g)).toHaveLength(3);
  expect(src).toMatch(/'\/playlists\?playlistType=audio&X-Plex-Token=' \+ encodeURIComponent\(server\.accessToken\), \{ headers: \{ 'Accept': 'application\/json' \}, timeoutProfile: 'long' \}/);
  expect(src).toMatch(/'\/items\?includeGuids=1&X-Plex-Token=' \+ tok, \{ headers: \{ 'Accept': 'application\/json' \}, timeoutProfile: 'long' \}/);
});
