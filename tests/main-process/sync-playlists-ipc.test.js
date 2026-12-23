/**
 * main-process/ipc/sync-playlists.js — the remaining sync surface, driven with
 * fakes: the registration surface, getSyncProviderToken's sync MusicKit read
 * (the readGeneratedMusicKitToken injection — must stay non-Promise), the thin
 * delegation handlers, cleanup's relink phase, and the tombstone IPC delegation.
 */

const { registerSyncPlaylistsIpc } = require('../../main-process/ipc/sync-playlists');
const { createSyncLinks } = require('../../main-process/sync-links');

const LB_STORE = { 'scrobbler-config-listenbrainz': { userToken: 'LB-TOK' } };

function makeStore(initial = {}) {
  const data = { ...initial };
  return { data, get(k) { return this.data[k]; }, set(k, v) { this.data[k] = v; } };
}

function makeHarness({ provider = {}, storeData = {}, generatedToken = 'AM-DEV', relinkResult = null, allProviders = [] } = {}) {
  const store = makeStore(storeData);
  const syncLinks = createSyncLinks({ store });
  const handlers = new Map();
  const calls = { provider: [], relink: [], achordion: [], deletes: [] };

  const providerObj = {
    id: 'fake',
    capabilities: { playlists: true, tracks: true, albums: true, artists: true },
    fetchPlaylists: async (...a) => { calls.provider.push({ method: 'fetchPlaylists', args: a }); return { playlists: [] }; },
    fetchPlaylistTracks: async (...a) => { calls.provider.push({ method: 'fetchPlaylistTracks', args: a }); return { tracks: [] }; },
    updatePlaylistTracks: async (...a) => { calls.provider.push({ method: 'updatePlaylistTracks', args: a }); return { snapshotId: 'snap' }; },
    saveTracks: async (...a) => { calls.provider.push({ method: 'saveTracks', args: a }); return { saved: [] }; },
    unfollowArtists: async (...a) => { calls.provider.push({ method: 'unfollowArtists', args: a }); return { unfollowed: [] }; },
    deletePlaylist: async (...a) => { calls.provider.push({ method: 'deletePlaylist', args: a }); return { success: true }; },
    ...(provider || {}),
  };
  const SyncEngine = { getProvider: () => providerObj, getAllProviders: () => allProviders };

  registerSyncPlaylistsIpc({
    ipcMain: { handle: (c, fn) => handlers.set(c, fn) },
    SyncEngine,
    store,
    ensureValidSpotifyToken: async () => 'SP-TOK',
    awaitGeneratedMusicKitToken: async () => generatedToken,
    readGeneratedMusicKitToken: () => generatedToken,
    lbHydrationOpts: () => undefined,
    getChannelOverride: () => null,
    legacyPlaylistSyncEnabled: () => true,
    relinkOrphansFor: (providerId, owned) => { calls.relink.push({ providerId, owned }); return relinkResult; },
    removePlaylistSyncState: () => {},
    buildAppleMusicRefreshCb: () => async () => 'AM-TOK',
    deleteRemotePlaylistBestEffort: (providerId, externalId) => { calls.deletes.push({ providerId, externalId }); return Promise.resolve(true); },
    achordion: {
      buildLocalPlaylistMirrorContext: (ctx) => ({ built: true, ...ctx }),
      pushPlaylistLinksToAchordion: (ctx) => { calls.achordion.push(ctx); },
    },
    syncLinks,
  });
  return { handlers, store, syncLinks, calls, providerObj };
}

const CHANNELS = [
  'sync:cleanup-duplicate-playlists', 'sync:fetch-playlist-tracks', 'sync:fetch-playlists',
  'sync:follow-artists', 'sync:playlist-status', 'sync:push-playlist', 'sync:relink-orphaned-playlists',
  'sync:remove-albums', 'sync:remove-tracks', 'sync:save-albums', 'sync:save-tracks', 'sync:set-playlist-public',
  'sync:tombstones:add-batch', 'sync:tombstones:clear-batch', 'sync:tombstones:list',
  'sync:unfollow-artists',
];

