/**
 * Plex's library in the Collection (#1515 step 2): `capabilities.library`
 * and `getLibrary(config, { since, cursor })`, paging every chosen library's
 * tracks (the walk its search index already does). Each item carries its
 * source as its search returns it, minus the art (the URL holds the token).
 * Driven with a fake window.electron.plex.fetch.
 */
const fs = require('fs');
const path = require('path');
const plex = require('../../plugins-src/plex/implementation');

const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '../../plugins-src/plex/manifest.json'), 'utf8'));
const labels = require('../../src/renderer/lib/capability-labels');
const atLeast = (v, min) => { const a = v.split('.').map(Number), b = min.split('.').map(Number); for (let i = 0; i < 3; i++) { if (a[i] !== b[i]) return a[i] > b[i]; } return true; };

const BASE = 'http://192.168.1.5:32400';
const LIB = { serverId: 'srv1', serverName: 'Attic', accessToken: 'TOKEN-1', connections: [BASE], key: '3', title: 'Music' };
const CONFIG = { authToken: 'ACCOUNT', libraries: [LIB, { ...LIB, key: '7', title: 'Rips' }] };
const meta = (rk, over = {}) => ({
  ratingKey: String(rk), title: `Song ${rk}`, grandparentTitle: 'Radiohead', parentTitle: 'Amnesiac',
  index: 2, parentIndex: 1, parentYear: 2001, duration: 289000, addedAt: 1700000000, thumb: `/library/metadata/${rk}/thumb`,
  Media: [{ Part: [{ key: `/library/parts/${rk}/file.flac` }] }], ...over,
});

function installFetch(route) {
  const calls = [];
  global.window = { electron: { plex: { fetch: async (url) => {
    calls.push(url);
    if (url.includes('/identity')) return { ok: true, status: 200, text: '{}' };
    const a = route(url);
    if (!a) return { ok: false, status: 404, text: '' };
    if (a.status) return { ok: false, status: a.status, text: '' };
    return { ok: true, status: 200, text: JSON.stringify(a) };
  } } } };
  return calls;
}
const container = (Metadata, totalSize = Metadata.length) => ({ MediaContainer: { Metadata, size: Metadata.length, totalSize } });
afterEach(() => { delete global.window; });

test('the manifest declares the library, with a label, and a version bump', () => {
  expect(manifest.capabilities.library).toBe(true);
  expect(labels.CAPABILITY_LABELS ? labels.CAPABILITY_LABELS.library : labels.library).toBe('Library');
  expect(atLeast(manifest.manifest.version, '0.3.0')).toBe(true);
});

describe('getLibrary', () => {
  test('one page per library, in order; each item with its source and no token', async () => {
    const calls = installFetch((url) => {
      if (url.includes('/sections/3/all')) return container([meta(1), meta(2, { originalTitle: 'Thom Yorke' })]);
      if (url.includes('/sections/7/all')) return container([meta(9)]);
      return null;
    });
    const first = await plex.getLibrary(CONFIG, {});
    expect(first.items.map(i => i.title)).toEqual(['Song 1', 'Song 2']);
    expect(first.next).toBe('1:0');
    expect(first.items[0]).toMatchObject({ artist: 'Radiohead', album: 'Amnesiac', albumArtist: 'Radiohead', trackNumber: 2, discNumber: 1, duration: 289, year: 2001, addedAt: 1700000000 });
    expect(first.items[1].artist).toBe('Thom Yorke'); // the track's own artist; the album's stays Radiohead
    expect(first.items[1].albumArtist).toBe('Radiohead');
    expect(first.items[0].source).toMatchObject({ id: 'plex-srv1-1', plexRatingKey: '1', plexServerId: 'srv1', plexPartKey: '/library/parts/1/file.flac' });
    expect(JSON.stringify(first)).not.toContain('TOKEN-1');
    const second = await plex.getLibrary(CONFIG, { cursor: first.next });
    expect(second.items.map(i => i.title)).toEqual(['Song 9']);
    expect(second.next).toBe(null);
    expect(calls.some(u => u.includes('updatedAt'))).toBe(false);
  });

  test('a big library pages within itself', async () => {
    installFetch((url) => {
      const start = Number(/X-Plex-Container-Start=(\d+)/.exec(url)[1]);
      if (url.includes('/sections/3/all')) return container(start === 0 ? Array.from({ length: 1000 }, (_, i) => meta(i)) : [meta(1000)], 1001);
      return container([]);
    });
    const p1 = await plex.getLibrary({ ...CONFIG, libraries: [LIB] }, {});
    expect(p1.items.length).toBe(1000);
    expect(p1.next).toBe('0:1000');
    const p2 = await plex.getLibrary({ ...CONFIG, libraries: [LIB] }, { cursor: p1.next });
    expect(p2.items.length).toBe(1);
    expect(p2.next).toBe(null);
  });

  test('`since` asks what changed since then; a server that refuses the filter is asked without it', async () => {
    const calls = installFetch((url) => {
      if (url.includes('updatedAt')) return { status: 400 };
      return container([meta(1)]);
    });
    const page = await plex.getLibrary({ ...CONFIG, libraries: [LIB] }, { since: 1700000000 });
    expect(calls.find(u => u.includes('/all')).includes('updatedAt%3E%3E=1700000000')).toBe(true);
    expect(page.items.length).toBe(1);
  });

  test('not set up, an unreachable server or a failed page throws, never an empty library', async () => {
    await expect(plex.getLibrary({}, {})).rejects.toThrow();
    installFetch(() => ({ status: 500 }));
    await expect(plex.getLibrary({ ...CONFIG, libraries: [LIB] }, {})).rejects.toThrow('HTTP 500');
  });
});
