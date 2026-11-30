/**
 * main-process/ipc/sync-create.js — the create/link gateway, driven with fakes.
 *
 * Pins the three-layer dedup in order (durable ID link → name-match fallback →
 * create), the parachord#846 retryable-failure handling (a failed
 * fetchPlaylists must NEVER be read as "remote gone"), the empty-create guard,
 * the non-owned-source guard (parachord#950), the channel gate, and the
 * Achordion playlist-links fire-and-forget.
 */

const { registerSyncCreateIpc } = require('../../main-process/ipc/sync-create');
const { createSyncLinks } = require('../../main-process/sync-links');

function makeStore(initial = {}) {
  const data = { ...initial };
  return { data, get: (k) => data[k], set: (k, v) => { data[k] = v; } };
}

function makeHarness({ provider, channelOverride, legacy = true, token = 'TOKEN', playlistsCapability = true, lbInvolved = false, localPlaylists = [], allProviders = [], suppressed = {} } = {}) {
  const store = makeStore();
  const syncLinks = createSyncLinks({ store });

  const calls = { createPlaylist: [], updatePlaylistTracks: [], fetchPlaylists: [], resolveTracks: [], achordion: [] };
  const impl = {
    // eslint-disable-next-line no-unused-vars
    createPlaylist: async (name, description, token) => {
      calls.createPlaylist.push({ name, description });
      return { externalId: 'NEW-1', snapshotId: 'snap-new' };
    },
    updatePlaylistTracks: async (externalId, resolved, tok) => {
      calls.updatePlaylistTracks.push({ externalId, resolved, tok });
      return { snapshotId: 'snap-upd' };
    },
    fetchPlaylists: async () => {
      calls.fetchPlaylists.push(1);
      return { playlists: [] };
    },
    resolveTracks: async (tracks) => {
      calls.resolveTracks.push(tracks);
      return { resolved: tracks.map((t, i) => ({ ...t, nativeId: `n${i}` })), unresolved: [] };
    },
    ...(provider || {}),
  };
  const providerObj = {
    capabilities: { playlists: playlistsCapability },
    createPlaylist: impl.createPlaylist,
    updatePlaylistTracks: impl.updatePlaylistTracks,
    fetchPlaylists: impl.fetchPlaylists,
    ...(impl.resolveTracks ? { resolveTracks: impl.resolveTracks } : {}),
    ...(provider || {}),
  };

  const SyncEngine = { getProvider: () => providerObj, getAllProviders: () => allProviders };
  const legacyPlaylistSyncEnabled = () => legacy;
  const getChannelOverride = () => channelOverride;
  const resolveProviderToken = async () => {
    const auth = { token, refreshTokenCb: async () => token };
    return auth;
  };
  const lbHydrationOpts = () => undefined;
  const achordion = {
    buildLocalPlaylistMirrorContext: (ctx) => ({ built: true, ...ctx }),
    pushPlaylistLinksToAchordion: (ctx) => { calls.achordion.push(ctx); },
  };

  const handlers = new Map();
  registerSyncCreateIpc({
    ipcMain: { handle: (c, fn) => handlers.set(c, fn) },
    SyncEngine,
    legacyPlaylistSyncEnabled,
    getChannelOverride,
    resolveProviderToken,
    lbHydrationOpts,
    achordion,
    syncLinks,
    getLocalPlaylist: (id) => localPlaylists.find((p) => p.id === id) || null,
    getLocalPlaylists: () => localPlaylists,
    getSuppressedPlaylists: () => suppressed,
  });
  return { handlers, syncLinks, store, calls };
}

const TRACKS = [{ artist: 'A', title: 'T' }];

