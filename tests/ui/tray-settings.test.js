/**
 * Settings → General Linux system tray control and preload/IPC wiring parity.
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const app = require('../helpers/renderer-source').appWithPages();
const preloadSrc = fs.readFileSync(path.join(ROOT, 'preload.js'), 'utf8');
const ipcSrc = fs.readFileSync(path.join(ROOT, 'main-process', 'ipc', 'tray.js'), 'utf8');

describe('Settings → General Linux system tray control', () => {
  test('renders a Linux-gated System Tray section with Close to tray switch', () => {
    const start = app.indexOf('// System Tray Section (Linux only)');
    expect(start).toBeGreaterThan(-1);
    const end = app.indexOf('// Cache Management Section', start);
    expect(end).toBeGreaterThan(start);
    const section = app.slice(start, end);

    expect(section).toMatch(/traySupported && React\.createElement\(SettingsSection,/);
    expect(section).toMatch(/title: 'System Tray'/);
    expect(section).toMatch(/label: 'Close to tray'/);
    expect(section).toMatch(/React\.createElement\(Switch, \{\s*checked: Boolean\(trayActive && closeToTray\),\s*disabled: !trayActive,/);
    expect(section).toMatch(/trayBridge\.setCloseToTray\(next\)/);
    expect(section).toMatch(/setCloseToTray\(prev\)/);
  });

  test('renderer never writes close_to_tray directly to electron-store (main owns it)', () => {
    expect(app).not.toMatch(/store\.(?:set|delete)\(\s*'close_to_tray'/);
  });

  test('preload channels match main-process/ipc/tray.js handlers', () => {
    const preloadChannels = [...preloadSrc.matchAll(/ipcRenderer\.invoke\('(tray:[^']+)'/g)].map((m) => m[1]).sort();
    const ipcChannels = [...ipcSrc.matchAll(/ipcMain\.handle\('(tray:[^']+)'/g)].map((m) => m[1]).sort();
    expect(preloadChannels).toEqual(['tray:get-settings', 'tray:set-close-to-tray']);
    expect(ipcChannels).toEqual(preloadChannels);
  });
});
