/**
 * #1515 step 2: a plug-in's library shows in the Collection (shown, never
 * saved). lib/plugin-library.js holds the rules; hooks/use-plugin-libraries.js
 * keeps each plug-in's last library in a cache and hands the Collection one
 * feed per plug-in.
 *
 * A plug-in declares `capabilities.library` and implements
 * `getLibrary(config, { since, cursor })` → `{ items, next }`, each item
 * `{ title, artist, album, albumArtist, trackNumber, discNumber, duration,
 * year, addedAt, source }` where `source` is the record its own search
 * returns (what play takes), never a credential.
 */
const P = require('../../src/renderer/lib/plugin-library');

const item = (over = {}) => ({
  title: 'Pyramid Song', artist: 'Radiohead', album: 'Amnesiac', albumArtist: 'Radiohead',
  trackNumber: 2, discNumber: 1, duration: 289, year: 2001, addedAt: 1700000000,
  source: { id: 'plex-srv1-42', plexRatingKey: '42', plexServerId: 'srv1' },
  ...over,
});

describe('libraryRow: an item becomes a Collection row like a Local Files one', () => {
  test('its fields, its id from the source, and its source marked as the library\'s', () => {
    const row = P.libraryRow('plex', item());
    expect(row).toEqual({
      id: 'plex-srv1-42', title: 'Pyramid Song', artist: 'Radiohead', album: 'Amnesiac', albumArtist: 'Radiohead',
      trackNumber: 2, discNumber: 1, duration: 289, year: 2001, indexedAt: 1700000000000, albumArt: null,
      sources: { plex: { id: 'plex-srv1-42', plexRatingKey: '42', plexServerId: 'srv1', confidence: 1, fromLibrary: true } },
    });
  });
  test('an item with no title, artist or source is dropped', () => {
    expect(P.libraryRow('plex', item({ title: '' }))).toBe(null);
    expect(P.libraryRow('plex', item({ artist: null }))).toBe(null);
    expect(P.libraryRow('plex', item({ source: null }))).toBe(null);
    expect(P.libraryRow('plex', item({ source: {} }))).toBe(null); // no id to key it by
  });
  test('a source never carries art (its URL may hold a token)', () => {
    const row = P.libraryRow('plex', item({ source: { id: 'plex-srv1-42', albumArt: 'http://x/thumb?X-Plex-Token=T' } }));
    expect(row.sources.plex.albumArt).toBeUndefined();
    expect(JSON.stringify(row)).not.toContain('X-Plex-Token');
  });
});

describe('applyLibraryPage', () => {
  const r = (id, title = id) => P.libraryRow('plex', item({ title, source: { id } }));
  test('a full read replaces; a later page of it adds', () => {
    const first = P.applyLibraryPage([r('a'), r('b')], [r('c')], { replace: true });
    expect(first.map(x => x.id)).toEqual(['c']);
    expect(P.applyLibraryPage(first, [r('d')], {}).map(x => x.id)).toEqual(['c', 'd']);
  });
  test('an incremental read updates rows by id and adds new ones', () => {
    const out = P.applyLibraryPage([r('a', 'Old'), r('b')], [r('a', 'New'), r('c')], {});
    expect(out.map(x => [x.id, x.title])).toEqual([['a', 'New'], ['b', 'b'], ['c', 'c']]);
  });
});

describe('refreshPlan: when to read the library again', () => {
  const now = 10 * 24 * 3600 * 1000;
  const H = 3600 * 1000;
  test('nothing cached, or the plug-in\'s settings changed: a full read', () => {
    expect(P.refreshPlan(null, { now, configKey: 'k' })).toEqual({ full: true, since: null });
    expect(P.refreshPlan({ configKey: 'old', fullAt: now - H, readAt: now - H }, { now, configKey: 'k' })).toEqual({ full: true, since: null });
  });
  test('a day since the last full read: a full read (it catches deletions)', () => {
    expect(P.refreshPlan({ configKey: 'k', fullAt: now - 25 * H, readAt: now - 7 * H }, { now, configKey: 'k' })).toEqual({ full: true, since: null });
  });
  test('6 hours since the last read: what\'s new since then', () => {
    expect(P.refreshPlan({ configKey: 'k', fullAt: now - 10 * H, readAt: now - 7 * H }, { now, configKey: 'k' }))
      .toEqual({ full: false, since: Math.floor((now - 7 * H) / 1000) });
  });
  test('read recently: nothing', () => {
    expect(P.refreshPlan({ configKey: 'k', fullAt: now - 2 * H, readAt: now - H }, { now, configKey: 'k' })).toBe(null);
  });
  test('forced (the switch turned on, the settings saved): a full read', () => {
    expect(P.refreshPlan({ configKey: 'k', fullAt: now - H, readAt: now - H }, { now, configKey: 'k', force: true })).toEqual({ full: true, since: null });
  });
});

