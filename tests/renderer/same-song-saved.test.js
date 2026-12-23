/**
 * #1240: the album and single versions of a saved song are one saved song,
 * when they're the same recording (lib/same-recording.js). Two versions that
 * only share a name (a radio edit, a live cut, an early EP's shorter take)
 * stay two.
 */
const fs = require('fs');
const path = require('path');
const { sameRecording, trustedIsrcs } = require('../../src/renderer/lib/same-recording');
const { findSavedTrack, findSavedSong, savedCopies, generateTrackId } = require('../../src/renderer/lib/collection-ids');
const { withCollectionState } = require('../../src/renderer/lib/menu-collection-state');

const read = (p) => fs.readFileSync(path.join(__dirname, '../..', p), 'utf8');

const ISRC_A = 'USABC1700001';
const ISRC_B = 'USABC1700002';
const song = (title, album, duration, isrc, isrcLength = duration) => ({
  artist: 'FIDLAR', title, album, duration,
  sources: {
    spotify: { duration },
    ...(isrc ? { applemusic: { isrc, duration: isrcLength } } : {}),
  },
});
const row = (...args) => { const t = song(...args); return { ...t, id: generateTrackId(t.artist, t.title, t.album) }; };

describe('sameRecording', () => {
  test('the same length, with no codes to compare', () => {
    expect(sameRecording(song('Drone', 'Too', 180), song('Drone', 'Drone', 180))).toBe(true);
    expect(sameRecording(song('Drone', 'Too', 180), song('Drone', 'Drone - Single', 183))).toBe(true);
  });

  test('a different length is a different version', () => {
    expect(sameRecording(song('Drone', 'Too', 257), song('Drone', 'Drone', 222))).toBe(false);
    expect(sameRecording(song('Drone', 'Too', 180), song('Drone', 'Drone', 184))).toBe(false);
  });

  test('the same ISRC, and a different one even at the same length (a clean edit)', () => {
    expect(sameRecording(song('Drone', 'Too', 180, ISRC_A), song('Drone', 'Drone', 180, ISRC_A))).toBe(true);
    expect(sameRecording(song('Drone', 'Too', 180, ISRC_A), song('Drone', 'Drone', 180, ISRC_B))).toBe(false);
  });

  test("a source of another version doesn't lend its ISRC: the album cut's code on the short version is ignored", () => {
    // Apple Music had no copy of the 215s version, so both rows carry the
    // 407s album cut's source.
    const long = song('Drone', 'Too', 407, ISRC_A, 407);
    const short = song('Drone', 'Early EP', 215, ISRC_A, 407);
    expect([...trustedIsrcs(long)]).toEqual([ISRC_A]);
    expect([...trustedIsrcs(short)]).toEqual([]);
    expect(sameRecording(long, short)).toBe(false);
  });

  test("a wrong version's ISRC doesn't split two equal lengths either", () => {
    expect(sameRecording(song('Drone', 'Too', 180, ISRC_A), song('Drone', 'Drone', 180, ISRC_B, 240))).toBe(true);
  });

  test('no length and no code is no evidence', () => {
    expect(sameRecording(song('Drone', 'Too', 180), song('Drone', 'Drone', null))).toBe(false);
    expect(sameRecording(song('Drone', 'Too', 0), song('Drone', 'Drone', 0))).toBe(false);
  });

  test("a track's own ISRC counts, and a length in milliseconds (track.length) is read", () => {
    const a = { artist: 'FIDLAR', title: 'Drone', isrc: ` ${ISRC_A.toLowerCase()} ` };
    expect(sameRecording(a, song('Drone', 'Too', 180, ISRC_A))).toBe(true);
    expect(sameRecording({ artist: 'FIDLAR', title: 'Drone', length: 181000 }, song('Drone', 'Too', 180))).toBe(true);
  });

  test('a malformed code and a no-match source are not codes', () => {
    const t = { artist: 'FIDLAR', title: 'Drone', duration: 180, isrc: 'nope', sources: { applemusic: { noMatch: true, isrc: ISRC_A, duration: 180 } } };
    expect(trustedIsrcs(t).size).toBe(0);
  });

  test.each([
    ['Drone (Single Version)', 'Drone'], ['Drone - Album Version', 'Drone'],
    ['Drone [Album Version]', 'Drone - Single Version'], ['drone', 'Drone!'],
  ])('%s is %s', (a, b) => {
    expect(sameRecording(song(a, 'X', 180), song(b, 'Y', 180))).toBe(true);
  });

  test.each(['Drone (Live)', 'Drone (Radio Edit)', 'Drone (Remix)', 'Drone - 2011 Remaster', 'Drone (Single Edit)'])(
    '%s is not Drone, even at the same length', (title) => {
      expect(sameRecording(song(title, 'X', 180), song('Drone', 'Y', 180))).toBe(false);
    });

  test("a title that is only a label keeps its name, and nameless tracks never match", () => {
    expect(sameRecording(song('(Single Version)', 'X', 180), song('(Album Version)', 'Y', 180))).toBe(false);
    expect(sameRecording({ duration: 180 }, { duration: 180 })).toBe(false);
    expect(sameRecording(null, song('Drone', 'X', 180))).toBe(false);
  });

  test('non-Latin names compare by their letters', () => {
    const t = (title, album) => ({ artist: 'Хлеб', title, album, duration: 180 });
    expect(sameRecording(t('Молоко', 'A'), t('Молоко', 'B'))).toBe(true);
    expect(sameRecording(t('Молоко', 'A'), t('Яйца', 'B'))).toBe(false);
  });
});

