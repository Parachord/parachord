// src/renderer/components/backup-settings.js — Settings › Backup tab:
// full backup/restore and single-playlist restore over mobile's `.pcbackup`
// format (Parachord/parachord#1746, Parachord/parachord-mobile#924, #925).
//
// Built from shared components only (SettingsSection, SettingRow, Button,
// Modal, SecretField, StackedField, ProgressBar, NoticeBanner, ListRow,
// EmptyState, Icons). Hooks are React.-qualified; loads under plain Node.

const Icons = require('./icons');
const { Button } = require('./button');
const { Modal } = require('./modal');
const { SecretField, SettingRow, StackedField } = require('./fields');
const { SettingsSection } = require('./settings-cards');
const { ProgressBar } = require('./progress-bar');
const { NoticeBanner } = require('./notice-banner');
const { ListRow } = require('./list-row');
const { EmptyState } = require('./states');
const { countOf } = require('../lib/plural');
const { pluginName } = require('../lib/plugin-names');
const {
  COPY,
  messageForErrorCode,
  validateNewPassphrase,
  confirmBody,
  progressLabel,
  playlistRestoreMessage,
} = require('../lib/backup-copy');

function backupApi() {
  return (globalThis.window && globalThis.window.electron && globalThis.window.electron.backup) || null;
}

function syncMusicKitLocalStorage(appleMusic) {
  if (!appleMusic || typeof globalThis.localStorage === 'undefined') return;
  try {
    if (appleMusic.developerToken) {
      globalThis.localStorage.setItem('musickit_developer_token', appleMusic.developerToken);
    } else {
      globalThis.localStorage.removeItem('musickit_developer_token');
    }
    if (appleMusic.userToken) {
      globalThis.localStorage.setItem('musickit_user_token', appleMusic.userToken);
    } else {
      globalThis.localStorage.removeItem('musickit_user_token');
    }
  } catch {
    // Ignore storage errors; the app restarts right after.
  }
}

const RESTART_DELAY_MS = 1200;

