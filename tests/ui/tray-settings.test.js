/**
 * Settings → General Linux system tray control: real render tests via
 * ReactDOMServer plus preload/IPC channel parity and persistence invariants.
 */

const fs = require('fs');
const path = require('path');

// Set renderer vendor globals before requiring SettingsPage under plain Node
global.React = require('react');
global.ReactDOM = require('react-dom');
global.ReactVirtual = require('@tanstack/react-virtual');

const { renderToStaticMarkup } = require('react-dom/server');
const { SettingsPage } = require('../../src/renderer/components/settings-page');

const ROOT = path.join(__dirname, '..', '..');
const app = require('../helpers/renderer-source').appWithPages();
const preloadSrc = fs.readFileSync(path.join(ROOT, 'preload.js'), 'utf8');
const ipcSrc = fs.readFileSync(path.join(ROOT, 'main-process', 'ipc', 'tray.js'), 'utf8');

function renderGeneralSettings(overrides = {}) {
  const noop = () => {};
  const baseProps = {
    settingsTab: 'general',
    setSettingsTab: noop,
    themePref: 'system',
    setThemePref: noop,
    uiZoom: 1,
    setUiZoom: noop,
    mediaKeyMode: 'auto',
    setMediaKeyMode: noop,
    discordPresenceEnabled: false,
    setDiscordPresenceEnabled: noop,
    discordPresenceState: { state: 'idle' },
    traySupported: false,
    trayActive: false,
    closeToTray: false,
    setCloseToTray: noop,
    setTrayActive: noop,
    authPortInput: '8888',
    setAuthPortInput: noop,
    authServerStatus: { port: 8888, listening: true },
    setAuthServerStatus: noop,
    playbackQuality: 'high',
    setPlaybackQuality: noop,
    playbackSpatial: false,
    setPlaybackSpatial: noop,
    homeSuggestionsAutoRefresh: true,
    setHomeSuggestionsAutoRefresh: noop,
    homeSuggestionsAutoRefreshRef: { current: true },
    homeSetupDismissed: true,
    setHomeSetupDismissed: noop,
    skipUnplayablePrompt: false,
    setSkipUnplayablePrompt: noop,
    skipUnsavedFriendWarning: false,
    setSkipUnsavedFriendWarning: noop,
    allResolvers: [],
    loadedResolvers: [],
    activeResolvers: [],
    installedResolvers: [],
    resolverOrder: [],
    pluginSetup: {},
    pluginAccounts: {},
    pluginStatus: {},
    metaServices: [],
    albumArtCache: {},
    artistImageCache: {},
    artistDataCache: {},
    albumToReleaseIdCache: {},
    trackSources: {},
    playlists: [],
    localPlaylists: [],
    collectionData: { tracks: [], albums: [], artists: [] },
    syncSettings: {},
    syncStatus: {},
    syncProviderConfig: {},
    resolverSyncSettings: {},
    appVersion: '0.9.16',
    updateStatus: {},
    showToast: noop,
    showConfirmDialog: noop,
    onBack: noop,
    ...overrides,
  };
  return renderToStaticMarkup(global.React.createElement(SettingsPage, baseProps));
}

describe('Settings → General Linux system tray control', () => {
  test('hides System Tray section on non-Linux platforms (traySupported=false)', () => {
    const html = renderGeneralSettings({ traySupported: false, trayActive: false, closeToTray: false });
    expect(html).not.toContain('System Tray');
    expect(html).not.toContain('Close to tray');
  });

  test('renders enabled Switch with GNOME/AppIndicator hint when tray host is active', () => {
    const html = renderGeneralSettings({ traySupported: true, trayActive: true, closeToTray: true });
    expect(html).toContain('System Tray');
    expect(html).toContain('Close to tray');
    expect(html).toContain('Only works when a system tray is available (on GNOME, the AppIndicator extension).');
    expect(html).toMatch(/role="switch"[^>]*aria-checked="true"/);
    // Switch right after Close to tray must NOT be disabled
    const idx = html.indexOf('Close to tray');
    const switchSlice = html.slice(idx, idx + 600);
    expect(switchSlice).not.toMatch(/<button[^>]*\bdisabled\b/);
  });

  test('keeps Switch toggleable while showing unavailable-session hint when no tray host is detected', () => {
    const html = renderGeneralSettings({ traySupported: true, trayActive: false, closeToTray: false });
    expect(html).toContain('System Tray');
    expect(html).toContain('Close to tray');
    expect(html).toContain('No system tray detected in this session.');
    expect(html).toContain('AppIndicator extension');
    expect(html).toContain('Closing the window will quit Parachord until one is running.');
    const idx = html.indexOf('Close to tray');
    const switchSlice = html.slice(idx, idx + 600);
    expect(switchSlice).toMatch(/role="switch"[^>]*aria-checked="false"/);
    expect(switchSlice).not.toMatch(/<button[^>]*\bdisabled\b/);
  });

  test('renderer never writes close_to_tray directly to electron-store (main owns it)', () => {
    expect(app).not.toMatch(/store\.(?:set|delete)\(\s*'close_to_tray'/);
  });

  test('preload invoke and event channels match main-process tray IPC', () => {
    const preloadInvoke = [...preloadSrc.matchAll(/ipcRenderer\.invoke\('(tray:[^']+)'/g)].map((m) => m[1]).sort();
    const ipcInvoke = [...ipcSrc.matchAll(/ipcMain\.handle\('(tray:[^']+)'/g)].map((m) => m[1]).sort();
    expect(preloadInvoke).toEqual(['tray:get-settings', 'tray:set-close-to-tray']);
    expect(ipcInvoke).toEqual(preloadInvoke);

    const preloadEvents = [...preloadSrc.matchAll(/ipcRenderer\.on\('(tray:[^']+)'/g)].map((m) => m[1]).sort();
    expect(preloadEvents).toEqual(['tray:status-changed', 'tray:window-hidden']);
  });
});
