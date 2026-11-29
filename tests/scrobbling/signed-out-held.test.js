/**
 * A play to a scrobbler the service signed out is kept, and sent after the
 * next sign-in (#1698, mobile parity with Parachord/parachord-mobile#718).
 *
 * When a service ends a session the scrobbler clears it, turns itself off and
 * records why (`authError`). submitScrobble asked only the scrobblers that
 * were on, so every play until the person signed in again was lost. Now a
 * scrobbler off because of an `authError` gets each play queued (held: the
 * retry pass keeps a scrobbler that's off without counting an attempt), and
 * signing in again, or switching scrobbling back on, sends them. One the
 * person switched off themselves still gets nothing.
 */
const fs = require('fs');
const path = require('path');
const { ScrobbleManager, ListenBrainzScrobbler } = require('../../scrobbler-loader');

let stored;
beforeEach(() => {
  stored = {};
  global.window = {
    electron: { store: {
      get: jest.fn(async (k) => (k in stored ? JSON.parse(JSON.stringify(stored[k])) : undefined)),
      set: jest.fn(async (k, v) => { stored[k] = JSON.parse(JSON.stringify(v)); }),
      delete: jest.fn(async (k) => { delete stored[k]; }),
    } },
    dispatchEvent: () => true,
  };
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => { delete global.window; jest.restoreAllMocks(); });

const track = { id: 'archaeologists', title: 'Archaeologists', artist: 'Wintersleep', album: 'Untitled', duration: 200 };
const scrobbler = (id, { on = true, signedOutByService = false } = {}) => ({
  id,
  isEnabled: async () => on,
  signedOutByService: async () => signedOutByService,
  updateNowPlaying: jest.fn(async () => true),
  scrobble: jest.fn(async () => true),
});
async function play(mgr) {
  await mgr.onTrackStart(track);
  await mgr.onProgressUpdate(150);
  await mgr._queueChain;
}
const queued = () => (stored['scrobble-failed-queue'] || []).map((i) => [i.pluginId, i.track.title]);

test('a scrobbler the service signed out gets the play queued, without being called', async () => {
  const lastfm = scrobbler('lastfm', { on: false, signedOutByService: true });
  const lb = scrobbler('listenbrainz');
  const mgr = new ScrobbleManager();
  mgr.registerPlugin(lastfm);
  mgr.registerPlugin(lb);
  await play(mgr);
  expect(lastfm.scrobble).not.toHaveBeenCalled();
  expect(lastfm.updateNowPlaying).not.toHaveBeenCalled();
  expect(lb.scrobble).toHaveBeenCalledTimes(1);
  expect(queued()).toEqual([['lastfm', 'Archaeologists']]);
});

test('one the person switched off themselves gets nothing', async () => {
  const lastfm = scrobbler('lastfm', { on: false, signedOutByService: false });
  const mgr = new ScrobbleManager();
  mgr.registerPlugin(lastfm);
  await play(mgr);
  expect(lastfm.scrobble).not.toHaveBeenCalled();
  expect(queued()).toEqual([]);
});

test('held items stay held, with no attempt counted, while it\'s still signed out', async () => {
  const lastfm = scrobbler('lastfm', { on: false, signedOutByService: true });
  const mgr = new ScrobbleManager();
  mgr.registerPlugin(lastfm);
  await play(mgr);
  await mgr.retryFailedScrobbles('lastfm');
  expect(lastfm.scrobble).not.toHaveBeenCalled();
  expect(stored['scrobble-failed-queue']).toEqual([expect.objectContaining({ pluginId: 'lastfm', attempts: 1 })]);
});

describe('signing in again sends what was held', () => {
  test('signedOutByService reads the scrobbler\'s own config', async () => {
    const lb = new ListenBrainzScrobbler();
    stored['scrobbler-config-listenbrainz'] = { enabled: false, userToken: null, authError: 'Invalid token' };
    expect(await lb.signedOutByService()).toBe(true);
    stored['scrobbler-config-listenbrainz'] = { enabled: false, userToken: 't', username: 'u' }; // switched off by the person
    expect(await lb.signedOutByService()).toBe(false);
    stored['scrobbler-config-listenbrainz'] = { enabled: true, userToken: 't' };
    expect(await lb.signedOutByService()).toBe(false);
    // The switch flipped on after the sign-out, still no session: still held.
    stored['scrobbler-config-listenbrainz'] = { enabled: true, userToken: null, authError: 'Invalid token' };
    expect(await lb.signedOutByService()).toBe(true);
  });

  test('a config that turns it on retries its queue; one that leaves it off doesn\'t', async () => {
    const retry = jest.fn(async () => {});
    window.scrobbleManager = { retryFailedScrobbles: retry };
    const lb = new ListenBrainzScrobbler();
    stored['scrobbler-config-listenbrainz'] = { enabled: false, userToken: null, authError: 'Invalid token' };
    await lb.setConfig({ enabled: true, userToken: 't', username: 'u', connectedAt: 1 }); // the sign-in
    expect(retry).toHaveBeenCalledWith('listenbrainz');
    retry.mockClear();
    await lb.setConfig({ enabled: true, userToken: 't', username: 'u', connectedAt: 1, extra: 1 }); // already on
    await lb.setConfig({ enabled: false, userToken: null, authError: 'x' }); // signed out
    expect(retry).not.toHaveBeenCalled();
  });
});

test('the notice says the plays are saved', () => {
  const app = fs.readFileSync(path.join(__dirname, '../../src/renderer/app.js'), 'utf8');
  expect(app).toContain('`${name} signed you out. Sign in again to keep scrobbling. Your scrobbles are saved.`');
});
