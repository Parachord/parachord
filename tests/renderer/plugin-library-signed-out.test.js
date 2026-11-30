/**
 * @jest-environment jsdom
 *
 * A plug-in's library leaves the Collection when the plug-in signs out, and
 * comes back from the cache when it signs in again (#1725). showsLibrary was
 * written to hide a signed-out plug-in's library, but the hook never passed
 * it the plug-in's sign-in, and its memo didn't re-run on a status change.
 */
global.React = global.React || require('react');
global.ReactDOM = global.ReactDOM || require('react-dom');
const React = global.React;
const { createRoot } = require('react-dom/client');
const { act } = require('react');
const { usePluginLibraries } = require('../../src/renderer/hooks/use-plugin-libraries');
const { configKey } = require('../../src/renderer/lib/plugin-library');

global.IS_REACT_ACT_ENVIRONMENT = true;

const config = { serverUrl: 'https://plex.example' };
const plex = {
  id: 'plex',
  capabilities: { library: true, status: true },
  isConfigured: () => true,
  getLibrary: jest.fn(async () => ({ items: [] })),
};
const row = { id: 'plex-1', title: 'Song', artist: 'A' };

function Harness({ signedIn, log }) {
  usePluginLibraries({
    loadedResolvers: [plex],
    activeResolvers: ['plex'],
    libraryOffResolvers: [],
    metaServiceConfigs: { plex: config },
    signedIn,
    onFeeds: (feeds) => { log.feeds = feeds; },
  });
  return null;
}

test('signing out drops the library with no read; signing in brings it back from the cache', async () => {
  const now = Date.now();
  window.electron = { store: {
    get: async () => ({ plex: { rows: [row], configKey: configKey(config), fullAt: now, readAt: now } }),
    set: async () => {},
  } };
  const host = document.createElement('div');
  const root = createRoot(host);
  const log = {};
  const render = async (signedIn) => { await act(async () => { root.render(React.createElement(Harness, { signedIn, log })); }); };

  await render({ plex: true });
  expect(log.feeds.map(f => f.id)).toEqual(['plex']);

  await render({ plex: false });
  expect(log.feeds).toEqual([]);

  await render({ plex: true });
  expect(log.feeds.map(f => [f.id, f.tracks.length])).toEqual([['plex', 1]]);
  expect(plex.getLibrary).not.toHaveBeenCalled();

  // No verdict (a plug-in without a status, or one not asked yet) never hides it.
  await render({});
  expect(log.feeds.map(f => f.id)).toEqual(['plex']);

  await act(async () => { root.unmount(); });
});
