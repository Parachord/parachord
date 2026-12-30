// tests/backup/backup-ipc.test.js — IPC handler tests for backup:*.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { registerBackupIpc } = require('../../main-process/ipc/backup');
const { registerStoreIpc } = require('../../main-process/ipc/store');
const { registerSyncStartIpc } = require('../../main-process/ipc/sync-start');
const { createSyncLinks } = require('../../main-process/sync-links');
const { createBackupService } = require('../../main-process/backup-service');
const {
  COPY,
  messageForErrorCode,
  validateNewPassphrase,
  summarizeBackup,
  playlistRestoreMessage,
  progressLabel,
  confirmBody,
} = require('../../src/renderer/lib/backup-copy');

function makeHarness() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'parachord-backup-ipc-'));
  const collectionPath = path.join(dir, 'collection.json');
  const pluginsDir = path.join(dir, 'plugins');
  fs.mkdirSync(pluginsDir, { recursive: true });
  fs.writeFileSync(collectionPath, JSON.stringify({ tracks: [], albums: [], artists: [] }), 'utf8');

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

  const handlers = new Map();
  const ipcMain = { handle: (ch, fn) => handlers.set(ch, fn) };
  const progressEvents = [];
  const event = { sender: { send: (ch, payload) => { if (ch === 'backup:progress') progressEvents.push(payload); } } };
  let relaunched = 0;
  let writesPaused = false;
  const pauseCalls = [];

  const dialog = {
    showSaveDialog: jest.fn(async () => ({ canceled: false, filePath: path.join(dir, 'out') })),
    showOpenDialog: jest.fn(async () => ({ canceled: false, filePaths: [path.join(dir, 'out.pcbackup')] })),
  };

  const backupService = createBackupService({
    store,
    collectionPath,
    pluginsDir,
    appVersion: '0.9.9',
    iterations: 1000,
  });

  const syncLinks = createSyncLinks({ store, isWritesPaused: () => writesPaused });
  syncLinks.registerSyncLinksIpc({ ipcMain });

  registerStoreIpc({
    ipcMain,
    store,
    app: { getPath: () => dir },
    getPluginsCacheDir: () => pluginsDir,
    isWritesPaused: () => writesPaused,
  });

  registerSyncStartIpc({
    ipcMain,
    SyncEngine: { getAllProviders: () => [], getProvider: () => ({ id: 'spotify' }) },
    store,
    app: { getPath: () => dir },
    ensureValidSpotifyToken: async () => null,
    getGeneratedMusicKitToken: async () => null,
    updateCollectionFile: async () => {},
    getSyncLinks: () => ({}),
    legacyPlaylistSyncEnabled: () => false,
    getChannelOverride: () => null,
    isWritesPaused: () => writesPaused,
  });

  registerBackupIpc({
    ipcMain,
    dialog,
    getMainWindow: () => null,
    store,
    backupService,
    setWritesPaused: (paused) => {
      writesPaused = Boolean(paused);
      pauseCalls.push(writesPaused);
    },
    relaunchApp: () => { relaunched += 1; },
  });

  return {
    dir,
    store,
    dialog,
    handlers,
    event,
    progressEvents,
    getRelaunched: () => relaunched,
    isWritesPaused: () => writesPaused,
    pauseCalls,
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}

