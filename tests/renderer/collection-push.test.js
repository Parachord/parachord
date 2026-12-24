/**
 * #1518 step 1: pushing the Collection's own additions (a track, album or
 * artist you saved in Parachord) to a sync provider, without naming one.
 *
 * It was two hand-written copies in app.js (the background sync and the
 * manual sync), each branching on 'spotify' / 'applemusic'. Now one routine
 * (lib/collection-push.js) asks the provider, as main's sync:get-providers
 * describes it: its capabilities (which kinds it syncs) and its
 * `nativeIdKey` (the id it matches on: spotifyId, appleMusicId).
 * Behaviour is unchanged: the same items are sent, and the same items are
 * marked as pushed.
 */
const fs = require('fs');
const path = require('path');
const { nativeIdOf, collectionPushPlan, pushCollection, syncedKinds, serviceIdEntries } = require('../../src/renderer/lib/collection-push');

const ROOT = path.join(__dirname, '../..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

const SPOTIFY = { id: 'spotify', nativeIdKey: 'spotifyId', capabilities: { tracks: true, albums: true, artists: true } };
const APPLE = { id: 'applemusic', nativeIdKey: 'appleMusicId', capabilities: { tracks: true, albums: true, artists: false } };
const LB = { id: 'listenbrainz', nativeIdKey: null, capabilities: { tracks: false, albums: false, artists: false, playlists: true } };

const manual = (extra) => ({ addedAt: 100, syncSources: { manual: { addedAt: 100 } }, ...extra });
const collection = () => ({
  tracks: [
    manual({ id: 't1', spotifyId: 'sp1' }), // its own id
    manual({ id: 't2', sources: { spotify: { spotifyId: 'sp2' }, applemusic: { appleMusicId: 'am2' } } }), // on its sources
    manual({ id: 't3', appleMusicId: 'am3' }), // Apple only
    manual({ id: 't4', spotifyId: 'sp4', syncSources: { manual: {}, spotify: { syncedAt: 1 } } }), // already pushed
    { id: 't5', spotifyId: 'sp5', syncSources: { spotify: {} } }, // came from Spotify, not added here
    manual({ id: 't6' }), // no id anywhere
  ],
  albums: [manual({ id: 'a1', spotifyId: 'spa1', appleMusicId: 'ama1' }), manual({ id: 'a2', sources: { applemusic: { appleMusicId: 'ama2' } } })],
  artists: [manual({ id: 'r1', spotifyId: 'spr1' }), manual({ id: 'r2', appleMusicId: 'amr2' })],
});

describe('nativeIdOf', () => {
  test('the item\'s own id first, then its source on that provider', () => {
    expect(nativeIdOf({ spotifyId: 'a', sources: { spotify: { spotifyId: 'b' } } }, SPOTIFY)).toBe('a');
    expect(nativeIdOf({ sources: { spotify: { spotifyId: 'b' } } }, SPOTIFY)).toBe('b');
    expect(nativeIdOf({ spotifyId: 'a' }, APPLE)).toBe(null);
    expect(nativeIdOf({ spotifyId: 'a' }, LB)).toBe(null); // no native id: nothing to send
    expect(nativeIdOf(null, SPOTIFY)).toBe(null);
  });
});

describe('collectionPushPlan', () => {
  test('Spotify: your additions with a Spotify id, not yet pushed; artists too', () => {
    const plan = collectionPushPlan(collection(), SPOTIFY);
    expect(plan.tracks.ids).toEqual(['sp1', 'sp2']);
    expect(plan.tracks.items.map(t => t.id)).toEqual(['t1', 't2']);
    expect(plan.albums.ids).toEqual(['spa1']);
    expect(plan.artists.ids).toEqual(['spr1']);
  });

  test('Apple Music: its ids; no artists, since it can\'t follow them', () => {
    const plan = collectionPushPlan(collection(), APPLE);
    expect(plan.tracks.ids).toEqual(['am2', 'am3']);
    expect(plan.albums.ids).toEqual(['ama1', 'ama2']);
    expect(plan.artists.ids).toEqual([]);
  });

  test('a provider that syncs none of these kinds (ListenBrainz) gets nothing', () => {
    const plan = collectionPushPlan(collection(), LB);
    expect([plan.tracks.ids, plan.albums.ids, plan.artists.ids]).toEqual([[], [], []]);
  });

  test('no collection, no provider: nothing', () => {
    expect(collectionPushPlan(null, SPOTIFY).tracks.ids).toEqual([]);
    expect(collectionPushPlan(collection(), null).tracks.ids).toEqual([]);
  });
});

describe('pushCollection', () => {
  const ipc = (ok = true) => ({
    saveTracks: jest.fn(async () => ({ success: ok })),
    saveAlbums: jest.fn(async () => ({ success: ok })),
    followArtists: jest.fn(async () => ({ success: ok })),
    now: () => 999,
  });

  test('sends each kind once, by provider id, and marks only what it sent', async () => {
    const c = collection();
    const deps = ipc();
    await expect(pushCollection(c, SPOTIFY, deps)).resolves.toBe(true);
    expect(deps.saveTracks).toHaveBeenCalledWith('spotify', ['sp1', 'sp2']);
    expect(deps.saveAlbums).toHaveBeenCalledWith('spotify', ['spa1']);
    expect(deps.followArtists).toHaveBeenCalledWith('spotify', ['spr1']);
    const byId = Object.fromEntries(c.tracks.map(t => [t.id, t]));
    expect(byId.t1.syncSources.spotify).toEqual({ addedAt: 100, syncedAt: 999 });
    expect(byId.t1.syncSources.manual).toBeDefined(); // the rest kept
    expect(byId.t3.syncSources.spotify).toBeUndefined();
    expect(byId.t6.syncSources.spotify).toBeUndefined();
    expect(c.artists[0].syncSources.spotify).toEqual({ addedAt: 100, syncedAt: 999 });
  });

  test('a refused call marks nothing, and nothing changed', async () => {
    const c = collection();
    const deps = ipc(false);
    await expect(pushCollection(c, APPLE, deps)).resolves.toBe(false);
    expect(c.tracks.some(t => t.syncSources && t.syncSources.applemusic)).toBe(false);
    expect(deps.followArtists).not.toHaveBeenCalled();
  });

  test('nothing to send: no call at all', async () => {
    const deps = ipc();
    await expect(pushCollection({ tracks: [], albums: [], artists: [] }, SPOTIFY, deps)).resolves.toBe(false);
    await expect(pushCollection(collection(), LB, deps)).resolves.toBe(false);
    expect(deps.saveTracks).not.toHaveBeenCalled();
    expect(deps.saveAlbums).not.toHaveBeenCalled();
    expect(deps.followArtists).not.toHaveBeenCalled();
  });
});

describe('the providers say which id they match on', () => {
  test('spotifyId, appleMusicId, and none for ListenBrainz', () => {
    expect(require('../../sync-providers/spotify').nativeIdKey).toBe('spotifyId');
    expect(require('../../sync-providers/applemusic').nativeIdKey).toBe('appleMusicId');
    expect(require('../../sync-providers/listenbrainz').nativeIdKey).toBe(null);
  });

  test('sync:get-providers hands it to the renderer with the capabilities', () => {
    const src = read('main-process/ipc/sync-start.js');
    const fn = src.slice(src.indexOf("ipcMain.handle('sync:get-providers'"), src.indexOf("ipcMain.handle('sync:check-auth'"));
    expect(fn).toContain('capabilities: p.capabilities,');
    expect(fn).toContain('nativeIdKey: p.nativeIdKey || null');
  });
});

describe('app.js pushes through it, in both places, naming no provider', () => {
  const app = read('src/renderer/app.js');
  test('both the background sync and the manual sync', () => {
    const calls = app.match(/if \(await pushCollectionToProvider\(collection, providerId, settings\)\) \{\s*applySyncChanges\(collectionChanges\(loaded, collection\), \{ guard: false \}\);/g) || [];
    expect(calls.length).toBe(2);
    expect(app).not.toContain('// Push tracks that have manual source but not this provider');
    expect(app).not.toContain("if (providerId === 'spotify') return t.spotifyId");
  });
});

describe('a kind switched off in the sync settings is not pushed', () => {
  // It used to push every kind the provider syncs, whatever the person's
  // switches said: an album saved here went to Spotify with "Albums" off.
  test('syncedKinds reads the switches; unset means on, as the setup dialog defaults them', () => {
    expect(syncedKinds({ syncTracks: true, syncAlbums: false, syncArtists: true })).toEqual({ tracks: true, albums: false, artists: true });
    expect(syncedKinds({})).toEqual({ tracks: true, albums: true, artists: true });
    expect(syncedKinds(undefined)).toEqual({ tracks: true, albums: true, artists: true });
  });

  test('the plan leaves out a switched-off kind', () => {
    const plan = collectionPushPlan(collection(), SPOTIFY, { kinds: syncedKinds({ syncAlbums: false, syncArtists: false }) });
    expect(plan.tracks.ids).toEqual(['sp1', 'sp2']);
    expect(plan.albums.ids).toEqual([]);
    expect(plan.artists.ids).toEqual([]);
  });

  test('and so does the push: no call, nothing marked', async () => {
    const c = collection();
    const deps = { saveTracks: jest.fn(async () => ({ success: true })), saveAlbums: jest.fn(async () => ({ success: true })), followArtists: jest.fn(async () => ({ success: true })), now: () => 1 };
    await pushCollection(c, SPOTIFY, deps, { kinds: syncedKinds({ syncTracks: false }) });
    expect(deps.saveTracks).not.toHaveBeenCalled();
    expect(deps.saveAlbums).toHaveBeenCalledWith('spotify', ['spa1']);
    const byId = Object.fromEntries(c.tracks.map(t => [t.id, t]));
    expect(byId.t1.syncSources.spotify).toBeUndefined();
    expect(byId.t2.syncSources.spotify).toBeUndefined();
    expect(c.albums[0].syncSources.spotify).toEqual({ addedAt: 100, syncedAt: 1 });
  });

  test('app.js passes each provider\'s settings, in both places', () => {
    const app = read('src/renderer/app.js');
    expect((app.match(/if \(await pushCollectionToProvider\(collection, providerId, settings\)\)/g) || []).length).toBe(2);
    expect(app).toContain('const pushCollectionToProvider = async (collection, providerId, settings) => {');
    expect(app).toContain('}, { kinds: syncedKinds(settings) });');
  });
});

// #1813: saving or removing one item here. The add functions left the
// "saved here" mark off (nothing was pushed until a restart), saved albums
// and artists without their service ids, checked only Spotify's and Apple
// Music's on-switches by name, ignored the per-kind switches, and read a
// removal's id only off the row itself.
describe('a save or a removal here (#1813)', () => {
  const { manualSyncSources, nativeIdFields, immediateTargets, markPushed, CALLS } = require('../../src/renderer/lib/collection-push');
  const on = { enabled: true };

  test('a new row carries the mark the background push reads', () => {
    expect(manualSyncSources(5)).toEqual({ manual: { addedAt: 5 } });
    const plan = collectionPushPlan({ albums: [{ id: 'a', addedAt: 5, spotifyId: 'x', syncSources: manualSyncSources(5) }] }, SPOTIFY);
    expect(plan.albums.ids).toEqual(['x']);
  });

  test('the service ids an item came with, its own or on its source', () => {
    expect(nativeIdFields({ spotifyId: 's', sources: { applemusic: { appleMusicId: 'a' } } }, [SPOTIFY, APPLE, LB]))
      .toEqual({ spotifyId: 's', appleMusicId: 'a' });
    expect(nativeIdFields({ name: 'Wavves' }, [SPOTIFY, APPLE])).toEqual({});
    expect(nativeIdFields({ spotifyId: 's' }, undefined)).toEqual({});
  });

  test('goes to every provider that is on, syncs the kind with it switched on, and has the id', () => {
    const item = { spotifyId: 's', sources: { applemusic: { appleMusicId: 'a' } } };
    const both = immediateTargets(item, 'tracks', [SPOTIFY, APPLE, LB], { spotify: on, applemusic: on, listenbrainz: on });
    expect(both.map(t => [t.provider.id, t.id])).toEqual([['spotify', 's'], ['applemusic', 'a']]);
  });

  test('a paused or unset service is never called', () => {
    expect(immediateTargets({ spotifyId: 's' }, 'tracks', [SPOTIFY], { spotify: { enabled: false } })).toEqual([]);
    expect(immediateTargets({ spotifyId: 's' }, 'tracks', [SPOTIFY], {})).toEqual([]);
    expect(immediateTargets({ spotifyId: 's' }, 'tracks', [SPOTIFY], null)).toEqual([]);
  });

  test('a kind switched off in its sync settings is not sent', () => {
    expect(immediateTargets({ spotifyId: 's' }, 'albums', [SPOTIFY], { spotify: { enabled: true, syncAlbums: false } })).toEqual([]);
    expect(immediateTargets({ spotifyId: 's' }, 'tracks', [SPOTIFY], { spotify: { enabled: true, syncAlbums: false } })).toHaveLength(1);
  });

  test('a provider that does not sync the kind (Apple Music artists) or has no id to send gets nothing', () => {
    expect(immediateTargets({ appleMusicId: 'a' }, 'artists', [APPLE], { applemusic: on })).toEqual([]);
    expect(immediateTargets({ name: 'Wavves' }, 'artists', [SPOTIFY], { spotify: on })).toEqual([]);
  });

  test('a removal finds the id on the row\'s source too, not only on the row', () => {
    const row = { id: 't', sources: { spotify: { spotifyId: 's' } } };
    expect(immediateTargets(row, 'tracks', [SPOTIFY], { spotify: on })).toEqual([{ provider: SPOTIFY, id: 's' }]);
  });

  test('a successful save marks the row, so the background push skips it', () => {
    const row = { id: 'a', addedAt: 5, spotifyId: 'x', syncSources: manualSyncSources(5) };
    const marked = markPushed(row, 'spotify', 9);
    expect(marked.syncSources).toEqual({ manual: { addedAt: 5 }, spotify: { addedAt: 5, syncedAt: 9 } });
    expect(row.syncSources.spotify).toBeUndefined();
    expect(collectionPushPlan({ albums: [marked] }, SPOTIFY).albums.ids).toEqual([]);
  });

  test('each kind has its save and its removal call', () => {
    expect(CALLS).toEqual({
      tracks: { save: 'saveTracks', remove: 'removeTracks' },
      albums: { save: 'saveAlbums', remove: 'removeAlbums' },
      artists: { save: 'followArtists', remove: 'unfollowArtists' },
    });
  });

  describe('app.js', () => {
    const app = read('src/renderer/app.js');
    const body = (name) => {
      const start = app.indexOf(`const ${name} = useCallback(`);
      return app.slice(start, app.indexOf('\n  }, [', start));
    };
    const fns = ['addTrackToCollection', 'addAlbumToCollection', 'addArtistToCollection',
      'removeTrackFromCollection', 'removeAlbumFromCollection', 'removeArtistFromCollection'];

    test('the add and remove functions name no service and call no sync IPC themselves', () => {
      for (const name of fns) {
        const b = body(name);
        expect(b.length).toBeGreaterThan(100);
        expect(b).not.toMatch(/'spotify'|'applemusic'|syncSettings\??\.(spotify|applemusic)/);
        expect(b).not.toMatch(/window\.electron\.sync\.(save|remove|follow|unfollow)/);
      }
    });

    test('new albums and artists carry the saved-here mark; new tracks too', () => {
      expect(body('addTrackToCollection')).toMatch(/newTrack\.syncSources = manualSyncSources\(addedAt\);/);
      expect(body('addAlbumToCollection')).toMatch(/syncSources: manualSyncSources\(addedAt\)/);
      expect(body('addArtistToCollection')).toMatch(/syncSources: manualSyncSources\(addedAt\)/);
    });

    test('saves and removals go through the shared helpers', () => {
      expect(body('addTrackToCollection')).toMatch(/saveToSyncProviders\('tracks', track, trackId, track\.title\)/);
      expect(body('addAlbumToCollection')).toMatch(/saveToSyncProviders\('albums', album, albumId, album\.title\)/);
      expect(body('addArtistToCollection')).toMatch(/saveToSyncProviders\('artists', artist, artistId, artist\.name\)/);
      expect(body('removeTrackFromCollection')).toMatch(/removeFromSyncProviders\('tracks', rows, track\.title\)/);
      expect(body('removeAlbumFromCollection')).toMatch(/removeFromSyncProviders\('albums', /);
      expect(body('removeArtistFromCollection')).toMatch(/removeFromSyncProviders\('artists', \[existingArtist\], artist\.name\)/);
      const save = body('saveToSyncProviders');
      expect(save).toMatch(/nativeIdFields\(item, providers\)/);
      expect(save).toMatch(/immediateTargets\(item, kind, providers, resolverSyncSettingsRef\.current\)/);
      expect(save).toMatch(/markPushed\(row, provider\.id, Date\.now\(\)\)/);
    });
  });
});

// #1814 review: something already saved stops before anything is sent, and a
// new row carries its service ids in its first write.
describe('a save of something already saved (#1814)', () => {
  const app = read('src/renderer/app.js');
  const body = (name) => {
    const start = app.indexOf(`const ${name} = useCallback(`);
    return app.slice(start, app.indexOf('\n  }, [', start));
  };
  const before = (b, a, c) => { expect(b.indexOf(a)).toBeGreaterThan(-1); expect(b.indexOf(a)).toBeLessThan(b.indexOf(c)); };

  test('each add checks the saved Collection before writing or sending', () => {
    before(body('addTrackToCollection'), 'if (findSavedSong(saved, track)) {', 'setCollectionData(');
    before(body('addAlbumToCollection'), 'if (findSavedAlbumCopy(album, collectionDataRef.current?.albums || [])) {', 'setCollectionData(');
    before(body('addArtistToCollection'), "if ((collectionDataRef.current?.artists || []).some(a => a.id === artistId)) {", 'setCollectionData(');
    expect(body('addTrackToCollection')).not.toMatch(/!findSavedTrack\(saved, track\)/);
  });

  test('a new row carries the service ids it came with in its first write', () => {
    expect(body('addTrackToCollection')).toMatch(/\.\.\.nativeIdFields\(track, syncProvidersListRef\.current\),/);
    // Albums and artists keep their MusicBrainz id too (#1823, savedRowFields).
    expect(body('addAlbumToCollection')).toMatch(/\.\.\.savedRowFields\('albums', album, syncProvidersListRef\.current\),/);
    expect(body('addArtistToCollection')).toMatch(/\.\.\.savedRowFields\('artists', artist, syncProvidersListRef\.current\),/);
    expect(app).toMatch(/\.then\(list => \{ syncProvidersListRef\.current = list \|\| \[\]; return list; \}\)/);
  });

  test('a patch that changes nothing writes nothing', () => {
    expect(body('patchCollectionRow')).toMatch(/if \(patched === rows\[index\]\) return prev;/);
    expect(body('saveToSyncProviders')).toMatch(/return missing\.length === 0 \? row : \{ \.\.\.ids, \.\.\.row \};/);
  });
});

describe('serviceIdEntries (#1815)', () => {
  const providers = [
    { id: 'spotify', nativeIdKey: 'spotifyId' },
    { id: 'applemusic', nativeIdKey: 'appleMusicId' },
    { id: 'listenbrainz', nativeIdKey: null },
  ];

  test('every provider id on the rows, own and on the source, each pair once', () => {
    expect(serviceIdEntries([
      { spotifyId: 'sp-1', sources: { spotify: { spotifyId: 'sp-1' }, applemusic: { appleMusicId: 'am-2' } }, appleMusicId: 'am-1' },
      { spotifyId: 'sp-1' },
    ], providers)).toEqual([
      { providerId: 'spotify', externalId: 'sp-1' },
      { providerId: 'applemusic', externalId: 'am-1' },
      { providerId: 'applemusic', externalId: 'am-2' },
    ]);
  });

  test('nothing for a row with no ids, a provider with no nativeIdKey, or no providers yet', () => {
    expect(serviceIdEntries([{ title: 'Album A' }], providers)).toEqual([]);
    expect(serviceIdEntries([{ spotifyId: 'sp-1' }], null)).toEqual([]);
    expect(serviceIdEntries([null, { spotifyId: '' }], providers)).toEqual([]);
  });

  test('the renderer writes album and artist tombstones before asking the services, and clears them on a save', () => {
    const app = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'renderer', 'app.js'), 'utf8');
    expect(app).toMatch(/writeRowTombstones\('albums', removedRows\);\s*removeFromSyncProviders\('albums', removedRows, album\.title\);/);
    expect(app).toMatch(/writeRowTombstones\('artists', \[existingArtist\]\);\s*removeFromSyncProviders\('artists', \[existingArtist\], artist\.name\);/);
    expect(app).toMatch(/writeRowTombstones\('albums', \[album\], \{ clear: true \}\);[\s\S]{0,200}saveToSyncProviders\('albums', album, albumId, album\.title\);/);
    expect(app).toMatch(/writeRowTombstones\('artists', \[artist\], \{ clear: true \}\);[\s\S]{0,200}saveToSyncProviders\('artists', artist, artistId, artist\.name\);/);
    const helper = app.slice(app.indexOf('const writeRowTombstones = useCallback('));
    expect(helper.slice(0, helper.indexOf('}, []);'))).toMatch(/serviceIdEntries\(rows, await syncProviderList\(\)\)[\s\S]*api\.clearBatch\(entries, kind\) : api\.addBatch\(entries, kind\)/);
  });
});

// #1823: a saved album or artist kept only its service ids. Its MusicBrainz
// id and its sources were dropped, so the saved row was the weakest copy of
// the album or artist.
describe('savedRowFields (#1823)', () => {
  const { savedRowFields } = require('../../src/renderer/lib/collection-push');
  const RG = '3c8e0e4c-1b7f-4a39-9d6e-4f3e8d2b1a11';
  const ARTIST = '9b1f2c3d-4e5f-4a6b-8c7d-0e1f2a3b4c5d';

  test("an album keeps its release group's MusicBrainz id", () => {
    expect(savedRowFields('albums', { title: 'Album A', releaseGroupMbid: RG }, [SPOTIFY])).toEqual({ releaseGroupMbid: RG });
    expect(savedRowFields('albums', { title: 'Album A', releaseGroupId: RG }, [])).toEqual({ releaseGroupMbid: RG });
    // A page opened by its group id says so (albumVersionsGroup).
    expect(savedRowFields('albums', { id: RG, isReleaseGroup: true }, [])).toEqual({ releaseGroupMbid: RG });
  });

  test('a release id, a slug or a service id is never taken for the group', () => {
    expect(savedRowFields('albums', { id: RG, title: 'Album A' }, [])).toEqual({});
    expect(savedRowFields('albums', { releaseGroupMbid: 'artist-album-a' }, [])).toEqual({});
  });

  test('an album keeps its sources and the service ids on them', () => {
    const sources = { spotify: { spotifyId: 'spa1', url: 'https://open.spotify.com/album/spa1' } };
    expect(savedRowFields('albums', { title: 'Album A', sources }, [SPOTIFY, APPLE])).toEqual({ spotifyId: 'spa1', sources });
    expect(savedRowFields('albums', { sources: {} }, [])).toEqual({});
  });

  test('an artist keeps its MusicBrainz id', () => {
    expect(savedRowFields('artists', { name: 'Artist', mbid: ARTIST, spotifyId: 'spr1' }, [SPOTIFY]))
      .toEqual({ spotifyId: 'spr1', mbid: ARTIST });
    expect(savedRowFields('artists', { name: 'Artist', mbid: 'not-an-id' }, [])).toEqual({});
    // An artist row's own id is a slug, never its MusicBrainz id.
    expect(savedRowFields('artists', { id: ARTIST, name: 'Artist' }, [])).toEqual({});
  });

  test('nothing to keep is an empty object', () => {
    expect(savedRowFields('albums', null, [SPOTIFY])).toEqual({});
    expect(savedRowFields('artists', { name: 'Artist' }, undefined)).toEqual({});
  });

  describe('app.js', () => {
    const app = read('src/renderer/app.js');
    const body = (name) => {
      const start = app.indexOf(`const ${name} = useCallback(`);
      return app.slice(start, app.indexOf('\n  }, [', start));
    };
    test('new album and artist rows are built from it', () => {
      expect(body('addAlbumToCollection')).toMatch(/\.\.\.savedRowFields\('albums', album, syncProvidersListRef\.current\),/);
      expect(body('addArtistToCollection')).toMatch(/\.\.\.savedRowFields\('artists', artist, syncProvidersListRef\.current\),/);
    });
    test("the artist page's Follow passes the artist's MusicBrainz id", () => {
      const page = read('src/renderer/components/artist-page.js');
      expect(page).not.toMatch(/addArtistToCollection\(\{ name: currentArtist\.name, image: artistImage \}\)/);
      expect(page.match(/addArtistToCollection\(\{ name: currentArtist\.name, mbid: currentArtist\.mbid, image: artistImage \}\)/g)).toHaveLength(2);
    });
    test('a drag onto the Collection carries the ids too', () => {
      expect(read('src/renderer/components/cards.js')).toMatch(/releaseGroupMbid: release\.releaseGroupMbid \|\| null/);
      expect(read('src/renderer/components/artist-card.js')).toMatch(/\.\.\.\(artist\.mbid \? \{ mbid: artist\.mbid \} : \{\}\)/);
    });
  });
});
