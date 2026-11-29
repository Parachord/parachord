/**
 * Subsonic's library in the Collection (#1515 step 3): `capabilities.library`
 * and `getLibrary(config, { since, cursor })`.
 *
 * - Everything: search3 with an empty query (`query=""`), 500 songs a page,
 *   the way sync clients read Navidrome and gonic. A server that refuses an
 *   empty query, or answers it with nothing while it has albums, is read
 *   album by album instead (getAlbumList2 alphabeticalByName, then getAlbum).
 * - What's new (`since`): the newest albums (getAlbumList2 type=newest) until
 *   one is older than `since`, each album's songs from getAlbum.
 * - Each item's source is built like a search result: no stream or cover URL
 *   (both carry the token).
 *
 * Runs the real .axe through the real ResolverLoader, with fetch mocked.
 */
const fs = require('fs');
const path = require('path');
const ResolverLoader = require('../../resolver-loader');
const P = require('../../src/renderer/lib/plugin-library');

const ROOT = path.join(__dirname, '../..');
const axe = JSON.parse(fs.readFileSync(path.join(ROOT, 'plugins/subsonic.axe'), 'utf8'));
const CONFIG = { serverUrl: 'http://navidrome.local:4533/', username: 'alice', password: 'sekret' };
const SERVER = 'http://navidrome.local:4533';
const atLeast = (v, min) => { const a = v.split('.').map(Number), b = min.split('.').map(Number); for (let i = 0; i < 3; i++) { if (a[i] !== b[i]) return a[i] > b[i]; } return true; };

const ok = (body) => ({ ok: true, status: 200, json: async () => ({ 'subsonic-response': { status: 'ok', version: '1.16.1', ...body } }) });
const failed = (code, message) => ({ ok: true, status: 200, json: async () => ({ 'subsonic-response': { status: 'failed', error: { code, message } } }) });
const endpointOf = (url) => (String(url).match(/\/rest\/(\w+)\.view/) || [])[1];
const params = (url) => new URL(url).searchParams;
const song = (id, over = {}) => ({
  id, title: `Song ${id}`, artist: 'Radiohead', album: 'Amnesiac', albumId: 'al-1', track: 2, discNumber: 1,
  duration: 289, year: 2001, created: '2023-11-14T22:13:20Z', genre: 'Rock', ...over,
});