describe('backup IPC handlers', () => {
  test('chooseSavePath appends .pcbackup, export writes atomically, inspect/restore/restart work', async () => {
    const h = makeHarness();
    try {
      h.store.set('theme_preference', 'dark');
      const save = await h.handlers.get('backup:choose-save-path')(h.event);
      expect(save.canceled).toBe(false);
      expect(save.filePath.endsWith('.pcbackup')).toBe(true);

      const exp = await h.handlers.get('backup:export')(h.event, save.filePath, 'long-passphrase');
      expect(exp.ok).toBe(true);
      expect(fs.existsSync(save.filePath)).toBe(true);
      expect(fs.existsSync(`${save.filePath}.tmp`)).toBe(false);
      expect(h.progressEvents.length).toBeGreaterThan(0);

      const wrong = await h.handlers.get('backup:inspect')(h.event, save.filePath, 'bad-pass');
      expect(wrong).toEqual({ ok: false, errorCode: 'wrong_passphrase' });

      const insp = await h.handlers.get('backup:inspect')(h.event, save.filePath, 'long-passphrase');
      expect(insp.ok).toBe(true);
      expect(insp.manifest.format).toBe('parachord-backup');

      const res = await h.handlers.get('backup:restore')(h.event, save.filePath, 'long-passphrase');
      expect(res.ok).toBe(true);
      expect(res.appleMusic).toEqual({ authorized: false, developerToken: '', userToken: '' });

      await h.handlers.get('backup:restart')(h.event);
      expect(h.getRelaunched()).toBe(1);
    } finally {
      h.cleanup();
    }
  });

  test('chooseOpenPath, listPlaylists, and restorePlaylist IPC handlers work end-to-end', async () => {
    const h = makeHarness();
    try {
      h.store.set('local_playlists', [
        { id: 'pl-1', title: 'Roadtrip', tracks: [{ title: 'T1', artist: 'A1' }] },
      ]);
      const save = await h.handlers.get('backup:choose-save-path')(h.event);
      const exp = await h.handlers.get('backup:export')(h.event, save.filePath, 'long-passphrase');
      expect(exp.ok).toBe(true);

      const open = await h.handlers.get('backup:choose-open-path')(h.event);
      expect(open).toMatchObject({ canceled: false, filePath: save.filePath });
      expect(open.size).toBeGreaterThan(0);

      h.store.set('local_playlists', []);
      const listed = await h.handlers.get('backup:list-playlists')(h.event, open.filePath, 'long-passphrase');
      expect(listed.ok).toBe(true);
      expect(listed.playlists).toHaveLength(1);
      expect(listed.playlists[0].id).toBe('pl-1');

      const wrong = await h.handlers.get('backup:list-playlists')(h.event, open.filePath, 'wrong-pass');
      expect(wrong).toEqual({ ok: false, errorCode: 'wrong_passphrase' });

      const restored = await h.handlers.get('backup:restore-playlist')(h.event, open.filePath, 'long-passphrase', 'pl-1');
      expect(restored.ok).toBe(true);
      expect(restored.result).toMatchObject({ playlistId: 'pl-1', trackCount: 1, created: true });
      expect(h.store.get('local_playlists')).toHaveLength(1);
    } finally {
      h.cleanup();
    }
  });

  test('pauses store and sync writes during restore, unpauses on pre-commit failure, and stays paused on success', async () => {
    const h = makeHarness();
    try {
      h.store.set('theme_preference', 'dark');
      const save = await h.handlers.get('backup:choose-save-path')(h.event);
      const exp = await h.handlers.get('backup:export')(h.event, save.filePath, 'long-passphrase');
      expect(exp.ok).toBe(true);

      // Pre-commit failure (wrong passphrase) pauses then unpauses cleanly.
      const failed = await h.handlers.get('backup:restore')(h.event, save.filePath, 'wrong-pass');
      expect(failed).toEqual({ ok: false, errorCode: 'wrong_passphrase', committed: false });
      expect(h.pauseCalls).toEqual([true, false]);
      expect(h.isWritesPaused()).toBe(false);
      expect(await h.handlers.get('store-set')(h.event, 'theme_preference', 'light')).toBe(true);

      // Successful restore leaves writes paused until relaunch.
      const res = await h.handlers.get('backup:restore')(h.event, save.filePath, 'long-passphrase');
      expect(res.ok).toBe(true);
      expect(h.isWritesPaused()).toBe(true);
      expect(await h.handlers.get('store-set')(h.event, 'theme_preference', 'light')).toBe(false);
      expect(await h.handlers.get('store-delete')(h.event, 'theme_preference')).toBe(false);
      expect(await h.handlers.get('store-clear')(h.event)).toEqual({ success: false, error: 'restore_in_progress' });
      expect(await h.handlers.get('sync:start')(h.event, 'spotify')).toEqual({
        success: false,
        cancelled: true,
        error: 'restore_in_progress',
      });
      expect(await h.handlers.get('sync-links:set')(h.event, 'pl-1', 'spotify', 'sp-1')).toEqual({
        success: false,
        error: 'restore_in_progress',
      });
      expect(await h.handlers.get('sync-links:remove')(h.event, 'pl-1', 'spotify')).toEqual({
        success: false,
        error: 'restore_in_progress',
      });
      expect(h.store.get('theme_preference')).toBe('dark');
    } finally {
      h.cleanup();
    }
  });

  test('writeCollection failure leaves committed=false and unpauses writes', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'parachord-backup-ipc-fail-'));
    try {
      const collectionPath = path.join(dir, 'collection.json');
      const pluginsDir = path.join(dir, 'plugins');
      fs.mkdirSync(pluginsDir, { recursive: true });
      fs.writeFileSync(collectionPath, JSON.stringify({ tracks: [], albums: [], artists: [] }), 'utf8');
      const data = new Map();
      const store = {
        get: (k, d) => (data.has(k) ? structuredClone(data.get(k)) : d),
        set: (k, v) => { data.set(k, structuredClone(v)); },
        delete: (k) => { data.delete(k); },
        get store() { return structuredClone(Object.fromEntries(data)); },
      };
      const service = createBackupService({
        store,
        collectionPath,
        pluginsDir,
        appVersion: '0.9.9',
        iterations: 1000,
        writeCollection: async () => {
          const err = new Error('disk full');
          err.code = 'ENOSPC';
          throw err;
        },
      });
      const filePath = path.join(dir, 'backup.pcbackup');
      const { buffer } = service.exportBackup('long-passphrase');
      fs.writeFileSync(filePath, buffer);

      const handlers = new Map();
      const pauseCalls = [];
      let paused = false;
      registerBackupIpc({
        ipcMain: { handle: (ch, fn) => handlers.set(ch, fn) },
        dialog: {},
        getMainWindow: () => null,
        store,
        backupService: service,
        setWritesPaused: (v) => { paused = Boolean(v); pauseCalls.push(paused); },
        relaunchApp: () => {},
      });

      const res = await handlers.get('backup:restore')(null, filePath, 'long-passphrase');
      expect(res).toEqual({ ok: false, errorCode: 'write_failed', committed: false });
      expect(pauseCalls).toEqual([true, false]);
      expect(paused).toBe(false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('backup-copy helpers', () => {
  test('validates passphrases and formats copy cleanly', () => {
    expect(validateNewPassphrase('short', 'short')).toBe(COPY.passphraseTooShort);
    expect(validateNewPassphrase('long-enough', 'mismatch')).toBe(COPY.passphraseMismatch);
    expect(validateNewPassphrase('long-enough', 'long-enough')).toBeNull();

    expect(messageForErrorCode('wrong_passphrase')).toBe(COPY.wrongPassphrase);
    expect(messageForErrorCode('unknown_code')).toBe(COPY.unreadable);

    expect(summarizeBackup({ tableRows: { tracks: 1, playlists: 2 } })).toBe('1 song, 2 playlists');
    expect(summarizeBackup({ tableRows: {} })).toBe('no songs or playlists');

    expect(playlistRestoreMessage({ playlistName: 'Mix', trackCount: 1, appleMusicWarning: false }))
      .toContain('1 track');
    expect(playlistRestoreMessage({ playlistName: 'Mix', trackCount: 2, appleMusicWarning: true }))
      .toContain(COPY.appleMusicNote);

    expect(progressLabel({ phase: 'tables', detail: 'songs', done: 10, total: 20 }, false))
      .toBe('Saving songs · 10 of 20');

    expect(COPY.sectionDetail).not.toContain('Both stay on this computer');
    expect(COPY.backupDetail).toContain('Amazon Music');
    expect(confirmBody({ tableRows: {} })).toContain('Amazon Music');
    expect(COPY.later).toBeUndefined();
  });
});
