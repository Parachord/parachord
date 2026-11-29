/**
 * A queued scrobble is sent again as soon as that service takes a new one.
 *
 * The failed-scrobble queue was retried only at launch (and when a plug-in
 * registered), so a play that failed on a network blip, or while a session
 * had ended, waited for the next restart: days, or never after 14. A
 * scrobble that goes through shows the service is reachable and the account
 * works, so the manager retries that service's queued scrobbles right after
 * it, and only that service's.
 *
 * Drives the real ScrobbleManager (scrobbler-loader.js) with a fake store.
 */
const { ScrobbleManager } = require('../../scrobbler-loader');

let stored;
beforeEach(() => {
  stored = {};
  global.window = { electron: { store: {
    get: jest.fn(async (k) => (k in stored ? JSON.parse(JSON.stringify(stored[k])) : undefined)),
    set: jest.fn(async (k, v) => { stored[k] = JSON.parse(JSON.stringify(v)); }),
  } } };
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => { delete global.window; jest.restoreAllMocks(); });

const plugin = (id, scrobble = jest.fn(async () => true)) => ({ id, isEnabled: async () => true, updateNowPlaying: jest.fn(async () => true), scrobble });
const track = (title) => ({ id: title.toLowerCase(), title, artist: 'Wintersleep', album: 'Untitled', duration: 200 });
const queued = (pluginId, title, at) => ({ pluginId, track: { title, artist: 'Wintersleep', album: 'Untitled', duration: 200 }, timestamp: at, error: 'fetch failed', attempts: 1, queuedAt: Date.now() });

async function play(mgr, t) {
  await mgr.onTrackStart(t);
  await mgr.onProgressUpdate(150); // past half of 200 s
  await mgr._queueChain; // the retry it started, if any
}

test('a scrobble that goes through sends that service\'s queued ones, oldest first, and empties them from the queue', async () => {
  const lb = plugin('listenbrainz');
  const mgr = new ScrobbleManager();
  mgr.registerPlugin(lb);
  stored['scrobble-failed-queue'] = [queued('listenbrainz', 'Archaeologists', 1000), queued('listenbrainz', 'Oslo', 2000)];
  await play(mgr, track('Weighty Ghost'));
  expect(lb.scrobble.mock.calls.map(([t, at]) => [t.title, at])).toEqual([
    ['Weighty Ghost', expect.any(Number)],
    ['Archaeologists', 1000],
    ['Oslo', 2000],
  ]);
  expect(stored['scrobble-failed-queue']).toEqual([]);
});

test('only the service that took it: another service\'s queued scrobbles wait', async () => {
  const lb = plugin('listenbrainz');
  const lastfm = plugin('lastfm', jest.fn(async () => { throw new Error('Last.fm API error 11: Service Offline'); }));
  const mgr = new ScrobbleManager();
  mgr.registerPlugin(lb);
  mgr.registerPlugin(lastfm);
  stored['scrobble-failed-queue'] = [queued('lastfm', 'Ellen', 500), queued('listenbrainz', 'Archaeologists', 1000)];
  await play(mgr, track('Weighty Ghost'));
  // ListenBrainz took it, so its queued one went; Last.fm failed, so nothing of its was retried.
  expect(lb.scrobble.mock.calls.map(([t]) => t.title)).toEqual(['Weighty Ghost', 'Archaeologists']);
  expect(lastfm.scrobble.mock.calls.map(([t]) => t.title)).toEqual(['Weighty Ghost']);
  const left = stored['scrobble-failed-queue'].map((i) => [i.pluginId, i.track.title]);
  expect(left).toEqual(expect.arrayContaining([['lastfm', 'Ellen'], ['lastfm', 'Weighty Ghost']]));
  expect(left).not.toContainEqual(['listenbrainz', 'Archaeologists']);
});

test('nothing queued for that service: no retry pass at all', async () => {
  const lb = plugin('listenbrainz');
  const mgr = new ScrobbleManager();
  mgr.registerPlugin(lb);
  await play(mgr, track('Weighty Ghost'));
  expect(lb.scrobble).toHaveBeenCalledTimes(1);
  expect(window.electron.store.set).not.toHaveBeenCalled();
});

test('a retried one that fails again stays queued with one more attempt, and the new play still counts', async () => {
  let n = 0;
  const lb = plugin('listenbrainz', jest.fn(async () => { n += 1; if (n === 2) throw new Error('fetch failed'); return true; }));
  const mgr = new ScrobbleManager();
  mgr.registerPlugin(lb);
  stored['scrobble-failed-queue'] = [queued('listenbrainz', 'Archaeologists', 1000)];
  await play(mgr, track('Weighty Ghost'));
  expect(stored['scrobble-failed-queue']).toEqual([expect.objectContaining({ pluginId: 'listenbrainz', attempts: 2 })]);
});
