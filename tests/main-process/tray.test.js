/**
 * Tests for Linux system tray controller, StatusNotifierWatcher D-Bus monitor,
 * lifecycle wiring, backup rules, and IPC handlers
 * (main-process/tray.js, main-process/ipc/tray.js, main-process/backup-rules.js).
 */

const fs = require('fs');
const path = require('path');

const {
  CLOSE_TO_TRAY_STORE_KEY,
  TRAY_ICON_RELATIVE_PATH,
  STATUS_NOTIFIER_WATCHER_BUS_NAME,
  MAX_TOOLTIP_LENGTH,
  sanitizeSingleLine,
  escapeMenuLabel,
  clampLabel,
  formatTrackMenuLabel,
  formatTrayTooltip,
  shouldHideOnClose,
  revealWindow,
  createStatusNotifierMonitor,
  createTrayController,
  createTrayLifecycle,
} = require('../../main-process/tray');
const { registerTrayIpc } = require('../../main-process/ipc/tray');
const { keepAsIs, isBackedUpSetting } = require('../../main-process/backup-rules');

function createFakeTrayHarness({ visible = true, minimized = false, destroyed = false, watcherAvailable = true } = {}) {
  const listeners = new Map();
  let trayDestroyed = false;
  let contextMenus = [];
  let tooltips = [];
  let createdWithIcon = null;

  class FakeTray {
    constructor(icon) {
      createdWithIcon = icon;
    }
    on(event, fn) {
      if (!listeners.has(event)) listeners.set(event, []);
      listeners.get(event).push(fn);
    }
    emit(event, ...args) {
      for (const fn of listeners.get(event) || []) fn(...args);
    }
    setContextMenu(menu) {
      contextMenus.push(menu);
    }
    setToolTip(tip) {
      tooltips.push(tip);
    }
    isDestroyed() {
      return trayDestroyed;
    }
    destroy() {
      trayDestroyed = true;
    }
  }

  let trayInstance = null;
  class TrackedTray extends FakeTray {
    constructor(icon) {
      super(icon);
      trayInstance = this;
    }
  }

  const Menu = {
    buildFromTemplate: (template) => ({ template }),
  };

  const nativeImage = {
    createFromPath: (p) => ({
      path: p,
      isEmpty: () => false,
    }),
  };

  const winState = {
    visible,
    minimized,
    destroyed,
    focusCalls: 0,
    showCalls: 0,
    hideCalls: 0,
    restoreCalls: 0,
  };

  const win = {
    isDestroyed: () => winState.destroyed,
    isVisible: () => winState.visible,
    isMinimized: () => winState.minimized,
    show: () => { winState.visible = true; winState.showCalls += 1; },
    hide: () => { winState.visible = false; winState.hideCalls += 1; },
    restore: () => { winState.minimized = false; winState.restoreCalls += 1; },
    focus: () => { winState.focusCalls += 1; },
  };

  let currentWatcherAvailable = watcherAvailable;
  const watcherMonitor = {
    ready: Promise.resolve(watcherAvailable),
    isAvailable: () => currentWatcherAvailable,
    setAvailable: (next) => { currentWatcherAvailable = Boolean(next); },
    destroy: jest.fn(),
  };

  return {
    Tray: TrackedTray,
    Menu,
    nativeImage,
    win,
    winState,
    watcherMonitor,
    getTray: () => trayInstance,
    getCreatedIcon: () => createdWithIcon,
    getMenus: () => contextMenus,
    getLatestMenuTemplate: () => contextMenus[contextMenus.length - 1]?.template || [],
    getTooltips: () => tooltips,
  };
}

function createFakeDbus({ hasOwner = true, rejectProbe = null } = {}) {
  const busListeners = new Map();
  const ifaceListeners = new Map();
  const disconnect = jest.fn();
  const removeListener = jest.fn((event, fn) => {
    const arr = ifaceListeners.get(event) || [];
    ifaceListeners.set(event, arr.filter((f) => f !== fn));
  });

  const dbusInterface = {
    on: (event, fn) => {
      if (!ifaceListeners.has(event)) ifaceListeners.set(event, []);
      ifaceListeners.get(event).push(fn);
    },
    removeListener,
    NameHasOwner: jest.fn(async () => {
      if (rejectProbe) throw rejectProbe;
      return hasOwner;
    }),
  };

  const bus = {
    on: (event, fn) => {
      if (!busListeners.has(event)) busListeners.set(event, []);
      busListeners.get(event).push(fn);
    },
    getProxyObject: jest.fn(async () => ({
      getInterface: jest.fn(() => dbusInterface),
    })),
    disconnect,
  };

  return {
    dbus: { sessionBus: jest.fn(() => bus) },
    bus,
    dbusInterface,
    disconnect,
    removeListener,
    emitNameOwnerChanged: (name, oldOwner, newOwner) => {
      for (const fn of ifaceListeners.get('NameOwnerChanged') || []) {
        fn(name, oldOwner, newOwner);
      }
    },
    emitBusError: (err) => {
      for (const fn of busListeners.get('error') || []) fn(err);
    },
  };
}

