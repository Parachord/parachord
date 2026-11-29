/**
 * @jest-environment jsdom
 *
 * A plug-in's own playlists in its settings (#1515 step 4): PluginPlaylists
 * (components/plugin-extras.js) lists them with Import beside each, and the
 * wiring that makes Import the link import. The plug-ins' getPlaylists are
 * tests/resolver/server-playlists.test.js.
 */
global.React = global.React || require('react');
global.ReactDOM = global.ReactDOM || require('react-dom');
const fs = require('fs');
const path = require('path');
const React = global.React;
const { createRoot } = require('react-dom/client');
const { act } = require('react');
const { PluginPlaylists, PLAYLIST_SKELETON_ROWS } = require('../../src/renderer/components/plugin-extras');

global.IS_REACT_ACT_ENVIRONMENT = true;
const ROOT = path.join(__dirname, '../..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

const LIST = [
  { id: 'p1', title: 'Morning', trackCount: 12, url: 'subsonic:playlist:p1' },
  { id: 'p2', title: 'Road trip', trackCount: 1, url: 'subsonic:playlist:p2' },
];
const flush = () => act(async () => { await new Promise(r => setTimeout(r, 0)); });

let host, root;
const mount = async (props) => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root.render(React.createElement(PluginPlaylists, { name: 'Subsonic', pluginId: 'subsonic', importedUrls: [], onImport: async () => {}, ...props })));
};
afterEach(() => { act(() => root.unmount()); host.remove(); jest.restoreAllMocks(); });
const buttons = () => [...host.querySelectorAll('button')];

test('a skeleton in the rows\' shape while it reads, then each playlist with its count and Import', async () => {
  let answer;
  const listPlaylists = jest.fn(() => new Promise(r => { answer = r; }));
  await mount({ listPlaylists });
  expect(listPlaylists).toHaveBeenCalledWith('subsonic');
  const skeleton = host.querySelector('[data-skeleton="plugin-playlists"]');
  expect(skeleton.children.length).toBe(PLAYLIST_SKELETON_ROWS);
  await act(async () => { answer(LIST); });
  expect(host.querySelector('[data-skeleton]')).toBe(null);
  expect(host.textContent).toContain('Morning');
  expect(host.textContent).toContain('12 tracks');
  expect(host.textContent).toContain('1 track');
  expect(buttons().map(b => b.textContent)).toEqual(['Import', 'Import']);
});

test('one already imported reads Imported and can\'t be imported again', async () => {
  await mount({ listPlaylists: async () => LIST, importedUrls: ['subsonic:playlist:p2'] });
  await flush();
  const [first, second] = buttons();
  expect(first.textContent).toBe('Import');
  expect(second.textContent).toBe('Imported');
  expect(second.disabled).toBe(true);
  expect(second.getAttribute('aria-label')).toBe('Road trip is imported');
});

test('Import hands the playlist\'s link to the link import, busy until it finishes', async () => {
  let done;
  const onImport = jest.fn(() => new Promise(r => { done = r; }));
  await mount({ listPlaylists: async () => LIST, onImport });
  await flush();
  act(() => buttons()[0].click());
  expect(onImport).toHaveBeenCalledWith('subsonic:playlist:p1');
  expect(buttons()[0].getAttribute('aria-busy')).toBe('true');
  expect(buttons()[1].disabled).toBe(true); // one import at a time
  await act(async () => { done(); });
  expect(buttons()[0].getAttribute('aria-busy')).not.toBe('true');
});

test('a failed read says so, with Try again; never an empty list', async () => {
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  const listPlaylists = jest.fn().mockRejectedValueOnce(new Error('HTTP 503')).mockResolvedValueOnce(LIST);
  await mount({ listPlaylists });
  await flush();
  expect(host.textContent).toContain('Couldn’t read the playlists on Subsonic');
  expect(host.textContent).not.toContain('No playlists');
  act(() => buttons().find(b => b.textContent === 'Try again').click());
  await flush();
  expect(listPlaylists).toHaveBeenCalledTimes(2);
  expect(host.textContent).toContain('Morning');
});

test('none: says so', async () => {
  await mount({ listPlaylists: async () => [] });
  await flush();
  expect(host.textContent).toContain('No playlists on Subsonic yet.');
});

describe('wiring', () => {
  const dialog = read('src/renderer/components/plugin-settings-dialog.js');
  const app = read('src/renderer/app.js');
  test('the dialog draws it by the capability, never by id, while the plug-in is on and set up', () => {
    expect(dialog).toContain("switchState.checked && selectedResolver.capabilities?.playlists && typeof selectedResolver.getPlaylists === 'function'");
    expect(dialog).toContain('listPlaylists: listPluginPlaylists,');
    expect(dialog).toContain('onImport: importPlaylistLink,');
    expect(dialog).toContain('importedUrls: importedPlaylistUrls,');
    expect(dialog).toMatch(/'importPlaylistLink',\s*'listPluginPlaylists',/);
  });
  test('Import is the dropped link\'s import: one function asks the update question for both', () => {
    expect(app).toContain('await importPlaylistLink(url, { openPlaylists: true });');
    expect(app).toMatch(/const importPlaylistLink = async \(url, \{ openPlaylists = false \} = \{\}\) => \{\s*let autoUpdate;\s*if \(!isPlaylistLinkImported\(url\)\) \{\s*const mode = await askPlaylistUpdateMode\(url\);/);
    expect(app).toContain('const importedPlaylistUrls = useMemo(');
    expect(app).toContain("if (!plugin?.capabilities?.playlists || typeof plugin.getPlaylists !== 'function') return [];");
  });
  test('a playlist\'s "Source:" is a link only for a web address (a plug-in\'s own link opens nothing)', () => {
    expect(read('src/renderer/components/playlist-view-page.js')).toContain('if (sourceUrl && /^https?:\\/\\//i.test(sourceUrl)) {');
  });
});