describe('sync-playlists IPC surface', () => {
  test('registers the full remaining sync channel surface', () => {
    const { handlers } = makeHarness();
    expect([...handlers.keys()].sort()).toEqual(CHANNELS);
  });

  test('getSyncProviderToken stays synchronous — the applemusic read returns a value, not a Promise', async () => {
    const { handlers, calls } = makeHarness({ storeData: { applemusic_user_token: 'AM-USER' } });
    const result = await handlers.get('sync:save-tracks')(null, 'applemusic', ['id1']);
    expect(result).toEqual({ success: true, saved: [] });
    const saveCall = calls.provider.find((c) => c.method === 'saveTracks');
    expect(saveCall).toBeTruthy();
    expect(typeof saveCall.args[1]).toBe('string'); // a value, never a Promise
    expect(JSON.parse(saveCall.args[1])).toEqual({ developerToken: 'AM-DEV', userToken: 'AM-USER' });
  });

  test('sync:fetch-playlists delegates and returns playlists + folders', async () => {
    const { handlers } = makeHarness({
      storeData: { applemusic_user_token: 'AM-USER' },
      provider: { fetchPlaylists: async () => ({ playlists: [{ externalId: 'p1', name: 'List' }], folders: [] }) },
    });
    await expect(handlers.get('sync:fetch-playlists')(null, 'applemusic')).resolves.toEqual({
      success: true,
      playlists: [{ externalId: 'p1', name: 'List' }],
      folders: [],
    });
  });

  test('sync:push-playlist resolves a token and pushes via updatePlaylistTracks', async () => {
    const { handlers, calls } = makeHarness({
      storeData: LB_STORE,
      provider: { fetchPlaylists: async () => ({ playlists: [] }) },
    });
    const result = await handlers.get('sync:push-playlist')(null, 'listenbrainz', 'lb-1', [{ artist: 'A', title: 'T', mbid: 'm' }], { name: 'L' });
    expect(result.success).toBe(true);
    const update = calls.provider.find((c) => c.method === 'updatePlaylistTracks');
    expect(update.args[0]).toBe('lb-1');
    expect(update.args[1]).toBeTruthy(); // the resolve/push payload
  });

  test('sync:push-playlist reports a remote playlist that no longer exists', async () => {
    const { handlers, calls } = makeHarness({
      storeData: LB_STORE,
      provider: { updatePlaylistTracks: async () => ({ snapshotId: null, unresolvedTracks: [], remoteDeleted: true }) },
    });
    const result = await handlers.get('sync:push-playlist')(null, 'listenbrainz', 'lb-gone', [{ title: 'T', artist: 'A' }]);
    expect(result).toEqual({
      success: false,
      error: 'PLAYLIST_NOT_FOUND',
      message: 'The remote playlist no longer exists',
    });
    expect(calls.achordion).toEqual([]);
  });

  describe('sync:push-playlist and a 404 (#1719)', () => {
    const missing = { updatePlaylistTracks: async () => ({ snapshotId: null, unresolvedTracks: [], remoteDeleted: true }) };
    const push = (provider, ids = ['lb-gone']) => {
      const { handlers } = makeHarness({ storeData: LB_STORE, provider });
      return ids.reduce((p, id) => p.then(() => handlers.get('sync:push-playlist')(null, 'listenbrainz', id, [{ title: 'T', artist: 'A' }])), Promise.resolve());
    };

    test('"404" in the error text is not a deletion', async () => {
      const result = await push({ updatePlaylistTracks: async () => { throw new Error('LB add tracks returned 400: no recording 3f404aaa'); } });
      expect(result).toEqual({ success: false, error: 'LB add tracks returned 400: no recording 3f404aaa' });
    });

    test('a thrown 404 status is, once the list confirms it', async () => {
      const gone = { updatePlaylistTracks: async () => { throw Object.assign(new Error('nope'), { status: 404 }); } };
      expect((await push(gone)).error).toBe('PLAYLIST_NOT_FOUND');
    });

    test.each([
      ['the list fails to load', { fetchPlaylists: async () => { throw new Error('503'); } }],
      ['the list still has it', { fetchPlaylists: async () => ({ playlists: [{ externalId: 'lb-gone' }] }) }],
      ['a listed playlist 404s too', {
        fetchPlaylists: async () => ({ playlists: [{ externalId: 'there' }] }),
        playlistStatus: async () => ({ exists: false, isPublic: null }),
      }],
    ])('unconfirmed when %s', async (_name, provider) => {
      const result = await push({ ...missing, ...provider });
      expect(result.success).toBe(false);
      expect(result.error).toBe('PLAYLIST_NOT_CONFIRMED');
    });

    test('several deleted playlists share one read of the list', async () => {
      const fetchPlaylists = jest.fn(async () => ({ playlists: [{ externalId: 'there' }] }));
      const result = await push({ ...missing, fetchPlaylists }, ['g1', 'g2', 'g3']);
      expect(result.error).toBe('PLAYLIST_NOT_FOUND');
      expect(fetchPlaylists).toHaveBeenCalledTimes(1);
    });
  });

  describe('sync:playlist-status', () => {
    test('asks the provider with a token', async () => {
      const seen = [];
      const { handlers } = makeHarness({
        storeData: LB_STORE,
        provider: { playlistStatus: async (...a) => { seen.push(a); return { exists: true, isPublic: false }; } },
      });
      await expect(handlers.get('sync:playlist-status')(null, 'listenbrainz', 'lb-1')).resolves.toEqual({ exists: true, isPublic: false });
      expect(seen[0][0]).toBe('lb-1');
      expect(seen[0][1]).toBeTruthy();
    });

    test('unknown when the provider has no check, no token, or fails', async () => {
      const unknown = { exists: null, isPublic: null };
      const noCheck = makeHarness({ storeData: LB_STORE });
      await expect(noCheck.handlers.get('sync:playlist-status')(null, 'listenbrainz', 'x')).resolves.toEqual(unknown);

      const noToken = makeHarness({ provider: { playlistStatus: async () => ({ exists: true, isPublic: true }) } });
      await expect(noToken.handlers.get('sync:playlist-status')(null, 'listenbrainz', 'x')).resolves.toEqual(unknown);

      const failing = makeHarness({
        storeData: LB_STORE,
        provider: { playlistStatus: async () => { throw new Error('boom'); } },
      });
      await expect(failing.handlers.get('sync:playlist-status')(null, 'listenbrainz', 'x')).resolves.toEqual(unknown);
    });
  });

  describe('sync:set-playlist-public', () => {
    test('asks the provider and reports success', async () => {
      const seen = [];
      const { handlers } = makeHarness({
        storeData: LB_STORE,
        provider: { setPlaylistPublic: async (...a) => { seen.push(a); } },
      });
      await expect(handlers.get('sync:set-playlist-public')(null, 'listenbrainz', 'lb-1', true)).resolves.toEqual({ success: true });
      expect(seen[0].slice(0, 2)).toEqual(['lb-1', true]);
      expect(seen[0][2]).toBeTruthy();
    });

    test('reports a failure, and refuses without a token or provider support', async () => {
      const failing = makeHarness({
        storeData: LB_STORE,
        provider: { setPlaylistPublic: async () => { throw new Error('LB said no'); } },
      });
      await expect(failing.handlers.get('sync:set-playlist-public')(null, 'listenbrainz', 'x', true)).resolves.toEqual({ success: false, error: 'LB said no' });

      const noToken = makeHarness({ provider: { setPlaylistPublic: async () => {} } });
      expect((await noToken.handlers.get('sync:set-playlist-public')(null, 'listenbrainz', 'x', true)).success).toBe(false);

      const noSupport = makeHarness({ storeData: LB_STORE });
      expect((await noSupport.handlers.get('sync:set-playlist-public')(null, 'listenbrainz', 'x', true)).success).toBe(false);
    });
  });

  test('sync:cleanup-duplicate-playlists runs the relink phase, then dedup keeps the richest linked remote', async () => {
    const { handlers, calls } = makeHarness({
      relinkResult: { relinked: 2, ambiguous: [] },
      storeData: { applemusic_user_token: 'AM-USER' },
      provider: {
        fetchPlaylists: async () => ({
          playlists: [
            { externalId: 'sp-a', name: 'Twin', isOwnedByUser: true, trackCount: 3, snapshotId: 's1' },
            { externalId: 'sp-b', name: 'twin', isOwnedByUser: true, trackCount: 9, snapshotId: 's2' },
          ],
        }),
        deletePlaylist: async () => ({ success: true }),
      },
    });
    const result = await handlers.get('sync:cleanup-duplicate-playlists')(null, 'applemusic');
    expect(result.success).toBe(true);
    expect(calls.relink).toEqual([{ providerId: 'applemusic', owned: expect.any(Array) }]);
    // The thinner twin is deleted; the richest (sp-b, 9 tracks) is the kept one.
    expect(result.deleted).toBe(1);
    expect(result.groups).toEqual([{ name: 'twin', kept: { externalId: 'sp-b', trackCount: 9 }, deleted: 1 }]);
  });

  test('sync:relink-orphaned-playlists delegates to relinkOrphansFor', async () => {
    const { handlers, calls } = makeHarness({
      storeData: { applemusic_user_token: 'AM-USER' },
      provider: { fetchPlaylists: async () => ({ playlists: [{ externalId: 'sp-a', name: 'X', isOwnedByUser: true, trackCount: 1 }] }) },
    });
    const result = await handlers.get('sync:relink-orphaned-playlists')(null, 'applemusic');
    expect(result.success).toBe(true);
    expect(calls.relink.length).toBe(1);
  });

  test('the tombstone IPC delegates to the Tombstones module against the store', async () => {
    const { handlers } = makeHarness();
    await expect(handlers.get('sync:tombstones:add-batch')(null, [{ providerId: 'spotify', externalId: 'sp-1' }])).resolves.toMatchObject({ success: true, written: 1 });
    const list = await handlers.get('sync:tombstones:list')();
    expect(list.spotify['sp-1']).toBeTruthy();
    await expect(handlers.get('sync:tombstones:clear-batch')(null, [{ providerId: 'spotify', externalId: 'sp-1' }])).resolves.toMatchObject({ success: true, cleared: 1 });
    expect(await handlers.get('sync:tombstones:list')()).toEqual({});
  });

  test('the tombstone IPC keeps each kind under its own key and refuses an unknown one (#1815)', async () => {
    const { handlers, store } = makeHarness();
    const entry = [{ providerId: 'spotify', externalId: 'x-1' }];
    await expect(handlers.get('sync:tombstones:add-batch')(null, entry, 'albums')).resolves.toMatchObject({ success: true, written: 1 });
    await expect(handlers.get('sync:tombstones:add-batch')(null, entry, 'artists')).resolves.toMatchObject({ success: true, written: 1 });
    expect(await handlers.get('sync:tombstones:list')()).toEqual({});
    expect(Object.keys((await handlers.get('sync:tombstones:list')(null, 'albums')).spotify)).toEqual(['x-1']);
    await expect(handlers.get('sync:tombstones:clear-batch')(null, entry, 'albums')).resolves.toMatchObject({ success: true, cleared: 1 });
    expect(await handlers.get('sync:tombstones:list')(null, 'albums')).toEqual({});
    expect(Object.keys((await handlers.get('sync:tombstones:list')(null, 'artists')).spotify)).toEqual(['x-1']);
    await expect(handlers.get('sync:tombstones:add-batch')(null, entry, 'playlists')).resolves.toMatchObject({ success: false });
    expect(await handlers.get('sync:tombstones:list')(null, 'playlists')).toEqual({});
    expect(store.data.removed_track_tombstones).toBeUndefined();
  });

  test('sync:unfollow-artists gates on capability and delegates with the resolved token', async () => {
    const ok = makeHarness({ storeData: LB_STORE });
    await expect(ok.handlers.get('sync:unfollow-artists')(null, 'listenbrainz', ['a1'])).resolves.toEqual({ success: true, unfollowed: [] });
    const noCap = makeHarness({ provider: { capabilities: { artists: false } } });
    await expect(noCap.handlers.get('sync:unfollow-artists')(null, 'listenbrainz', ['a1'])).resolves.toEqual({
      success: false, error: 'Provider does not support artist syncing',
    });
  });
});