describe('tray pure helpers', () => {
  test('sanitizeSingleLine collapses newlines/tabs and strips control chars', () => {
    expect(sanitizeSingleLine('Line 1\nLine 2\t\x07End')).toBe('Line 1 Line 2 End');
    expect(sanitizeSingleLine('  clean  ')).toBe('clean');
  });

  test('escapeMenuLabel doubles ampersands for GTK/SNI mnemonics', () => {
    expect(escapeMenuLabel('Simon & Garfunkel')).toBe('Simon && Garfunkel');
    expect(escapeMenuLabel('R&B & Soul')).toBe('R&&B && Soul');
  });

  test('clampLabel preserves short labels and truncates long ones with ellipsis', () => {
    expect(clampLabel('Short', 20)).toBe('Short');
    const clamped = clampLabel('A'.repeat(70), 60);
    expect(Array.from(clamped).length).toBe(60);
    expect(clamped.endsWith('…')).toBe(true);
  });

  test('formatTrackMenuLabel and formatTrayTooltip handle track shapes, length clamping, and plain text', () => {
    expect(formatTrackMenuLabel(null)).toBeNull();
    expect(formatTrackMenuLabel({ title: '  ', artist: 'Artist' })).toBeNull();
    expect(formatTrackMenuLabel({ title: 'Black & White', artist: 'Band' })).toBe('Black && White — Band');
    expect(formatTrayTooltip(null)).toBe('Parachord');
    expect(formatTrayTooltip({ title: 'Song', artist: 'Artist' })).toBe('Parachord — Song — Artist');
    expect(formatTrayTooltip({ title: 'Solo' })).toBe('Parachord — Solo');

    // Plain text characters (<, &) stay unescaped in SNI field 3 ToolTipTitle
    expect(formatTrayTooltip({ title: 'A < B & C\nLive', artist: 'Band' })).toBe('Parachord — A < B & C Live — Band');

    // Long tooltips are clamped to MAX_TOOLTIP_LENGTH
    const longTip = formatTrayTooltip({ title: 'T'.repeat(90), artist: 'A'.repeat(50) });
    expect(Array.from(longTip).length).toBe(MAX_TOOLTIP_LENGTH);
    expect(longTip.endsWith('…')).toBe(true);
  });

  test('shouldHideOnClose requires Linux, not quitting, opt-in enabled, and active tray', () => {
    expect(shouldHideOnClose({ platform: 'linux', isQuitting: false, closeToTray: true, trayActive: true })).toBe(true);
    expect(shouldHideOnClose({ platform: 'win32', isQuitting: false, closeToTray: true, trayActive: true })).toBe(false);
    expect(shouldHideOnClose({ platform: 'darwin', isQuitting: false, closeToTray: true, trayActive: true })).toBe(false);
    expect(shouldHideOnClose({ platform: 'linux', isQuitting: true, closeToTray: true, trayActive: true })).toBe(false);
    expect(shouldHideOnClose({ platform: 'linux', isQuitting: false, closeToTray: false, trayActive: true })).toBe(false);
    expect(shouldHideOnClose({ platform: 'linux', isQuitting: false, closeToTray: true, trayActive: false })).toBe(false);
  });

  test('revealWindow shows hidden window, restores minimized window, and focuses', () => {
    const h = createFakeTrayHarness({ visible: false, minimized: true });
    revealWindow(h.win);
    expect(h.winState.visible).toBe(true);
    expect(h.winState.minimized).toBe(false);
    expect(h.winState.showCalls).toBe(1);
    expect(h.winState.restoreCalls).toBe(1);
    expect(h.winState.focusCalls).toBe(1);
  });

  test('close_to_tray is kept per-device in backup-rules and excluded from portable backups', () => {
    expect(keepAsIs(CLOSE_TO_TRAY_STORE_KEY)).toBe(true);
    expect(isBackedUpSetting(CLOSE_TO_TRAY_STORE_KEY)).toBe(false);
  });
});

