// tests/backup/single-playlist-restore.test.js — verifies the #925 contract:
// backup → damage playlist → restore one playlist → next sync sees a real
// local edit and plans a push; nothing else changes.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { createBackupService } = require('../../main-process/backup-service');
const { hasRealLocalEdits } = require('../../sync-engine/auto-pull');
const { BACKUP_ERROR_REASONS } = require('../../main-process/backup-format');

function makeEnv() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'parachord-pl-restore-'));
  const collectionPath = path.join(dir, 'collection.json');
  const pluginsDir = path.join(dir, 'plugins');
  fs.mkdirSync(pluginsDir, { recursive: true });
  fs.writeFileSync(collectionPath, JSON.stringify({ tracks: [{ id: 'loved-1', title: 'Loved' }], albums: [], artists: [] }), 'utf8');
  const data = new Map();
  const store = {
    get: (k, d) => (data.has(k) ? structuredClone(data.get(k)) : d),
    set: (k, v) => { data.set(k, structuredClone(v)); },
    delete: (k) => { data.delete(k); },
    has: (k) => data.has(k),
    get store() { return structuredClone(Object.fromEntries(data)); },
    savePlaylist: (record) => {
      const list = data.get('local_playlists') || [];
      const idx = list.findIndex((p) => p && p.id === record.id);
      const next = idx >= 0 ? list.map((p, i) => (i === idx ? structuredClone(record) : p)) : [...list, structuredClone(record)];
      data.set('local_playlists', next);
    },
  };
  let clock = 1_000_000;
  const service = createBackupService({
    store,
    collectionPath,
    pluginsDir,
    appVersion: '0.9.9',
    iterations: 1000,
    now: () => clock,
  });
  return {
    dir,
    collectionPath,
    store,
    service,
    setClock: (t) => { clock = t; },
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}