function BackupSettingsTab({
  onFullRestoreStart,
  onFullRestoreFailed,
  onPlaylistRestored,
  showToast,
}) {
  const e = React.createElement;
  const [modal, setModal] = React.useState(null);
  const [passphrase, setPassphrase] = React.useState('');
  const [confirmPassphrase, setConfirmPassphrase] = React.useState('');
  const [modalError, setModalError] = React.useState(null);
  const [busy, setBusy] = React.useState(false);
  const [progress, setProgress] = React.useState(null);
  const [selectedPlaylistId, setSelectedPlaylistId] = React.useState(null);

  const passphraseRef = React.useRef(null);
  const restartingRef = React.useRef(false);
  const restartTimerRef = React.useRef(null);

  React.useEffect(() => {
    const api = backupApi();
    if (!api || typeof api.onProgress !== 'function') return undefined;
    return api.onProgress((next) => setProgress(next));
  }, []);

  const restartApp = React.useCallback(async () => {
    if (restartingRef.current) return;
    restartingRef.current = true;
    if (restartTimerRef.current) {
      clearTimeout(restartTimerRef.current);
      restartTimerRef.current = null;
    }
    const api = backupApi();
    if (!api) return;
    await api.restart();
  }, []);

  React.useEffect(() => {
    if (!modal || modal.kind !== 'restore-done') return undefined;
    if (modal.result && modal.result.incomplete) return undefined;
    restartTimerRef.current = setTimeout(() => {
      restartTimerRef.current = null;
      restartApp();
    }, RESTART_DELAY_MS);
    return () => {
      if (restartTimerRef.current) {
        clearTimeout(restartTimerRef.current);
        restartTimerRef.current = null;
      }
    };
  }, [modal, restartApp]);

  const resetModalState = React.useCallback(() => {
    setModal(null);
    setPassphrase('');
    setConfirmPassphrase('');
    setModalError(null);
    setBusy(false);
    setProgress(null);
    setSelectedPlaylistId(null);
  }, []);

  const notify = React.useCallback((message, type = 'info', action = null, options) => {
    if (typeof showToast === 'function') showToast(message, type, action, options);
  }, [showToast]);

  const startBackup = async () => {
    const api = backupApi();
    if (!api) return;
    const chosen = await api.chooseSavePath();
    if (!chosen || chosen.canceled || !chosen.filePath) return;
    setPassphrase('');
    setConfirmPassphrase('');
    setModalError(null);
    setModal({ kind: 'export-passphrase', filePath: chosen.filePath });
  };

  const submitExportPassphrase = async () => {
    if (!modal || modal.kind !== 'export-passphrase') return;
    const err = validateNewPassphrase(passphrase, confirmPassphrase);
    if (err) {
      setModalError(err);
      return;
    }
    const api = backupApi();
    if (!api) return;
    const targetPath = modal.filePath;
    const chosenPass = passphrase;
    setModalError(null);
    setBusy(true);
    setProgress({ phase: 'preparing' });
    setModal({ kind: 'progress', restoring: false });
    try {
      const res = await api.export(targetPath, chosenPass);
      if (!res || !res.ok) {
        resetModalState();
        notify(messageForErrorCode(res && res.errorCode), 'error');
        return;
      }
      resetModalState();
      notify(COPY.backupSaved, 'success');
    } catch {
      resetModalState();
      notify(COPY.fileWriteFailed, 'error');
    }
  };

  const startOpenFile = async (mode) => {
    const api = backupApi();
    if (!api) return;
    const chosen = await api.chooseOpenPath();
    if (!chosen || chosen.canceled || !chosen.filePath) return;
    if (chosen.errorCode) {
      notify(messageForErrorCode(chosen.errorCode), 'error');
      return;
    }
    setPassphrase('');
    setModalError(null);
    setModal({ kind: 'open-passphrase', mode, filePath: chosen.filePath });
  };

  const submitOpenPassphrase = async () => {
    if (!modal || modal.kind !== 'open-passphrase') return;
    if (!passphrase) {
      setModalError(COPY.openDetail);
      return;
    }
    const api = backupApi();
    if (!api) return;
    const { mode, filePath } = modal;
    const enteredPass = passphrase;
    setBusy(true);
    setModalError(null);
    try {
      if (mode === 'playlist') {
        const res = await api.listPlaylists(filePath, enteredPass);
        if (!res || !res.ok) {
          // Keep the file selected and show the error right above the field.
          setBusy(false);
          setModalError(messageForErrorCode(res && res.errorCode));
          return;
        }
        setBusy(false);
        setSelectedPlaylistId(res.playlists[0] ? res.playlists[0].id : null);
        setModal({ kind: 'pick-playlist', filePath, passphrase: enteredPass, playlists: res.playlists || [] });
      } else {
        const res = await api.inspect(filePath, enteredPass);
        if (!res || !res.ok) {
          setBusy(false);
          setModalError(messageForErrorCode(res && res.errorCode));
          return;
        }
        setBusy(false);
        setModal({ kind: 'confirm-restore', filePath, passphrase: enteredPass, manifest: res.manifest });
      }
    } catch {
      setBusy(false);
      setModalError(COPY.fileReadFailed);
    }
  };

  const confirmFullRestore = async () => {
    if (!modal || modal.kind !== 'confirm-restore') return;
    const api = backupApi();
    if (!api) return;
    const { filePath, passphrase: chosenPass } = modal;
    setBusy(true);
    setProgress({ phase: 'preparing' });
    setModal({ kind: 'progress', restoring: true });
    if (typeof onFullRestoreStart === 'function') {
      onFullRestoreStart();
    }
    try {
      const res = await api.restore(filePath, chosenPass);
      if (!res || !res.ok) {
        if (res && res.committed) {
          setBusy(false);
          setProgress(null);
          setModal({ kind: 'restore-done', result: { incomplete: true } });
          return;
        }
        if (typeof onFullRestoreFailed === 'function') onFullRestoreFailed();
        resetModalState();
        notify(messageForErrorCode(res && res.errorCode), 'error');
        return;
      }
      syncMusicKitLocalStorage(res.appleMusic);
      setBusy(false);
      setProgress(null);
      setModal({ kind: 'restore-done', result: res.result });
    } catch {
      if (typeof onFullRestoreFailed === 'function') onFullRestoreFailed();
      resetModalState();
      notify(COPY.unreadable, 'error');
    }
  };

  const confirmPlaylistRestore = async () => {
    if (!modal || modal.kind !== 'pick-playlist' || !selectedPlaylistId) return;
    const api = backupApi();
    if (!api) return;
    const { filePath, passphrase: chosenPass } = modal;
    setBusy(true);
    setModalError(null);
    try {
      const res = await api.restorePlaylist(filePath, chosenPass, selectedPlaylistId);
      if (!res || !res.ok) {
        setBusy(false);
        setModalError(messageForErrorCode(res && res.errorCode));
        return;
      }
      if (typeof onPlaylistRestored === 'function') {
        await onPlaylistRestored(res.result.playlistId);
      }
      resetModalState();
      notify(playlistRestoreMessage(res.result), 'success', null, { duration: 7000 });
    } catch {
      setBusy(false);
      setModalError(COPY.unreadable);
    }
  };

  const serviceListLabel = (ids) => {
    if (!Array.isArray(ids) || ids.length === 0) return '';
    return ids.map((id) => pluginName(id)).join(', ');
  };

  const renderModal = () => {
    if (!modal) return null;

    if (modal.kind === 'export-passphrase') {
      return e(Modal, {
        open: true,
        onClose: resetModalState,
        title: COPY.choosePassphraseTitle,
        description: COPY.choosePassphraseDetail,
        initialFocus: passphraseRef,
        size: 'sm',
        footer: [
          e(Button, { key: 'cancel', variant: 'secondary', onClick: resetModalState }, 'Cancel'),
          e(Button, { key: 'continue', variant: 'primary', onClick: submitExportPassphrase }, 'Back up'),
        ],
      },
      e('form', {
        onSubmit: (ev) => { ev.preventDefault(); submitExportPassphrase(); },
        className: 'space-y-4',
      },
      modalError && e('p', { role: 'alert', className: 'text-xs text-ink-danger' }, modalError),
      e(StackedField, { label: 'Passphrase' },
        e(SecretField, {
          inputRef: passphraseRef,
          'aria-label': 'Passphrase',
          value: passphrase,
          onChange: (val) => { setPassphrase(val); if (modalError) setModalError(null); },
          placeholder: 'At least 8 characters',
        })),
      e(StackedField, { label: 'Passphrase again' },
        e(SecretField, {
          'aria-label': 'Passphrase again',
          value: confirmPassphrase,
          onChange: (val) => { setConfirmPassphrase(val); if (modalError) setModalError(null); },
          placeholder: 'Type it again',
        })),
      // Hidden submit so Enter submits from either field.
      e('button', { type: 'submit', hidden: true })));
    }

    if (modal.kind === 'open-passphrase') {
      return e(Modal, {
        open: true,
        onClose: busy ? undefined : resetModalState,
        dismissible: !busy,
        hideClose: busy,
        title: COPY.openTitle,
        description: COPY.openDetail,
        initialFocus: passphraseRef,
        size: 'sm',
        footer: [
          e(Button, { key: 'cancel', variant: 'secondary', disabled: busy, onClick: resetModalState }, 'Cancel'),
          e(Button, { key: 'open', variant: 'primary', busy, onClick: submitOpenPassphrase }, COPY.openButton),
        ],
      },
      e('form', {
        onSubmit: (ev) => { ev.preventDefault(); submitOpenPassphrase(); },
        className: 'space-y-4',
      },
      modalError && e('p', { role: 'alert', className: 'text-xs text-ink-danger' }, modalError),
      e(StackedField, { label: 'Passphrase' },
        e(SecretField, {
          inputRef: passphraseRef,
          'aria-label': 'Passphrase',
          value: passphrase,
          disabled: busy,
          onChange: (val) => { setPassphrase(val); if (modalError) setModalError(null); },
          placeholder: 'Passphrase',
        })),
      e('button', { type: 'submit', hidden: true })));
    }

    if (modal.kind === 'confirm-restore') {
      return e(Modal, {
        open: true,
        onClose: resetModalState,
        role: 'alertdialog',
        title: COPY.confirmTitle,
        size: 'md',
        footer: [
          e(Button, { key: 'cancel', variant: 'secondary', onClick: resetModalState }, 'Cancel'),
          e(Button, { key: 'restore', variant: 'destructive', onClick: confirmFullRestore }, COPY.confirmRestore),
        ],
      },
      e('div', { className: 'space-y-3 text-sm text-ink-secondary whitespace-pre-line leading-relaxed' },
        confirmBody(modal.manifest)));
    }

    if (modal.kind === 'pick-playlist') {
      const playlists = modal.playlists || [];
      return e(Modal, {
        open: true,
        onClose: busy ? undefined : resetModalState,
        dismissible: !busy,
        hideClose: busy,
        title: COPY.pickPlaylistTitle,
        description: COPY.pickPlaylistDetail,
        size: 'md',
        footer: [
          e(Button, { key: 'cancel', variant: 'secondary', disabled: busy, onClick: resetModalState }, 'Cancel'),
          e(Button, {
            key: 'restore',
            variant: 'primary',
            disabled: !selectedPlaylistId || playlists.length === 0,
            busy,
            onClick: confirmPlaylistRestore,
          }, COPY.restoreSelectedPlaylist),
        ],
      },
      modalError && e('p', { role: 'alert', className: 'text-xs text-ink-danger mb-3' }, modalError),
      playlists.length === 0
        ? e(EmptyState, {
          icon: Icons.ListMusic,
          title: 'No playlists in this backup',
          body: 'Pick another backup file to restore a playlist.',
        })
        : e('div', {
          className: 'border border-line rounded-lg overflow-hidden max-h-80 overflow-y-auto',
          role: 'listbox',
          'aria-label': 'Playlists in backup',
        },
        playlists.map((pl) => {
          const selected = pl.id === selectedPlaylistId;
          const synced = serviceListLabel(pl.syncedServices);
          const metaParts = [countOf(pl.trackCount, 'track')];
          if (pl.existsLocally) {
            metaParts.push(`replaces current ${countOf(pl.localTrackCount, 'track')}`);
          } else {
            metaParts.push('creates new playlist');
          }
          if (synced) metaParts.push(`syncs with ${synced}`);
          return e(ListRow, {
            key: pl.id,
            divider: true,
            state: selected ? 'current' : undefined,
            role: 'option',
            'aria-selected': selected ? 'true' : 'false',
            disabled: busy,
            onClick: () => setSelectedPlaylistId(pl.id),
          },
          e('div', { className: 'flex-1 min-w-0' },
            e('div', { className: 'text-sm font-medium text-ink-primary truncate' }, pl.name),
            e('div', { className: 'text-xs text-ink-tertiary truncate' }, metaParts.join(' · '))),
          selected && e(Icons.Check, { size: 16, className: 'text-ink-accent flex-shrink-0' }));
        })));
    }

    if (modal.kind === 'progress') {
      const label = progressLabel(progress, modal.restoring);
      const hasTotals = progress && progress.phase === 'tables' && progress.total > 0;
      const value = hasTotals ? progress.done : (progress && progress.phase === 'finishing' ? 100 : 25);
      const max = hasTotals ? progress.total : 100;
      return e(Modal, {
        open: true,
        dismissible: false,
        hideClose: true,
        title: modal.restoring ? 'Restoring…' : 'Saving your backup…',
        description: 'Keep Parachord open.',
        size: 'sm',
      },
      e('div', { className: 'space-y-3' },
        e(ProgressBar, { value, max, label }),
        e('p', { className: 'text-xs text-ink-secondary' }, label)));
    }

    if (modal.kind === 'restore-done') {
      const res = modal.result || {};
      const summary = `${countOf(res.tracks || 0, 'song')} and ${countOf(res.playlists || 0, 'playlist')} restored.`;
      return e(Modal, {
        open: true,
        role: 'alertdialog',
        dismissible: false,
        hideClose: true,
        title: COPY.restoreCompleteTitle,
        description: res.incomplete ? COPY.restoreIncomplete : `${summary} ${COPY.restoreRestarting}`,
        size: 'sm',
        footer: [
          e(Button, { key: 'restart', variant: 'primary', onClick: restartApp }, COPY.restartNow),
        ],
      });
    }

    return null;
  };

  return e('div', { className: 'space-y-6', style: { maxWidth: '720px', paddingRight: '40px' } },
    e('div', null,
      e('h2', {
        style: { fontSize: '20px', fontWeight: 600, color: 'var(--text-primary)', marginBottom: '6px' },
      }, COPY.sectionTitle),
      e('p', {
        style: { fontSize: '13px', color: 'var(--text-secondary)', margin: 0 },
      }, COPY.sectionDetail)),

    e(NoticeBanner, {
      flush: true,
      tone: 'info',
      icon: Icons.Info,
      title: COPY.syncDamageNoteTitle,
      text: COPY.syncDamageNoteDetail,
    }),

    e(SettingsSection, {
      title: 'Backup',
      description: COPY.passphraseNote,
    },
    e('div', { className: 'divide-y divide-line-light' },
      e(SettingRow, {
        label: 'Back up to a file',
        hint: COPY.backupDetail,
      },
      e(Button, { variant: 'primary', size: 'sm', onClick: startBackup }, COPY.backupButton)),
      e(SettingRow, {
        label: 'Restore one playlist',
        hint: COPY.restorePlaylistDetail,
      },
      e(Button, { variant: 'secondary', size: 'sm', onClick: () => startOpenFile('playlist') }, COPY.restorePlaylistButton)),
      e(SettingRow, {
        label: 'Restore everything',
        hint: COPY.restoreDetail,
      },
      e(Button, { variant: 'quietDestructive', size: 'sm', onClick: () => startOpenFile('full') }, COPY.restoreButton)))),

    renderModal());
}

module.exports = { BackupSettingsTab };
