/**
 * #1808: a track that comes with a service's own id (an Apple Music
 * playlist's appleMusicId, Spotify's uri and id) shows that service at once.
 * The ids and what a lookup has found so far decide only what the row draws;
 * what plays still waits for every service and follows the user's order.
 */
const fs = require('fs');
const path = require('path');
const { knownSources } = require('../../src/renderer/lib/known-sources');
const { visibleSources, sourceRowState } = require('../../src/renderer/lib/visible-sources');

const order = ['spotify', 'bandcamp', 'applemusic'];
const opts = { trackSources: {}, playbackResolvers: order, resolverOrder: order };
const ids = (list) => list.map((s) => s.resolverId);
const track = { id: 't1', title: 'Song', artist: 'Artist', album: 'Album', duration: 200, sources: {}, appleMusicId: '123' };

describe('knownSources', () => {
  test('an Apple Music id is a source at full confidence', () => {
    expect(knownSources(track)).toEqual({ applemusic: {
      id: 'applemusic-123', title: 'Song', artist: 'Artist', album: 'Album', duration: 200,
      appleMusicId: '123', appleMusicUrl: null, albumArt: undefined, confidence: 1,
    } });
  });
  test('Spotify needs both its uri and its id, as the lookup does', () => {
    expect(knownSources({ title: 'S', artist: 'A', spotifyId: 'x' })).toEqual({});
    expect(knownSources({ title: 'S', artist: 'A', spotifyId: 'x', spotifyUri: 'spotify:track:x' }).spotify)
      .toMatchObject({ id: 'spotify-x', spotifyId: 'x', spotifyUri: 'spotify:track:x', confidence: 1 });
  });
  test('no ids, no track: nothing', () => {
    expect(knownSources({ title: 'S' })).toEqual({});
    expect(knownSources(null)).toEqual({});
  });
});

describe('what a row draws', () => {
  test('nothing back yet: the known match, not the shimmer', () => {
    const { shown, state } = sourceRowState(track, opts);
    expect(state).toBe('playable');
    expect(ids(shown)).toEqual(['applemusic']);
    expect(shown[0].dim).toBe(false);
  });
  test('only a service this account can play from', () => {
    expect(sourceRowState(track, { ...opts, playbackResolvers: ['spotify'] })).toEqual({ shown: [], state: 'resolving' });
  });
  test('the lookup has the last word: an id it turned down does not come back', () => {
    expect(ids(visibleSources(track, { ...opts, trackSources: { t1: { bandcamp: { confidence: 0.95 } } } }))).toEqual(['bandcamp']);
    expect(sourceRowState(track, { ...opts, trackSources: { t1: { __noMatchAll: true } } }).state).toBe('unplayable');
    // A bad match taken off the row leaves an empty entry.
    expect(visibleSources(track, { ...opts, trackSources: { t1: {} } })).toEqual([]);
  });
  test('while other services are asked, what has been found so far shows', () => {
    const looking = { t1: { count: 2, found: { applemusic: { confidence: 1 }, spotify: { confidence: 0.95 }, bandcamp: { noMatch: true } } } };
    expect(ids(visibleSources(track, { ...opts, looking }))).toEqual(['spotify', 'applemusic']);
  });
  test('a miss found so far takes nothing off the row', () => {
    const saved = { id: 't1', sources: { bandcamp: { confidence: 0.95 } } };
    expect(ids(visibleSources(saved, { ...opts, looking: { t1: { count: 1, found: { bandcamp: { noMatch: true } } } } }))).toEqual(['bandcamp']);
  });
  test('still looking with nothing found keeps the shimmer', () => {
    const plain = { id: 't1', sources: {} };
    expect(sourceRowState(plain, { ...opts, looking: { t1: { count: 2, found: { bandcamp: { noMatch: true } } } } }).state).toBe('resolving');
  });
});

describe('resolveTrack', () => {
  const app = fs.readFileSync(path.join(__dirname, '../../src/renderer/app.js'), 'utf8');
  const at = app.indexOf('if (!cacheValid && hasValidPersistedSources && missingResolvers.length > 0)');
  const branch = app.slice(at, app.indexOf('if (askAgainOnly) {', at));
  const waiting = branch.slice(0, branch.indexOf('if (signal?.aborted) return;\n\n      // Filter noMatch'));

  test('shows the saved matches before asking, and each answer as it lands', () => {
    expect(waiting).toContain('await whileLooking(trackKey, missingResolverInstances.length, Promise.all(resolverPromises), sources);');
    expect(waiting).toContain('noteFound(trackKey, missingResolverInstances.length, sources);');
  });
  test('never through trackSources, which a play reads', () => {
    expect(waiting).not.toContain('queueTrackSources(');
  });
  test('the sources land in the same render the "still looking" mark goes', () => {
    const mark = app.slice(app.indexOf('const markLooking ='), app.indexOf('const whileLooking ='));
    expect(mark.indexOf('flushTrackSources()')).toBeGreaterThan(0);
    expect(mark.indexOf('flushTrackSources()')).toBeLessThan(mark.indexOf('setLookingSources('));
  });
});
