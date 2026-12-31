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
const STATUS_NOTIFIER_WATCHER_BUS_NAME = 'org.kde.StatusNotifierWatcher';
const MAX_TRACK_LABEL_LENGTH = 60;
const MAX_TOOLTIP_LENGTH = 100;

/**
 * Collapse newlines/tabs to single spaces and strip ASCII control characters
 * so track metadata renders cleanly on one line in tray menus and tooltips.
 */
function sanitizeSingleLine(text) {
  return String(text || '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[\x00-\x1f\x7f]/g, '')
    .trim();
}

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
  const title = sanitizeSingleLine(track.title);
  if (!title) return null;
  const artist = typeof track.artist === 'string' ? sanitizeSingleLine(track.artist) : '';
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
 * Format the tray tooltip text. Plain text (not HTML-escaped): Electron's
 * tray.setToolTip writes to SNI field 3 (ToolTipTitle via Chromium's
 * MakeDbusToolTip), which the SNI spec and KDE Plasma (Bug #422616) treat as
 * plain text — escaping '<'/'&' would display literal entities in Plasma and
 * Waybar. Length-clamped to stay concise and well within Waybar's bounds.
 */
function formatTrayTooltip(track) {
  const summary = formatTrackSummary(track);
  if (!summary) return 'Parachord';
  return clampLabel(`Parachord — ${summary}`, MAX_TOOLTIP_LENGTH);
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
 * Lazily require @jellybrick/dbus-next (bundled via @jellybrick/mpris-service)
 * for querying org.kde.StatusNotifierWatcher on the Linux session D-Bus.
 */
function loadDefaultDbus() {
  try {
    return require('@jellybrick/dbus-next');
  } catch {
    return null;
  }
}

/**
 * Monitor org.kde.StatusNotifierWatcher ownership on the session D-Bus so we
 * know whether a Linux desktop actually has a StatusNotifierItem tray host
 * (e.g. KDE Plasma, Waybar, Ubuntu/GNOME AppIndicator, XFCE4/Cinnamon/MATE)
 * vs. stock GNOME without AppIndicator or a bar-less Wayland session where
 * Electron's `new Tray()` succeeds silently without drawing anything.
 */
function createStatusNotifierMonitor({
  dbus = loadDefaultDbus(),
  busName = STATUS_NOTIFIER_WATCHER_BUS_NAME,
  onChange,
  logger = console,
} = {}) {
  if (!dbus || typeof dbus.sessionBus !== 'function') {
    logger.warn('[Tray] @jellybrick/dbus-next unavailable; StatusNotifierWatcher detection disabled.');
    return {
      ready: Promise.resolve(false),
      isAvailable: () => false,
      destroy: () => {},
    };
  }

  let available = false;
  let disposed = false;
  let readySettled = false;
  let resolveReady = null;
  let bus = null;
  let dbusInterface = null;

  const ready = new Promise((resolve) => {
    resolveReady = resolve;
  });

  const settleReady = (value) => {
    if (readySettled) return;
    readySettled = true;
    if (resolveReady) resolveReady(Boolean(value));
  };

  const setAvailable = (next) => {
    const boolNext = Boolean(next);
    if (disposed || boolNext === available) return;
    available = boolNext;
    if (typeof onChange === 'function') {
      try {
        onChange(available);
      } catch (err) {
        logger.warn('[Tray] StatusNotifierWatcher onChange failed:', err && err.message ? err.message : String(err));
      }
    }
  };

  const handleNameOwnerChanged = (name, _oldOwner, newOwner) => {
    if (name !== busName) return;
    setAvailable(Boolean(newOwner));
  };

  const cleanupBus = () => {
    if (dbusInterface && typeof dbusInterface.removeListener === 'function') {
      try {
        dbusInterface.removeListener('NameOwnerChanged', handleNameOwnerChanged);
      } catch { /* ignore */ }
    }
    dbusInterface = null;
    if (bus && typeof bus.disconnect === 'function') {
      try {
        bus.disconnect();
      } catch { /* ignore */ }
    }
    bus = null;
  };

  (async () => {
    try {
      bus = dbus.sessionBus();
      if (typeof bus.on === 'function') {
        bus.on('error', (err) => {
          logger.warn('[Tray] session D-Bus error:', err && err.message ? err.message : String(err));
          setAvailable(false);
          cleanupBus();
          settleReady(false);
        });
      }
      const proxy = await bus.getProxyObject('org.freedesktop.DBus', '/org/freedesktop/DBus');
      if (disposed || !bus) {
        cleanupBus();
        settleReady(false);
        return;
      }
      dbusInterface = proxy.getInterface('org.freedesktop.DBus');
      if (typeof dbusInterface.on === 'function') {
        dbusInterface.on('NameOwnerChanged', handleNameOwnerChanged);
      }
      const hasOwner = await dbusInterface.NameHasOwner(busName);
      if (disposed || !bus) {
        cleanupBus();
        settleReady(false);
        return;
      }
      setAvailable(Boolean(hasOwner));
      settleReady(available);
    } catch (err) {
      logger.warn('[Tray] StatusNotifierWatcher probe failed:', err && err.message ? err.message : String(err));
      setAvailable(false);
      cleanupBus();
      settleReady(false);
    }
  })();

  const destroy = () => {
    if (disposed) return;
    disposed = true;
    available = false;
    cleanupBus();
    settleReady(false);
  };

  return {
    ready,
    isAvailable: () => !disposed && available,
    destroy,
  };
}

/**
 * Create the Linux tray controller. Returns null on non-Linux platforms or if
 * Electron Tray creation fails (non-fatal).
 *
 * `isActive()` requires both a live Electron Tray object AND a detected
 * `org.kde.StatusNotifierWatcher` host on the session D-Bus so closing the
 * window never traps the app hidden on desktops without a tray host.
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
  onActiveChange,
  watcherMonitor,
  dbus,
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

  const hasTrayObject = () => Boolean(!disposed && tray && !tray.isDestroyed());

  let ownsMonitor = false;
  let monitor = watcherMonitor || null;
  const isActive = () => Boolean(hasTrayObject() && (!monitor || monitor.isAvailable()));

  const notifyActiveChange = () => {
    if (disposed || typeof onActiveChange !== 'function') return;
    try {
      onActiveChange(isActive());
    } catch (err) {
      logger.warn('[Tray] onActiveChange failed:', err && err.message ? err.message : String(err));
    }
  };

  if (!monitor) {
    ownsMonitor = true;
    monitor = createStatusNotifierMonitor({
      dbus,
      onChange: () => notifyActiveChange(),
      logger,
    });
  }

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
    if (!hasTrayObject()) return;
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
    if (!hasTrayObject()) return;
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
    whenReady: () => (monitor && monitor.ready ? monitor.ready.then(() => isActive()) : Promise.resolve(isActive())),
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
      if (ownsMonitor && monitor && typeof monitor.destroy === 'function') {
        monitor.destroy();
      }
      monitor = null;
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

/**
 * Dependency-injected window-close / quit / relaunch / updater lifecycle
 * coordinator wired into main.js so every exit path and the close-to-tray
 * gate can be unit tested directly without Electron.
 */
function createTrayLifecycle({
  platform = process.platform,
  getCloseToTray = () => false,
  getTrayController = () => null,
  pauseSpotifyPlayback = async () => {},
  relaunch = () => {},
  exit = () => {},
  getAutoUpdater = () => null,
  onHideToTray,
} = {}) {
  let isQuitting = false;

  const destroyTray = () => {
    const controller = typeof getTrayController === 'function' ? getTrayController() : null;
    if (controller && typeof controller.destroy === 'function') {
      controller.destroy();
    }
  };

  return {
    isQuitting: () => isQuitting,

    handleWindowClose: (event, win) => {
      const controller = typeof getTrayController === 'function' ? getTrayController() : null;
      const trayActive = Boolean(controller && controller.isActive());
      if (shouldHideOnClose({
        platform,
        isQuitting,
        closeToTray: Boolean(getCloseToTray()),
        trayActive,
      })) {
        event.preventDefault();
        if (typeof onHideToTray === 'function') onHideToTray(win);
        if (win && !win.isDestroyed()) win.hide();
        return true;
      }
      return false;
    },

    handleBeforeQuit: async (event) => {
      if (isQuitting) return false;
      event.preventDefault();
      isQuitting = true;
      destroyTray();
      await pauseSpotifyPlayback();
      exit(0);
      return true;
    },

    handleWindowAllClosed: () => {
      if (platform !== 'darwin') {
        destroyTray();
      }
    },

    handleRelaunch: () => {
      isQuitting = true;
      destroyTray();
      relaunch();
      exit(0);
    },

    // Do NOT set isQuitting or destroy the tray here: electron-updater's
    // quitAndInstall() only calls app.quit() when install() succeeds (e.g.
    // cancelling pkexec on .deb returns false). When install succeeds,
    // app.quit() emits before-quit, which disarms close-to-tray and destroys
    // the tray before any window closes.
    handleUpdaterInstall: () => {
      const autoUpdater = typeof getAutoUpdater === 'function' ? getAutoUpdater() : null;
      if (!autoUpdater) return false;
      autoUpdater.quitAndInstall(false, true);
      return true;
    },
  };
}

module.exports = {
  CLOSE_TO_TRAY_STORE_KEY,
  TRAY_ICON_RELATIVE_PATH,
  STATUS_NOTIFIER_WATCHER_BUS_NAME,
  MAX_TRACK_LABEL_LENGTH,
  MAX_TOOLTIP_LENGTH,
  sanitizeSingleLine,
  escapeMenuLabel,
  clampLabel,
  formatTrackSummary,
  formatTrackMenuLabel,
  formatTrayTooltip,
  shouldHideOnClose,
  revealWindow,
  createStatusNotifierMonitor,
  createTrayController,
  createTrayLifecycle,
};
