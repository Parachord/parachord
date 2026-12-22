/**
 * The album-card actions' track list (loadAlbumTrackList in app.js; the pure
 * half is src/renderer/lib/album-track-list.js). Play / Add to Queue / Add to
 * Playlist on Search, Home, Fresh Drops and Charts cards, and albums the
 * browser extension sends, used to wait on MusicBrainz alone; they now race it
 * against the services' catalogs.
 */

const fs = require('fs');
const path = require('path');
const {
  firstNonEmptyList,
  entriesFromMusicBrainzRelease,
  entriesFromCatalogRelease,
  pickReleaseGroup,
} = require('../../src/renderer/lib/album-track-list');

const app = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'renderer', 'app.js'), 'utf8');
const fnBody = (marker, end = '\n  };') => {
  const s = app.indexOf(marker);
  expect(s).toBeGreaterThan(-1);
  return app.slice(s, app.indexOf(end, s));
};

const later = (ms, value) => new Promise(r => setTimeout(() => r(value), ms));
const laterReject = (ms) => new Promise((_, j) => setTimeout(() => j(new Error('boom')), ms));

describe('firstNonEmptyList', () => {
  test('the first list with tracks wins, whichever side it is', async () => {
    const won = await firstNonEmptyList([later(30, { tracks: [1], source: 'musicbrainz' }), later(5, { tracks: [2], source: 'spotify' })]);
    expect(won).toEqual({ tracks: [2], source: 'spotify', index: 1 });
  });

  test('an empty list or a failure does not win; the other side still can', async () => {
    expect(await firstNonEmptyList([later(1, { tracks: [] }), later(10, { tracks: [3] })])).toMatchObject({ tracks: [3], index: 1 });
    expect(await firstNonEmptyList([laterReject(1), later(10, { tracks: [4] })])).toMatchObject({ tracks: [4], index: 1 });
    expect(await firstNonEmptyList([later(1, null), later(5, { tracks: [5] })])).toMatchObject({ tracks: [5] });
  });

  test('null when nothing has tracks, or nothing was asked', async () => {
    expect(await firstNonEmptyList([later(1, { tracks: [] }), laterReject(2), later(3, null)])).toBeNull();
    expect(await firstNonEmptyList([])).toBeNull();
  });
});

describe('track entries', () => {
  test('from a MusicBrainz release, every medium in order', () => {
    const release = { media: [
      { tracks: [{ position: 1, title: 'Intro', length: 60000, recording: { id: 'rec-1' } }] },
      { tracks: [{ position: 1, recording: { id: 'rec-2', title: 'From the recording' } }] }
    ] };
    expect(entriesFromMusicBrainzRelease(release)).toEqual([
      { position: 1, title: 'Intro', length: 60000, recordingId: 'rec-1' },
      { position: 1, title: 'From the recording', length: null, recordingId: 'rec-2' }
    ]);
    expect(entriesFromMusicBrainzRelease(null)).toEqual([]);
  });

  test('a compilation\'s entries keep each track\'s own artist, from MusicBrainz and from a catalog', () => {
    const credit = (name, id) => [{ name, artist: { id } }];
    const compilation = { 'artist-credit': credit('Various Artists', 'va'), media: [{ tracks: [
      { position: 1, title: 'Lust for Life', 'artist-credit': credit('Iggy Pop', 'iggy'), recording: { id: 'r1' } },
    ] }] };
    expect(entriesFromMusicBrainzRelease(compilation)[0].trackArtist).toBe('Iggy Pop');
    const album = { 'artist-credit': credit('Radiohead', 'rh'), media: [{ tracks: [
      { position: 1, title: 'Airbag', 'artist-credit': credit('Radiohead', 'rh'), recording: { id: 'r2' } },
    ] }] };
    expect(entriesFromMusicBrainzRelease(album)[0]).not.toHaveProperty('trackArtist');
    expect(entriesFromCatalogRelease({ tracks: [{ position: 1, title: 'Atomic', trackArtist: 'Sleeper' }] })[0].trackArtist).toBe('Sleeper');
    expect(entriesFromCatalogRelease({ tracks: [{ position: 1, title: 'Roads', trackArtist: null }] })[0]).not.toHaveProperty('trackArtist');
  });

  test('from a catalog release, no recording ids', () => {
    expect(entriesFromCatalogRelease({ tracks: [{ position: 2, title: 'Roads', length: 305000, mediumIndex: 1 }] }))
      .toEqual([{ position: 2, title: 'Roads', length: 305000, recordingId: null }]);
  });
});

