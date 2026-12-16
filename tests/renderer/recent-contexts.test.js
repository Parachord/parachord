const {
  contextKey, noteTrackStart, noteTrackPlayed, unfinishedContexts, pruneRecentContexts,
  resumeTracks, findRecentContext, MAX_ENTRIES, MAX_AGE_MS,
} = require('../../src/renderer/lib/recent-contexts');

const NOW = 1_800_000_000_000;
const t = (n, extra = {}) => ({ id: `t${n}`, artist: 'A', title: `Song ${n}`, album: 'Al', ...extra });
const PL = { type: 'playlist', id: 'p1', name: 'Daily Brew' };
const ALBUM = { type: 'album', name: 'Al', artist: 'A' };

// Plays tracks 1..n of a 10-track context in order: each starts, then counts.
function playThrough(list, context, upto, total = 10, now = NOW) {
  for (let i = 1; i <= upto; i += 1) {
    const upcoming = [];
    for (let j = i + 1; j <= total; j += 1) upcoming.push(t(j));
    list = noteTrackStart(list, { context, track: t(i), upcoming }, now + i);
    list = noteTrackPlayed(list, { context, track: t(i) }, now + i);
  }
  return list;
}

describe('contextKey', () => {
  test('a playlist with an id is keyed by its id, without one by its name', () => {
    expect(contextKey(PL)).toBe('playlist:p1');
    expect(contextKey({ type: 'playlist', name: 'Daily  Brew ' })).toBe('playlist-name:daily brew');
  });
  test('an album is keyed by artist and title, whatever page played it', () => {
    const a = contextKey({ type: 'album', id: 'mbid-1', name: 'Al', artist: 'A' });
    const b = contextKey({ type: 'album', name: 'Al', artist: 'A' });
    expect(a).toBe(b);
  });
  test('an album context without an artist takes the track\'s', () => {
    expect(contextKey({ type: 'album', name: 'Al', id: 'x' }, t(1))).toBe(contextKey(ALBUM));
  });
  test('a mix is keyed by its link', () => {
    expect(contextKey({ type: 'mix', id: 'https://x/jams', name: 'Jams' })).toBe('mix:https://x/jams');
  });
  test('other contexts are not recorded', () => {
    for (const type of ['artist', 'search', 'loves', 'recommendations', 'aiChat', 'listenAlong']) {
      expect(contextKey({ type, name: 'x' })).toBeNull();
    }
    expect(contextKey(null)).toBeNull();
    expect(contextKey({ type: 'playlist' })).toBeNull();
  });
});

describe('recording a context', () => {
  test('a start records the context, its size and where to resume', () => {
    const list = noteTrackStart([], { context: PL, track: t(1), upcoming: [t(2), t(3)] }, NOW);
    expect(list).toEqual([expect.objectContaining({
      key: 'playlist:p1', context: PL, lastPlayedAt: NOW, total: 3, played: [], resumeKey: 't1', nextKey: 't2',
    })]);
  });

  test('a track counts once played, and the resume point moves past it', () => {
    let list = noteTrackStart([], { context: PL, track: t(1), upcoming: [t(2), t(3)] }, NOW);
    list = noteTrackPlayed(list, { context: PL, track: t(1) }, NOW + 1);
    expect(list[0].played).toEqual(['t1']);
    expect(list[0].resumeKey).toBe('t2');
  });

  test('a track started but not played is where Play resumes', () => {
    let list = playThrough([], PL, 3);
    list = noteTrackStart(list, { context: PL, track: t(4), upcoming: [t(5)] }, NOW + 10);
    expect(list[0].resumeKey).toBe('t4');
    expect(list[0].played).toEqual(['t1', 't2', 't3']);
  });

  test('a resumed context keeps the size it was first played at', () => {
    let list = playThrough([], PL, 3);
    list = noteTrackStart(list, { context: PL, track: t(4), upcoming: [t(5), t(6)] }, NOW + 10);
    expect(list[0].total).toBe(10);
  });

  test('a track played twice counts once', () => {
    let list = playThrough([], PL, 1);
    list = noteTrackStart(list, { context: PL, track: t(1), upcoming: [t(2)] }, NOW + 5);
    list = noteTrackPlayed(list, { context: PL, track: t(1) }, NOW + 6);
    expect(list[0].played).toEqual(['t1']);
  });

  test('a played track with no start recorded is ignored', () => {
    expect(noteTrackPlayed([], { context: PL, track: t(1) }, NOW)).toEqual([]);
  });

  test('the newest context is first', () => {
    let list = playThrough([], PL, 1);
    list = noteTrackStart(list, { context: ALBUM, track: t(1), upcoming: [t(2)] }, NOW + 50);
    expect(list.map(e => e.key)).toEqual([contextKey(ALBUM), 'playlist:p1']);
    list = noteTrackStart(list, { context: PL, track: t(2), upcoming: [] }, NOW + 60);
    expect(list.map(e => e.key)).toEqual(['playlist:p1', contextKey(ALBUM)]);
  });

  test('tracks outside a recorded context change nothing', () => {
    const list = playThrough([], PL, 1);
    expect(noteTrackStart(list, { context: { type: 'artist', name: 'A' }, track: t(9), upcoming: [] }, NOW)).toBe(list);
    expect(noteTrackStart(list, { context: null, track: t(9), upcoming: [] }, NOW)).toBe(list);
  });
});