describe('configKey: what the plug-in\'s library depends on, never a credential', () => {
  test('stable for the same config, different when it changes, and a hash not the values', () => {
    const a = P.configKey({ authToken: 'SECRET', libraries: [{ key: '1' }] });
    expect(a).toBe(P.configKey({ libraries: [{ key: '1' }], authToken: 'SECRET' }));
    expect(a).not.toBe(P.configKey({ authToken: 'SECRET', libraries: [{ key: '2' }] }));
    expect(a).not.toContain('SECRET');
  });
});

describe('showsLibrary: which plug-ins\' libraries the Collection shows', () => {
  const plex = { id: 'plex', capabilities: { library: true }, isConfigured: (c) => !!(c && c.authToken) };
  test('the capability, turned on, set up, and its switch not off', () => {
    const ok = { active: true, libraryOff: false, config: { authToken: 't' } };
    expect(P.showsLibrary(plex, ok)).toBe(true);
    expect(P.showsLibrary({ ...plex, capabilities: {} }, ok)).toBe(false);
    expect(P.showsLibrary(plex, { ...ok, active: false })).toBe(false);
    expect(P.showsLibrary(plex, { ...ok, libraryOff: true })).toBe(false);
    expect(P.showsLibrary(plex, { ...ok, config: {} })).toBe(false); // signed out
    expect(P.showsLibrary(plex, { ...ok, signedIn: false })).toBe(false);
  });
});

describe('readLibrary: every page by the plan', () => {
  const pageOf = (ids) => ({ items: ids.map(id => item({ title: id, source: { id } })) });
  test('a full read walks the cursor and starts over', async () => {
    const plugin = { getLibrary: jest.fn(async (config, { cursor }) => (cursor ? { ...pageOf(['c']), next: null } : { ...pageOf(['a', 'b']), next: 'p2' })) };
    const rows = await P.readLibrary(plugin, { k: 1 }, { pluginId: 'plex', plan: { full: true, since: null }, previousRows: [{ id: 'old' }] });
    expect(rows.map(r => r.id)).toEqual(['a', 'b', 'c']);
    expect(plugin.getLibrary).toHaveBeenNthCalledWith(1, { k: 1 }, { since: null, cursor: null });
    expect(plugin.getLibrary).toHaveBeenNthCalledWith(2, { k: 1 }, { since: null, cursor: 'p2' });
  });
  test('a read of what\'s new passes `since` and updates the previous rows', async () => {
    const prev = [P.libraryRow('plex', item({ title: 'Old', source: { id: 'a' } }))];
    const plugin = { getLibrary: jest.fn(async () => ({ items: [item({ title: 'New', source: { id: 'a' } }), item({ title: 'b', source: { id: 'b' } })], next: null })) };
    const rows = await P.readLibrary(plugin, {}, { pluginId: 'plex', plan: { full: false, since: 123 }, previousRows: prev });
    expect(plugin.getLibrary).toHaveBeenCalledWith({}, { since: 123, cursor: null });
    expect(rows.map(r => [r.id, r.title])).toEqual([['a', 'New'], ['b', 'b']]);
  });
  test('a failed page throws (the caller keeps its cache); a runaway cursor stops', async () => {
    await expect(P.readLibrary({ getLibrary: async () => { throw new Error('HTTP 500'); } }, {}, { pluginId: 'plex', plan: { full: true } })).rejects.toThrow('HTTP 500');
    await expect(P.readLibrary({ getLibrary: async () => ({ items: [], next: 'again' }) }, {}, { pluginId: 'plex', plan: { full: true }, maxPages: 3 })).rejects.toThrow('stopped after 3 pages');
  });
});
