// A sync's result as changes against what it read, applied to a newer copy
// of the Collection (#1816).
const { collectionChanges, applyCollectionChanges, countChanges, deepEqual } = require('../../sync-engine/collection-changes');

const col = (tracks = [], albums = [], artists = []) => ({ tracks, albums, artists });
const t = (id, extra = {}) => ({ id, title: `Song ${id}`, artist: 'Artist', ...extra });

describe('collectionChanges', () => {
  test('rows added, removed and changed, by id', () => {
    const before = col([t('a'), t('b'), t('c')]);
    const after = col([t('a'), t('b', { album: 'New' }), t('d')]);
    const changes = collectionChanges(before, after);
    expect(changes.tracks.added).toEqual([t('d')]);
    expect(changes.tracks.removed).toEqual([t('c')]);
    expect(changes.tracks.updated).toEqual([{ before: t('b'), after: t('b', { album: 'New' }) }]);
    expect(changes.albums).toEqual({ added: [], removed: [], updated: [] });
    expect(countChanges(changes)).toBe(3);
  });

  test('no change is no change, whatever the key order', () => {
    const changes = collectionChanges(col([{ id: 'a', x: 1, y: 2 }]), col([{ y: 2, id: 'a', x: 1 }]));
    expect(countChanges(changes)).toBe(0);
  });
});

describe('applyCollectionChanges', () => {
  const sync = (before, after, current) =>
    applyCollectionChanges(current, collectionChanges(before, after));

  test('on the copy the sync read, it gives the sync\'s result', () => {
    const before = col([t('a'), t('b')], [{ id: 'x' }]);
    const after = col([t('a', { album: 'A' }), t('c')], [{ id: 'x' }]);
    const { collection, changed } = sync(before, after, before);
    expect(changed).toBe(true);
    expect(collection).toEqual(after);
  });

  test('a row saved meanwhile stays', () => {
    const before = col([t('a')]);
    const { collection } = sync(before, col([t('a'), t('b')]), col([t('a'), t('new')]));
    expect(collection.tracks.map(r => r.id)).toEqual(['a', 'new', 'b']);
  });

  test('a row removed meanwhile stays removed, even when the sync changed it', () => {
    const before = col([t('a'), t('b')]);
    const { collection } = sync(before, col([t('a'), t('b', { album: 'X' })]), col([t('a')]));
    expect(collection.tracks).toEqual([t('a')]);
  });

  test('the sync removes a row only if it is still as the sync read it', () => {
    const before = col([t('a'), t('b')]);
    const after = col([t('a')]);
    expect(sync(before, after, before).collection.tracks).toEqual([t('a')]);
    const touched = col([t('a'), t('b', { syncSources: { manual: { addedAt: 9 } } })]);
    expect(sync(before, after, touched).collection).toEqual(touched);
  });

  test('a row both changed gets both changes, into nested objects', () => {
    const base = t('a', { syncSources: { spotify: { addedAt: 1, syncedAt: 1 } }, sources: { spotify: { id: 's' } } });
    const synced = t('a', { syncSources: { spotify: { addedAt: 1, syncedAt: 2 } }, sources: { spotify: { id: 's' } }, album: 'From sync' });
    const now = t('a', {
      syncSources: { spotify: { addedAt: 1, syncedAt: 1 }, applemusic: { addedAt: 1, syncedAt: 5 } },
      sources: { spotify: { id: 's' }, applemusic: { id: 'am' } },
      appleMusicId: 'am',
    });
    const { collection } = sync(col([base]), col([synced]), col([now]));
    expect(collection.tracks[0]).toEqual(t('a', {
      syncSources: { spotify: { addedAt: 1, syncedAt: 2 }, applemusic: { addedAt: 1, syncedAt: 5 } },
      sources: { spotify: { id: 's' }, applemusic: { id: 'am' } },
      appleMusicId: 'am',
      album: 'From sync',
    }));
  });

  test('a field both changed to different values keeps the newer copy\'s', () => {
    const { collection } = sync(col([t('a', { album: '1' })]), col([t('a', { album: 'sync' })]), col([t('a', { album: 'user' })]));
    expect(collection.tracks[0].album).toBe('user');
  });

  test('a field the sync dropped is dropped', () => {
    const { collection } = sync(col([t('a', { old: 1 })]), col([t('a')]), col([t('a', { old: 1, kept: 2 })]));
    expect(collection.tracks[0]).toEqual(t('a', { kept: 2 }));
  });

  test('a row the sync added that was also saved meanwhile is merged, not doubled', () => {
    const fromSync = t('a', { spotifyId: 's', syncSources: { spotify: { addedAt: 2, syncedAt: 2 } } });
    const saved = t('a', { syncSources: { manual: { addedAt: 3 } } });
    const { collection } = sync(col(), col([fromSync]), col([saved]));
    expect(collection.tracks).toEqual([t('a', { spotifyId: 's', syncSources: { manual: { addedAt: 3 }, spotify: { addedAt: 2, syncedAt: 2 } } })]);
  });

  test('nothing to apply returns the same object, and keeps other fields', () => {
    const current = { ...col([t('a')]), version: 3 };
    const { collection, changed } = applyCollectionChanges(current, collectionChanges(col([t('a')]), col([t('a')])));
    expect(changed).toBe(false);
    expect(collection).toBe(current);
    const added = applyCollectionChanges(current, collectionChanges(col(), col([t('b')]))).collection;
    expect(added.version).toBe(3);
  });

  test('null changes or a missing collection are safe', () => {
    expect(applyCollectionChanges(col([t('a')]), null)).toEqual({ collection: col([t('a')]), changed: false });
    expect(applyCollectionChanges(null, collectionChanges(col(), col([t('b')]))).collection.tracks).toEqual([t('b')]);
  });

  test('deepEqual ignores undefined fields and key order', () => {
    expect(deepEqual({ a: 1, b: undefined }, { a: 1 })).toBe(true);
    expect(deepEqual({ a: [1, { b: 2 }] }, { a: [1, { b: 2 }] })).toBe(true);
    expect(deepEqual({ a: [1, 2] }, { a: [2, 1] })).toBe(false);
  });
});
