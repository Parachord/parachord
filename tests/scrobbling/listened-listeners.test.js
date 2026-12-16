/**
 * The scrobble threshold doubles as "this track counts as played" for the
 * record of unfinished playlists, albums and mixes (#1768). Listeners hear
 * it once per play, whether or not any scrobbler is on, and a listener that
 * throws doesn't stop the scrobble.
 */
const { ScrobbleManager } = require('../../scrobbler-loader');

beforeEach(() => {
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

const track = { id: 'spoon-inside-out', title: 'Inside Out', artist: 'Spoon', duration: 300 };

test('a listener hears the threshold once, with no scrobbler on', async () => {
  const mgr = new ScrobbleManager();
  const heard = jest.fn();
  mgr.addListenedListener(heard);
  await mgr.onTrackStart({ ...track });
  await mgr.onProgressUpdate(100);
  expect(heard).not.toHaveBeenCalled();
  await mgr.onProgressUpdate(151);
  await mgr.onProgressUpdate(200);
  expect(heard).toHaveBeenCalledTimes(1);
  expect(heard.mock.calls[0][0]).toMatchObject({ id: 'spoon-inside-out' });
});

test('a resumed listen that already counted is not heard again', async () => {
  const mgr = new ScrobbleManager();
  const heard = jest.fn();
  mgr.addListenedListener(heard);
  await mgr.onTrackStart({ ...track }, { continuesScrobbled: true });
  await mgr.onProgressUpdate(200);
  expect(heard).not.toHaveBeenCalled();
});

test('a listener that throws does not stop the scrobble; unsubscribing stops it hearing', async () => {
  const mgr = new ScrobbleManager();
  const plugin = { id: 'test', isEnabled: async () => true, updateNowPlaying: jest.fn(async () => {}), scrobble: jest.fn(async () => {}) };
  mgr.registerPlugin(plugin);
  const off = mgr.addListenedListener(() => { throw new Error('boom'); });
  await mgr.onTrackStart({ ...track });
  await mgr.onProgressUpdate(200);
  expect(plugin.scrobble).toHaveBeenCalledTimes(1);

  const heard = jest.fn();
  const off2 = mgr.addListenedListener(heard);
  off();
  off2();
  await mgr.onTrackStart({ ...track, id: 'other' });
  await mgr.onProgressUpdate(200);
  expect(heard).not.toHaveBeenCalled();
});
