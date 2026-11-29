/**
 * Nothing is resolved before the plug-ins have loaded.
 *
 * At launch the restored queue (and an open playlist) asks for its tracks
 * before any music plug-in is loaded. resolveTrack then asked no service,
 * saved an empty answer and wrote an empty entry for the row, and the
 * scheduler marked the track resolved, so it was never asked again that
 * session: a block of rows with no sources at all, a Spotify playlist's own
 * Spotify match included, until the playlist was reopened (2026-11-29, seen
 * live: entries saved with `sources: {}` three seconds after launch).
 *
 * The scheduler now takes work while it isn't ready but starts none; the app
 * makes it ready once the plug-ins have loaded, and what was queued runs then.
 */
const fs = require('fs');
const path = require('path');
const { ResolutionScheduler } = require('../../resolution-scheduler.js');

const flush = () => new Promise((r) => setTimeout(r, 0));
const visible = (...keys) => keys.map((key) => ({ key, data: { track: { id: key, title: key, artist: 'A' } } }));

test('not ready: tracks are queued but none is resolved, and no idle pass runs', async () => {
  const s = new ResolutionScheduler();
  const resolve = jest.fn(async () => {});
  const idle = jest.fn();
  s.setResolveCallback(resolve);
  s.setReady(false);
  s.setOnIdleCallback(idle);
  s.registerContext('queue', 'queue');
  s.updateVisibility('queue', visible('a', 'b', 'c'));
  await flush();
  expect(resolve).not.toHaveBeenCalled();
  expect(s.getPendingCount()).toBe(3);
  expect(s.hasResolved('a')).toBe(false);
  expect(idle).not.toHaveBeenCalled();
});

test('ready: what was queued runs then, and is marked resolved', async () => {
  const s = new ResolutionScheduler();
  const resolve = jest.fn(async () => {});
  s.setResolveCallback(resolve);
  s.setReady(false);
  s.registerContext('queue', 'queue');
  s.updateVisibility('queue', visible('a', 'b'));
  s.setReady(true);
  await new Promise((r) => setTimeout(r, 400)); // it pauses 150 ms between tracks
  expect(resolve.mock.calls.map(([d]) => d.track.id)).toEqual(['a', 'b']);
  expect(s.hasResolved('a') && s.hasResolved('b')).toBe(true);
  expect(s.getPendingCount()).toBe(0);
});

test('while not ready, a row that scrolls away still leaves the queue', async () => {
  const s = new ResolutionScheduler();
  s.setResolveCallback(jest.fn(async () => {}));
  s.setReady(false);
  s.registerContext('page', 'page');
  s.updateVisibility('page', visible('a', 'b'));
  s.updateVisibility('page', visible('b'));
  expect(s.hasPending('a')).toBe(false);
  expect(s.hasPending('b')).toBe(true);
});

test('a scheduler is ready unless told otherwise (every other user is unchanged)', async () => {
  const s = new ResolutionScheduler();
  const resolve = jest.fn(async () => {});
  s.setResolveCallback(resolve);
  s.registerContext('queue', 'queue');
  s.updateVisibility('queue', visible('a'));
  for (let i = 0; i < 3; i++) await flush();
  expect(resolve).toHaveBeenCalledTimes(1);
});

test('the app holds its scheduler until the plug-ins have loaded', () => {
  const app = fs.readFileSync(path.join(__dirname, '../../src/renderer/app.js'), 'utf8');
  expect(app).toMatch(/resolutionSchedulerRef\.current = new window\.ResolutionScheduler\(\);\s*resolutionSchedulerRef\.current\.setReady\(false\);/);
  expect(app).toContain('if (loadedResolvers.length > 0) resolutionScheduler.setReady(true);');
  expect(app).toContain('resolversInitRef.current.then(() => resolutionScheduler.setReady(true));');
});