describe('createStatusNotifierMonitor', () => {
  test('reports available when org.kde.StatusNotifierWatcher has an owner and tracks NameOwnerChanged', async () => {
    const fake = createFakeDbus({ hasOwner: true });
    const changes = [];
    const monitor = createStatusNotifierMonitor({
      dbus: fake.dbus,
      onChange: (avail) => changes.push(avail),
      logger: { warn: jest.fn() },
    });

    await expect(monitor.ready).resolves.toBe(true);
    expect(monitor.isAvailable()).toBe(true);
    expect(changes).toEqual([true]);

    // Unrelated bus name change is ignored
    fake.emitNameOwnerChanged('org.example.Other', ':1.1', '');
    expect(monitor.isAvailable()).toBe(true);

    // Watcher disappears (e.g. bar exits or extension disabled)
    fake.emitNameOwnerChanged(STATUS_NOTIFIER_WATCHER_BUS_NAME, ':1.5', '');
    expect(monitor.isAvailable()).toBe(false);
    expect(changes).toEqual([true, false]);

    // Watcher reappears (e.g. AppIndicator enabled or Waybar restarted)
    fake.emitNameOwnerChanged(STATUS_NOTIFIER_WATCHER_BUS_NAME, '', ':1.9');
    expect(monitor.isAvailable()).toBe(true);
    expect(changes).toEqual([true, false, true]);

    monitor.destroy();
    expect(monitor.isAvailable()).toBe(false);
    expect(fake.removeListener).toHaveBeenCalledWith('NameOwnerChanged', expect.any(Function));
    expect(fake.disconnect).toHaveBeenCalledTimes(1);
  });

  test('reports unavailable on stock GNOME without AppIndicator (NameHasOwner=false)', async () => {
    const fake = createFakeDbus({ hasOwner: false });
    const monitor = createStatusNotifierMonitor({
      dbus: fake.dbus,
      logger: { warn: jest.fn() },
    });

    await expect(monitor.ready).resolves.toBe(false);
    expect(monitor.isAvailable()).toBe(false);
    monitor.destroy();
  });

  test('handles missing dbus module, probe failure, and bus errors with full cleanup', async () => {
    const warnNoDbus = jest.fn();
    const noDbus = createStatusNotifierMonitor({ dbus: null, logger: { warn: warnNoDbus } });
    await expect(noDbus.ready).resolves.toBe(false);
    expect(noDbus.isAvailable()).toBe(false);
    expect(warnNoDbus).toHaveBeenCalled();

    // NameHasOwner rejects after NameOwnerChanged was attached -> listener and bus are both cleaned up
    const warn = jest.fn();
    const failing = createFakeDbus({ rejectProbe: new Error('no session bus') });
    const m1 = createStatusNotifierMonitor({ dbus: failing.dbus, logger: { warn } });
    await expect(m1.ready).resolves.toBe(false);
    expect(m1.isAvailable()).toBe(false);
    expect(warn).toHaveBeenCalled();
    expect(failing.removeListener).toHaveBeenCalledWith('NameOwnerChanged', expect.any(Function));
    expect(failing.disconnect).toHaveBeenCalledTimes(1);
    // Late NameOwnerChanged must not flip availability after cleanup
    failing.emitNameOwnerChanged(STATUS_NOTIFIER_WATCHER_BUS_NAME, '', ':1.99');
    expect(m1.isAvailable()).toBe(false);
    m1.destroy();

    // Bus error after initial probe -> drops availability and disconnects bus
    const drop = createFakeDbus({ hasOwner: true });
    const m2 = createStatusNotifierMonitor({ dbus: drop.dbus, logger: { warn } });
    await expect(m2.ready).resolves.toBe(true);
    drop.emitBusError(new Error('bus disconnected'));
    expect(m2.isAvailable()).toBe(false);
    expect(drop.disconnect).toHaveBeenCalledTimes(1);
    m2.destroy();

    // Bus error while getProxyObject is hanging -> settles ready to false and disconnects bus
    const busListeners = [];
    const hangingDisconnect = jest.fn();
    const hangingDbus = {
      sessionBus: () => ({
        on: (ev, fn) => { if (ev === 'error') busListeners.push(fn); },
        getProxyObject: () => new Promise(() => {}),
        disconnect: hangingDisconnect,
      }),
    };
    const m3 = createStatusNotifierMonitor({ dbus: hangingDbus, logger: { warn } });
    expect(busListeners.length).toBe(1);
    busListeners[0](new Error('ECONNREFUSED'));
    await expect(m3.ready).resolves.toBe(false);
    expect(m3.isAvailable()).toBe(false);
    expect(hangingDisconnect).toHaveBeenCalledTimes(1);
    m3.destroy();
  });
});

