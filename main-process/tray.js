// main-process/tray.js — Linux system tray controller.
//
// Restricted to Linux (process.platform === 'linux'): creates a persistent
// StatusNotifierItem / AppIndicator tray icon on startup, toggles main-window
// visibility on left-click, and exposes playback controls (Play/Pause, Next,
// Previous), Show/Hide, and Quit in the right-click context menu.
//
// Dependency-injected (Tray, Menu, nativeImage, getWindow, onControl, onQuit)
// so unit tests drive every state transition without Electron.

'use strict';

const CLOSE_TO_TRAY_STORE_KEY = 'close_to_tray';
const TRAY_ICON_RELATIVE_PATH = 'assets/icons/icon48.png';
const MAX_TRACK_LABEL_LENGTH = 60;

/**
 * Escape '&' for GTK / StatusNotifierItem menu labels, which otherwise turn
 * '&X' into an underlined mnemonic accelerator.
 */
function escapeMenuLabel(text) {
  return String(text || '').replace(/&/g, '&&');
}

/**
 * Clamp a string to maxLen code points, appending an ellipsis when truncated.
 */
function clampLabel(text, maxLen = MAX_TRACK_LABEL_LENGTH) {
  const chars = Array.from(String(text || ''));
  if (chars.length <= maxLen) return chars.join('');
  return `${chars.slice(0, maxLen - 1).join('').trimEnd()}…`;
}

/**
 * Format the now-playing summary for tooltips (unescaped) or menu items.
 * Returns null when there is no track title.
 */
function formatTrackSummary(track) {
  if (!track || typeof track.title !== 'string') return null;
  const title = track.title.trim();
  if (!title) return null;
  const artist = typeof track.artist === 'string' ? track.artist.trim() : '';
  return artist ? `${title} — ${artist}` : title;
}

/**
 * Format the now-playing header label for the tray context menu.
 */
function formatTrackMenuLabel(track) {
  const summary = formatTrackSummary(track);
  if (!summary) return null;
  return escapeMenuLabel(clampLabel(summary, MAX_TRACK_LABEL_LENGTH));
}

/**
 * Format the tray tooltip text.
 */
function formatTrayTooltip(track) {
  const summary = formatTrackSummary(track);
  return summary ? `Parachord — ${summary}` : 'Parachord';
}

/**
 * Decide whether closing the main window should hide it to the tray instead
 * of closing/quitting. Guards against non-Linux, explicit quit, disabled
 * preference, and an inactive/failed tray (never hide the window with no way
 * back).
 */
function shouldHideOnClose({ platform, isQuitting, closeToTray, trayActive } = {}) {
  return platform === 'linux' && !isQuitting && Boolean(closeToTray) && Boolean(trayActive);
}

/**
 * Show, un-minimize, and focus a BrowserWindow safely (handles windows hidden
 * in the tray as well as minimized windows).
 */
function revealWindow(win) {
  if (!win || win.isDestroyed()) return;
  if (!win.isVisible()) win.show();
  if (win.isMinimized()) win.restore();
  win.focus();
}

/**
 * Create the Linux tray controller. Returns null on non-Linux platforms or if
 * Electron Tray creation fails (non-fatal).
 */
