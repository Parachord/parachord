/**
 * sync-engine/playlist-twins.js: duplicate playlists, one copy from each service
 * (#1716). The rule picks which copy stays; the shape says what keeping one
 * does to the links.
 */

const { findPlaylistTwins, twinKey } = require('../../sync-engine/playlist-twins');

const providers = [
  { id: 'spotify', playlistRules: { sourceRank: 1 } },
  { id: 'applemusic', playlistRules: { sourceRank: 2 } },
  { id: 'listenbrainz', playlistRules: { sourceRank: 3 } },
];

const am = (over = {}) => ({
  id: 'applemusic-p1', title: 'Mia', source: 'applemusic-sync',
  syncedFrom: { resolver: 'applemusic', externalId: 'p1' }, syncedTo: {}, tracks: [], ...over,
});
const lb = (over = {}) => ({
  id: 'listenbrainz-r1', title: 'mia ', source: 'listenbrainz-sync',
  syncedFrom: { resolver: 'listenbrainz', externalId: 'r1' }, syncedTo: {}, tracks: [], ...over,
});

describe('findPlaylistTwins', () => {
  test('one remote under two playlists: the mirror was imported again', () => {
    const keep = am({ syncedTo: { listenbrainz: { externalId: 'r1' } } });
    const drop = lb();
    expect(findPlaylistTwins([keep, drop], providers)).toEqual([
      { key: twinKey('applemusic-p1', 'listenbrainz-r1'), keepId: 'applemusic-p1', dropId: 'listenbrainz-r1', providerId: 'listenbrainz', externalId: 'r1', shape: 'shared-remote' },
    ]);
  });

  test('a deleted mirror and its replacement imported', () => {
    const keep = am({ syncedTo: { listenbrainz: { externalId: 'r0', pendingAction: 'remote-deleted' } } });
    expect(findPlaylistTwins([keep, lb()], providers)).toMatchObject([{ keepId: 'applemusic-p1', dropId: 'listenbrainz-r1', shape: 'replaced-mirror' }]);
  });

  test('two playlists with no link between them', () => {
    expect(findPlaylistTwins([am(), lb()], providers)).toMatchObject([{ keepId: 'applemusic-p1', dropId: 'listenbrainz-r1', shape: 'unlinked' }]);
  });

  test('the rule picks which stays: someone else\'s playlist is the source', () => {
    const followed = { id: 'spotify-f', title: 'Mia', source: 'spotify-import', syncedFrom: { resolver: 'spotify', externalId: 'f' }, syncedTo: {} };
    const mine = lb({ id: 'listenbrainz-r1' });
    expect(findPlaylistTwins([mine, followed], providers)).toMatchObject([{ keepId: 'spotify-f', dropId: 'listenbrainz-r1' }]);
  });

  test('neither one yours: two real playlists that share a name, not twins', () => {
    const a = { id: 'spotify-f', title: 'Mia', source: 'spotify-import', syncedFrom: { resolver: 'spotify', externalId: 'f' } };
    const b = { id: 'applemusic-g', title: 'Mia', source: 'applemusic-import', syncedFrom: { resolver: 'applemusic', externalId: 'g' } };
    expect(findPlaylistTwins([a, b], providers)).toEqual([]);
  });

  test('a live mirror elsewhere on that service: two different playlists, not twins', () => {
    const keep = am({ syncedTo: { listenbrainz: { externalId: 'r9' } } });
    expect(findPlaylistTwins([keep, lb()], providers)).toEqual([]);
  });

  test('the same service on both sides, a different name, or a playlist not from a sync service is never a pair', () => {
    expect(findPlaylistTwins([am(), am({ id: 'applemusic-p2', syncedFrom: { resolver: 'applemusic', externalId: 'p2' } })], providers)).toEqual([]);
    expect(findPlaylistTwins([am(), lb({ title: 'Other' })], providers)).toEqual([]);
    expect(findPlaylistTwins([am(), { id: 'local-1', title: 'Mia', tracks: [] }], providers)).toEqual([]);
  });

  test('three services: the one source keeps, each of the others is its copy', () => {
    const sp = { id: 'spotify-s', title: 'Mia', source: 'spotify-sync', syncedFrom: { resolver: 'spotify', externalId: 's' }, syncedTo: {} };
    const twins = findPlaylistTwins([am(), sp, lb()], providers);
    expect(twins.map(t => [t.keepId, t.dropId])).toEqual([['spotify-s', 'applemusic-p1'], ['spotify-s', 'listenbrainz-r1']]);
  });

  test('two copies on the same service are left alone: which one is the mirror is a guess', () => {
    const second = lb({ id: 'listenbrainz-r2', syncedFrom: { resolver: 'listenbrainz', externalId: 'r2' } });
    expect(findPlaylistTwins([am(), lb(), second], providers)).toEqual([]);
  });

  test('a pair kept as both is not offered again', () => {
    expect(findPlaylistTwins([am(), lb()], providers, { keptBoth: [twinKey('listenbrainz-r1', 'applemusic-p1')] })).toEqual([]);
  });

  test('the key is the same whichever way round', () => {
    expect(twinKey('b', 'a')).toBe(twinKey('a', 'b'));
  });

  test('nothing in, nothing out', () => {
    expect(findPlaylistTwins(null, providers)).toEqual([]);
    expect(findPlaylistTwins([am(), lb()], null)).toEqual([]);
  });
});