describe('sync:create-playlist — gates', () => {
  test('N-way mode stands the legacy create gateway down', async () => {
    const { handlers, calls } = makeHarness({ legacy: false });
    await expect(handlers.get('sync:create-playlist')(null, 'spotify', 'N', null, TRACKS, 'local-1')).resolves.toEqual({ success: true, skipped: 'nway-active' });
    expect(calls.createPlaylist).toEqual([]);
  });

  test('a provider without playlist capability is refused', async () => {
    const { handlers } = makeHarness({ playlistsCapability: false });
    await expect(handlers.get('sync:create-playlist')(null, 'spotify', 'N', null, [], null)).resolves.toEqual({ success: false, error: 'Provider does not support playlists' });
  });

  test('the channel override blocks creates for providers the user turned off', async () => {
    const { handlers, calls } = makeHarness({ channelOverride: ['applemusic'] });
    await expect(handlers.get('sync:create-playlist')(null, 'spotify', 'N', null, [], 'local-1')).resolves.toEqual({ success: false, error: 'channel-not-selected' });
    expect(calls.createPlaylist).toEqual([]);
  });

  test('no provider token → Not authenticated', async () => {
    const { handlers } = makeHarness({ token: null });
    await expect(handlers.get('sync:create-playlist')(null, 'spotify', 'N', null, [], 'local-1')).resolves.toEqual({ success: false, error: 'Not authenticated' });
  });
});

