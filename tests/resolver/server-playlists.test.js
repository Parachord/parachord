/**
 * A server's playlists, to import (#1515 step 4): `capabilities.playlists`
 * and `getPlaylists(config)` → `[{ id, title, trackCount, url }]`, each `url`
 * one the plug-in's own lookupPlaylist reads, so an import is a link import
 * (kept updated or a snapshot) routed by the plug-in registry.
 *
 * - Plex lists each chosen server's music playlists as app.plex.tv links.
 * - Subsonic has no public link for a playlist, so it uses its own,
 *   "subsonic:playlist:<id>" (manifest urlPatterns and urlTypes).
 *
 * For a kept-updated copy: a playlist the server says is gone throws
 * `reason: 'not-found'` (the host makes it a snapshot); any other failure
 * throws, so a refresh keeps its tracks. Neither lookup returns a cover: both
 * servers' cover URLs carry the token, and the import saves the cover.
 *
 * Runs the real .axe files through the real ResolverLoader.
 */
const fs = require('fs');
const path = require('path');
const ResolverLoader = require('../../resolver-loader');
const { isProviderPlaylistUrl } = require('../../protocol-url');
const LABELS = require('../../src/renderer/lib/capability-labels');

const ROOT = path.join(__dirname, '../..');
const readAxe = (id) => JSON.parse(fs.readFileSync(path.join(ROOT, `plugins/${id}.axe`), 'utf8'));
const atLeast = (v, min) => { const a = v.split('.').map(Number), b = min.split('.').map(Number); for (let i = 0; i < 3; i++) { if (a[i] !== b[i]) return a[i] > b[i]; } return true; };

let loader;
beforeEach(async () => {
  delete global.window;
  global.window = {};
  loader = new ResolverLoader();
  await loader.loadResolvers([readAxe('plex'), readAxe('subsonic')]);
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  delete global.window;
  delete global.fetch;
  jest.restoreAllMocks();
});

test('both declare the capability, labelled, with their versions bumped', () => {
  expect(LABELS.capabilityLabel('playlists')).toBe('Playlists');
  expect(readAxe('plex').capabilities.playlists).toBe(true);
  expect(readAxe('subsonic').capabilities.playlists).toBe(true);
  expect(atLeast(readAxe('plex').manifest.version, '0.4.0')).toBe(true);
  expect(atLeast(readAxe('subsonic').manifest.version, '0.5.0')).toBe(true);
});

describe('Plex', () => {
  const SERVER = 'abc123';
  const BASE = 'http://192.168.1.5:32400';
  const LIB = { serverId: SERVER, serverName: 'Attic', accessToken: 'TOKEN-1', connections: [BASE], key: '3', title: 'Music' };
  const CONFIG = { authToken: 'ACCOUNT', libraries: [LIB, { ...LIB, key: '7', title: 'Rips' }] };
  let calls;
  const install = (route) => {
    calls = [];
    window.electron = { plex: { fetch: async (url) => {
      calls.push(url);
      if (url.includes('/identity')) return { ok: true, status: 200, text: '{}' };
      const a = route(url);
      if (!a) return { ok: false, status: 404, text: '' };
      if (a.status) return { ok: false, status: a.status, text: '' };
      return { ok: true, status: 200, text: JSON.stringify(a) };
    } } };
  };
  const track = (rk) => ({ type: 'track', ratingKey: String(rk), title: `Song ${rk}`, grandparentTitle: 'Radiohead', parentTitle: 'Amnesiac', duration: 1000, thumb: `/t/${rk}` });

  test('getPlaylists: each server once, music playlists, as links that route to Plex as playlists', async () => {
    install((url) => url.includes('/playlists?playlistType=audio') && { MediaContainer: { Metadata: [
      { ratingKey: '12', title: 'Road trip', leafCount: 31, smart: false },
      { ratingKey: '13', title: '5 stars', leafCount: 8, smart: true },
    ] } });
    const plex = loader.getResolver('plex');
    const list = await plex.getPlaylists(CONFIG);
    expect(calls.filter(u => u.includes('/playlists?')).length).toBe(1); // two libraries, one server
    expect(list).toEqual([
      { id: 'plex-playlist-12', title: 'Road trip', trackCount: 31, url: `https://app.plex.tv/desktop/#!/server/${SERVER}/playlist?key=%2Fplaylists%2F12` },
      { id: 'plex-playlist-13', title: '5 stars', trackCount: 8, url: `https://app.plex.tv/desktop/#!/server/${SERVER}/playlist?key=%2Fplaylists%2F13` },
    ]);
    expect(JSON.stringify(list)).not.toContain('TOKEN-1');
    expect(loader.findResolverForUrl(list[0].url)).toBe('plex');
    expect(loader.getUrlType(list[0].url)).toBe('playlist');
    expect(isProviderPlaylistUrl(list[0].url, loader)).toBe(true);
  });

  test('getPlaylists throws when a server fails, never an empty list', async () => {
    install(() => ({ status: 500 }));
    await expect(loader.getResolver('plex').getPlaylists(CONFIG)).rejects.toThrow('HTTP 500');
    await expect(loader.getResolver('plex').getPlaylists({})).rejects.toThrow();
  });

  test('lookupPlaylist: its tracks, and no cover (Plex\'s composite URL carries the token)', async () => {
    install((url) => {
      if (/\/playlists\/12\/items/.test(url)) return { MediaContainer: { Metadata: [track(1), track(2)] } };
      if (/\/playlists\/12\?/.test(url)) return { MediaContainer: { Metadata: [{ ratingKey: '12', title: 'Road trip', composite: '/playlists/12/composite/1' }] } };
      return null;
    });
    const url = `https://app.plex.tv/desktop/#!/server/${SERVER}/playlist?key=%2Fplaylists%2F12`;
    const { playlist } = await loader.lookupPlaylist(url, CONFIG);
    expect(playlist.name).toBe('Road trip');
    expect(playlist.tracks.map(t => t.title)).toEqual(['Song 1', 'Song 2']);
    expect(playlist.albumArt).toBe(null);
  });

  test('lookupPlaylist: gone (404) throws not-found; any other failure throws', async () => {
    const url = `https://app.plex.tv/desktop/#!/server/${SERVER}/playlist?key=%2Fplaylists%2F99`;
    install(() => null);
    await expect(loader.lookupPlaylist(url, CONFIG)).rejects.toMatchObject({ reason: 'not-found' });
    install(() => ({ status: 503 }));
    const err = await loader.lookupPlaylist(url, CONFIG).catch(e => e);
    expect(err.message).toContain('HTTP 503');
    expect(err.reason).toBeUndefined();
  });
});