describe('createTrayController', () => {
  test('returns null on macOS and Windows', () => {
    const h = createFakeTrayHarness();
    expect(createTrayController({ platform: 'darwin', Tray: h.Tray, Menu: h.Menu, watcherMonitor: h.watcherMonitor })).toBeNull();
    expect(createTrayController({ platform: 'win32', Tray: h.Tray, Menu: h.Menu, watcherMonitor: h.watcherMonitor })).toBeNull();
  });

  test('packaged tray icon asset exists on disk', () => {
    const iconFile = path.join(__dirname, '..', '..', TRAY_ICON_RELATIVE_PATH);
    expect(fs.existsSync(iconFile)).toBe(true);
  });

  test('returns null without creating a Tray when nativeImage returns an empty image', () => {
    const h = createFakeTrayHarness();
    const warn = jest.fn();
    const trayCtor = jest.fn();
    const ctrl = createTrayController({
      platform: 'linux',
      Tray: trayCtor,
      Menu: h.Menu,
      nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
      iconPath: '/missing/icon.png',
      watcherMonitor: h.watcherMonitor,
      logger: { warn },
    });
    expect(ctrl).toBeNull();
    expect(trayCtor).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalled();
  });

  test('returns null gracefully when Electron Tray constructor throws', () => {
    const h = createFakeTrayHarness();
    const warn = jest.fn();
    class ThrowingTray {
      constructor() {
        throw new Error('no system tray');
      }
    }
    const ctrl = createTrayController({
      platform: 'linux',
      Tray: ThrowingTray,
      Menu: h.Menu,
      nativeImage: h.nativeImage,
      iconPath: '/tmp/icon.png',
      watcherMonitor: h.watcherMonitor,
      logger: { warn },
    });
    expect(ctrl).toBeNull();
    expect(warn).toHaveBeenCalled();
  });

  test('isActive reflects StatusNotifierWatcher availability while keeping Tray menu/tooltip updated', async () => {
    const h = createFakeTrayHarness({ visible: true });
    const fake = createFakeDbus({ hasOwner: false });
    const statusEvents = [];
    const ctrl = createTrayController({
      platform: 'linux',
      Tray: h.Tray,
      Menu: h.Menu,
      nativeImage: h.nativeImage,
      iconPath: '/app/assets/icons/icon48.png',
      getWindow: () => h.win,
      dbus: fake.dbus,
      onActiveChange: (active) => statusEvents.push(active),
      logger: { warn: jest.fn() },
    });

    await expect(ctrl.whenReady()).resolves.toBe(false);
    expect(ctrl.isActive()).toBe(false);

    // Track updates still sync onto the Tray object so it is ready if a host appears
    ctrl.updateTrack({ title: 'Queued Track', artist: 'Artist' });
    expect(h.getTooltips()[h.getTooltips().length - 1]).toBe('Parachord — Queued Track — Artist');

    // Tray host starts mid-session -> isActive flips true and notifies renderer
    fake.emitNameOwnerChanged(STATUS_NOTIFIER_WATCHER_BUS_NAME, '', ':1.42');
    expect(ctrl.isActive()).toBe(true);
    expect(statusEvents).toEqual([true]);

    // Destroying the controller cleans up the owned D-Bus monitor
    ctrl.destroy();
    expect(fake.disconnect).toHaveBeenCalledTimes(1);
    expect(ctrl.isActive()).toBe(false);
  });

  test('clicking tray toggles main window visibility (hide when visible, show/focus when hidden or minimized)', () => {
    const h = createFakeTrayHarness({ visible: true, minimized: false });
    const ctrl = createTrayController({
      platform: 'linux',
      Tray: h.Tray,
      Menu: h.Menu,
      nativeImage: h.nativeImage,
      iconPath: '/app/assets/icons/icon48.png',
      getWindow: () => h.win,
      watcherMonitor: h.watcherMonitor,
    });

    expect(ctrl.isActive()).toBe(true);
    expect(h.getCreatedIcon().path).toBe('/app/assets/icons/icon48.png');

    // Visible -> hides
    h.getTray().emit('click');
    expect(h.winState.visible).toBe(false);
    expect(h.getLatestMenuTemplate().find((i) => i.label === 'Show Parachord')).toBeDefined();

    // Hidden -> shows & focuses
    h.getTray().emit('click');
    expect(h.winState.visible).toBe(true);
    expect(h.winState.focusCalls).toBe(1);
    expect(h.getLatestMenuTemplate().find((i) => i.label === 'Hide Parachord')).toBeDefined();

    // Minimized (still technically visible) -> restores & focuses rather than hiding
    h.winState.minimized = true;
    h.getTray().emit('click');
    expect(h.winState.minimized).toBe(false);
    expect(h.winState.visible).toBe(true);
    expect(h.winState.restoreCalls).toBe(1);
    expect(h.winState.focusCalls).toBe(2);
  });

  test('clicking tray invokes onCreateWindow when getWindow returns null', () => {
    const h = createFakeTrayHarness();
    const onCreateWindow = jest.fn();
    createTrayController({
      platform: 'linux',
      Tray: h.Tray,
      Menu: h.Menu,
      nativeImage: h.nativeImage,
      iconPath: '/app/assets/icons/icon48.png',
      getWindow: () => null,
      onCreateWindow,
      watcherMonitor: h.watcherMonitor,
    });

    h.getTray().emit('click');
    expect(onCreateWindow).toHaveBeenCalledTimes(1);
  });

  test('transient setContextMenu / setToolTip failure does not poison dedupe cache', () => {
    const h = createFakeTrayHarness({ visible: true });
    const warn = jest.fn();
    let failMenuOnce = false;
    let failTooltipOnce = false;
    class FlakyTray extends h.Tray {
      setContextMenu(menu) {
        if (failMenuOnce) {
          failMenuOnce = false;
          throw new Error('transient DBus menu error');
        }
        super.setContextMenu(menu);
      }
      setToolTip(tip) {
        if (failTooltipOnce) {
          failTooltipOnce = false;
          throw new Error('transient DBus tooltip error');
        }
        super.setToolTip(tip);
      }
    }

    const ctrl = createTrayController({
      platform: 'linux',
      Tray: FlakyTray,
      Menu: h.Menu,
      nativeImage: h.nativeImage,
      iconPath: '/app/assets/icons/icon48.png',
      getWindow: () => h.win,
      watcherMonitor: h.watcherMonitor,
      logger: { warn },
    });

    const menusBefore = h.getMenus().length;
    const tipsBefore = h.getTooltips().length;
    failMenuOnce = true;
    failTooltipOnce = true;
    ctrl.updateTrack({ title: 'Retry Song', artist: 'Artist' });
    expect(h.getMenus().length).toBe(menusBefore);
    expect(h.getTooltips().length).toBe(tipsBefore);

    // Same update again retries because the failed write did not advance the cache signature
    ctrl.updateTrack({ title: 'Retry Song', artist: 'Artist' });
    expect(h.getMenus().length).toBe(menusBefore + 1);
    expect(h.getTooltips().length).toBe(tipsBefore + 1);
    expect(h.getTooltips()[h.getTooltips().length - 1]).toBe('Parachord — Retry Song — Artist');
  });

  test('context menu exposes Play/Pause, Next, Previous, Show/Hide, and Quit', () => {
    const h = createFakeTrayHarness({ visible: true });
    const controls = [];
    const onQuit = jest.fn();
    const ctrl = createTrayController({
      platform: 'linux',
      Tray: h.Tray,
      Menu: h.Menu,
      nativeImage: h.nativeImage,
      iconPath: '/app/assets/icons/icon48.png',
      getWindow: () => h.win,
      onControl: (ev) => controls.push(ev),
      onQuit,
      watcherMonitor: h.watcherMonitor,
    });

    // Stopped initially -> shows Play
    let items = h.getLatestMenuTemplate();
    const playItem = items.find((i) => i.label === 'Play');
    const nextItem = items.find((i) => i.label === 'Next');
    const prevItem = items.find((i) => i.label === 'Previous');
    const quitItem = items.find((i) => i.label === 'Quit');
    expect(playItem).toBeDefined();
    expect(nextItem).toBeDefined();
    expect(prevItem).toBeDefined();
    expect(quitItem).toBeDefined();

    playItem.click();
    nextItem.click();
    prevItem.click();
    expect(controls).toEqual([
      { action: 'play', source: 'tray' },
      { action: 'next', source: 'tray' },
      { action: 'previous', source: 'tray' },
    ]);

    // Transition to playing with track metadata -> shows track header and Pause
    ctrl.updateTrack({ title: 'Bridge Over Troubled Water', artist: 'Simon & Garfunkel' });
    ctrl.updatePlaybackState('playing');
    items = h.getLatestMenuTemplate();
    expect(items[0]).toEqual({ label: 'Bridge Over Troubled Water — Simon && Garfunkel', enabled: false });
    const pauseItem = items.find((i) => i.label === 'Pause');
    expect(pauseItem).toBeDefined();
    pauseItem.click();
    expect(controls[controls.length - 1]).toEqual({ action: 'pause', source: 'tray' });

    // Tooltip updated with unescaped track summary
    expect(h.getTooltips()[h.getTooltips().length - 1]).toBe(
      'Parachord — Bridge Over Troubled Water — Simon & Garfunkel'
    );

    // Quit invokes onQuit
    items.find((i) => i.label === 'Quit').click();
    expect(onQuit).toHaveBeenCalledTimes(1);
  });

  test('dedupes identical menu and tooltip updates so track churn does not spam DBus', () => {
    const h = createFakeTrayHarness({ visible: true });
    const ctrl = createTrayController({
      platform: 'linux',
      Tray: h.Tray,
      Menu: h.Menu,
      nativeImage: h.nativeImage,
      iconPath: '/app/assets/icons/icon48.png',
      getWindow: () => h.win,
      watcherMonitor: h.watcherMonitor,
    });

    ctrl.updateTrack({ title: 'Track', artist: 'Artist' });
    const menuCount = h.getMenus().length;
    const tipCount = h.getTooltips().length;

    // Repeated track churn with same title/artist and same playback state
    ctrl.updateTrack({ title: 'Track', artist: 'Artist' });
    ctrl.updatePlaybackState('stopped');
    ctrl.syncWindowVisibility();

    expect(h.getMenus().length).toBe(menuCount);
    expect(h.getTooltips().length).toBe(tipCount);
  });

  test('destroy disposes tray cleanly and prevents further updates', () => {
    const h = createFakeTrayHarness({ visible: true });
    const ctrl = createTrayController({
      platform: 'linux',
      Tray: h.Tray,
      Menu: h.Menu,
      nativeImage: h.nativeImage,
      iconPath: '/app/assets/icons/icon48.png',
      getWindow: () => h.win,
      watcherMonitor: h.watcherMonitor,
    });

    ctrl.destroy();
    expect(ctrl.isActive()).toBe(false);
    expect(h.getTray().isDestroyed()).toBe(true);

    const menusBefore = h.getMenus().length;
    ctrl.updatePlaybackState('playing');
    expect(h.getMenus().length).toBe(menusBefore);
  });
});

