// tests/backup/backup-ipc.test.js — IPC handler tests for backup:*.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { registerBackupIpc } = require('../../main-process/ipc/backup');
const { createBackupService } = require('../../main-process/backup-service');
const {
  COPY,
  messageForErrorCode,
  validateNewPassphrase,
  summarizeBackup,
  playlistRestoreMessage,
  progressLabel,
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

  registerBackupIpc({
    ipcMain,
    dialog,
    getMainWindow: () => null,
    store,
    backupService,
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
  });
});
