/**
 * @jest-environment jsdom
 *
 * PlaylistSyncLine (components/playlist-sync-line.js) as it renders: the
 * arrows, a menu per service, the row's menu, problems, and the wiring that
 * makes stopping a mirror the native "Sync ▸" menu's own flow.
 */
global.React = global.React || require('react');
global.ReactDOM = global.ReactDOM || require('react-dom');
const fs = require('fs');
const path = require('path');
const React = global.React;
const { createRoot } = require('react-dom/client');
const { act } = require('react');
const { PlaylistSyncLine } = require('../../src/renderer/components/playlist-sync-line');
const { syncLineModel, syncLineSummary } = require('../../src/renderer/lib/playlist-sync-line');

global.IS_REACT_ACT_ENVIRONMENT = true;
const ROOT = path.join(__dirname, '../..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const NOW = 10 * 24 * 3600 * 1000;
const names = { spotify: 'Spotify', applemusic: 'Apple Music', listenbrainz: 'ListenBrainz', tidal: 'Tidal' };
const ch = (providerId, over = {}) => ({ providerId, available: true, pushTarget: true, connected: true, enabled: true, isSource: false, ...over });
const pulled = {
  id: 'spotify-abc', syncedFrom: { resolver: 'spotify', externalId: 'abc' },
  syncedTo: { applemusic: { externalId: 'p.1', syncedAt: NOW - 4 * 60000 }, listenbrainz: { externalId: 'm', syncedAt: NOW - 9 * 60000 } },
};

let host, root, handlers;
function mount(playlist, opts = {}) {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  handlers = { onStop: jest.fn(), onStart: jest.fn(), onSetLocalOnly: jest.fn(), onOpenPlugin: jest.fn() };
  const model = syncLineModel(playlist, { now: NOW, channels: [ch('spotify', { isSource: true, pushTarget: false }), ch('applemusic'), ch('listenbrainz'), ch('tidal', { enabled: false })], ...opts });
  act(() => root.render(React.createElement(PlaylistSyncLine, Object.assign({
    model, summary: syncLineSummary(model, { nameOf: (id) => names[id], now: NOW }),
    nameOf: (id) => names[id], colorOf: () => '#123456', now: NOW,
  }, handlers))));
}
afterEach(() => { act(() => root.unmount()); host.remove(); document.body.innerHTML = ''; });
const tiles = () => [...host.querySelectorAll('[data-sync-party]')].map((b) => b.dataset.syncParty);
const arrows = () => host.querySelectorAll('svg[aria-hidden="true"]').length;
const open = (el) => act(() => { el.click(); });
const menuItems = () => [...document.querySelectorAll('[role="menuitem"]')];
const item = (label) => menuItems().find((b) => b.textContent.trim() === label);

test('one-way: the source, one arrow, then its mirrors; the summary under it', () => {
  mount(pulled);
  expect(tiles()).toEqual(['spotify', 'applemusic', 'listenbrainz']);
  expect(host.querySelector('[data-sync-summary]').textContent).toBe('From Spotify to Apple Music and ListenBrainz · 4m ago');
});

test('two-way under N-way: an arrow between every pair', () => {
  mount(pulled, { nway: true });
  expect(tiles()).toEqual(['spotify', 'applemusic', 'listenbrainz']);
  // Two ⇄ between three tiles, plus the chevron's own icon.
  expect(host.querySelectorAll('[data-section="playlist-sync"] > div > svg').length).toBe(2);
});

test('a mirror\'s menu stops syncing to it through onStop; the source\'s opens its settings', () => {
  mount(pulled);
  open(host.querySelector('[data-sync-party="applemusic"]'));
  act(() => { item('Stop syncing to Apple Music…').click(); });
  expect(handlers.onStop).toHaveBeenCalledWith('applemusic');
  open(host.querySelector('[data-sync-party="spotify"]'));
  expect(item('Stop syncing to Spotify…')).toBeUndefined();
  act(() => { item('Spotify sync settings').click(); });
  expect(handlers.onOpenPlugin).toHaveBeenCalledWith('spotify');
});

test('the row\'s menu: every mirror, a connected service it isn\'t on, and keep local only', () => {
  mount(pulled);
  open(host.querySelector('button[aria-label="Sync options"]'));
  expect(menuItems().map((b) => b.textContent.trim())).toEqual([
    'Stop syncing to Apple Music…', 'Stop syncing to ListenBrainz…', 'Sync to Tidal', 'Keep local only',
  ]);
  act(() => { item('Sync to Tidal').click(); });
  expect(handlers.onStart).toHaveBeenCalledWith('tidal');
  open(host.querySelector('button[aria-label="Sync options"]'));
  act(() => { item('Keep local only').click(); });
  expect(handlers.onSetLocalOnly).toHaveBeenCalledWith(true);
});

test('kept local only: Resume syncing; the summary says nothing is sent', () => {
  mount({ ...pulled, localOnly: true });
  open(host.querySelector('button[aria-label="Sync options"]'));
  act(() => { item('Resume syncing').click(); });
  expect(handlers.onSetLocalOnly).toHaveBeenCalledWith(false);
  expect(host.querySelector('[data-sync-summary]').textContent).toBe('Kept local only. Changes aren’t sent to Apple Music or ListenBrainz.');
});

test('a problem: a dot on that tile, Sign in in its menu, and the summary says what to do', () => {
  mount(pulled, { channels: [ch('spotify', { isSource: true, pushTarget: false }), ch('applemusic', { connected: false }), ch('listenbrainz')] });
  expect(host.querySelector('[data-sync-party="applemusic"] [data-sync-problem="signed-out"]')).not.toBe(null);
  expect(host.querySelector('[data-sync-summary]').textContent).toBe('Sign in to Apple Music to keep it updated.');
  open(host.querySelector('[data-sync-party="applemusic"]'));
  act(() => { item('Sign in to Apple Music').click(); });
  expect(handlers.onOpenPlugin).toHaveBeenCalledWith('applemusic');
});

test('a playlist made here: Parachord is the origin', () => {
  mount({ id: 'local-1', syncedTo: { applemusic: { externalId: 'p', syncedAt: NOW - 60000 } } });
  expect(host.querySelector('[role="img"][aria-label="This playlist, in Parachord"]')).not.toBe(null);
  expect(tiles()).toEqual(['applemusic']);
});

describe('wiring', () => {
  const app = read('src/renderer/app.js');
  test('the page and the native Sync menu run one toggleSyncChannel', () => {
    expect(app).toContain('await toggleSyncChannelRef.current?.(data);');
    expect(app).toContain('const toggleSyncChannel = async (data) => {');
    expect(app).toMatch(/const stopPlaylistSync = \(playlist, providerId\) => toggleSyncChannel\(\{/);
    expect(app).toMatch(/const startPlaylistSync = \(playlist, providerId\) => toggleSyncChannel\(\{/);
  });
  test('the channels come from main, read with the playlist', () => {
    expect(read('preload.js')).toContain("getPlaylistChannels: (localPlaylistId) => ipcRenderer.invoke('sync:get-playlist-channels', localPlaylistId),");
    expect(read('main.js')).toContain("ipcMain.handle('sync:get-playlist-channels', async (event, localPlaylistId) => {");
    expect(app).toContain('window.electron.sync.getPlaylistChannels(id)');
  });
  test('the page draws it, and the source line steps aside for a pulled playlist', () => {
    const page = read('src/renderer/components/playlist-view-page.js');
    expect(page).toContain('React.createElement(PlaylistSyncLine, {');
    expect(page).toContain('if (selectedPlaylist.syncedFrom?.resolver) return null;');
    expect(page).not.toContain("'Keep local only')");
  });
});