describe('finishing a context', () => {
  test('playing its last track finishes it', () => {
    expect(playThrough([], PL, 10)).toEqual([]);
  });

  test('playing 90% of it finishes it, which covers shuffle', () => {
    // Nine of ten played in a shuffled order, the last one queued still ahead.
    let list = [];
    const order = [3, 7, 1, 9, 2, 10, 5, 4, 8];
    order.forEach((n, i) => {
      const upcoming = [...order.slice(i + 1), 6].map(x => t(x));
      list = noteTrackStart(list, { context: PL, track: t(n), upcoming }, NOW + i);
      list = noteTrackPlayed(list, { context: PL, track: t(n) }, NOW + i);
    });
    expect(list).toEqual([]);
  });

  test('a context with no track played yet is not offered', () => {
    const list = noteTrackStart([], { context: PL, track: t(1), upcoming: [t(2), t(3)] }, NOW);
    expect(unfinishedContexts(list, NOW + 1)).toEqual([]);
    expect(unfinishedContexts(noteTrackPlayed(list, { context: PL, track: t(1) }, NOW + 2), NOW + 3)).toHaveLength(1);
  });

  test('a context one short of 90% stays', () => {
    expect(unfinishedContexts(playThrough([], PL, 8), NOW + 100)).toHaveLength(1);
  });
});

describe('limits', () => {
  test(`keeps the ${MAX_ENTRIES} newest`, () => {
    let list = [];
    for (let i = 0; i < MAX_ENTRIES + 5; i += 1) {
      list = noteTrackStart(list, { context: { type: 'playlist', id: `p${i}`, name: `P${i}` }, track: t(1), upcoming: [t(2)] }, NOW + i);
    }
    expect(list).toHaveLength(MAX_ENTRIES);
    expect(list[0].key).toBe(`playlist:p${MAX_ENTRIES + 4}`);
  });

  test('drops what is older than 14 days', () => {
    expect(MAX_AGE_MS).toBe(14 * 86400000);
    const list = playThrough([], PL, 2, 10, NOW);
    expect(unfinishedContexts(list, NOW + MAX_AGE_MS - 1000)).toHaveLength(1);
    expect(unfinishedContexts(list, NOW + MAX_AGE_MS + 1000)).toHaveLength(0);
    expect(pruneRecentContexts(list, NOW + MAX_AGE_MS + 1000)).toEqual([]);
  });

  test('a saved list that is not a list, or holds junk, reads as empty', () => {
    expect(pruneRecentContexts(null, NOW)).toEqual([]);
    expect(pruneRecentContexts({ a: 1 }, NOW)).toEqual([]);
    expect(pruneRecentContexts([null, { key: 'x' }, 7], NOW)).toEqual([]);
  });
});

describe('findRecentContext', () => {
  test('finds an unfinished context by the context Home plays it with', () => {
    const list = playThrough([], ALBUM, 2);
    expect(findRecentContext(list, { type: 'album', name: 'al', artist: 'a' }, NOW + 10)).toEqual(list[0]);
    expect(findRecentContext(list, PL, NOW + 10)).toBeNull();
  });
});

describe('resumeTracks', () => {
  const tracks = [1, 2, 3, 4, 5, 6].map(n => t(n));

  test('in order, Play starts at the resume point', () => {
    const entry = { resumeKey: 't4', played: ['t1', 't2', 't3'] };
    expect(resumeTracks(tracks, entry, { shuffle: false }).map(x => x.id)).toEqual(['t4', 't5', 't6']);
  });

  test('a resume point that has gone plays the whole list', () => {
    const entry = { resumeKey: 'gone', played: ['t1'] };
    expect(resumeTracks(tracks, entry, { shuffle: false })).toEqual(tracks);
  });

  test('with shuffle on, Play takes every track not yet played', () => {
    const entry = { resumeKey: 't5', played: ['t1', 't4', 't6'] };
    expect(resumeTracks(tracks, entry, { shuffle: true }).map(x => x.id)).toEqual(['t2', 't3', 't5']);
  });

  test('a match by artist and title when the track has no id', () => {
    const noIds = tracks.map(({ id, ...rest }) => rest);
    const entry = { resumeKey: 'a|song 3|al', played: [] };
    expect(resumeTracks(noIds, entry, { shuffle: false })).toHaveLength(4);
  });

  test('nothing to resume plays the list as it is', () => {
    expect(resumeTracks(tracks, null, { shuffle: false })).toBe(tracks);
  });
});
