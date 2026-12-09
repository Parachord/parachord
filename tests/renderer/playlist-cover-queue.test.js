/**
 * The playlist cover queue (blank covers on Home): cached covers go on screen
 * in one write, and missing ones are fetched freshest first, so hosted XSPF
 * playlists at the end of local_playlists don't wait behind every other
 * playlist. The effect in app.js runs one loop at a time.
 */
const fs = require('fs');
const path = require('path');
const q = require('../../src/renderer/lib/playlist-cover-queue');

const app = fs.readFileSync(path.join(__dirname, '../../src/renderer/app.js'), 'utf8');

describe('cachedCoversToSeed', () => {
  const playlists = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
  test('every cached set not yet in state, in one patch', () => {
    const cache = { a: { covers: ['1'] }, b: { covers: ['2', '3', '4', '5'] }, c: { covers: [] } };
    expect(q.cachedCoversToSeed(playlists, cache, { b: ['x'] })).toEqual({ a: ['1'] });
  });
  test('null when nothing to add', () => {
    expect(q.cachedCoversToSeed(playlists, {}, {})).toBeNull();
    expect(q.cachedCoversToSeed([], { a: { covers: ['1'] } }, {})).toBeNull();
  });
});

describe('coverFetchOrder', () => {
  // Storage order puts the hosted playlist last; it changed most recently.
  const old = { id: 'old', lastModified: 100, tracks: [{}] };
  const mid = { id: 'mid', tracksChangedAt: 500, lastModified: 900, tracks: [{}] };
  const hosted = { id: 'hosted', tracksChangedAt: 1000, tracks: [{}], source: 'hosted-xspf' };
  test('freshest first, by the same freshness Home uses', () => {
    expect(q.coverFetchOrder([old, mid, hosted], {}, new Set()).map((p) => p.id)).toEqual(['hosted', 'mid', 'old']);
  });
  test('a full cached mosaic is skipped; a partial one is fetched', () => {
    const cache = { hosted: { covers: ['1', '2', '3', '4'] }, mid: { covers: ['1'] } };
    expect(q.coverFetchOrder([old, mid, hosted], cache, new Set()).map((p) => p.id)).toEqual(['mid', 'old']);
  });
  test('a playlist tried for its current tracks is skipped until they change', () => {
    const tried = new Set([q.coverAttemptKey(hosted)]);
    expect(q.coverFetchOrder([old, hosted], {}, tried).map((p) => p.id)).toEqual(['old']);
    const changed = { ...hosted, tracksChangedAt: 2000 };
    expect(q.coverFetchOrder([old, changed], {}, tried).map((p) => p.id)).toEqual(['hosted', 'old']);
  });
});

describe('app.js cover effect (source pins)', () => {
  const start = app.indexOf('const playlistCoverLoopRef = useRef(');
  const effect = app.slice(start, app.indexOf('}, [activeView, playlists]);', start));
  test('seeds the cache into state before the network loop', () => {
    expect(start).toBeGreaterThan(-1);
    const seed = effect.indexOf('cachedCoversToSeed(playlists, playlistCoverCache.current, allPlaylistCovers)');
    expect(seed).toBeGreaterThan(-1);
    expect(seed).toBeLessThan(effect.indexOf('await getPlaylistCovers('));
  });
  test('fetches in coverFetchOrder from the latest playlists', () => {
    expect(effect).toContain('coverFetchOrder(playlistsRef.current, playlistCoverCache.current, loop.tried)');
  });
  test('one loop at a time: a running loop is told to start over, not joined by a second', () => {
    expect(effect).toMatch(/if \(loop\.running\) \{\s*loop\.again = true;\s*return;\s*\}/);
    expect(effect).toMatch(/finally \{\s*loop\.running = false;/);
  });
  test('the old storage-order walk is gone', () => {
    expect(app).not.toContain('for (const playlist of playlists) {\n        // Skip if we already have covers for this playlist');
  });
});

// Daily Brew (2026-11-30): a pull rebuilt its tracks every day, but its full
// mosaic was cached for 30 days by id alone, so the cards kept yesterday's
// covers. A mosaic built before the tracks last changed is stale.
describe('a mosaic built before the tracks changed is fetched again', () => {
  const { coverIsStale } = require('../../src/renderer/lib/playlist-cover-queue');
  const full = (timestamp) => ({ covers: ['a', 'b', 'c', 'd'], timestamp });

  test('coverIsStale: older than the tracks is stale; newer, or no stamp, is not', () => {
    expect(coverIsStale(full(100), { tracksChangedAt: 200 })).toBe(true);
    expect(coverIsStale(full(300), { tracksChangedAt: 200 })).toBe(false);
    expect(coverIsStale(full(100), {})).toBe(false);
    expect(coverIsStale(null, { tracksChangedAt: 200 })).toBe(false);
    expect(coverIsStale({ covers: ['a'] }, { tracksChangedAt: 200 })).toBe(false); // no build time: unknown, kept
  });

  test('coverFetchOrder takes a full mosaic again once its tracks changed', () => {
    const playlists = [
      { id: 'daily', tracks: [{}], tracksChangedAt: 200 },
      { id: 'steady', tracks: [{}], tracksChangedAt: 50 },
    ];
    const cache = { daily: full(100), steady: full(100) };
    expect(q.coverFetchOrder(playlists, cache, new Set()).map(p => p.id)).toEqual(['daily']);
  });
});

// Daily Brew blank on Home (2026-12-09): savePlaylistToStore dropped the
// playlist's mosaic from the cache and from state on every save, not only
// when its tracks changed. A save that only records sync state (its mirrors,
// a rename) keeps tracksChangedAt, so the loop's attempt key was already in
// `tried` and the mosaic was never asked for again: the card stayed blank for
// the rest of the session. A track change needs no delete: it moves
// tracksChangedAt, which makes the cached mosaic stale (coverIsStale) and the
// attempt key new, and the old mosaic stays up until the new one arrives.
describe('saving a playlist keeps its mosaic', () => {
  const start = app.indexOf('const savePlaylistToStore = async (playlist) => {');
  const save = app.slice(start, app.indexOf('\n  };\n', start));

  test('savePlaylistToStore does not delete the cached or shown mosaic', () => {
    expect(start).toBeGreaterThan(-1);
    expect(save).not.toMatch(/delete playlistCoverCache\.current\[/);
    expect(save).not.toContain('setAllPlaylistCovers');
  });

  test('a metadata-only save keeps the attempt key, so a deleted mosaic would never come back', () => {
    const before = { id: 'daily', tracks: [{}, {}], tracksChangedAt: 200, lastModified: 200 };
    const afterMirrorSave = { ...before, lastModified: 900, syncedTo: { applemusic: {} } };
    expect(q.coverAttemptKey(afterMirrorSave)).toBe(q.coverAttemptKey(before));
  });

  test('a track change makes the cached mosaic stale and the attempt key new', () => {
    const before = { id: 'daily', tracks: [{}, {}], tracksChangedAt: 200 };
    const cache = { daily: { covers: ['a', 'b', 'c', 'd'], timestamp: 300 } };
    const tried = new Set([q.coverAttemptKey(before)]);
    expect(q.coverFetchOrder([before], cache, tried)).toEqual([]);
    const changed = { ...before, tracksChangedAt: 400 };
    expect(q.coverFetchOrder([changed], cache, tried).map((p) => p.id)).toEqual(['daily']);
  });
});
