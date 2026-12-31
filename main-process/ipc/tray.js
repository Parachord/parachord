// main-process/ipc/tray.js — the tray:* IPC handlers for Linux system tray
// settings, dependency-injected so jest drives them without Electron
// (tests/main-process/registration-smoke.test.js, tests/main-process/tray.test.js).

'use strict';

const { CLOSE_TO_TRAY_STORE_KEY } = require('../tray');

function registerTrayIpc({
  ipcMain,
  store,
  platform = process.platform,
  getTrayController = () => null,
} = {}) {
  const isSupported = () => platform === 'linux';

  const readState = () => {
    const supported = isSupported();
    const controller = typeof getTrayController === 'function' ? getTrayController() : null;
    const active = Boolean(supported && controller && controller.isActive());
    return {
      supported,
      active,
      closeToTray: supported ? Boolean(store.get(CLOSE_TO_TRAY_STORE_KEY)) : false,
    };
  };

  ipcMain.handle('tray:get-settings', async () => {
    const controller = typeof getTrayController === 'function' ? getTrayController() : null;
    if (controller && typeof controller.whenReady === 'function') {
      let timer = null;
      try {
        await Promise.race([
          controller.whenReady(),
          new Promise((resolve) => {
            timer = setTimeout(resolve, 500);
            if (typeof timer.unref === 'function') timer.unref();
          }),
        ]);
      } finally {
        if (timer) clearTimeout(timer);
      }
    }
    return readState();
  });

  ipcMain.handle('tray:set-close-to-tray', (_event, enabled) => {
    if (!isSupported()) {
      return readState();
    }
    store.set(CLOSE_TO_TRAY_STORE_KEY, Boolean(enabled));
    return readState();
  });
}

module.exports = { registerTrayIpc };
