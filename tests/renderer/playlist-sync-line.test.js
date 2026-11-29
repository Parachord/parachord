/**
 * The playlist page's sync line (lib/playlist-sync-line.js): where a playlist
 * comes from and where it goes, as one row of service icons joined by arrows,
 * with a menu per service and one for the whole row. It replaced the "Syncs
 * to X" badges and the separate "Keep local only" button.
 *
 * - origin: the service it's pulled from (syncedFrom), else Parachord itself
 * - parties: that source, then its push mirrors (pushMirrors)
 * - twoWay: N-way (sync_engine_mode 'new') and not mirror only, so ⇄ between
 *   every pair; otherwise one-way, the source → its mirrors
 * - problems: a mirror the service deleted (pendingAction 'remote-deleted'),
 *   or a service that isn't connected (its channel's `connected` false)
 * - addable: connected services this playlist could also sync to
 */
const M = require('../../src/renderer/lib/playlist-sync-line');

const NOW = 10 * 24 * 3600 * 1000;
const names = { spotify: 'Spotify', applemusic: 'Apple Music', listenbrainz: 'ListenBrainz' };
const nameOf = (id) => names[id] || id;
const ch = (providerId, over = {}) => ({ providerId, available: true, pushTarget: true, connected: true, enabled: true, isSource: false, ...over });

const pulled = {
  id: 'spotify-abc', source: 'spotify-sync',
  syncedFrom: { resolver: 'spotify', externalId: 'abc' },
  syncedTo: {
    applemusic: { externalId: 'p.1', syncedAt: NOW - 4 * 60000 },
    listenbrainz: { externalId: 'mbid', syncedAt: NOW - 30 * 60000 },
  },
};
const channels = [ch('spotify', { isSource: true, pushTarget: false }), ch('applemusic'), ch('listenbrainz')];

describe('syncLineModel', () => {
  test('a playlist pulled from Spotify and pushed to two services: source → mirrors, one-way', () => {
    const m = M.syncLineModel(pulled, { channels, now: NOW });
    expect(m.origin).toEqual({ kind: 'service', id: 'spotify' });
    expect(m.parties.map((p) => [p.id, p.role])).toEqual([['spotify', 'source'], ['applemusic', 'mirror'], ['listenbrainz', 'mirror']]);
    expect(m.twoWay).toBe(false);
    expect(m.paused).toBe(false);
    expect(m.lastSyncedAt).toBe(NOW - 4 * 60000);
    expect(m.parties.every((p) => p.problem === null)).toBe(true);
  });

  test('N-way: two-way between every pair, unless the playlist is mirror only (or forced one-way)', () => {
    expect(M.syncLineModel(pulled, { channels, nway: true, now: NOW }).twoWay).toBe(true);
    expect(M.syncLineModel(pulled, { channels, nway: true, mirrorOnly: true, now: NOW }).twoWay).toBe(false);
    expect(M.syncLineModel(pulled, { channels, nway: true, mirrorForced: true, now: NOW }).twoWay).toBe(false);
  });

  test('a playlist made here and pushed out: Parachord is the origin', () => {
    const local = { id: 'local-1', syncedTo: { applemusic: { externalId: 'p.2', syncedAt: NOW - 60000 } } };
    const m = M.syncLineModel(local, { channels: [ch('applemusic')], now: NOW });
    expect(m.origin).toEqual({ kind: 'local' });
    expect(m.parties.map((p) => p.id)).toEqual(['applemusic']);
  });

  test('nothing to show: no source and no mirrors (kept local only or not)', () => {
    expect(M.syncLineModel({ id: 'local-2' }, { channels: [], now: NOW })).toBe(null);
    expect(M.syncLineModel({ id: 'local-3', localOnly: true, syncedTo: {} }, { channels: [], now: NOW })).toBe(null);
    expect(M.syncLineModel(null)).toBe(null);
  });

  test('kept local only: the links stay, the row is paused', () => {
    expect(M.syncLineModel({ ...pulled, localOnly: true }, { channels, now: NOW }).paused).toBe(true);
  });

  test('problems: a mirror deleted on its service, a service not connected', () => {
    const p = { ...pulled, syncedTo: { ...pulled.syncedTo, listenbrainz: { externalId: 'mbid', pendingAction: 'remote-deleted' } } };
    const m = M.syncLineModel(p, { channels: [channels[0], ch('applemusic', { connected: false }), channels[2]], now: NOW });
    expect(m.parties.map((x) => [x.id, x.problem])).toEqual([['spotify', null], ['applemusic', 'signed-out'], ['listenbrainz', 'deleted']]);
  });

  test('addable: connected push targets it isn\'t on yet, never one it already syncs with', () => {
    const p = { ...pulled, syncedTo: { applemusic: pulled.syncedTo.applemusic } };
    const m = M.syncLineModel(p, {
      channels: [channels[0], ch('applemusic'), ch('listenbrainz', { enabled: false }), ch('tidal', { enabled: false, connected: false })],
      now: NOW,
    });
    expect(m.addable).toEqual(['listenbrainz']);
  });

  test('a channel that is on but has no copy yet counts as on its way, not addable', () => {
    const p = { ...pulled, syncedTo: { applemusic: pulled.syncedTo.applemusic } };
    const m = M.syncLineModel(p, { channels: [channels[0], ch('applemusic'), ch('listenbrainz', { enabled: true })], now: NOW });
    expect(m.addable).toEqual([]);
    expect(m.pending).toEqual(['listenbrainz']);
  });
});

describe('syncLineSummary: the line under the row', () => {
  const sum = (p, opts) => M.syncLineSummary(M.syncLineModel(p, { channels, now: NOW, ...opts }), { nameOf, now: NOW });
  test('one-way from a service', () => {
    expect(sum(pulled)).toBe('From Spotify to Apple Music and ListenBrainz · 4m ago');
  });
  test('two-way', () => {
    expect(sum(pulled, { nway: true })).toBe('Kept the same on Spotify, Apple Music and ListenBrainz · 4m ago');
  });
  test('made here', () => {
    const local = { id: 'local-1', syncedTo: { applemusic: { externalId: 'p.2', syncedAt: NOW - 60000 } } };
    expect(M.syncLineSummary(M.syncLineModel(local, { channels: [ch('applemusic')], now: NOW }), { nameOf, now: NOW }))
      .toBe('Sent to Apple Music · 1m ago');
  });
  test('pulled, no mirrors; no sync time yet', () => {
    const p = { ...pulled, syncedTo: {} };
    expect(sum(p)).toBe('From Spotify');
    const q = { ...pulled, syncedTo: { applemusic: { externalId: 'p.1' } } };
    expect(sum(q)).toBe('From Spotify to Apple Music');
  });
  test('kept local only', () => {
    expect(sum({ ...pulled, localOnly: true })).toBe('Kept local only. Changes aren’t sent to Apple Music or ListenBrainz.');
  });
  test('a problem comes first, and says what to do', () => {
    expect(M.syncLineSummary(M.syncLineModel(pulled, { channels: [channels[0], ch('applemusic', { connected: false }), channels[2]], now: NOW }), { nameOf, now: NOW }))
      .toBe('Sign in to Apple Music to keep it updated.');
    const p = { ...pulled, syncedTo: { ...pulled.syncedTo, listenbrainz: { externalId: 'mbid', pendingAction: 'remote-deleted' } } };
    expect(M.syncLineSummary(M.syncLineModel(p, { channels, now: NOW }), { nameOf, now: NOW }))
      .toBe('ListenBrainz no longer has this playlist.');
  });
});