describe('createTrayLifecycle', () => {
  function makeLifecycleHarness({ platform = 'linux', closeToTray = true, trayActive = true } = {}) {
    let closeToTrayVal = closeToTray;
    let activeVal = trayActive;
    const tray = {
      isActive: () => activeVal,
      destroy: jest.fn(() => { activeVal = false; }),
    };
    const pauseSpotifyPlayback = jest.fn(async () => {});
    const relaunch = jest.fn();
    const exit = jest.fn();
    const onHideToTray = jest.fn();
    let autoUpdater = { quitAndInstall: jest.fn() };
    const h = createFakeTrayHarness({ visible: true });

    const lifecycle = createTrayLifecycle({
      platform,
      getCloseToTray: () => closeToTrayVal,
      getTrayController: () => tray,
      pauseSpotifyPlayback,
      relaunch,
      exit,
      getAutoUpdater: () => autoUpdater,
      onHideToTray,
    });

    return {
      lifecycle,
      tray,
      win: h.win,
      winState: h.winState,
      pauseSpotifyPlayback,
      relaunch,
      exit,
      onHideToTray,
      setCloseToTray: (v) => { closeToTrayVal = v; },
      setTrayActive: (v) => { activeVal = v; },
      setAutoUpdater: (u) => { autoUpdater = u; },
      getAutoUpdater: () => autoUpdater,
    };
  }

  test('handleWindowClose hides to tray and triggers onHideToTray only when Linux + enabled + active + not quitting', () => {
    const h = makeLifecycleHarness({ platform: 'linux', closeToTray: true, trayActive: true });
    const ev = { preventDefault: jest.fn() };

    expect(h.lifecycle.handleWindowClose(ev, h.win)).toBe(true);
    expect(ev.preventDefault).toHaveBeenCalledTimes(1);
    expect(h.onHideToTray).toHaveBeenCalledWith(h.win);
    expect(h.winState.visible).toBe(false);

    // When tray is inactive (e.g. stock GNOME without AppIndicator), close proceeds normally
    h.winState.visible = true;
    h.setTrayActive(false);
    const ev2 = { preventDefault: jest.fn() };
    expect(h.lifecycle.handleWindowClose(ev2, h.win)).toBe(false);
    expect(ev2.preventDefault).not.toHaveBeenCalled();
    expect(h.winState.visible).toBe(true);

    // When closeToTray is false, close proceeds normally even with active tray
    h.setTrayActive(true);
    h.setCloseToTray(false);
    const ev3 = { preventDefault: jest.fn() };
    expect(h.lifecycle.handleWindowClose(ev3, h.win)).toBe(false);
    expect(ev3.preventDefault).not.toHaveBeenCalled();
  });

  test('handleBeforeQuit disarms close-to-tray, destroys tray, pauses Spotify, exits, and is idempotent', async () => {
    const h = makeLifecycleHarness({ platform: 'linux', closeToTray: true, trayActive: true });
    const ev1 = { preventDefault: jest.fn() };

    expect(await h.lifecycle.handleBeforeQuit(ev1)).toBe(true);
    expect(ev1.preventDefault).toHaveBeenCalledTimes(1);
    expect(h.lifecycle.isQuitting()).toBe(true);
    expect(h.tray.destroy).toHaveBeenCalledTimes(1);
    expect(h.pauseSpotifyPlayback).toHaveBeenCalledTimes(1);
    expect(h.exit).toHaveBeenCalledWith(0);

    // Subsequent close event is not intercepted
    const closeEv = { preventDefault: jest.fn() };
    expect(h.lifecycle.handleWindowClose(closeEv, h.win)).toBe(false);
    expect(closeEv.preventDefault).not.toHaveBeenCalled();

    // Second before-quit is a no-op
    const ev2 = { preventDefault: jest.fn() };
    expect(await h.lifecycle.handleBeforeQuit(ev2)).toBe(false);
    expect(ev2.preventDefault).not.toHaveBeenCalled();
    expect(h.pauseSpotifyPlayback).toHaveBeenCalledTimes(1);
  });

  test('handleWindowAllClosed destroys tray on Linux/Windows but not macOS', () => {
    const linux = makeLifecycleHarness({ platform: 'linux' });
    linux.lifecycle.handleWindowAllClosed();
    expect(linux.tray.destroy).toHaveBeenCalledTimes(1);

    const mac = makeLifecycleHarness({ platform: 'darwin' });
    mac.lifecycle.handleWindowAllClosed();
    expect(mac.tray.destroy).not.toHaveBeenCalled();
  });

  test('handleRelaunch disarms close-to-tray, destroys tray, relaunches, and exits', () => {
    const h = makeLifecycleHarness({ platform: 'linux', closeToTray: true, trayActive: true });
    h.lifecycle.handleRelaunch();
    expect(h.lifecycle.isQuitting()).toBe(true);
    expect(h.tray.destroy).toHaveBeenCalledTimes(1);
    expect(h.relaunch).toHaveBeenCalledTimes(1);
    expect(h.exit).toHaveBeenCalledWith(0);
  });

  test('handleUpdaterInstall does not mutate isQuitting or destroy tray on cancelled/failed install', async () => {
    const h = makeLifecycleHarness({ platform: 'linux', closeToTray: true, trayActive: true });
    // Simulate DebUpdater.doInstall returning false (e.g. pkexec cancelled): quitAndInstall returns without calling app.quit()
    h.getAutoUpdater().quitAndInstall.mockImplementation(() => {});

    expect(h.lifecycle.handleUpdaterInstall()).toBe(true);
    expect(h.getAutoUpdater().quitAndInstall).toHaveBeenCalledWith(false, true);
    expect(h.lifecycle.isQuitting()).toBe(false);
    expect(h.tray.destroy).not.toHaveBeenCalled();
    expect(h.tray.isActive()).toBe(true);

    // Next real Quit still executes before-quit cleanup (Spotify pause + exit(0))
    const quitEv = { preventDefault: jest.fn() };
    expect(await h.lifecycle.handleBeforeQuit(quitEv)).toBe(true);
    expect(h.pauseSpotifyPlayback).toHaveBeenCalledTimes(1);
    expect(h.exit).toHaveBeenCalledWith(0);
  });

  test('handleUpdaterInstall delegates cleanly when install succeeds and triggers before-quit', async () => {
    const h = makeLifecycleHarness({ platform: 'linux', closeToTray: true, trayActive: true });
    let quitPromise;
    h.getAutoUpdater().quitAndInstall.mockImplementation(() => {
      // Simulate electron-updater calling app.quit() -> before-quit
      quitPromise = h.lifecycle.handleBeforeQuit({ preventDefault: jest.fn() });
    });

    expect(h.lifecycle.handleUpdaterInstall()).toBe(true);
    await quitPromise;
    expect(h.lifecycle.isQuitting()).toBe(true);
    expect(h.tray.destroy).toHaveBeenCalledTimes(1);

    // Window close triggered by quit is not prevented
    const closeEv = { preventDefault: jest.fn() };
    expect(h.lifecycle.handleWindowClose(closeEv, h.win)).toBe(false);
    expect(closeEv.preventDefault).not.toHaveBeenCalled();
  });

  test('handleUpdaterInstall returns false safely when autoUpdater is unavailable', () => {
    const h = makeLifecycleHarness();
    h.setAutoUpdater(null);
    expect(h.lifecycle.handleUpdaterInstall()).toBe(false);
    expect(h.lifecycle.isQuitting()).toBe(false);
  });
});