describe('a push keeps a copy\'s marker in its description (#1707)', () => {
  const real = [require('../../sync-providers/spotify'), require('../../sync-providers/applemusic'), require('../../sync-providers/listenbrainz')];
  const local = { id: 'spotify-abc', title: 'Road Trip', description: 'Songs.', syncedFrom: { resolver: 'spotify', externalId: 'abc' } };

  test('the description sent with the push carries the marker', async () => {
    const details = [];
    const { handlers, store } = makeHarness({
      allProviders: real,
      storeData: LB_STORE,
      provider: { updatePlaylistDetails: async (id, d) => { details.push(d); } },
    });
    store.getPlaylist = (id) => (id === local.id ? local : null);
    const result = await handlers.get('sync:push-playlist')(null, 'listenbrainz', 'lb-1', [{ artist: 'A', title: 'T', mbid: 'm' }], { name: 'Road Trip', description: 'Songs.', localPlaylistId: 'spotify-abc' });
    expect(result.success).toBe(true);
    expect(details).toEqual([{ name: 'Road Trip', description: 'Songs. Synced by Parachord from Spotify \u00b7 https://open.spotify.com/playlist/abc' }]);
  });

  test('a copy of a plug-in playlist keeps the marker the app named (#1710)', async () => {
    const details = [];
    const { handlers, store } = makeHarness({
      allProviders: real,
      storeData: LB_STORE,
      provider: { updatePlaylistDetails: async (id, d) => { details.push(d); } },
    });
    store.getPlaylist = () => ({ id: 'plex-1', title: 'Mix', description: 'Mix.', source: 'plex-import' });
    await handlers.get('sync:push-playlist')(null, 'listenbrainz', 'lb-1', [{ artist: 'A', title: 'T', mbid: 'm' }], { name: 'Mix', description: 'Mix.', localPlaylistId: 'plex-1', copySource: { serviceName: 'Subsonic', link: null } });
    expect(details).toEqual([{ name: 'Mix', description: 'Mix. Synced by Parachord from Subsonic' }]);
  });

  test('a push back to the source sends its text as is', async () => {
    const details = [];
    const { handlers, store } = makeHarness({
      allProviders: real,
      storeData: { spotify_token_scopes: ['playlist-modify-private'] },
      provider: { updatePlaylistDetails: async (id, d) => { details.push(d); } },
    });
    store.getPlaylist = (id) => (id === local.id ? local : null);
    await handlers.get('sync:push-playlist')(null, 'spotify', 'abc', [{ artist: 'A', title: 'T' }], { name: 'Road Trip', description: 'Songs.', localPlaylistId: 'spotify-abc' });
    expect(details).toEqual([{ name: 'Road Trip', description: 'Songs.' }]);
  });
});
