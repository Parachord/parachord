// Albums in progress worked out from recent listens (#1811): which runs of
// listens count, which need a track list, and the record entry each makes.

const {
  albumRunsFromListens, runsToLookUp, albumEntryFromListens, titleKey,
} = require('../../src/renderer/lib/listened-albums');
const {
  trackKey, contextKey, mergeRecentContexts, unfinishedContexts, noteTrackStart, noteTrackPlayed, MAX_AGE_MS,
} = require('../../src/renderer/lib/recent-contexts');

const NOW = 1_800_000_000_000;
const MIN = 60_000;
const ALBUM = 'Wavves';
const ARTIST = 'Wavves';
// The album's track list, as loadAlbumTrackList gives it.
const tracks = Array.from({ length: 10 }, (_, i) => ({
  title: `Song ${i + 1}`, artist: ARTIST, album: ALBUM, recordingId: `rec-${i + 1}`,
}));
const k = (n) => trackKey(tracks[n - 1]);
// A listen of track n, `ago` minutes ago.
const listen = (n, ago, extra = {}) => ({
  title: `Song ${n}`, artist: ARTIST, album: ALBUM, playedAt: NOW - ago * MIN, nowPlaying: false, ...extra,
});
const other = (title, ago, extra = {}) => ({
  title, artist: 'Blur', album: 'Parklife', playedAt: NOW - ago * MIN, nowPlaying: false, ...extra,
});

describe('albumRunsFromListens', () => {
  test('two or more listens in a row from one album are a run', () => {
    const runs = albumRunsFromListens([listen(3, 5), listen(2, 9), listen(1, 13), other('Girls & Boys', 20)], { now: NOW });
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({
      key: contextKey({ type: 'album', name: ALBUM, artist: ARTIST }),
      artist: ARTIST, album: ALBUM, lastPlayedAt: NOW - 5 * MIN, nowPlaying: null,
    });
    expect(runs[0].listens.map((l) => l.title)).toEqual(['Song 3', 'Song 2', 'Song 1']);
  });

  test('one listen is just a song, unless the album\'s next song is playing now', () => {
    expect(albumRunsFromListens([listen(1, 5), other('Girls & Boys', 9)], { now: NOW })).toEqual([]);
    const playing = { title: 'Song 2', artist: ARTIST, album: ALBUM, playedAt: null, nowPlaying: true };
    const withPlaying = albumRunsFromListens([listen(1, 5)], { nowPlaying: playing, now: NOW });
    expect(withPlaying).toHaveLength(1);
    expect(withPlaying[0]).toMatchObject({ nowPlaying: playing, lastPlayedAt: NOW });
    // Last.fm marks the playing song in its listens instead; merged listens
    // sort it last (its playedAt is null).
    const inList = albumRunsFromListens([listen(1, 5), playing], { now: NOW });
    expect(inList[0].nowPlaying).toBe(playing);
  });

  test('a song playing from another album doesn\'t count for this one', () => {
    const playing = { ...other('Girls & Boys', 0), playedAt: null, nowPlaying: true };
    expect(albumRunsFromListens([listen(1, 5)], { nowPlaying: playing, now: NOW })).toEqual([]);
  });

  test('the album title is compared normalized, and a guest on a track keeps the run', () => {
    const runs = albumRunsFromListens([
      listen(3, 5, { album: 'Wavves (Deluxe Edition)' }),
      listen(2, 9, { artist: 'Wavves feat. FIDLAR' }),
      listen(1, 13),
    ], { now: NOW });
    expect(runs).toHaveLength(1);
    expect(runs[0].listens).toHaveLength(3);
    expect(runs[0].artist).toBe(ARTIST);
  });

  test('another artist\'s album of the same title breaks the run', () => {
    const runs = albumRunsFromListens([listen(2, 5), listen(1, 9, { artist: 'Radiohead' })], { now: NOW });
    expect(runs).toEqual([]);
  });

  test('every album with a run, newest first, one run per album, at most `max`', () => {
    const runs = albumRunsFromListens([
      listen(4, 5), listen(3, 9),
      other('Girls & Boys', 13), other('Tracy Jacks', 17),
      listen(2, 21), listen(1, 25),
    ], { now: NOW });
    expect(runs.map((r) => r.album)).toEqual([ALBUM, 'Parklife']);
    expect(runs[0].listens).toHaveLength(2);
    expect(albumRunsFromListens([listen(4, 5), listen(3, 9), other('A', 13), other('B', 17)], { now: NOW, max: 1 }))
      .toHaveLength(1);
  });

  test('listens with no album, and those older than the record keeps, are left out', () => {
    expect(albumRunsFromListens([listen(2, 5, { album: undefined }), listen(1, 9, { album: undefined })], { now: NOW }))
      .toEqual([]);
    const old = MAX_AGE_MS / MIN + 10;
    expect(albumRunsFromListens([listen(2, old), listen(1, old + 4)], { now: NOW })).toEqual([]);
  });

  test('nothing or junk gives no runs', () => {
    expect(albumRunsFromListens(null, { now: NOW })).toEqual([]);
    expect(albumRunsFromListens([null, {}, { title: 'x' }], { now: NOW })).toEqual([]);
  });
});

