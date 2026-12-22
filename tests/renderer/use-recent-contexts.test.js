/**
 * @jest-environment jsdom
 *
 * useRecentContexts (#1768), rendered for real: it records a track start once
 * the track plays (with the tracks queued behind it under its context), counts
 * a track as played when the scrobble manager hears the threshold, keeps what
 * happened before the saved list loaded, and saves the list a moment later.
 */

global.React = global.React || require('react');
const React = global.React;
const { createRoot } = require('react-dom/client');
const { act } = require('react');
const { ScrobbleManager } = require('../../scrobbler-loader');
const { useRecentContexts, RECENT_CONTEXTS_KEY } = require('../../src/renderer/hooks/use-recent-contexts');
const { trackKey } = require('../../src/renderer/lib/recent-contexts');

global.IS_REACT_ACT_ENVIRONMENT = true;

const CTX = { type: 'album', name: 'Hotbox', artist: 'Hovvdy' };
const k = (n) => trackKey(tr(n));
const tr = (n) => ({ id: `t${n}`, artist: 'Hovvdy', title: `Song ${n}`, album: 'Hotbox', duration: 200, _playbackContext: CTX });

let saved;
let resolveLoad;
let latest;

function Probe(props) {
  latest = useRecentContexts(props);
  return null;
}

function mount(props) {
  const host = document.createElement('div');
  const root = createRoot(host);
  const update = (next) => act(() => { root.render(React.createElement(Probe, next)); });
  update(props);
  return { update, unmount: () => act(() => root.unmount()) };
}

beforeEach(() => {
  jest.useFakeTimers();
  jest.spyOn(console, 'log').mockImplementation(() => {});
  saved = new Map();
  window.electron = {
    store: {
      get: jest.fn(() => new Promise((resolve) => { resolveLoad = resolve; })),
      set: jest.fn(async (k, v) => { saved.set(k, v); }),
    },
  };
  window.scrobbleManager = new ScrobbleManager();
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
  delete window.electron;
  delete window.scrobbleManager;
});

test('records a start and a play, kept across the load, and saves them', async () => {
  const queueRef = { current: [tr(2), tr(3), tr(4)] };
  const view = mount({ currentTrack: tr(1), isPlaying: true, currentQueueRef: queueRef });

  // The start came before the saved list loaded: it waits, then applies on top.
  expect(latest).toEqual([]);
  await act(async () => { resolveLoad([]); await Promise.resolve(); });
  expect(latest).toHaveLength(1);
  expect(latest[0]).toMatchObject({ total: 4, resumeKey: k(1), nextKey: k(2), played: [] });

  // The threshold: the track counts and the resume point moves on.
  await act(async () => {
    await window.scrobbleManager.onTrackStart(tr(1));
    await window.scrobbleManager.onProgressUpdate(150);
  });
  expect(latest[0]).toMatchObject({ played: [k(1)], resumeKey: k(2) });

  expect(window.electron.store.set).not.toHaveBeenCalled();
  await act(async () => { jest.advanceTimersByTime(2500); });
  expect(saved.get(RECENT_CONTEXTS_KEY)).toEqual(latest);
  view.unmount();
});

test('a track that shows but is not playing (a restored queue) is not recorded', async () => {
  const view = mount({ currentTrack: tr(1), isPlaying: false, currentQueueRef: { current: [] } });
  await act(async () => { resolveLoad([]); await Promise.resolve(); });
  expect(latest).toEqual([]);
  view.update({ currentTrack: tr(1), isPlaying: true, currentQueueRef: { current: [] } });
  expect(latest).toHaveLength(1);
  // Pause and play again: still one start.
  view.update({ currentTrack: tr(1), isPlaying: false, currentQueueRef: { current: [] } });
  view.update({ currentTrack: tr(1), isPlaying: true, currentQueueRef: { current: [] } });
  expect(latest).toHaveLength(1);
  view.unmount();
});

test('the saved list is pruned as it loads, and a track outside a context changes nothing', async () => {
  const old = { key: 'playlist:p', context: { type: 'playlist', id: 'p' }, lastPlayedAt: 1, total: 3, played: [], resumeKey: 'x', nextKey: null };
  const view = mount({ currentTrack: { id: 'solo', artist: 'A', title: 'B' }, isPlaying: true, currentQueueRef: { current: [] } });
  await act(async () => { resolveLoad([old, 'junk']); await Promise.resolve(); });
  expect(latest).toEqual([]);
  view.unmount();
});

test('entries from elsewhere (albums from your listens, #1811) merge in after the load, once, and are saved', async () => {
  const at = Date.now();
  const incoming = [{
    key: 'album:hovvdy|hotbox', context: CTX, lastPlayedAt: at - 60000, total: 10,
    played: [k(1), k(2)], resumeKey: k(3), nextKey: k(4),
  }];
  const props = { currentTrack: null, isPlaying: false, currentQueueRef: { current: [] }, incoming };
  const view = mount(props);
  // Before the saved list loads it waits, then merges on top of it.
  expect(latest).toEqual([]);
  await act(async () => { resolveLoad([]); await Promise.resolve(); });
  expect(latest).toHaveLength(1);
  expect(latest[0]).toMatchObject({ played: [k(1), k(2)], resumeKey: k(3) });
  // The same list again (a re-render) merges nothing new.
  view.update({ ...props });
  expect(latest).toHaveLength(1);
  await act(async () => { jest.advanceTimersByTime(2500); });
  expect(saved.get(RECENT_CONTEXTS_KEY)).toEqual(latest);

  // Playing the album here then carries on from what the listens said.
  view.update({ ...props, currentTrack: tr(3), isPlaying: true, currentQueueRef: { current: [tr(4)] } });
  expect(latest[0]).toMatchObject({ resumeKey: k(3), total: 10 });
  expect(latest[0].played).toEqual([k(1), k(2)]);
  view.unmount();
});