describe('registerTrayIpc', () => {
  function makeIpcHarness(platform, controllerOverride) {
    const handlers = new Map();
    const data = new Map();
    const ipcMain = { handle: (ch, fn) => handlers.set(ch, fn) };
    const store = {
      get: (k) => data.get(k),
      set: (k, v) => data.set(k, v),
    };
    const defaultController = platform === 'linux'
      ? { isActive: () => true, whenReady: () => Promise.resolve(true) }
      : null;
    registerTrayIpc({
      ipcMain,
      store,
      platform,
      getTrayController: () => (controllerOverride !== undefined ? controllerOverride : defaultController),
    });
    return { handlers, data };
  }

  test('Linux defaults close_to_tray to false and persists toggles', async () => {
    const { handlers, data } = makeIpcHarness('linux');
    expect(await handlers.get('tray:get-settings')()).toEqual({
      supported: true,
      active: true,
      closeToTray: false,
    });

    expect(handlers.get('tray:set-close-to-tray')(null, true)).toEqual({
      supported: true,
      active: true,
      closeToTray: true,
    });
    expect(data.get(CLOSE_TO_TRAY_STORE_KEY)).toBe(true);

    expect(handlers.get('tray:set-close-to-tray')(null, false)).toEqual({
      supported: true,
      active: true,
      closeToTray: false,
    });
    expect(data.get(CLOSE_TO_TRAY_STORE_KEY)).toBe(false);
  });

  test('tray:get-settings awaits controller.whenReady before reading isActive', async () => {
    let active = false;
    let resolveReady;
    const readyPromise = new Promise((r) => { resolveReady = r; });
    const controller = {
      isActive: () => active,
      whenReady: () => readyPromise,
    };
    const { handlers } = makeIpcHarness('linux', controller);

    const pending = handlers.get('tray:get-settings')();
    active = true;
    resolveReady(true);

    expect(await pending).toEqual({
      supported: true,
      active: true,
      closeToTray: false,
    });
  });

  test('non-Linux reports unsupported and ignores set-close-to-tray writes', async () => {
    const { handlers, data } = makeIpcHarness('win32');
    expect(await handlers.get('tray:get-settings')()).toEqual({
      supported: false,
      active: false,
      closeToTray: false,
    });
    expect(handlers.get('tray:set-close-to-tray')(null, true)).toEqual({
      supported: false,
      active: false,
      closeToTray: false,
    });
    expect(data.has(CLOSE_TO_TRAY_STORE_KEY)).toBe(false);
  });
});
