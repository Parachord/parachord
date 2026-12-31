/**
 * Tests for Linux system tray controller and IPC handlers
 * (main-process/tray.js, main-process/ipc/tray.js).
 */

const fs = require('fs');
const path = require('path');

const {
  CLOSE_TO_TRAY_STORE_KEY,
  TRAY_ICON_RELATIVE_PATH,
  escapeMenuLabel,
  clampLabel,
  formatTrackMenuLabel,
  formatTrayTooltip,
  shouldHideOnClose,
  revealWindow,
  createTrayController,
} = require('../../main-process/tray');
const { registerTrayIpc } = require('../../main-process/ipc/tray');

function createFakeTrayHarness({ visible = true, minimized = false, destroyed = false } = {}) {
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

  return {
    Tray: TrackedTray,
    Menu,
    nativeImage,
    win,
    winState,
    getTray: () => trayInstance,
    getCreatedIcon: () => createdWithIcon,
    getMenus: () => contextMenus,
    getLatestMenuTemplate: () => contextMenus[contextMenus.length - 1]?.template || [],
    getTooltips: () => tooltips,
  };
}

describe('tray pure helpers', () => {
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

  test('formatTrackMenuLabel and formatTrayTooltip handle track shapes', () => {
    expect(formatTrackMenuLabel(null)).toBeNull();
    expect(formatTrackMenuLabel({ title: '  ', artist: 'Artist' })).toBeNull();
    expect(formatTrackMenuLabel({ title: 'Black & White', artist: 'Band' })).toBe('Black && White — Band');
    expect(formatTrayTooltip(null)).toBe('Parachord');
    expect(formatTrayTooltip({ title: 'Song', artist: 'Artist' })).toBe('Parachord — Song — Artist');
    expect(formatTrayTooltip({ title: 'Solo' })).toBe('Parachord — Solo');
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
});

describe('createTrayController', () => {
  test('returns null on macOS and Windows', () => {
    const h = createFakeTrayHarness();
    expect(createTrayController({ platform: 'darwin', Tray: h.Tray, Menu: h.Menu })).toBeNull();
    expect(createTrayController({ platform: 'win32', Tray: h.Tray, Menu: h.Menu })).toBeNull();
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
      logger: { warn },
    });
    expect(ctrl).toBeNull();
    expect(warn).toHaveBeenCalled();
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
    });

    ctrl.destroy();
    expect(ctrl.isActive()).toBe(false);
    expect(h.getTray().isDestroyed()).toBe(true);

    const menusBefore = h.getMenus().length;
    ctrl.updatePlaybackState('playing');
    expect(h.getMenus().length).toBe(menusBefore);
  });
});

describe('registerTrayIpc', () => {
  function makeIpcHarness(platform) {
    const handlers = new Map();
    const data = new Map();
    const ipcMain = { handle: (ch, fn) => handlers.set(ch, fn) };
    const store = {
      get: (k) => data.get(k),
      set: (k, v) => data.set(k, v),
    };
    registerTrayIpc({
      ipcMain,
      store,
      platform,
      getTrayController: () => (platform === 'linux' ? { isActive: () => true } : null),
    });
    return { handlers, data };
  }

  test('Linux defaults close_to_tray to false and persists toggles', () => {
    const { handlers, data } = makeIpcHarness('linux');
    expect(handlers.get('tray:get-settings')()).toEqual({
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

  test('non-Linux reports unsupported and ignores set-close-to-tray writes', () => {
    const { handlers, data } = makeIpcHarness('win32');
    expect(handlers.get('tray:get-settings')()).toEqual({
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