describe('pickReleaseGroup', () => {
  const credit = (name) => [{ name }];
  test('prefers a studio album credited to the artist', () => {
    const results = [
      { id: 'live', 'primary-type': 'Album', 'secondary-types': ['Live'], 'artist-credit': credit('Portishead') },
      { id: 'other', 'primary-type': 'Album', 'artist-credit': credit('Someone Else') },
      { id: 'studio', 'primary-type': 'Album', 'artist-credit': credit('Portishead') }
    ];
    expect(pickReleaseGroup(results, 'portishead').id).toBe('studio');
  });
  test('another artist\'s results are never returned, and empty input gives null', () => {
    expect(pickReleaseGroup([{ id: 'x', 'artist-credit': credit('A') }, { id: 'ep', 'primary-type': 'EP', 'artist-credit': credit('B') }], 'B').id).toBe('ep');
    // An album MusicBrainz doesn't have answers same-words albums by other
    // artists: opening one of those is worse than answering "not found" (the
    // callers then try the services' catalogs).
    expect(pickReleaseGroup([{ id: 'top', 'artist-credit': credit('A') }], 'B')).toBeNull();
    expect(pickReleaseGroup([], 'B')).toBeNull();
  });
  test('with the album title, the album asked for wins over a studio album of the artist', () => {
    const results = [
      { id: 'tribute', title: 'A Tribute to Black Sabbath', 'primary-type': 'Album', 'artist-credit': credit('Lounge Brigade') },
      { id: 'wanted', title: 'Back to the Beginning', 'primary-type': 'Album', 'secondary-types': ['Live'], 'artist-credit': credit('Ozzy Osbourne') },
      { id: '13', title: '13', 'primary-type': 'Album', 'artist-credit': credit('Black Sabbath') },
    ];
    expect(pickReleaseGroup(results, 'Ozzy Osbourne, Black Sabbath', 'Back To The Beginning (Live)').id).toBe('wanted');
    // no title: the artist rule alone, as before
    expect(pickReleaseGroup(results, 'Black Sabbath').id).toBe('13');
  });
});

describe('app.js wiring', () => {
  const loader = fnBody('const loadAlbumTrackList = async (');

  test('MusicBrainz and the catalogs race; a cached MusicBrainz answer skips the race', () => {
    expect(loader).toMatch(/firstNonEmptyList\(\[skipMusicBrainz \? Promise\.resolve\(null\) : mbSide\(\), catalogSide\(\)\]\)/);
    expect(loader).toMatch(/const mbCached = !skipMusicBrainz && isMusicBrainzId\(releaseGroupId\) && !!cachedReleaseDetails\(releaseGroupId\);/);
    expect(loader).toMatch(/loadAlbumFromCatalogs\(\{ artist, title, catalog, preferResolverId \}\)/);
  });

  test('a release-group id costs one MusicBrainz request; a name costs a search plus one', () => {
    expect(loader).toMatch(/: await fetchReleaseGroupDetails\(rgId, mbFetch\);/);
    expect(loader.match(/musicbrainz\.org\/ws\/2\//g)).toHaveLength(1); // only the search
  });

  test('a background lookup (#1811) uses MusicBrainz\'s background lane and never the catalogs', () => {
    expect(loader).toMatch(/const mbFetch = background \? \(url, init\) => fetch\(url, \{ \.\.\.\(init \|\| \{\}\), mbBackground: true \}\) : undefined;/);
    expect(loader).toMatch(/\.\.\.\(background \? \{ mbBackground: true \} : \{\}\)/);
    expect(loader).toMatch(/await fetchReleaseDetails\(rgId, mbFetch\)/);
    expect(loader).toMatch(/const catalogSide = \(\) => \(background \? Promise\.resolve\(null\) : fromCatalogs\(\)\)/);
  });

  test('track ids come from the names the caller asked for, whichever side answered', () => {
    // playableAlbumTrack keys them by artist, title and album; a compilation's
    // track by its own artist (tests/renderer/album-track-artist.test.js).
    expect(loader).toMatch(/\.\.\.playableAlbumTrack\(\{[\s\S]{0,300}\}, \{ albumArtist: artist, album: title, albumArt: albumArt \|\| null \}\)/);
  });

  test('every album-card action goes through it', () => {
    expect(fnBody('const fetchAlbumTracksFromMusicBrainz = async (')).toMatch(/loadAlbumTrackList\(\{ artist: artistName, title: albumTitle, albumArt \}\)/);
    const search = fnBody('const fetchSearchAlbumTracksAsync = async (album) => {');
    expect(search).toMatch(/loadAlbumTrackList\(\{/);
    expect(search).toMatch(/skipMusicBrainz: !isMbRow/); // a service's row never goes to MusicBrainz
    expect(search).not.toMatch(/musicbrainz\.org/);
    const charts = fnBody('const addChartsToQueue = async (album) => {');
    expect(charts).toMatch(/loadAlbumTrackList\(\{ artist: album\.artist, title: album\.title/);
    expect(charts).not.toMatch(/musicbrainz\.org/);
    const scraped = fnBody('const handleScrapedAlbum = async (albumData) => {');
    expect(scraped).toMatch(/loadAlbumTrackList\(\{ artist, title: album \}\)/);
    expect(scraped).not.toMatch(/musicbrainz\.org/);
    // Top Albums (History, Friends) and AI chat's "play this album"
    const byName = fnBody('const fetchAlbumTracksByName = async (');
    expect(byName).toMatch(/loadAlbumTrackList\(\{ artist: artistName, title: albumName, albumArt \}\)/);
    expect(byName).not.toMatch(/searchMusicBrainzRelease/);
  });
});