describe('runsToLookUp', () => {
  const run = albumRunsFromListens([listen(2, 5), listen(1, 9)], { now: NOW })[0];
  test('a run the record doesn\'t know is looked up', () => {
    expect(runsToLookUp([run], [])).toEqual([run]);
  });
  test('a run the record already knows as recently (its own plays) is not', () => {
    expect(runsToLookUp([run], [{ key: run.key, lastPlayedAt: NOW - 4 * MIN }])).toEqual([]);
  });
  test('a run newer than the record\'s entry is', () => {
    expect(runsToLookUp([run], [{ key: run.key, lastPlayedAt: NOW - 60 * MIN }])).toEqual([run]);
  });
});

describe('albumEntryFromListens', () => {
  const runOf = (listens, nowPlaying = null) => albumRunsFromListens(listens, { nowPlaying, now: NOW })[0];

  test('the played songs, and the song after the newest one to resume at', () => {
    const entry = albumEntryFromListens(runOf([listen(3, 5), listen(2, 9), listen(1, 13)]), tracks, NOW);
    expect(entry).toEqual({
      key: contextKey({ type: 'album', name: ALBUM, artist: ARTIST }),
      context: { type: 'album', name: ALBUM, artist: ARTIST },
      lastPlayedAt: NOW - 5 * MIN,
      total: 10,
      played: [k(3), k(2), k(1)],
      resumeKey: k(4),
      nextKey: k(5),
    });
    expect(unfinishedContexts([entry], NOW)).toEqual([entry]);
  });

  test('the song playing now is the resume point', () => {
    const playing = { title: 'Song 3', artist: ARTIST, album: ALBUM, playedAt: null, nowPlaying: true };
    const entry = albumEntryFromListens(runOf([listen(2, 5)], playing), tracks, NOW);
    expect(entry).toMatchObject({ played: [k(2)], resumeKey: k(3), nextKey: k(4), lastPlayedAt: NOW });
  });

  test('a song playing from earlier on the album is ignored', () => {
    const playing = { title: 'Song 1', artist: ARTIST, album: ALBUM, playedAt: null, nowPlaying: true };
    expect(albumEntryFromListens(runOf([listen(2, 5)], playing), tracks, NOW)).toBeNull();
    const entry = albumEntryFromListens(runOf([listen(3, 5), listen(2, 9)], playing), tracks, NOW);
    expect(entry).toMatchObject({ resumeKey: k(4), lastPlayedAt: NOW - 5 * MIN });
  });

  test('skipped songs are fine: the resume point follows the newest one played', () => {
    const entry = albumEntryFromListens(runOf([listen(6, 5), listen(2, 9)]), tracks, NOW);
    expect(entry).toMatchObject({ played: [k(6), k(2)], resumeKey: k(7) });
  });

  test('an earlier time through the album is not counted', () => {
    // Monday: the whole album. Today: songs 1 and 2.
    const listens = [listen(2, 5), listen(1, 9)];
    for (let n = 10; n >= 1; n -= 1) listens.push(listen(n, 2000 + (10 - n) * 4));
    const entry = albumEntryFromListens(runOf(listens), tracks, NOW);
    expect(entry).toMatchObject({ played: [k(2), k(1)], resumeKey: k(3) });
    expect(unfinishedContexts([entry], NOW)).toHaveLength(1);
  });

  test('the album\'s last song played: finished, never offered to resume', () => {
    const entry = albumEntryFromListens(runOf([listen(10, 5), listen(9, 9)]), tracks, NOW);
    expect(entry).toMatchObject({ resumeKey: null, nextKey: null });
    expect(unfinishedContexts([entry], NOW)).toEqual([]);
  });

  test('a listen matches its track by recording id, else by title without a remaster label', () => {
    expect(titleKey('Song 4 - 2011 Remaster')).toBe(titleKey('Song 4'));
    expect(titleKey('Song 4 (feat. FIDLAR)')).toBe(titleKey('Song 4'));
    const entry = albumEntryFromListens(runOf([
      listen(5, 5, { title: 'Song 5 - Remastered 2009' }),
      listen(4, 9, { title: 'Renamed', mbid: 'rec-4' }),
    ]), tracks, NOW);
    expect(entry).toMatchObject({ played: [k(5), k(4)], resumeKey: k(6) });
  });

  test('a listen not on the track list is passed over; too few matches is no entry', () => {
    const entry = albumEntryFromListens(runOf([listen(3, 5), listen(99, 9), listen(2, 13)]), tracks, NOW);
    expect(entry).toMatchObject({ played: [k(3), k(2)] });
    expect(albumEntryFromListens(runOf([listen(98, 5), listen(99, 9)]), tracks, NOW)).toBeNull();
    expect(albumEntryFromListens(runOf([listen(2, 5), listen(1, 9)]), [], NOW)).toBeNull();
  });
});

