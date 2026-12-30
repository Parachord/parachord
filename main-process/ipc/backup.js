// main-process/ipc/backup.js — IPC handlers for Settings › Backup (.pcbackup).

'use strict';

const fsPromisesDefault = require('fs').promises;
const { BACKUP_FORMAT, BACKUP_ERROR_REASONS, BackupFileError, BackupPassphraseError } = require('../backup-format');
const { suggestedFileName, canUsePassphrase } = require('../backup-rules');

function errorCodeFor(err) {
  if (err instanceof BackupPassphraseError) return 'wrong_passphrase';
  if (err instanceof BackupFileError) return err.reason || 'bad_frame';
  if (err && (err.code === 'EACCES' || err.code === 'EROFS' || err.code === 'ENOSPC')) {
    return 'write_failed';
  }
  return 'unreadable';
}

function registerBackupIpc({
  ipcMain,
  dialog,
  getMainWindow,
  store,
  backupService,
  relaunchApp,
  setWritesPaused = () => {},
  fsPromises = fsPromisesDefault,
}) {
  const sendProgress = (sender, progress) => {
    try {
      if (sender && typeof sender.send === 'function') {
        sender.send('backup:progress', progress);
      }
    } catch {
      // Renderer closed mid-run.
    }
  };

  async function readBackupFile(filePath) {
    if (typeof filePath !== 'string' || !filePath) {
      throw new BackupFileError(BACKUP_ERROR_REASONS.NOT_A_BACKUP);
    }
    const stat = await fsPromises.stat(filePath);
    if (stat.size > BACKUP_FORMAT.MAX_FILE_BYTES) {
      throw new BackupFileError(BACKUP_ERROR_REASONS.FILE_TOO_LARGE);
    }
    return fsPromises.readFile(filePath);
  }

  ipcMain.handle('backup:choose-save-path', async () => {
    const win = getMainWindow ? getMainWindow() : undefined;
    const result = await dialog.showSaveDialog(win, {
      title: 'Save Parachord backup',
      defaultPath: suggestedFileName(),
      filters: [{ name: 'Parachord Backup', extensions: [BACKUP_FORMAT.FILE_EXTENSION] }],
    });
    if (!result || result.canceled || !result.filePath) return { canceled: true };
    const filePath = result.filePath.endsWith(`.${BACKUP_FORMAT.FILE_EXTENSION}`)
      ? result.filePath
      : `${result.filePath}.${BACKUP_FORMAT.FILE_EXTENSION}`;
    return { canceled: false, filePath };
  });

  ipcMain.handle('backup:choose-open-path', async () => {
    const win = getMainWindow ? getMainWindow() : undefined;
    const result = await dialog.showOpenDialog(win, {
      title: 'Open Parachord backup',
      properties: ['openFile'],
      filters: [{ name: 'Parachord Backup', extensions: [BACKUP_FORMAT.FILE_EXTENSION] }],
    });
    if (!result || result.canceled || !Array.isArray(result.filePaths) || !result.filePaths[0]) {
      return { canceled: true };
    }
    const filePath = result.filePaths[0];
    try {
      const stat = await fsPromises.stat(filePath);
      if (stat.size > BACKUP_FORMAT.MAX_FILE_BYTES) {
        return { canceled: false, filePath, errorCode: 'file_too_large' };
      }
      return { canceled: false, filePath, size: stat.size };
    } catch {
      return { canceled: false, filePath, errorCode: 'read_failed' };
    }
  });

  ipcMain.handle('backup:export', async (event, filePath, passphrase) => {
    if (!canUsePassphrase(passphrase) || typeof filePath !== 'string' || !filePath) {
      return { ok: false, errorCode: 'unreadable' };
    }
    const tmpPath = `${filePath}.tmp`;
    try {
      const { buffer, manifest } = backupService.exportBackup(passphrase, (progress) => {
        sendProgress(event && event.sender, progress);
      });
      await fsPromises.writeFile(tmpPath, buffer);
      await fsPromises.rename(tmpPath, filePath);
      return { ok: true, filePath, bytes: buffer.length, manifest };
    } catch (err) {
      await fsPromises.unlink(tmpPath).catch(() => {});
      console.error('[Backup] export failed:', err && err.message);
      return { ok: false, errorCode: err instanceof BackupFileError ? err.reason : 'write_failed' };
    }
  });

  ipcMain.handle('backup:inspect', async (_event, filePath, passphrase) => {
    try {
      const bytes = await readBackupFile(filePath);
      const { manifest } = backupService.inspectBackup(bytes, passphrase);
      return { ok: true, manifest };
    } catch (err) {
      console.error('[Backup] inspect failed:', err && err.message);
      return { ok: false, errorCode: errorCodeFor(err) };
    }
  });

  ipcMain.handle('backup:list-playlists', async (_event, filePath, passphrase) => {
    try {
      const bytes = await readBackupFile(filePath);
      const { manifest, playlists } = backupService.listPlaylists(bytes, passphrase);
      return { ok: true, manifest, playlists };
    } catch (err) {
      console.error('[Backup] list playlists failed:', err && err.message);
      return { ok: false, errorCode: errorCodeFor(err) };
    }
  });

  ipcMain.handle('backup:restore', async (event, filePath, passphrase) => {
    let committed = false;
    setWritesPaused(true);
    try {
      const bytes = await readBackupFile(filePath);
      const result = await backupService.restoreBackup(
        bytes,
        passphrase,
        (progress) => {
          sendProgress(event && event.sender, progress);
        },
        {
          onCommitted: () => {
            committed = true;
          },
        },
      );
      const appleMusic = {
        authorized: Boolean(store.get('applemusic_authorized')),
        developerToken: store.get('applemusic_developer_token') || '',
        userToken: store.get('applemusic_user_token') || '',
      };
      // Keep writes paused until relaunch so pre-restore state never overwrites what was restored.
      return { ok: true, result, appleMusic };
    } catch (err) {
      if (!committed) {
        setWritesPaused(false);
      }
      console.error('[Backup] restore failed:', err && err.message);
      return { ok: false, errorCode: errorCodeFor(err), committed };
    }
  });

  ipcMain.handle('backup:restore-playlist', async (_event, filePath, passphrase, playlistId) => {
    try {
      const bytes = await readBackupFile(filePath);
      const result = backupService.restoreSinglePlaylist(bytes, passphrase, playlistId);
      return { ok: true, result };
    } catch (err) {
      console.error('[Backup] single-playlist restore failed:', err && err.message);
      return { ok: false, errorCode: errorCodeFor(err) };
    }
  });

  ipcMain.handle('backup:restart', async () => {
    if (typeof relaunchApp === 'function') {
      relaunchApp();
    }
    return { ok: true };
  });
}

module.exports = { registerBackupIpc, errorCodeFor };
