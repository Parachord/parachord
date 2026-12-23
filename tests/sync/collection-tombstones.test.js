/**
 * Album and artist tombstones (#1815): the same module as songs' (#864), one
 * store key per kind, and a filter that also matches on the service's own id
 * (Apple Music's library id is the remote's externalId, but removals are
 * tombstoned by its catalog id, appleMusicId).
 */
const Tombstones = require('../../sync-engine/tombstones');

const makeStore = () => {
  const data = {};
  return { get: (k) => data[k], set: (k, v) => { data[k] = v; }, data };
};

describe('tombstones by kind (#1815)', () => {
  test('songs keep their key; albums and artists each get their own', () => {
    expect(Tombstones.TOMBSTONE_KEYS).toEqual({
      tracks: 'removed_track_tombstones',
      albums: 'removed_album_tombstones',
      artists: 'removed_artist_tombstones',
    });
    expect(Tombstones.TOMBSTONE_KEY).toBe('removed_track_tombstones');
    expect(Tombstones.forKind('tracks').key).toBe('removed_track_tombstones');
  });

  test('an unknown kind is refused, never written to a default key', () => {
    expect(Tombstones.forKind('playlists')).toBeNull();
    expect(Tombstones.forKind(undefined)).toBeNull();
  });

  test('a kind writes only its own key, so ids shared across kinds never collide', () => {
    const store = makeStore();
    Tombstones.forKind('albums').addTombstones(store, [{ providerId: 'spotify', externalId: 'x1' }]);
    expect(Object.keys(store.data)).toEqual(['removed_album_tombstones']);
    const songs = [{ externalId: 'x1', title: 'Song A' }];
    expect(Tombstones.filterRemoteByTombstones(store, songs, 'spotify').filtered).toEqual(songs);
    expect(Tombstones.forKind('artists').filterRemoteByTombstones(store, songs, 'spotify').dropped).toBe(0);
    expect(Tombstones.forKind('albums').filterRemoteByTombstones(store, songs, 'spotify').dropped).toBe(1);
  });

  test('the default functions are the songs kind', () => {
    const store = makeStore();
    Tombstones.addTombstone(store, 'spotify', 'sp-1');
    expect(Tombstones.forKind('tracks').getTombstone(store, 'spotify', 'sp-1')).not.toBeNull();
  });

  test('pruneAllExpired prunes every kind', () => {
    const store = makeStore();
    const old = Date.now() - Tombstones.TOMBSTONE_TTL_MS - 1000;
    for (const kind of ['tracks', 'albums', 'artists']) {
      Tombstones.forKind(kind).addTombstone(store, 'spotify', 'old', old);
      Tombstones.forKind(kind).addTombstone(store, 'spotify', 'fresh');
    }
    expect(Tombstones.pruneAllExpired(store)).toBe(3);
    for (const kind of ['tracks', 'albums', 'artists']) {
      expect(Tombstones.forKind(kind).getTombstone(store, 'spotify', 'old')).toBeNull();
      expect(Tombstones.forKind(kind).getTombstone(store, 'spotify', 'fresh')).not.toBeNull();
    }
  });
});

describe('the filter matches the service\'s own id too (#1815)', () => {
  // Apple Music: externalId is the library id, appleMusicId the catalog id.
  const remote = [
    { externalId: 'l.lib1', appleMusicId: '1001', title: 'Album A' },
    { externalId: 'l.lib2', appleMusicId: '1002', title: 'Album B' },
  ];

  test('a tombstone under the catalog id drops the remote item and is re-armed', () => {
    const store = makeStore();
    const albums = Tombstones.forKind('albums');
    albums.addTombstone(store, 'applemusic', '1001', 5);
    const { filtered, dropped } = albums.filterRemoteByTombstones(store, remote, 'applemusic', 99, { nativeIdKey: 'appleMusicId' });
    expect(dropped).toBe(1);
    expect(filtered.map(a => a.title)).toEqual(['Album B']);
    expect(albums.getTombstone(store, 'applemusic', '1001')).toEqual({ removedAt: 99 });
  });

  test('without nativeIdKey only externalId matches, as before', () => {
    const store = makeStore();
    const albums = Tombstones.forKind('albums');
    albums.addTombstone(store, 'applemusic', '1001');
    expect(albums.filterRemoteByTombstones(store, remote, 'applemusic').dropped).toBe(0);
  });

  test('a tombstone under the library id still matches', () => {
    const store = makeStore();
    const albums = Tombstones.forKind('albums');
    albums.addTombstone(store, 'applemusic', 'l.lib2');
    expect(albums.filterRemoteByTombstones(store, remote, 'applemusic', Date.now(), { nativeIdKey: 'appleMusicId' }).filtered.map(a => a.title)).toEqual(['Album A']);
  });

  test('songs get the same match (Apple Music song removals came back, #864)', () => {
    const store = makeStore();
    Tombstones.addTombstone(store, 'applemusic', '2001');
    const songs = [{ externalId: 'i.lib1', appleMusicId: '2001' }, { externalId: 'i.lib2', appleMusicId: '2002' }];
    expect(Tombstones.filterRemoteByTombstones(store, songs, 'applemusic', Date.now(), { nativeIdKey: 'appleMusicId' }).dropped).toBe(1);
  });
});