describe('mergeRecentContexts', () => {
  const remote = (played, resume, ago, extra = {}) => ({
    key: contextKey({ type: 'album', name: ALBUM, artist: ARTIST }),
    context: { type: 'album', name: ALBUM, artist: ARTIST },
    lastPlayedAt: NOW - ago * MIN,
    total: 10,
    played: played.map(k),
    resumeKey: resume ? k(resume) : null,
    nextKey: resume ? k(resume + 1) : null,
    ...extra,
  });

  // This device played songs 1..n of the album (each started, then counted).
  const playedHere = (n, at) => {
    let list = [];
    const ctx = { type: 'album', name: ALBUM, artist: ARTIST };
    for (let i = 1; i <= n; i += 1) {
      list = noteTrackStart(list, { context: ctx, track: tracks[i - 1], upcoming: tracks.slice(i) }, at + i);
      list = noteTrackPlayed(list, { context: ctx, track: tracks[i - 1] }, at + i);
    }
    return list;
  };

  test('an entry the record doesn\'t have is added', () => {
    const inc = remote([1, 2], 3, 5);
    expect(mergeRecentContexts([], [inc], NOW)).toEqual([inc]);
  });

  test('the newer side gives the resume point; the played songs are both sides\'', () => {
    const local = playedHere(2, NOW - 60 * MIN);
    const merged = mergeRecentContexts(local, [remote([4, 3], 5, 5)], NOW);
    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({ resumeKey: k(5), lastPlayedAt: NOW - 5 * MIN, total: 10 });
    expect(new Set(merged[0].played)).toEqual(new Set([k(1), k(2), k(3), k(4)]));
  });

  test('an older entry from elsewhere doesn\'t move this device\'s resume point', () => {
    const local = playedHere(3, NOW - 2 * MIN);
    const merged = mergeRecentContexts(local, [remote([2, 1], 3, 60)], NOW);
    expect(merged[0]).toMatchObject({ resumeKey: k(4), lastPlayedAt: local[0].lastPlayedAt });
  });

  test('merging the same entries again changes nothing', () => {
    const once = mergeRecentContexts(playedHere(2, NOW - 60 * MIN), [remote([4, 3], 5, 5)], NOW);
    expect(mergeRecentContexts(once, [remote([4, 3], 5, 5)], NOW)).toEqual(once);
  });

  test('after a finished time through, the newer one starts afresh', () => {
    const finishedHere = playedHere(10, NOW - 3000 * MIN);
    expect(unfinishedContexts(finishedHere, NOW)).toEqual([]);
    const merged = mergeRecentContexts(finishedHere, [remote([2, 1], 3, 5)], NOW);
    expect(merged[0].played).toEqual([k(2), k(1)]);
    expect(unfinishedContexts(merged, NOW)).toHaveLength(1);
  });

  test('junk on either side is ignored', () => {
    expect(mergeRecentContexts(null, [null, { key: 'x' }], NOW)).toEqual([]);
  });
});

describe('app.js and Home wiring', () => {
  const fs = require('fs');
  const path = require('path');
  const app = fs.readFileSync(path.join(__dirname, '../../src/renderer/app.js'), 'utf8');
  const home = fs.readFileSync(path.join(__dirname, '../../src/renderer/components/home-page.js'), 'utf8');
  const start = app.indexOf('const loadHomeListenedAlbums = async () => {');
  const loader = app.slice(start, app.indexOf('\n  };\n', start));

  test('Home loads it on each visit, throttled like the recommendations', () => {
    expect(home).toMatch(/'loadHomeListenedAlbums',/);
    expect(home).toMatch(/loadHomeHistoryMixes\(\);[\s\S]{0,200}loadHomeListenedAlbums\(\);/);
    expect(loader).toMatch(/shouldLoadHomeRecommendations\(\{/);
  });

  test('it loads again when the history sources change (the plug-ins loaded after Home, a sign-in), throttle or not', () => {
    expect(loader).toMatch(/if \(sourcesKey === listenedAlbumsSourcesRef\.current && !shouldLoadHomeRecommendations\(/);
    expect(app).toMatch(/if \(!cacheLoaded \|\| activeView !== 'home'\) return;\n    loadHomeListenedAlbums\(\);\n  \}, \[activeView, cacheLoaded, loadedResolvers, activeResolvers, metaServices, metaServiceConfigs\]\);/);
  });

  test('it reads every signed-in history source, and fetches track lists only for runs the record lacks, in the background', () => {
    expect(loader).toMatch(/askEach\(sources, \(p\) => askRecentListens\(p\.id, \{ limit: 50 \}\)\)/);
    expect(loader).toMatch(/runsToLookUp\(albumRunsFromListens\(listens, \{ nowPlaying, now \}\), recentContextsRef\.current\)/);
    expect(loader).toMatch(/loadAlbumTrackList\(\{ artist: run\.artist, title: run\.album, background: true \}\)/);
  });

  test('its entries reach the record through useRecentContexts', () => {
    expect(app).toMatch(/useRecentContexts\(\{ currentTrack, isPlaying, currentQueueRef, incoming: listenedAlbumEntries \}\)/);
    expect(app).toMatch(/recentContextsRef\.current = recentContexts;/);
  });
});