describe('single-playlist restore (#925)', () => {
  test('backup → damage playlist → restore one playlist → marked as real local edit for next sync', () => {
    const env = makeEnv();
    try {
      env.store.set('theme_preference', 'dark');
      env.store.set('local_playlists', [
        {
          id: 'pl-sync',
          title: 'Favorites',
          name: 'Favorites',
          syncedFrom: { resolver: 'spotify', externalId: 'sp-fav', snapshotId: 's1', syncedAt: 1_000_000 },
          syncedTo: { listenbrainz: { externalId: 'lb-fav', syncedAt: 1_000_000 } },
          tracks: [
            { title: 'Song A', artist: 'Artist A' },
            { title: 'Song B', artist: 'Artist B' },
          ],
          lastModified: 1_000_000,
          locallyModified: false,
        },
        {
          id: 'pl-other',
          title: 'Other',
          name: 'Other',
          tracks: [{ title: 'Keep Me', artist: 'Other Artist' }],
          lastModified: 1_000_000,
        },
      ]);

      const { buffer } = env.service.exportBackup('secret-pass');

      // Simulate sync damage + newer collection/settings changes after the backup.
      env.setClock(2_000_000);
      env.store.set('theme_preference', 'light');
      env.store.savePlaylist({
        id: 'pl-sync',
        title: 'Favorites',
        name: 'Favorites',
        xspf: '<playlist>damaged</playlist>',
        syncedFrom: { resolver: 'spotify', externalId: 'sp-fav', snapshotId: 's2-damaged', syncedAt: 2_000_000 },
        syncedTo: { listenbrainz: { externalId: 'lb-fav', syncedAt: 2_000_000 } },
        tracks: [{ title: 'Song A', artist: 'Artist A' }],
        trackCount: 1,
        lastModified: 2_000_000,
        locallyModified: false,
      });

      const list = env.service.listPlaylists(buffer, 'secret-pass');
      expect(list.playlists.find((p) => p.id === 'pl-sync')).toMatchObject({
        name: 'Favorites',
        trackCount: 2,
        existsLocally: true,
        localTrackCount: 1,
      });

      env.setClock(3_000_000);
      const res = env.service.restoreSinglePlaylist(buffer, 'secret-pass', 'pl-sync');
      expect(res).toEqual({
        playlistId: 'pl-sync',
        playlistName: 'Favorites',
        trackCount: 2,
        created: false,
        appleMusicWarning: false,
      });

      const pls = env.store.get('local_playlists');
      const restored = pls.find((p) => p.id === 'pl-sync');
      expect(restored.tracks).toEqual([
        { title: 'Song A', artist: 'Artist A' },
        { title: 'Song B', artist: 'Artist B' },
      ]);
      expect(restored.trackCount).toBe(2);
      expect(restored.locallyModified).toBe(true);
      expect(restored.lastModified).toBe(3_000_000);
      expect(restored.xspf).toBeUndefined();
      // Keeps current sync metadata intact.
      expect(restored.syncedFrom.snapshotId).toBe('s2-damaged');
      expect(restored.syncedTo.listenbrainz.externalId).toBe('lb-fav');
      // Sync engine sees a real local edit after syncedAt -> plans a push.
      expect(hasRealLocalEdits(restored, 'spotify')).toBe(true);

      // Nothing else changed.
      expect(env.store.get('theme_preference')).toBe('light');
      expect(pls.find((p) => p.id === 'pl-other').tracks).toEqual([{ title: 'Keep Me', artist: 'Other Artist' }]);
    } finally {
      env.cleanup();
    }
  });

  test('flags appleMusicWarning when playlist is synced to Apple Music and creates deleted playlists fresh', () => {
    const env = makeEnv();
    try {
      env.store.set('local_playlists', [
        {
          id: 'pl-am',
          title: 'AM Mix',
          syncedFrom: { resolver: 'applemusic', externalId: 'p.123', syncedAt: 10 },
          tracks: [{ title: 'T1', artist: 'A1' }],
        },
        {
          id: 'pl-gone',
          title: 'Deleted Later',
          syncedFrom: { resolver: 'spotify', externalId: 'sp-gone', syncedAt: 10 },
          tracks: [{ title: 'T2', artist: 'A2' }],
        },
      ]);
      const { buffer } = env.service.exportBackup('secret-pass');

      const amRes = env.service.restoreSinglePlaylist(buffer, 'secret-pass', 'pl-am');
      expect(amRes.appleMusicWarning).toBe(true);

      // Delete pl-gone locally, then restore it from the backup.
      env.store.set('local_playlists', env.store.get('local_playlists').filter((p) => p.id !== 'pl-gone'));
      const goneRes = env.service.restoreSinglePlaylist(buffer, 'secret-pass', 'pl-gone');
      expect(goneRes.created).toBe(true);
      const created = env.store.get('local_playlists').find((p) => p.id === 'pl-gone');
      expect(created.tracks).toEqual([{ title: 'T2', artist: 'A2' }]);
      expect(created.locallyModified).toBe(true);
      expect(created.syncedFrom).toBeUndefined();

      expect(() => env.service.restoreSinglePlaylist(buffer, 'secret-pass', 'no-such-id'))
        .toThrow(expect.objectContaining({ reason: BACKUP_ERROR_REASONS.PLAYLIST_NOT_FOUND }));
    } finally {
      env.cleanup();
    }
  });

  test('detects appleMusicWarning via sync_playlist_links and sync_playlist_channels and reports actual trackCount', () => {
    const env = makeEnv();
    try {
      env.store.set('local_playlists', [
        { id: 'pl-link', title: 'Linked', trackCount: 5, tracks: [] },
        { id: 'pl-chan', title: 'Channel', trackCount: 0, tracks: [{ title: 'T1', artist: 'A1' }] },
      ]);
      const { buffer } = env.service.exportBackup('secret-pass');
      env.store.set('sync_playlist_links', { 'pl-link': { applemusic: { externalId: 'p.link' } } });
      env.store.set('sync_playlist_channels', { 'pl-chan': ['spotify', 'applemusic'] });

      const listed = env.service.listPlaylists(buffer, 'secret-pass');
      // Uses actual playlist_tracks row count (0), not stale row.trackCount (5).
      expect(listed.playlists.find((p) => p.id === 'pl-link').trackCount).toBe(0);
      expect(listed.playlists.find((p) => p.id === 'pl-link').syncedServices).toContain('applemusic');
      expect(listed.playlists.find((p) => p.id === 'pl-chan').syncedServices).toContain('applemusic');

      expect(env.service.restoreSinglePlaylist(buffer, 'secret-pass', 'pl-link').appleMusicWarning).toBe(true);
      expect(env.service.restoreSinglePlaylist(buffer, 'secret-pass', 'pl-chan').appleMusicWarning).toBe(true);
    } finally {
      env.cleanup();
    }
  });
});