describe('findSavedSong', () => {
  test('the album version saved, the single playing, and the reverse', () => {
    const album = row('Drone', 'Too', 180); const single = row('Drone', 'Drone - Single', 180);
    expect(findSavedSong([album], song('Drone', 'Drone - Single', 180))).toBe(album);
    expect(findSavedSong([single], song('Drone', 'Too', 180))).toBe(single);
    // Adding a whole album still uses the strict rule.
    expect(findSavedTrack([album], song('Drone', 'Drone - Single', 180))).toBeNull();
  });

  test('a different version is not saved', () => {
    expect(findSavedSong([row('Drone', 'Too', 407)], song('Drone', 'Early EP', 215))).toBeNull();
  });

  test('the exact row wins over another version of it', () => {
    const album = row('Drone', 'Too', 180); const single = row('Drone', 'Drone', 180);
    expect(findSavedSong([album, single], song('Drone', 'Drone', 180))).toBe(single);
  });

  test('with no album, the row that is the same recording wins over one that only shares the name', () => {
    const long = row('Drone', 'Too', 407); const short = row('Drone', 'Early EP', 215);
    expect(findSavedSong([long, short], song('Drone', '', 215))).toBe(short);
  });
});

describe('savedCopies: what unloving clears', () => {
  test('both versions go, and the heart is empty after', () => {
    const rows = [row('Drone', 'Too', 180), row('Drone', 'Drone', 181), row('Drone', 'Live', 240), row('Other', 'Too', 180)];
    const playing = song('Drone', 'Drone', 181);
    const gone = savedCopies(rows, playing);
    expect(gone).toEqual([rows[0], rows[1]]);
    expect(findSavedSong(rows.filter((r) => !gone.includes(r)), playing)).toBeNull();
  });

  test('nothing saved, nothing cleared', () => {
    expect(savedCopies([row('Other', 'Too', 180)], song('Drone', 'Too', 180))).toEqual([]);
    expect(savedCopies(null, song('Drone', 'Too', 180))).toEqual([]);
  });
});

describe('wiring', () => {
  const app = read('src/renderer/app.js');
  const between = (a, b) => { const i = app.indexOf(a); expect(i).toBeGreaterThan(-1); const j = app.indexOf(b, i); expect(j).toBeGreaterThan(i); return app.slice(i, j); };

  test('the menus ask by recording', () => {
    const out = withCollectionState({ type: 'track', track: song('Drone', 'Drone', 180) }, { tracks: [row('Drone', 'Too', 180)] });
    expect(out.isInCollection).toBe(true);
  });

  test('saving a version already saved stops before anything is sent to a service', () => {
    const add = between('const addTrackToCollection = useCallback', 'const removeTrackFromCollection = useCallback');
    const stop = add.indexOf('findSavedSong(saved, track)');
    expect(stop).toBeGreaterThan(-1);
    expect(stop).toBeLessThan(add.indexOf('clearBatch('));
    expect(stop).toBeLessThan(add.indexOf('saveToSyncProviders('));
    expect(stop).toBeLessThan(add.indexOf('pushLoveToScrobblers('));
  });

  test('adding a whole album keeps the strict rule', () => {
    const bulk = between('const addTracksToCollection = useCallback', 'const handleCollectionDrop = useCallback');
    expect(bulk).toContain('findSavedTrack(newTracks, track)');
    expect(bulk).not.toContain('findSavedSong');
  });

  test("the heart clears every copy; a Collection row's menu clears only that row", () => {
    expect(between('const removeTrackFromCollection = useCallback', 'const addAlbumToCollection = useCallback')).toContain('savedCopies(prev.tracks, track)');
    expect(app).toContain('removeTrackFromCollection(data.track, { oneRow: data.oneRow === true })');
    expect(read('main.js')).toContain('oneRow: data.oneRow === true');
    expect(read('src/renderer/components/collection-page.js')).toContain('oneRow: true');
  });
});