describe('sync:create-playlist — the three-layer dedup', () => {
  test('Layer 1: a durable ID link pointing at a live owned remote is reused, never recreated', async () => {
    const { handlers, syncLinks, calls } = makeHarness({
      provider: {
        fetchPlaylists: async () => ({ playlists: [{ externalId: 'sp-existing', name: 'Other name', isOwnedByUser: true, trackCount: 5 }] }),
      },
    });
    syncLinks.setSyncLink('local-1', 'spotify', 'sp-existing');
    const result = await handlers.get('sync:create-playlist')(null, 'spotify', 'My List', null, TRACKS, 'local-1');
    expect(result).toEqual({
      success: true,
      externalId: 'sp-existing',
      snapshotId: 'snap-upd',
      unresolvedTracks: [],
      linkedToExisting: true,
      linkSource: 'id-link',
    });
    expect(calls.createPlaylist).toEqual([]);
    expect(calls.updatePlaylistTracks).toEqual([{ externalId: 'sp-existing', resolved: [{ artist: 'A', title: 'T', nativeId: 'n0' }], tok: 'TOKEN' }]);
  });

  test('Layer 1 stale link: a successful fetch that lacks the id clears the link and falls through', async () => {
    const { handlers, syncLinks, calls } = makeHarness();
    syncLinks.setSyncLink('local-1', 'spotify', 'sp-gone');
    const result = await handlers.get('sync:create-playlist')(null, 'spotify', 'Fresh', null, TRACKS, 'local-1');
    expect(result.success).toBe(true);
    expect(result.externalId).toBe('NEW-1'); // fell through to create
    expect(syncLinks.getSyncLinks()['local-1'].spotify.externalId).toBe('NEW-1'); // link refreshed
    expect(calls.createPlaylist).toEqual([{ name: 'Fresh', description: null }]);
  });

  test('parachord#846 with a link: fetchPlaylists failing is retryable and PRESERVES the link', async () => {
    const { handlers, syncLinks, calls } = makeHarness({
      provider: { fetchPlaylists: async () => { throw new Error('503'); } },
    });
    syncLinks.setSyncLink('local-1', 'spotify', 'sp-existing');
    const result = await handlers.get('sync:create-playlist')(null, 'spotify', 'My List', null, TRACKS, 'local-1');
    expect(result.success).toBe(false);
    expect(result.retryable).toBe(true);
    expect(syncLinks.getSyncLinks()['local-1'].spotify.externalId).toBe('sp-existing'); // preserved
    expect(calls.createPlaylist).toEqual([]);
  });

  test('parachord#846 without a link: a failed fetch skips name-match AND create (no runaway duplicates)', async () => {
    const { handlers, calls } = makeHarness({
      provider: { fetchPlaylists: async () => { throw new Error('429'); } },
    });
    const result = await handlers.get('sync:create-playlist')(null, 'spotify', 'My List', null, TRACKS, 'local-1');
    expect(result.success).toBe(false);
    expect(result.retryable).toBe(true);
    expect(calls.createPlaylist).toEqual([]);
  });

  test('Layer 2: name-match picks the richest owned candidate', async () => {
    const { handlers, calls } = makeHarness({
      provider: {
        fetchPlaylists: async () => ({
          playlists: [
            { externalId: 'sp-1', name: 'My List', isOwnedByUser: true, trackCount: 2 },
            { externalId: 'sp-2', name: 'my list', isOwnedByUser: true, trackCount: 40 },
            { externalId: 'sp-3', name: 'My List', isOwnedByUser: false, trackCount: 99 }, // followed, not owned
          ],
        }),
      },
    });
    const result = await handlers.get('sync:create-playlist')(null, 'spotify', 'MY LIST', null, TRACKS, 'local-1');
    expect(result).toMatchObject({ success: true, externalId: 'sp-2', linkedToExisting: true, linkSource: 'name-match (2 candidates)' });
    expect(calls.createPlaylist).toEqual([]);
  });

  // A remote that's already another local playlist's source or mirror is that
  // playlist's, not a copy waiting to be claimed: linking to it by name pushed
  // this playlist's tracks over it, leaving one remote under two playlists.
  describe('name-match never takes a remote another playlist has', () => {
    const remotes = [
      { externalId: 'lb-1', name: 'Mia', isOwnedByUser: true, trackCount: 9 },
    ];
    const fetchPlaylists = async () => ({ playlists: remotes });
    const imported = { id: 'listenbrainz-lb-1', title: 'Mia', source: 'listenbrainz-sync', syncedFrom: { resolver: 'listenbrainz', externalId: 'lb-1' }, syncedTo: {} };

    test('a remote imported as its own playlist is not linked, and nothing is created', async () => {
      const { handlers, calls, syncLinks } = makeHarness({ provider: { fetchPlaylists }, localPlaylists: [imported] });
      const result = await handlers.get('sync:create-playlist')(null, 'listenbrainz', 'Mia', null, TRACKS, 'applemusic-am-1');
      expect(result).toMatchObject({ success: false, skipped: 'name-claimed' });
      expect(calls.updatePlaylistTracks).toEqual([]);
      expect(calls.createPlaylist).toEqual([]);
      expect(syncLinks.getSyncLinks()['applemusic-am-1']).toBeUndefined();
    });

    test('a remote another playlist mirrors to (its durable link) is not linked either', async () => {
      const { handlers, calls, syncLinks } = makeHarness({ provider: { fetchPlaylists } });
      syncLinks.setSyncLink('spotify-other', 'listenbrainz', 'lb-1');
      const result = await handlers.get('sync:create-playlist')(null, 'listenbrainz', 'Mia', null, TRACKS, 'applemusic-am-1');
      expect(result).toMatchObject({ success: false, skipped: 'name-claimed' });
      expect(calls.updatePlaylistTracks).toEqual([]);
      expect(calls.createPlaylist).toEqual([]);
    });

    test('an unclaimed same-name remote is still linked, ahead of a richer claimed one', async () => {
      const { handlers, calls } = makeHarness({
        provider: { fetchPlaylists: async () => ({ playlists: [...remotes, { externalId: 'lb-2', name: 'mia', isOwnedByUser: true, trackCount: 3 }] }) },
        localPlaylists: [imported],
      });
      const result = await handlers.get('sync:create-playlist')(null, 'listenbrainz', 'Mia', null, TRACKS, 'applemusic-am-1');
      expect(result).toMatchObject({ success: true, externalId: 'lb-2', linkedToExisting: true });
      expect(calls.createPlaylist).toEqual([]);
    });

    test('the playlist\'s own source still counts as its own (pushing a local edit back to it)', async () => {
      const own = { id: 'listenbrainz-lb-1', title: 'Mia', source: 'listenbrainz-sync', syncedFrom: { resolver: 'listenbrainz', externalId: 'lb-1' }, syncedTo: {} };
      const { handlers } = makeHarness({ provider: { fetchPlaylists }, localPlaylists: [own] });
      const result = await handlers.get('sync:create-playlist')(null, 'listenbrainz', 'Mia', null, TRACKS, 'listenbrainz-lb-1');
      expect(result).toMatchObject({ success: true, externalId: 'lb-1', linkedToExisting: true });
    });
  });

  // A remote whose playlist was deleted here, kept on the service (Stop
  // syncing suppresses it), belongs to that deleted playlist: a same-named
  // playlist creates its own copy instead of taking it over.
  test('name-match skips a suppressed remote and creates a new one', async () => {
    const { handlers, calls, syncLinks } = makeHarness({
      provider: { fetchPlaylists: async () => ({ playlists: [{ externalId: 'lb-old', name: 'Mia', isOwnedByUser: true, trackCount: 9 }] }) },
      suppressed: { listenbrainz: ['lb-old'] },
    });
    const result = await handlers.get('sync:create-playlist')(null, 'listenbrainz', 'Mia', null, TRACKS, 'applemusic-am-2');
    expect(result).toMatchObject({ success: true, externalId: 'NEW-1' });
    expect(calls.updatePlaylistTracks.map(c => c.externalId)).not.toContain('lb-old');
    expect(calls.createPlaylist).toHaveLength(1);
    expect(syncLinks.getSyncLinks()['applemusic-am-2'].listenbrainz.externalId).toBe('NEW-1');
  });

  // A playlist pulled from this service is written back to its own source,
  // never to another same-named playlist there, and never to a new one. The
  // name match took the richest same-named Spotify playlist, which gave 16
  // Spotify-sourced playlists a second Spotify playlist as a "mirror"
  // (2026-11-30).
  describe('a playlist from this service goes to its own source', () => {
    const own = { id: 'spotify-s1', title: 'Rainy Day', source: 'spotify-sync', syncedFrom: { resolver: 'spotify', externalId: 's1' }, syncedTo: {} };

    test('linked to its source, though a richer same-named playlist is there', async () => {
      const { handlers, calls, syncLinks } = makeHarness({
        provider: { fetchPlaylists: async () => ({ playlists: [
          { externalId: 's2', name: 'Rainy Day', isOwnedByUser: true, trackCount: 40 },
          { externalId: 's1', name: 'Rainy Day', isOwnedByUser: true, trackCount: 8 },
        ] }) },
        localPlaylists: [own],
      });
      const result = await handlers.get('sync:create-playlist')(null, 'spotify', 'Rainy Day', null, TRACKS, 'spotify-s1');
      expect(result).toMatchObject({ success: true, externalId: 's1', linkedToExisting: true, linkSource: 'own-source' });
      expect(calls.updatePlaylistTracks.map(c => c.externalId)).toEqual(['s1']);
      expect(calls.createPlaylist).toEqual([]);
      expect(syncLinks.getSyncLinks()['spotify-s1'].spotify.externalId).toBe('s1');
    });

    test('a saved link to another playlist there loses to the source', async () => {
      const { handlers, calls, syncLinks } = makeHarness({
        provider: { fetchPlaylists: async () => ({ playlists: [
          { externalId: 's2', name: 'Rainy Day', isOwnedByUser: true, trackCount: 40 },
          { externalId: 's1', name: 'Rainy Day', isOwnedByUser: true, trackCount: 8 },
        ] }) },
        localPlaylists: [own],
      });
      syncLinks.setSyncLink('spotify-s1', 'spotify', 's2');
      const result = await handlers.get('sync:create-playlist')(null, 'spotify', 'Rainy Day', null, TRACKS, 'spotify-s1');
      expect(result).toMatchObject({ success: true, externalId: 's1', linkSource: 'own-source' });
      expect(calls.updatePlaylistTracks.map(c => c.externalId)).toEqual(['s1']);
    });

    test('a source that\'s gone from the service is never replaced by a new playlist', async () => {
      const { handlers, calls } = makeHarness({
        provider: { fetchPlaylists: async () => ({ playlists: [{ externalId: 's2', name: 'Rainy Day', isOwnedByUser: true, trackCount: 40 }] }) },
        localPlaylists: [own],
      });
      const result = await handlers.get('sync:create-playlist')(null, 'spotify', 'Rainy Day', null, TRACKS, 'spotify-s1');
      expect(result).toMatchObject({ success: false, skipped: 'source-missing' });
      expect(calls.createPlaylist).toEqual([]);
      expect(calls.updatePlaylistTracks).toEqual([]);
    });

    test('a failed list read is retried, never read as the source being gone', async () => {
      const { handlers, calls } = makeHarness({
        provider: { fetchPlaylists: async () => { throw new Error('503'); } },
        localPlaylists: [own],
      });
      const result = await handlers.get('sync:create-playlist')(null, 'spotify', 'Rainy Day', null, TRACKS, 'spotify-s1');
      expect(result).toMatchObject({ success: false, retryable: true });
      expect(calls.createPlaylist).toEqual([]);
    });
  });

  test('Layer 3 / #950: an imported playlist never re-exports onto a same-named followed remote', async () => {
    const { handlers, calls } = makeHarness({
      // A listenbrainz-* local exporting to a streaming provider is opt-in
      // gated; the override admits it so the test reaches the non-owned guard.
      channelOverride: ['spotify'],
      provider: {
        fetchPlaylists: async () => ({ playlists: [{ externalId: 'sp-f', name: 'Their List', isOwnedByUser: false, ownerId: 'someone' }] }),
      },
    });
    const result = await handlers.get('sync:create-playlist')(null, 'spotify', 'Their List', null, TRACKS, 'listenbrainz-mb-1');
    expect(result).toEqual({ success: false, error: 'non-owned-source', skipped: 'non-owned-source' });
    expect(calls.createPlaylist).toEqual([]);
  });
});