function createTrayController({
  platform = process.platform,
  Tray,
  Menu,
  nativeImage,
  iconPath,
  getWindow,
  onControl,
  onQuit,
  onCreateWindow,
  logger = console,
} = {}) {
  if (platform !== 'linux') return null;
  if (!Tray || !Menu) return null;

  let tray = null;
  try {
    let icon = iconPath;
    if (nativeImage && typeof nativeImage.createFromPath === 'function' && iconPath) {
      const loaded = nativeImage.createFromPath(iconPath);
      if (!loaded || (typeof loaded.isEmpty === 'function' && loaded.isEmpty())) {
        logger.warn('[Tray] Tray icon image is empty; skipping tray creation:', iconPath);
        return null;
      }
      icon = loaded;
    }
    tray = new Tray(icon);
  } catch (err) {
    logger.warn('[Tray] init failed (non-fatal):', err && err.message ? err.message : String(err));
    return null;
  }

  let playbackStatus = 'stopped';
  let currentTrack = null;
  let lastMenuSignature = null;
  let lastTooltip = null;
  let disposed = false;

  const isActive = () => Boolean(!disposed && tray && !tray.isDestroyed());

  const isWindowVisible = () => {
    const win = typeof getWindow === 'function' ? getWindow() : null;
    if (!win || win.isDestroyed()) return false;
    return Boolean(win.isVisible() && !win.isMinimized());
  };

  const emitControl = (action) => {
    if (typeof onControl !== 'function') return;
    try {
      onControl({ action, source: 'tray' });
    } catch (err) {
      logger.warn('[Tray] control dispatch failed:', err && err.message ? err.message : String(err));
    }
  };

  const toggleWindow = () => {
    const win = typeof getWindow === 'function' ? getWindow() : null;
    if (!win || win.isDestroyed()) {
      if (typeof onCreateWindow === 'function') onCreateWindow();
      return;
    }
    if (win.isVisible() && !win.isMinimized()) {
      win.hide();
    } else {
      revealWindow(win);
    }
    syncMenu();
  };

  const buildMenuTemplate = (visible) => {
    const trackLabel = formatTrackMenuLabel(currentTrack);
    const isPlaying = playbackStatus === 'playing';
    const template = [];

    if (trackLabel) {
      template.push({ label: trackLabel, enabled: false });
      template.push({ type: 'separator' });
    }

    template.push(
      {
        label: isPlaying ? 'Pause' : 'Play',
        click: () => emitControl(isPlaying ? 'pause' : 'play'),
      },
      {
        label: 'Next',
        click: () => emitControl('next'),
      },
      {
        label: 'Previous',
        click: () => emitControl('previous'),
      },
      { type: 'separator' },
      {
        label: visible ? 'Hide Parachord' : 'Show Parachord',
        click: () => toggleWindow(),
      },
      { type: 'separator' },
      {
        label: 'Quit',
        click: () => {
          if (typeof onQuit === 'function') onQuit();
        },
      }
    );

    return template;
  };

  const syncMenu = () => {
    if (!isActive()) return;
    const visible = isWindowVisible();
    const trackLabel = formatTrackMenuLabel(currentTrack) || '';
    const signature = `${playbackStatus}|${visible ? 1 : 0}|${trackLabel}`;
    if (signature === lastMenuSignature) return;
    try {
      const menu = Menu.buildFromTemplate(buildMenuTemplate(visible));
      tray.setContextMenu(menu);
      lastMenuSignature = signature;
    } catch (err) {
      logger.warn('[Tray] setContextMenu failed:', err && err.message ? err.message : String(err));
    }
  };

  const syncTooltip = () => {
    if (!isActive()) return;
    const tooltip = formatTrayTooltip(currentTrack);
    if (tooltip === lastTooltip) return;
    try {
      tray.setToolTip(tooltip);
      lastTooltip = tooltip;
    } catch (err) {
      logger.warn('[Tray] setToolTip failed:', err && err.message ? err.message : String(err));
    }
  };

  tray.on('click', () => {
    toggleWindow();
  });

  syncTooltip();
  syncMenu();

  return {
    isActive,
    toggleWindow,
    syncWindowVisibility: () => {
      syncMenu();
    },
    updateTrack: (track) => {
      currentTrack = track && typeof track === 'object'
        ? { title: track.title || '', artist: track.artist || '' }
        : null;
      syncTooltip();
      syncMenu();
    },
    updatePlaybackState: (state) => {
      if (state === 'playing' || state === 'paused' || state === 'stopped') {
        playbackStatus = state;
      } else {
        playbackStatus = 'stopped';
      }
      syncMenu();
    },
    destroy: () => {
      if (disposed) return;
      disposed = true;
      if (tray && !tray.isDestroyed()) {
        try {
          tray.destroy();
        } catch (err) {
          logger.warn('[Tray] destroy failed:', err && err.message ? err.message : String(err));
        }
      }
      tray = null;
    },
  };
}

module.exports = {
  CLOSE_TO_TRAY_STORE_KEY,
  TRAY_ICON_RELATIVE_PATH,
  MAX_TRACK_LABEL_LENGTH,
  escapeMenuLabel,
  clampLabel,
  formatTrackSummary,
  formatTrackMenuLabel,
  formatTrayTooltip,
  shouldHideOnClose,
  revealWindow,
  createTrayController,
};
