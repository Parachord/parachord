/**
 * src/renderer/lib/playlist-twins-view.js: what a duplicate playlist
 * says, and when merging waits (#1716).
 */

const { twinView, twinsSummary, EXTRAS_SHOWN } = require('../../src/renderer/lib/playlist-twins-view');

const NAMES = { spotify: 'Spotify', applemusic: 'Apple Music', listenbrainz: 'ListenBrainz' };
const nameOf = (id) => NAMES[id] || id;
const keep = { id: 'k', title: 'Mia', syncedFrom: { resolver: 'applemusic', externalId: 'p' }, syncedTo: { listenbrainz: { externalId: 'r' } } };
const drop = { id: 'd', title: 'Mia', syncedFrom: { resolver: 'listenbrainz', externalId: 'r' }, syncedTo: {} };
const byId = (...ps) => new Map(ps.map(p => [p.id, p]));
const twin = (shape = 'shared-remote') => ({ keepId: 'k', dropId: 'd', providerId: 'listenbrainz', externalId: 'r', shape });

describe('twinView', () => {
  test('a re-imported mirror: it already syncs there, and nothing is deleted', () => {
    const v = twinView(twin(), byId(keep, drop), nameOf);
    expect(v.banner.title).toBe('Duplicate of “Mia”');
    expect(v.banner.text).toBe('This copy came from ListenBrainz. “Mia” comes from Apple Music and already syncs to this ListenBrainz playlist.');
    expect(v.dialog.description).toBe('This copy is removed here. Nothing is deleted on ListenBrainz: “Mia” keeps syncing to that playlist.');
    expect(v.dialog.keepWith).toBe('Merge');
    expect(v.dialog.title).toBe('Merge into “Mia”?');
    expect(v.dialog.keepWithout).toBe('');
    expect(v.waiting).toBe(false);
  });

  test('a replacement: the source takes it over with its own tracks', () => {
    const v = twinView(twin('replaced-mirror'), byId(keep, drop), nameOf);
    expect(v.banner.text).toMatch(/can sync to this ListenBrainz playlist instead\.$/);
    expect(v.dialog.description).toMatch(/syncs its own tracks to that playlist from now on\.$/);
  });

  test('the copy\'s own copies elsewhere are named: they stay, no longer synced', () => {
    const withMirrors = { ...drop, syncedTo: { spotify: { externalId: 's' }, applemusic: { externalId: 'a' }, tidal: { externalId: 't', pendingAction: 'remote-deleted' } } };
    const v = twinView(twin(), byId(keep, withMirrors), nameOf);
    expect(v.dialog.description.split('\n\n')[1]).toBe('This copy’s own copies on Spotify and Apple Music stay there, no longer synced.');
    const backToSource = { ...drop, syncedTo: { applemusic: { externalId: 'p' } } };
    expect(twinView(twin(), byId(keep, backToSource), nameOf).dialog.description).not.toMatch(/own copies/);
  });

  test('songs only in the copy: counted, a few shown, the rest summed, and an add-first choice', () => {
    const extras = Array.from({ length: EXTRAS_SHOWN + 3 }, (_, i) => ({ artist: 'A', title: `T${i}` }));
    const v = twinView(twin(), byId(keep, drop), nameOf, extras);
    expect(v.dialog.extrasTitle).toBe('11 songs only in this copy');
    expect(v.dialog.extrasShown).toHaveLength(EXTRAS_SHOWN);
    expect(v.dialog.extrasMore).toBe('and 3 more songs');
    expect(v.dialog.keepWith).toBe('Add 11 songs');
    expect(v.dialog.keepWithout).toBe('Leave them out');
    expect(twinView(twin(), byId(keep, drop), nameOf, [{ artist: 'A', title: 'T' }]).dialog.extrasTitle).toBe('1 song only in this copy');
  });

  test('unsent edits on either side make it wait', () => {
    expect(twinView(twin(), byId({ ...keep, locallyModified: true }, drop), nameOf).waiting).toBe(true);
    const v = twinView(twin(), byId(keep, { ...drop, locallyModified: true }), nameOf);
    expect(v.waiting).toBe(true);
    expect(v.banner.text).toBe('You can merge them after the next sync sends your changes.');
  });

  test('the review list row', () => {
    expect(twinView(twin(), byId(keep, drop), nameOf).row).toEqual({ title: 'Mia', text: 'From ListenBrainz · same as the Apple Music playlist' });
  });

  test('a pair whose playlist is gone shows nothing', () => {
    expect(twinView(twin(), byId(keep), nameOf)).toBeNull();
  });
});

describe('twinsSummary', () => {
  test('one, many, none', () => {
    expect(twinsSummary(1).title).toBe('1 duplicate playlist');
    expect(twinsSummary(14).title).toBe('14 duplicate playlists');
    expect(twinsSummary(0)).toBeNull();
  });
});
