// tests/backup/backup-service.test.js — full export, inspect, restore,
// refusal rules, kept keys, tombstones, plug-ins, and cross-platform compat.

const fs = require('fs');
const os = require('os');
const path = require('path');
const {
  BACKUP_FORMAT,
  BACKUP_FRAMES,
  BACKUP_ERROR_REASONS,
  KNOWN_DB_TABLES,
  BackupFileError,
  BackupArchiveWriter,
  BackupArchiveReader,
  encodeKvSnapshot,
  encodeDbPage,
} = require('../../main-process/backup-format');
const { createBackupService } = require('../../main-process/backup-service');

function makeTempEnv() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'parachord-backup-test-'));
  const collectionPath = path.join(dir, 'collection.json');
  const pluginsDir = path.join(dir, 'plugins');
  fs.mkdirSync(pluginsDir, { recursive: true });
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
  const service = createBackupService({
    store,
    collectionPath,
    pluginsDir,
    appVersion: '0.9.9',
    iterations: 1000,
    now: () => 1_768_484_000_000,
  });
  return {
    dir,
    collectionPath,
    pluginsDir,
    store,
    data,
    service,
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}

describe('backup-service full backup & restore', () => {
  test('round-trips collection, playlists, friends, search history, settings, secrets, tombstones, and plug-ins', async () => {
    const src = makeTempEnv();
    const dst = makeTempEnv();
    try {
      fs.writeFileSync(src.collectionPath, JSON.stringify({
        tracks: [{ id: 't1', title: 'Track 1', artist: 'Artist 1', album: 'Album 1', sources: { spotify: { url: 'spotify:track:1' } }, addedAt: 100 }],
        albums: [{ id: 'a1', title: 'Album 1', artist: 'Artist 1', mbid: 'rg-1', addedAt: 200 }],
        artists: [{ id: 'ar1', name: 'Artist 1', mbid: 'ar-mbid', genres: ['indie'], addedAt: 300 }],
      }), 'utf8');
      fs.writeFileSync(path.join(src.pluginsDir, 'sample.axe'), '{"manifest":{"id":"sample","version":"1.0.0"}}', 'utf8');

      src.store.set('theme_preference', 'dark');
      src.store.set('active_resolvers', ['spotify', 'bandcamp']);
      src.store.set('resolver_sync_settings', { spotify: { enabled: true, selectedPlaylistIds: ['sp-1'] } });
      src.store.set('sync_playlist_links', { 'pl-1': { spotify: { externalId: 'sp-1', syncedAt: 10 } } });
      src.store.set('spotify_token', 'tok-secret');
      src.store.set('scrobbler-config-lastfm', { username: 'u', sessionKey: 'sk' });
      src.store.set('removed_track_tombstones', { spotify: { t9: { removedAt: 123 } } });
      src.store.set('removed_album_tombstones', { applemusic: { a9: { removedAt: 456 } } });
      src.store.set('removed_artist_tombstones', { spotify: { ar9: { removedAt: 789 } } });
      src.store.set('local_playlists', [{
        id: 'pl-1',
        title: 'Road Trip',
        name: 'Road Trip',
        description: 'Windows down',
        coverArt: 'https://example.com/cover.jpg',
        xspf: '<playlist/>',
        localOnly: true,
        writable: true,
        syncedFrom: { resolver: 'spotify', externalId: 'sp-1', snapshotId: 'snap-1' },
        syncedTo: { listenbrainz: { externalId: 'lb-1', syncedAt: 55 } },
        tracks: [{ title: 'Track 1', artist: 'Artist 1', spotifyId: 'sp-t1' }],
      }]);
      src.store.set('friends', [{ id: 'lastfm:alice', username: 'alice', service: 'lastfm', displayName: 'Alice', addedAt: 5 }]);
      src.store.set('search_history', [{ query: 'Radiohead', timestamp: 99 }]);
      // Excluded / derived keys must not be backed up.
      src.store.set('cache_track_sources', { k: 'cached' });
      src.store.set('saved_queue', [{ title: 'Should not backup' }]);
      src.store.set('sync_engine_mode', 'new');
      src.store.set('spotify_pause_until', 99999);

      const { buffer, manifest } = src.service.exportBackup('correct horse battery');
      expect(manifest.format).toBe(BACKUP_FORMAT.NAME);
      expect(manifest.formatVersion).toBe(BACKUP_FORMAT.VERSION);
      expect(manifest.platform).toBe('desktop');
      expect(manifest.tableRows).toEqual({
        tracks: 1,
        albums: 1,
        artists: 1,
        playlists: 1,
        playlist_tracks: 1,
        friends: 1,
        search_history: 1,
      });

      // Every db/<table> written is known to mobile.
      new BackupArchiveReader(buffer, 'correct horse battery').readEach((name) => {
        if (name.startsWith('db/')) {
          expect(KNOWN_DB_TABLES.has(name.slice(3))).toBe(true);
        }
        return true;
      });

      const inspected = dst.service.inspectBackup(buffer, 'correct horse battery');
      expect(inspected.manifest.tableRows.tracks).toBe(1);

      // Seed dst with kept keys, stale caches, and an old plugin that should be removed.
      dst.store.set('sync_engine_mode', 'classic');
      dst.store.set('nway_propagate', false);
      dst.store.set('spotify_pause_until', 11111);
      dst.store.set('collection_id_version', 2);
      dst.store.set('migration_test_flag', true);
      dst.store.set('cache_album_art', { stale: true });
      dst.store.set('spotify_token', 'old-tok');
      dst.store.set('soundcloud_token', 'remove-me');
      fs.writeFileSync(path.join(dst.pluginsDir, 'old.axe'), '{}', 'utf8');

      const result = await dst.service.restoreBackup(buffer, 'correct horse battery');
      expect(result.incomplete).toBe(false);
      expect(result.tracks).toBe(1);
      expect(result.playlists).toBe(1);
      expect(result.plugins).toBe(1);

      // Lossless collection + desktop-only fields restored.
      const restoredCol = JSON.parse(fs.readFileSync(dst.collectionPath, 'utf8'));
      expect(restoredCol.tracks[0].sources).toEqual({ spotify: { url: 'spotify:track:1' } });
      expect(restoredCol.albums[0].mbid).toBe('rg-1');
      expect(restoredCol.artists[0].genres).toEqual(['indie']);

      // Lossless playlist metadata + tracks restored.
      const pls = dst.store.get('local_playlists');
      expect(pls).toHaveLength(1);
      expect(pls[0].xspf).toBe('<playlist/>');
      expect(pls[0].localOnly).toBe(true);
      expect(pls[0].syncedFrom.snapshotId).toBe('snap-1');
      expect(pls[0].syncedTo.listenbrainz.externalId).toBe('lb-1');
      expect(pls[0].tracks[0].spotifyId).toBe('sp-t1');

      // Settings, secrets, tombstones, friends, search history restored.
      expect(dst.store.get('theme_preference')).toBe('dark');
      expect(dst.store.get('active_resolvers')).toEqual(['spotify', 'bandcamp']);
      expect(dst.store.get('resolver_sync_settings')).toEqual({ spotify: { enabled: true, selectedPlaylistIds: ['sp-1'] } });
      expect(dst.store.get('sync_playlist_links')).toEqual({ 'pl-1': { spotify: { externalId: 'sp-1', syncedAt: 10 } } });
      expect(dst.store.get('spotify_token')).toBe('tok-secret');
      expect(dst.store.get('soundcloud_token')).toBeUndefined();
      expect(dst.store.get('scrobbler-config-lastfm')).toEqual({ username: 'u', sessionKey: 'sk' });
      expect(dst.store.get('removed_track_tombstones')).toEqual({ spotify: { t9: { removedAt: 123 } } });
      expect(dst.store.get('removed_album_tombstones')).toEqual({ applemusic: { a9: { removedAt: 456 } } });
      expect(dst.store.get('removed_artist_tombstones')).toEqual({ spotify: { ar9: { removedAt: 789 } } });
      expect(dst.store.get('friends')[0].username).toBe('alice');
      expect(dst.store.get('search_history')[0].query).toBe('Radiohead');

      // Kept keys untouched; derived caches cleared.
      expect(dst.store.get('sync_engine_mode')).toBe('classic');
      expect(dst.store.get('nway_propagate')).toBe(false);
      expect(dst.store.get('spotify_pause_until')).toBe(11111);
      expect(dst.store.get('collection_id_version')).toBe(2);
      expect(dst.store.get('migration_test_flag')).toBe(true);
      expect(dst.store.get('cache_album_art')).toBeUndefined();
      expect(dst.store.get('cache_track_sources')).toBeUndefined();
      expect(dst.store.get('saved_queue')).toBeUndefined();

      // Plugins replaced cleanly.
      expect(fs.readdirSync(dst.pluginsDir)).toEqual(['sample.axe']);
    } finally {
      src.cleanup();
      dst.cleanup();
    }
  });

  test('restores a mobile-shaped backup without desktopJson and skips library-only local tracks', async () => {
    const env = makeTempEnv();
    try {
      const writer = new BackupArchiveWriter('mobile-pass', { iterations: 1000 });
      const manifest = {
        format: BACKUP_FORMAT.NAME,
        formatVersion: 1,
        createdAt: 1_768_000_000_000,
        appVersion: '1.0.0',
        platform: 'android',
        schemaVersion: 1,
        tableRows: { tracks: 2, playlists: 1, playlist_tracks: 1 },
        settingsCount: 1,
        secretsCount: 0,
        pluginCount: 0,
      };
      writer.frame(BACKUP_FRAMES.MANIFEST, Buffer.from(JSON.stringify(manifest), 'utf8'));
      writer.frame(BACKUP_FRAMES.SETTINGS, encodeKvSnapshot({ theme_preference: 'light' }));
      writer.frame(BACKUP_FRAMES.SECRETS, Buffer.from('{}', 'utf8'));
      writer.frame(BACKUP_FRAMES.TOMBSTONES, Buffer.from('{"spotify":{"old":{"removedAt":1}}}', 'utf8'));
      // No tombstones/albums or tombstones/artists frames (older mobile backup).
      writer.frame(BACKUP_FRAMES.PLUGINS, Buffer.from(JSON.stringify({
        files: [
          { name: 'ok.axe', content: '{}' },
          { name: '../evil.axe', content: 'bad' },
        ],
      }), 'utf8'));
      writer.frame(BACKUP_FRAMES.table('tracks'), encodeDbPage(
        ['id', 'title', 'artist', 'inCollection', 'spotifyId', 'isrc'],
        [
          ['t-loved', 'Loved Song', 'Band', 1, 'sp-123', 'USRC123'],
          ['local-file-1', 'Local Only', 'Local Band', 0, null, null],
        ],
      ));
      writer.frame(BACKUP_FRAMES.table('playlists'), encodeDbPage(
        ['id', 'name', 'description', 'trackCount', 'localOnly'],
        [['pl-mob', 'From Phone', 'Nice', 1, 0]],
      ));
      writer.frame(BACKUP_FRAMES.table('playlist_tracks'), encodeDbPage(
        ['playlistId', 'position', 'trackTitle', 'trackArtist', 'trackIsrc'],
        [['pl-mob', 0, 'Loved Song', 'Band', 'USRC123']],
      ));
      writer.frame(BACKUP_FRAMES.END, Buffer.from(JSON.stringify({ frames: writer.frames + 1, rows: 4 }), 'utf8'));

      // Pre-seed album tombstones — older backup must leave them alone.
      env.store.set('removed_album_tombstones', { spotify: { keep: { removedAt: 5 } } });

      await env.service.restoreBackup(writer.toBuffer(), 'mobile-pass');

      const col = JSON.parse(fs.readFileSync(env.collectionPath, 'utf8'));
      expect(col.tracks).toHaveLength(1);
      expect(col.tracks[0].title).toBe('Loved Song');
      expect(col.tracks[0].isrc).toBe('USRC123');

      const pls = env.store.get('local_playlists');
      expect(pls).toHaveLength(1);
      expect(pls[0].title).toBe('From Phone');
      expect(pls[0].tracks[0].isrc).toBe('USRC123');

      expect(env.store.get('removed_track_tombstones')).toEqual({ spotify: { old: { removedAt: 1 } } });
      expect(env.store.get('removed_album_tombstones')).toEqual({ spotify: { keep: { removedAt: 5 } } });
      expect(fs.readdirSync(env.pluginsDir)).toEqual(['ok.axe']);
    } finally {
      env.cleanup();
    }
  });

  test('refuses unknown db table, newer schemaVersion, and truncated archive without touching disk', async () => {
    const env = makeTempEnv();
    try {
      fs.writeFileSync(env.collectionPath, JSON.stringify({ tracks: [{ id: 'keep' }], albums: [], artists: [] }), 'utf8');
      env.store.set('theme_preference', 'dark');

      // Unknown table.
      const w1 = new BackupArchiveWriter('pass-1234', { iterations: 1000 });
      w1.frame(BACKUP_FRAMES.MANIFEST, Buffer.from(JSON.stringify({
        format: BACKUP_FORMAT.NAME, formatVersion: 1, schemaVersion: 1, tableRows: {},
      }), 'utf8'));
      w1.frame(BACKUP_FRAMES.table('future_table'), encodeDbPage(['id'], [['1']]));
      w1.frame(BACKUP_FRAMES.END, Buffer.from(JSON.stringify({ frames: w1.frames + 1, rows: 1 }), 'utf8'));
      await expect(env.service.restoreBackup(w1.toBuffer(), 'pass-1234'))
        .rejects.toMatchObject({ reason: BACKUP_ERROR_REASONS.UNKNOWN_TABLE });

      // Newer schema version.
      const w2 = new BackupArchiveWriter('pass-1234', { iterations: 1000 });
      w2.frame(BACKUP_FRAMES.MANIFEST, Buffer.from(JSON.stringify({
        format: BACKUP_FORMAT.NAME, formatVersion: 1, schemaVersion: 99, tableRows: {},
      }), 'utf8'));
      w2.frame(BACKUP_FRAMES.END, Buffer.from(JSON.stringify({ frames: w2.frames + 1, rows: 0 }), 'utf8'));
      await expect(env.service.restoreBackup(w2.toBuffer(), 'pass-1234'))
        .rejects.toMatchObject({ reason: BACKUP_ERROR_REASONS.NEWER_SCHEMA });

      // Missing end frame (truncated).
      const w3 = new BackupArchiveWriter('pass-1234', { iterations: 1000 });
      w3.frame(BACKUP_FRAMES.MANIFEST, Buffer.from(JSON.stringify({
        format: BACKUP_FORMAT.NAME, formatVersion: 1, schemaVersion: 1, tableRows: {},
      }), 'utf8'));
      await expect(env.service.restoreBackup(w3.toBuffer(), 'pass-1234'))
        .rejects.toMatchObject({ reason: BACKUP_ERROR_REASONS.TRUNCATED });

      // Bad end counts.
      const w4 = new BackupArchiveWriter('pass-1234', { iterations: 1000 });
      w4.frame(BACKUP_FRAMES.MANIFEST, Buffer.from(JSON.stringify({
        format: BACKUP_FORMAT.NAME, formatVersion: 1, schemaVersion: 1, tableRows: {},
      }), 'utf8'));
      w4.frame(BACKUP_FRAMES.END, Buffer.from(JSON.stringify({ frames: 99, rows: 0 }), 'utf8'));
      await expect(env.service.restoreBackup(w4.toBuffer(), 'pass-1234'))
        .rejects.toMatchObject({ reason: BACKUP_ERROR_REASONS.TRUNCATED });

      // Malformed JSON or wrong root type in secrets / tombstones / plugins frames.
      const w5 = new BackupArchiveWriter('pass-1234', { iterations: 1000 });
      w5.frame(BACKUP_FRAMES.MANIFEST, Buffer.from(JSON.stringify({
        format: BACKUP_FORMAT.NAME, formatVersion: 1, schemaVersion: 1, tableRows: {},
      }), 'utf8'));
      w5.frame(BACKUP_FRAMES.SECRETS, Buffer.from('not-json{', 'utf8'));
      w5.frame(BACKUP_FRAMES.END, Buffer.from(JSON.stringify({ frames: w5.frames + 1, rows: 0 }), 'utf8'));
      await expect(env.service.restoreBackup(w5.toBuffer(), 'pass-1234'))
        .rejects.toMatchObject({ reason: BACKUP_ERROR_REASONS.BAD_FRAME });

      const w6 = new BackupArchiveWriter('pass-1234', { iterations: 1000 });
      w6.frame(BACKUP_FRAMES.MANIFEST, Buffer.from(JSON.stringify({
        format: BACKUP_FORMAT.NAME, formatVersion: 1, schemaVersion: 1, tableRows: {},
      }), 'utf8'));
      w6.frame(BACKUP_FRAMES.PLUGINS, Buffer.from(JSON.stringify({ files: 'not-an-array' }), 'utf8'));
      w6.frame(BACKUP_FRAMES.END, Buffer.from(JSON.stringify({ frames: w6.frames + 1, rows: 0 }), 'utf8'));
      await expect(env.service.restoreBackup(w6.toBuffer(), 'pass-1234'))
        .rejects.toMatchObject({ reason: BACKUP_ERROR_REASONS.BAD_FRAME });

      const w7 = new BackupArchiveWriter('pass-1234', { iterations: 1000 });
      w7.frame(BACKUP_FRAMES.MANIFEST, Buffer.from(JSON.stringify({
        format: BACKUP_FORMAT.NAME, formatVersion: 1, schemaVersion: 1, tableRows: {},
      }), 'utf8'));
      w7.frame(BACKUP_FRAMES.TOMBSTONES, Buffer.from('[]', 'utf8'));
      w7.frame(BACKUP_FRAMES.END, Buffer.from(JSON.stringify({ frames: w7.frames + 1, rows: 0 }), 'utf8'));
      await expect(env.service.restoreBackup(w7.toBuffer(), 'pass-1234'))
        .rejects.toMatchObject({ reason: BACKUP_ERROR_REASONS.BAD_FRAME });

      // Frame appearing after end.
      const w8 = new BackupArchiveWriter('pass-1234', { iterations: 1000 });
      w8.frame(BACKUP_FRAMES.MANIFEST, Buffer.from(JSON.stringify({
        format: BACKUP_FORMAT.NAME, formatVersion: 1, schemaVersion: 1, tableRows: {},
      }), 'utf8'));
      w8.frame(BACKUP_FRAMES.END, Buffer.from(JSON.stringify({ frames: w8.frames + 1, rows: 0 }), 'utf8'));
      w8.frame(BACKUP_FRAMES.SECRETS, Buffer.from('{}', 'utf8'));
      await expect(env.service.restoreBackup(w8.toBuffer(), 'pass-1234'))
        .rejects.toMatchObject({ reason: BACKUP_ERROR_REASONS.BAD_FRAME });

      // Existing data completely untouched.
      expect(JSON.parse(fs.readFileSync(env.collectionPath, 'utf8')).tracks[0].id).toBe('keep');
      expect(env.store.get('theme_preference')).toBe('dark');
      expect(() => { throw new BackupFileError(BACKUP_ERROR_REASONS.BAD_FRAME); }).toThrow(BackupFileError);
    } finally {
      env.cleanup();
    }
  });

  test('rotates collection.json.bak before full restore overwrites collection.json', async () => {
    const src = makeTempEnv();
    const dst = makeTempEnv();
    try {
      fs.writeFileSync(src.collectionPath, JSON.stringify({ tracks: [{ id: 'new-1', title: 'New' }], albums: [], artists: [] }), 'utf8');
      fs.writeFileSync(dst.collectionPath, JSON.stringify({ tracks: [{ id: 'old-1', title: 'Old' }], albums: [], artists: [] }), 'utf8');
      const { buffer } = src.service.exportBackup('pass-1234');
      await dst.service.restoreBackup(buffer, 'pass-1234');
      expect(JSON.parse(fs.readFileSync(`${dst.collectionPath}.bak`, 'utf8')).tracks[0].id).toBe('old-1');
      expect(JSON.parse(fs.readFileSync(dst.collectionPath, 'utf8')).tracks[0].id).toBe('new-1');
    } finally {
      src.cleanup();
      dst.cleanup();
    }
  });
});