describe('sync:create-playlist — the create path', () => {
  test('clean create: resolves, creates, records the link, pushes tracks', async () => {
    const { handlers, syncLinks, calls } = makeHarness();
    const result = await handlers.get('sync:create-playlist')(null, 'spotify', 'Fresh', 'desc', TRACKS, 'local-1');
    expect(result).toEqual({ success: true, externalId: 'NEW-1', snapshotId: 'snap-upd', unresolvedTracks: [] });
    expect(syncLinks.getSyncLinks()['local-1'].spotify.externalId).toBe('NEW-1');
    expect(calls.createPlaylist).toEqual([{ name: 'Fresh', description: 'desc' }]);
    expect(calls.updatePlaylistTracks).toEqual([{ externalId: 'NEW-1', resolved: [{ artist: 'A', title: 'T', nativeId: 'n0' }], tok: 'TOKEN' }]);
  });

  test('no-empty-create guard: zero resolved of a non-empty local does not create an empty remote', async () => {
    const { handlers, calls } = makeHarness({
      provider: { resolveTracks: async () => ({ resolved: [], unresolved: [{ artist: 'A', title: 'T' }] }) },
    });
    const result = await handlers.get('sync:create-playlist')(null, 'listenbrainz', 'Empty', null, TRACKS, 'local-1');
    expect(result).toEqual({ success: false, error: 'no-resolvable-tracks', unresolvedTracks: [{ artist: 'A', title: 'T' }] });
    expect(calls.createPlaylist).toEqual([]);
  });

  test('track-push failure after a successful create still reports success (remote exists; syncedTo must attach)', async () => {
    const { handlers, syncLinks } = makeHarness({
      provider: { updatePlaylistTracks: async () => { throw new Error('push blew up'); } },
    });
    const result = await handlers.get('sync:create-playlist')(null, 'spotify', 'Fresh', null, TRACKS, 'local-1');
    expect(result.success).toBe(true);
    expect(result.externalId).toBe('NEW-1');
    expect(result.unresolvedTracks).toEqual([{ artist: 'A', title: 'T' }]); // mapped back to metadata
    expect(syncLinks.getSyncLinks()['local-1'].spotify.externalId).toBe('NEW-1');
  });

  test('Achordion playlist-links fire when LB is involved, and only then', async () => {
    const lb = makeHarness();
    await lb.handlers.get('sync:create-playlist')(null, 'listenbrainz', 'LB List', null, TRACKS, 'local-1');
    expect(lb.calls.achordion).toEqual([{ built: true, localPlaylistId: 'local-1', providerId: 'listenbrainz', externalId: 'NEW-1', name: 'LB List', tracks: TRACKS }]);

    const spotify = makeHarness();
    await spotify.handlers.get('sync:create-playlist')(null, 'spotify', 'SP List', null, TRACKS, 'local-1');
    expect(spotify.calls.achordion).toEqual([]);
  });
});

