// src/renderer/lib/backup-copy.js — words and pure helpers for Settings › Backup
// (mirrors mobile's BackupCopy.kt, using Parachord's countOf and copy rules).

const { countOf } = require('./plural');

const MIN_PASSPHRASE_LENGTH = 8;

const SUMMARY_TABLES = [
  { key: 'tracks', singular: 'song', plural: 'songs' },
  { key: 'albums', singular: 'album', plural: 'albums' },
  { key: 'artists', singular: 'artist', plural: 'artists' },
  { key: 'playlists', singular: 'playlist', plural: 'playlists' },
  { key: 'friends', singular: 'friend', plural: 'friends' },
  { key: 'chat_messages', singular: 'AI chat', plural: 'AI chats' },
  { key: 'search_history', singular: 'search', plural: 'searches' },
];

const COPY = Object.freeze({
  tabTitle: 'Backup',
  sectionTitle: 'Backup & Restore',
  sectionDetail: 'Save everything to one encrypted file, or restore from one.',
  backupButton: 'Back up to a file…',
  restoreButton: 'Restore from a file…',
  restorePlaylistButton: 'Restore one playlist…',
  backupDetail: 'Your whole Parachord: Collection, playlists, friends, sync settings, plug-in settings, downloaded plug-ins, and sign-ins (Amazon Music asks you to sign in again).',
  restoreDetail: 'Replaces everything with what the file holds, then restarts Parachord.',
  restorePlaylistDetail: 'Pick one playlist from a backup and save its tracks as a local edit, so the next sync pushes it out to every copy.',
  syncDamageNoteTitle: 'Fixing a playlist damaged by sync?',
  syncDamageNoteDetail: 'A full restore puts back the sync state too, so the next sync can bring the damage back. Use Restore one playlist instead.',
  passphraseNote: 'Backups are encrypted with a passphrase you choose. There’s no way to recover it — a forgotten passphrase means the file can’t be opened.',
  choosePassphraseTitle: 'Choose a passphrase',
  choosePassphraseDetail: 'This passphrase encrypts the file. You’ll type it again to restore, so keep it somewhere safe.',
  passphraseTooShort: `Use at least ${MIN_PASSPHRASE_LENGTH} characters.`,
  passphraseMismatch: 'The two passphrases don’t match.',
  openTitle: 'Open this backup',
  openDetail: 'Type the passphrase this backup was made with.',
  openButton: 'Open',
  confirmTitle: 'Replace everything with this backup?',
  confirmRestore: 'Replace everything',
  pickPlaylistTitle: 'Restore one playlist',
  pickPlaylistDetail: 'Choose a playlist from the backup. Its tracks are saved as a local edit so the next sync pushes them to every connected copy.',
  restoreSelectedPlaylist: 'Restore playlist',
  backupSaved: 'Backup saved.',
  restoreCompleteTitle: 'Restore complete',
  restoreRestarting: 'Restarting Parachord to load your restored library and settings…',
  restoreIncomplete: 'Your library was restored, but not all settings could be saved. Restore the file again to finish.',
  restartNow: 'Restart now',
  appleMusicNote: 'Apple Music can’t remove tracks through its API, so an Apple Music copy may keep extra tracks.',
  wrongPassphrase: 'That passphrase didn’t open the file. Check it and try again — or the file may be damaged.',
  notABackup: 'That file isn’t a Parachord backup.',
  newerFormat: 'That backup was made by a newer version of Parachord. Update the app to restore it.',
  newerSchema: 'That backup needs a newer version of Parachord. Update the app to restore it.',
  fileTooLarge: 'That file is too large to be a Parachord backup.',
  playlistNotFound: 'That playlist isn’t in the backup anymore.',
  unreadable: 'That file couldn’t be read.',
  fileWriteFailed: 'Couldn’t save the backup file. Try another location.',
  fileReadFailed: 'Couldn’t read that file. Try another one.',
});

function messageForErrorCode(code) {
  switch (code) {
    case 'wrong_passphrase': return COPY.wrongPassphrase;
    case 'not_a_backup': return COPY.notABackup;
    case 'newer_format': return COPY.newerFormat;
    case 'unsupported_work_factor': return COPY.newerFormat;
    case 'newer_schema': return COPY.newerSchema;
    case 'file_too_large': return COPY.fileTooLarge;
    case 'playlist_not_found': return COPY.playlistNotFound;
    case 'write_failed': return COPY.fileWriteFailed;
    case 'read_failed': return COPY.fileReadFailed;
    default: return COPY.unreadable;
  }
}

function canUsePassphrase(passphrase) {
  return typeof passphrase === 'string' && passphrase.length >= MIN_PASSPHRASE_LENGTH;
}

function validateNewPassphrase(passphrase, confirm) {
  if (!canUsePassphrase(passphrase)) return COPY.passphraseTooShort;
  if (passphrase !== confirm) return COPY.passphraseMismatch;
  return null;
}

function summarizeBackup(manifest) {
  const tableRows = (manifest && manifest.tableRows) || {};
  const parts = [];
  for (const { key, singular, plural } of SUMMARY_TABLES) {
    const count = Number(tableRows[key] || 0);
    if (count > 0) parts.push(countOf(count, singular, plural));
  }
  return parts.length > 0 ? parts.join(', ') : 'no songs or playlists';
}

function formatMadeOn(createdAtMillis) {
  if (!createdAtMillis || createdAtMillis <= 0) return '';
  const date = new Date(createdAtMillis);
  if (Number.isNaN(date.getTime())) return '';
  try {
    return date.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
  } catch {
    return '';
  }
}

function confirmBody(manifest) {
  const summary = summarizeBackup(manifest);
  const madeOn = formatMadeOn(manifest && manifest.createdAt);
  const datePart = madeOn ? `, made ${madeOn}` : '';
  return `This replaces all of your Parachord settings and data on this computer with the contents of that backup. Everything here now is deleted: your Collection, playlists, friends, plug-in settings, sign-ins, and sync state.\n\nThe backup holds ${summary}${datePart}.\n\nThis can’t be undone. Sign-ins land signed in (except Amazon Music, which asks you to sign in again), but playlists and Collection changes made here since that backup won’t come back. Local files will only play again if those files are on this computer.`;
}

function progressLabel(progress, restoring) {
  const verb = restoring ? 'Restoring' : 'Saving';
  if (!progress) return restoring ? 'Restoring…' : 'Saving your backup…';
  switch (progress.phase) {
    case 'preparing': return restoring ? 'Checking the file…' : 'Collecting settings…';
    case 'tables': {
      const what = progress.detail || 'your library';
      if (progress.total > 0) return `${verb} ${what} · ${progress.done} of ${progress.total}`;
      return `${verb} ${what}`;
    }
    case 'settings': return `${verb} settings…`;
    case 'secrets': return `${verb} sign-ins…`;
    case 'plugins': return `${verb} plug-ins…`;
    case 'finishing': return restoring ? 'Finishing up…' : 'Writing the file…';
    default: return restoring ? 'Restoring…' : 'Saving your backup…';
  }
}

function playlistRestoreMessage(result) {
  const base = `Restored “${result.playlistName}” (${countOf(result.trackCount, 'track')}). It will sync out on the next sync.`;
  if (result.appleMusicWarning) return `${base} ${COPY.appleMusicNote}`;
  return base;
}

module.exports = {
  MIN_PASSPHRASE_LENGTH,
  SUMMARY_TABLES,
  COPY,
  messageForErrorCode,
  canUsePassphrase,
  validateNewPassphrase,
  summarizeBackup,
  formatMadeOn,
  confirmBody,
  progressLabel,
  playlistRestoreMessage,
};
