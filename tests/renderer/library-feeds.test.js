/**
 * #1515 step 1: the Collection's merge takes a list of library feeds.
 *
 * A feed is a library the Collection SHOWS but never saves: Local Files
 * today, a plug-in's library (Plex, Subsonic) from step 2. mergeLibraryFeeds
 * (lib/local-albums.js) makes them one library list: a song in two feeds is
 * one row carrying both sources, by the same song rules the saved/local merge
 * uses (same artist and title, compatible albums). The existing merges
 * (mergeCollectionSongs, deriveLocalAlbums, deriveLocalArtists) then run on
 * that list unchanged.
 *
 * With Local Files the only feed, nothing changes: the merge returns that
 * feed's own list, the same objects (the MBID enrichment mutates library rows
 * in place, so a copy would serve stale fields).
 */
const fs = require('fs');
const path = require('path');
const L = require('../../src/renderer/lib/local-albums');

const local = (over) => ({ artist: 'Radiohead', title: 'Pyramid Song', album: 'Amnesiac', sources: { localfiles: { filePath: '/m/pyramid.flac' } }, ...over });
const server = (over) => ({ artist: 'Radiohead', title: 'Pyramid Song', album: 'Amnesiac', sources: { plex: { plexRatingKey: '42' } }, ...over });

describe('mergeLibraryFeeds', () => {
  test('one feed: its own list, the same array and objects', () => {
    const tracks = [local(), local({ title: 'Knives Out' })];
    const out = L.mergeLibraryFeeds([{ id: 'localfiles', tracks }]);
    expect(out).toBe(tracks);
  });

  test('no feeds, or empty ones: an empty list', () => {
    expect(L.mergeLibraryFeeds([])).toEqual([]);
    expect(L.mergeLibraryFeeds(null)).toEqual([]);
    expect(L.mergeLibraryFeeds([{ id: 'a', tracks: [] }, { id: 'b' }])).toEqual([]);
  });

  test('a song in two feeds is one row with both sources; the first feed\'s row is the base', () => {
    const a = local({ albumArt: null, duration: 0 });
    const b = server({ albumArt: 'https://art/1.jpg', duration: 383 });
    const out = L.mergeLibraryFeeds([{ id: 'localfiles', tracks: [a] }, { id: 'plex', tracks: [b] }]);
    expect(out).toHaveLength(1);
    expect(out[0].sources).toEqual({ localfiles: { filePath: '/m/pyramid.flac' }, plex: { plexRatingKey: '42' } });
    expect(out[0].albumArt).toBe('https://art/1.jpg'); // filled from the other feed
    expect(out[0].duration).toBe(383);
    expect(a.sources.plex).toBeUndefined(); // feed rows are never mutated
  });

  test('unmatched rows stay the same objects, in feed order', () => {
    const a = local({ title: 'Knives Out' });
    const b = server({ title: 'Dollars and Cents' });
    const out = L.mergeLibraryFeeds([{ id: 'localfiles', tracks: [a] }, { id: 'plex', tracks: [b] }]);
    expect(out).toEqual([a, b]);
    expect(out[0]).toBe(a);
    expect(out[1]).toBe(b);
  });

  test('the album rule: a placeholder album matches, two different real albums don\'t', () => {
    const merged = L.mergeLibraryFeeds([{ id: 'localfiles', tracks: [local({ album: 'Unknown Album' })] }, { id: 'plex', tracks: [server()] }]);
    expect(merged).toHaveLength(1);
    const apart = L.mergeLibraryFeeds([{ id: 'localfiles', tracks: [local({ album: 'Amnesiac' })] }, { id: 'plex', tracks: [server({ album: 'I Might Be Wrong' })] }]);
    expect(apart).toHaveLength(2);
  });

  test('each row matches at most once; duplicates within a feed stay as they are', () => {
    const out = L.mergeLibraryFeeds([
      { id: 'localfiles', tracks: [local(), local({ sources: { localfiles: { filePath: '/m/pyramid-2.flac' } } })] },
      { id: 'plex', tracks: [server()] },
    ]);
    expect(out).toHaveLength(2);
    expect(out.filter(r => r.sources.plex)).toHaveLength(1);
  });

  test('saved, on disk and on a server: one Songs row with all three sources', () => {
    const lib = L.mergeLibraryFeeds([{ id: 'localfiles', tracks: [local()] }, { id: 'plex', tracks: [server()] }]);
    const saved = [{ id: 'radiohead-pyramid-song-amnesiac', artist: 'Radiohead', title: 'Pyramid Song', album: 'Amnesiac', sources: { spotify: { spotifyId: 'sp' } } }];
    const songs = L.mergeCollectionSongs(lib, saved);
    expect(songs).toHaveLength(1);
    expect(Object.keys(songs[0].sources).sort()).toEqual(['localfiles', 'plex', 'spotify']);
    expect(songs[0].id).toBe('radiohead-pyramid-song-amnesiac'); // the saved record's
  });

  test('an album in two feeds is one album', () => {
    const lib = L.mergeLibraryFeeds([
      { id: 'localfiles', tracks: [local({ trackNumber: 1 })] },
      { id: 'plex', tracks: [server({ trackNumber: 1 }), server({ title: 'You and Whose Army?', trackNumber: 4 })] },
    ]);
    const albums = L.deriveLocalAlbums(lib);
    expect(albums).toHaveLength(1);
    expect(albums[0].trackCount).toBe(2);
  });
});

describe('app.js derives the Collection from the feeds', () => {
  const app = fs.readFileSync(path.join(__dirname, '../../src/renderer/app.js'), 'utf8');
  test('Local Files is the one feed; the three merges read the merged library', () => {
    // Local Files first; each plug-in's library joins after it (#1515 step 2).
    expect(app).toContain("const libraryFeeds = useMemo(() => [{ id: 'localfiles', tracks: library }, ...pluginLibraryFeeds], [library, pluginLibraryFeeds]);");
    expect(app).toContain('const collectionLibrary = useMemo(() => mergeLibraryFeeds(libraryFeeds), [libraryFeeds]);');
    expect(app).toContain('() => mergeCollectionSongs(collectionLibrary, collectionData.tracks),');
    expect(app).toContain('const collectionLocalAlbums = useMemo(() => deriveLocalAlbums(collectionLibrary), [collectionLibrary]);');
    expect(app).toContain('const collectionLocalArtists = useMemo(() => deriveLocalArtists(collectionLibrary), [collectionLibrary]);');
  });
});