describe('sync:resolve-tracks', () => {
  test('delegates to the provider with the resolved token', async () => {
    const { handlers, calls } = makeHarness();
    const result = await handlers.get('sync:resolve-tracks')(null, 'spotify', TRACKS);
    expect(result).toEqual({ success: true, resolved: [{ artist: 'A', title: 'T', nativeId: 'n0' }], unresolved: [], unreachable: [] });
    expect(calls.resolveTracks).toEqual([TRACKS]);
  });

  test('no token → Not authenticated', async () => {
    const { handlers } = makeHarness({ token: null });
    await expect(handlers.get('sync:resolve-tracks')(null, 'spotify', TRACKS)).resolves.toEqual({ success: false, error: 'Not authenticated' });
  });

  test('provider without resolveTracks → capability error', async () => {
    const { handlers } = makeHarness({ provider: { resolveTracks: undefined } });
    await expect(handlers.get('sync:resolve-tracks')(null, 'spotify', TRACKS)).resolves.toEqual({ success: false, error: 'Provider does not support track resolution' });
  });
});

describe('a copy is created with the marker naming its source (#1707)', () => {
  const real = [require('../../sync-providers/spotify'), require('../../sync-providers/applemusic'), require('../../sync-providers/listenbrainz')];
  const local = { id: 'spotify-abc', title: 'Road Trip', description: 'Songs.', syncedFrom: { resolver: 'spotify', externalId: 'abc' } };

  test('a copy of a Spotify playlist on another service says so, with its link', async () => {
    const { handlers, calls } = makeHarness({ localPlaylists: [local], allProviders: real });
    const result = await handlers.get('sync:create-playlist')(null, 'applemusic', 'Road Trip', 'Songs.', TRACKS, 'spotify-abc');
    expect(result.success).toBe(true);
    expect(calls.createPlaylist[0].description).toBe('Songs. Synced by Parachord from Spotify \u00b7 https://open.spotify.com/playlist/abc');
  });

  test('a link import from a plug-in is created naming the plug-in the app gave (#1710)', async () => {
    const { handlers, calls } = makeHarness({ localPlaylists: [{ id: 'plex-1', title: 'Mix', description: 'Mix.', source: 'plex-import' }], allProviders: real });
    await handlers.get('sync:create-playlist')(null, 'spotify', 'Mix', 'Mix.', TRACKS, 'plex-1', { serviceName: 'Plex', link: 'https://app.plex.tv/x' });
    expect(calls.createPlaylist[0].description).toBe('Mix. Synced by Parachord from Plex \u00b7 https://app.plex.tv/x');
  });

  test('a playlist made here is created with its own text', async () => {
    const { handlers, calls } = makeHarness({ localPlaylists: [{ id: 'local-1', title: 'Mine', description: 'Mine.' }], allProviders: real });
    await handlers.get('sync:create-playlist')(null, 'applemusic', 'Mine', 'Mine.', TRACKS, 'local-1');
    expect(calls.createPlaylist[0].description).toBe('Mine.');
  });
});