let subsonic;
function route(fn) {
  global.fetch = jest.fn(async (url) => fn(endpointOf(url), params(url), url) || { ok: false, status: 404, json: async () => ({}) });
}
beforeEach(async () => {
  delete global.window;
  global.window = {};
  const loader = new ResolverLoader();
  await loader.loadResolvers([axe]);
  subsonic = loader.getResolver('subsonic');
  jest.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => {
  delete global.window;
  delete global.fetch;
  jest.restoreAllMocks();
});

test('the manifest declares the library, and the version is bumped', () => {
  expect(axe.capabilities.library).toBe(true);
  expect(atLeast(axe.manifest.version, '0.4.0')).toBe(true);
  expect(subsonic.capabilities.library).toBe(true);
});

describe('everything: search3 with an empty query', () => {
  test('500 songs a page, paged by songOffset; each item with its source and no credential', async () => {
    route((ep, q) => {
      if (ep !== 'search3') return null;
      const offset = Number(q.get('songOffset'));
      if (offset === 0) return ok({ searchResult3: { song: Array.from({ length: 500 }, (_, i) => song(`s${i}`)) } });
      if (offset === 500) return ok({ searchResult3: { song: [song('s500', { displayAlbumArtist: 'Thom Yorke' })] } });
      return null;
    });
    const first = await subsonic.getLibrary(CONFIG, {});
    const url = global.fetch.mock.calls[0][0];
    expect(params(url).get('query')).toBe('""');
    expect(params(url).get('songCount')).toBe('500');
    expect(params(url).get('albumCount')).toBe('0');
    expect(params(url).get('artistCount')).toBe('0');
    expect(params(url).get('p')).toBe(null);
    expect(first.items.length).toBe(500);
    expect(first.next).toBe('s:500');
    expect(first.items[0]).toEqual({
      title: 'Song s0', artist: 'Radiohead', album: 'Amnesiac', albumArtist: 'Radiohead',
      trackNumber: 2, discNumber: 1, duration: 289, year: 2001, addedAt: 1700000000,
      source: {
        id: 'subsonic-s0', title: 'Song s0', artist: 'Radiohead', album: 'Amnesiac', duration: 289,
        subsonicId: 's0', subsonicServer: SERVER, genre: 'Rock', year: 2001, trackNumber: 2,
      },
    });
    const second = await subsonic.getLibrary(CONFIG, { cursor: first.next });
    expect(second.items.map(i => i.albumArtist)).toEqual(['Thom Yorke']);
    expect(second.next).toBe(null);
    const all = JSON.stringify([first, second]);
    expect(all).not.toContain('sekret');
    expect(all).not.toMatch(/[?&](t|s|u)=/);
  });

  test('the album artist: displayAlbumArtist, else the first albumArtists name, else the artist', async () => {
    route((ep) => ep === 'search3' && ok({ searchResult3: { song: [
      song('a', { artist: 'Feat. Guest', albumArtists: [{ id: 'x', name: 'Radiohead' }] }),
      song('b', { artist: 'Radiohead' }),
    ] } }));
    const page = await subsonic.getLibrary(CONFIG, {});
    expect(page.items.map(i => [i.artist, i.albumArtist])).toEqual([['Feat. Guest', 'Radiohead'], ['Radiohead', 'Radiohead']]);
  });

  test('a server that refuses an empty query is read album by album', async () => {
    route((ep, q) => {
      if (ep === 'search3') return failed(10, 'Required parameter is missing: query');
      if (ep === 'getAlbumList2') {
        expect(q.get('type')).toBe('alphabeticalByName');
        return ok({ albumList2: { album: Number(q.get('offset')) === 0 ? [{ id: 'al-1', name: 'Amnesiac', artist: 'Radiohead' }, { id: 'al-2', name: 'Kid A', artist: 'Radiohead' }] : [] } });
      }
      if (ep === 'getAlbum') {
        const id = q.get('id');
        return ok({ album: { id, name: id === 'al-1' ? 'Amnesiac' : 'Kid A', artist: 'Radiohead', song: [song(`${id}-t1`, { album: undefined })] } });
      }
      return null;
    });
    const page = await subsonic.getLibrary(CONFIG, {});
    expect(page.items.map(i => [i.title, i.album, i.albumArtist])).toEqual([['Song al-1-t1', 'Amnesiac', 'Radiohead'], ['Song al-2-t1', 'Kid A', 'Radiohead']]);
    expect(page.next).toBe(null); // fewer albums than a page
  });

  test('an empty answer while the server has albums is read album by album; a truly empty library is empty', async () => {
    let albums = [{ id: 'al-1', name: 'Amnesiac', artist: 'Radiohead' }];
    route((ep, q) => {
      if (ep === 'search3') return ok({ searchResult3: {} });
      if (ep === 'getAlbumList2') return ok({ albumList2: { album: Number(q.get('offset')) === 0 ? albums : [] } });
      if (ep === 'getAlbum') return ok({ album: { id: 'al-1', name: 'Amnesiac', artist: 'Radiohead', song: [song('t1')] } });
      return null;
    });
    expect((await subsonic.getLibrary(CONFIG, {})).items.map(i => i.title)).toEqual(['Song t1']);
    albums = [];
    expect(await subsonic.getLibrary(CONFIG, {})).toEqual({ items: [], next: null });
  });

  test('the album walk pages 50 albums at a time', async () => {
    route((ep, q) => {
      if (ep === 'search3') return failed(10, 'missing');
      if (ep === 'getAlbumList2') {
        const offset = Number(q.get('offset'));
        expect(q.get('size')).toBe('50');
        return ok({ albumList2: { album: offset === 0 ? Array.from({ length: 50 }, (_, i) => ({ id: `al-${i}`, name: `A${i}`, artist: 'X' })) : [{ id: 'al-50', name: 'A50', artist: 'X' }] } });
      }
      if (ep === 'getAlbum') return ok({ album: { id: q.get('id'), name: 'A', artist: 'X', song: [song(`${q.get('id')}-t`)] } });
      return null;
    });
    const first = await subsonic.getLibrary(CONFIG, {});
    expect(first.items.length).toBe(50);
    expect(first.next).toBe('a:50');
    const second = await subsonic.getLibrary(CONFIG, { cursor: first.next });
    expect(second.items.length).toBe(1);
    expect(second.next).toBe(null);
  });
});

describe('what\'s new: the newest albums since then', () => {
  test('walks getAlbumList2 newest and stops at the first album older than `since`', async () => {
    const since = Date.parse('2026-11-01T00:00:00Z') / 1000;
    route((ep, q) => {
      if (ep === 'search3') throw new Error('a read of what\'s new must not read everything');
      if (ep === 'getAlbumList2') {
        expect(q.get('type')).toBe('newest');
        return ok({ albumList2: { album: [
          { id: 'new-1', name: 'New', artist: 'X', created: '2026-11-20T00:00:00Z' },
          { id: 'new-2', name: 'Newer', artist: 'X', created: '2026-11-02T00:00:00Z' },
          { id: 'old-1', name: 'Old', artist: 'X', created: '2026-10-01T00:00:00Z' },
        ] } });
      }
      if (ep === 'getAlbum') return ok({ album: { id: q.get('id'), name: q.get('id'), artist: 'X', song: [song(`${q.get('id')}-t`)] } });
      return null;
    });
    const page = await subsonic.getLibrary(CONFIG, { since });
    expect(page.items.map(i => i.title)).toEqual(['Song new-1-t', 'Song new-2-t']);
    expect(page.next).toBe(null);
    expect(global.fetch.mock.calls.filter(([u]) => endpointOf(u) === 'getAlbum').map(([u]) => params(u).get('id'))).toEqual(['new-1', 'new-2']);
  });

  test('a full page of new albums goes on to the next page', async () => {
    route((ep, q) => {
      if (ep === 'getAlbumList2') return ok({ albumList2: { album: Number(q.get('offset')) === 0 ? Array.from({ length: 50 }, (_, i) => ({ id: `n${i}`, name: 'N', artist: 'X', created: '2026-11-20T00:00:00Z' })) : [] } });
      if (ep === 'getAlbum') return ok({ album: { id: q.get('id'), name: 'N', artist: 'X', song: [] } });
      return null;
    });
    const page = await subsonic.getLibrary(CONFIG, { since: 1 });
    expect(page.next).toBe('n:50');
  });
});

describe('failures throw, never an empty library', () => {
  test('not set up', async () => {
    await expect(subsonic.getLibrary({}, {})).rejects.toThrow();
  });
  test('an HTTP failure, or a Subsonic error on any page but the first empty-query ask', async () => {
    route(() => ({ ok: false, status: 503, json: async () => ({}) }));
    await expect(subsonic.getLibrary(CONFIG, {})).rejects.toThrow('HTTP 503');
    route((ep) => (ep === 'search3' ? failed(40, 'Wrong username or password') : null));
    await expect(subsonic.getLibrary(CONFIG, {})).rejects.toThrow('40');
    route((ep) => (ep === 'search3' ? failed(0, 'boom') : null));
    await expect(subsonic.getLibrary(CONFIG, { cursor: 's:500' })).rejects.toThrow('boom');
    route((ep) => (ep === 'getAlbumList2' ? ok({ albumList2: { album: [{ id: 'al-1', name: 'A', artist: 'X' }] } }) : ep === 'getAlbum' ? { ok: false, status: 500, json: async () => ({}) } : null));
    await expect(subsonic.getLibrary(CONFIG, { cursor: 'a:0' })).rejects.toThrow('HTTP 500');
  });
});

test('through the host: readLibrary walks every page into Collection rows', async () => {
  route((ep, q) => {
    if (ep !== 'search3') return null;
    return ok({ searchResult3: { song: Number(q.get('songOffset')) === 0 ? Array.from({ length: 500 }, (_, i) => song(`s${i}`)) : [song('last')] } });
  });
  const rows = await P.readLibrary(subsonic, CONFIG, { pluginId: 'subsonic', plan: { full: true, since: null } });
  expect(rows.length).toBe(501);
  expect(rows[0].id).toBe('subsonic-s0');
  expect(rows[0].sources.subsonic).toMatchObject({ subsonicId: 's0', subsonicServer: SERVER, confidence: 1, fromLibrary: true });
});