describe('Subsonic', () => {
  const CONFIG = { serverUrl: 'http://navidrome.local:4533', username: 'alice', password: 'sekret' };
  const ok = (body) => ({ ok: true, status: 200, json: async () => ({ 'subsonic-response': { status: 'ok', version: '1.16.1', ...body } }) });
  const failed = (code, message) => ({ ok: true, status: 200, json: async () => ({ 'subsonic-response': { status: 'failed', error: { code, message } } }) });
  const endpointOf = (url) => (String(url).match(/\/rest\/(\w+)\.view/) || [])[1];
  const route = (fn) => { global.fetch = jest.fn(async (url) => fn(endpointOf(url), new URL(url).searchParams) || { ok: false, status: 404, json: async () => ({}) }); };

  test('getPlaylists: its own links, which route to Subsonic as playlists', async () => {
    route((ep) => ep === 'getPlaylists' && ok({ playlists: { playlist: [{ id: 'pl-1', name: 'Morning', songCount: 12 }, { id: 'pl-2', name: 'Empty', songCount: 0 }] } }));
    const subsonic = loader.getResolver('subsonic');
    const list = await subsonic.getPlaylists(CONFIG);
    expect(list).toEqual([
      { id: 'subsonic-playlist-pl-1', title: 'Morning', trackCount: 12, url: 'subsonic:playlist:pl-1' },
      { id: 'subsonic-playlist-pl-2', title: 'Empty', trackCount: 0, url: 'subsonic:playlist:pl-2' },
    ]);
    expect(loader.findResolverForUrl('subsonic:playlist:pl-1')).toBe('subsonic');
    expect(loader.getUrlType('subsonic:playlist:pl-1')).toBe('playlist');
    expect(isProviderPlaylistUrl('subsonic:playlist:pl-1', loader)).toBe(true);
    // Its albums stay private to it (looked up by resolver, never routed).
    expect(loader.findResolverForUrl('subsonic:album:al-1')).toBe(null);
  });

  test('lookupPlaylist: songs built like search results, with no credential', async () => {
    route((ep, q) => ep === 'getPlaylist' && q.get('id') === 'pl-1' && ok({ playlist: { id: 'pl-1', name: 'Morning', owner: 'alice', entry: [
      { id: 's1', title: 'Pyramid Song', artist: 'Radiohead', album: 'Amnesiac', duration: 289 },
      { id: 's2', title: 'Knives Out', artist: 'Radiohead', album: 'Amnesiac', duration: 254 },
    ] } }));
    const { playlist, resolverId } = await loader.lookupPlaylist('subsonic:playlist:pl-1', CONFIG);
    expect(resolverId).toBe('subsonic');
    expect(playlist).toMatchObject({ id: 'subsonic-playlist-pl-1', name: 'Morning', owner: 'alice', albumArt: null, trackCount: 2, url: 'subsonic:playlist:pl-1' });
    expect(playlist.tracks[0]).toMatchObject({ id: 'subsonic-s1', title: 'Pyramid Song', artist: 'Radiohead', album: 'Amnesiac', duration: 289, subsonicId: 's1', subsonicServer: 'http://navidrome.local:4533', sources: ['subsonic'] });
    const all = JSON.stringify(playlist);
    expect(all).not.toContain('sekret');
    expect(all).not.toMatch(/[?&](t|s|u)=/);
  });

  test('lookupPlaylist: gone (error 70) throws not-found; any other failure throws', async () => {
    route(() => failed(70, 'Playlist not found'));
    await expect(loader.lookupPlaylist('subsonic:playlist:gone', CONFIG)).rejects.toMatchObject({ reason: 'not-found' });
    route(() => ({ ok: false, status: 502, json: async () => ({}) }));
    const err = await loader.lookupPlaylist('subsonic:playlist:pl-1', CONFIG).catch(e => e);
    expect(err.message).toContain('HTTP 502');
    expect(err.reason).toBeUndefined();
    route(() => failed(40, 'Wrong username or password'));
    await expect(loader.lookupPlaylist('subsonic:playlist:pl-1', CONFIG)).rejects.toThrow('40');
  });

  test('getPlaylists throws on failure, never an empty list', async () => {
    route(() => failed(0, 'boom'));
    await expect(loader.getResolver('subsonic').getPlaylists(CONFIG)).rejects.toThrow('boom');
    await expect(loader.getResolver('subsonic').getPlaylists({})).rejects.toThrow();
  });
});
