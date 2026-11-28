/**
 * #1518 step 3: the sync setup dialog's defaults come from the provider's
 * declared playlistRules, not from `providerId === 'listenbrainz'`.
 *
 *   createNeedsOptIn (step 2)   the dialog offers "Push my Parachord playlists
 *                               to <service>", off by default
 *   importsAllPlaylists (new)   the service imports every playlist unless
 *                               excluded, so the playlist step pre-ticks all
 *                               but the excluded ones, and unticking one
 *                               excludes it (suppressSync)
 * ListenBrainz declares both; Spotify and Apple Music neither. The defaults
 * come out exactly as before for all three.
 */
const fs = require('fs');
const path = require('path');
const D = require('../../src/renderer/lib/sync-setup-defaults');

const ROOT = path.join(__dirname, '../..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const P = (id) => {
  const p = require(`../../sync-providers/${id}`);
  return { id: p.id, playlistRules: p.playlistRules };
};
const LB = P('listenbrainz');
const SP = P('spotify');
const AM = P('applemusic');

test('ListenBrainz declares that it imports every playlist unless excluded; the others don\'t', () => {
  expect(LB.playlistRules.importsAllPlaylists).toBe(true);
  expect(SP.playlistRules.importsAllPlaylists).toBeUndefined();
  expect(AM.playlistRules.importsAllPlaylists).toBeUndefined();
});

describe('push local playlists', () => {
  test('offered, and off by default, only where creates need the opt-in (as before: ListenBrainz)', () => {
    expect([LB, SP, AM].map(D.offersPushLocalPlaylists)).toEqual([true, false, false]);
    expect([LB, SP, AM].map(p => D.pushLocalPlaylistsDefault(p, undefined))).toEqual([false, true, true]);
  });
  test('a saved choice wins', () => {
    expect(D.pushLocalPlaylistsDefault(LB, { pushLocalPlaylists: true })).toBe(true);
    expect(D.pushLocalPlaylistsDefault(SP, { pushLocalPlaylists: false })).toBe(false);
  });
});

describe('the playlist selection', () => {
  const playlists = [{ externalId: 'a' }, { externalId: 'b' }, { externalId: 'c' }, {}];
  test('an exclude list only where the service imports everything', () => {
    expect([LB, SP, AM].map(D.selectionExcludes)).toEqual([true, false, false]);
  });
  test('pre-ticked: every fetched playlist but the excluded ones', () => {
    expect(D.preselectAllBut(playlists, ['b'])).toEqual(['a', 'c']);
    expect(D.preselectAllBut(playlists, null)).toEqual(['a', 'b', 'c']);
  });
  test('excluded on save: every fetched playlist left unticked', () => {
    expect(D.uncheckedIds(playlists, ['a'])).toEqual(['b', 'c']);
    expect(D.uncheckedIds(playlists, [])).toEqual(['a', 'b', 'c']);
  });
});

describe('app.js and the dialog ask the rules, naming no service', () => {
  const app = read('src/renderer/app.js');
  const dialog = read('src/renderer/components/sync-setup-dialog.js');
  test('opening the dialog reads the provider, and fails closed without it', () => {
    expect(app).toContain('const providerInfo = await syncProviderInfo(providerId);');
    expect(app).toContain('playlistRules: providerInfo.playlistRules || {},');
    expect(app).toContain('pushLocalPlaylists: pushLocalPlaylistsDefault(providerInfo, existingSettings)');
    expect(app).not.toContain("(providerId === 'listenbrainz' ? false : true)");
  });
  test('saving excludes the unticked ones on a service that imports everything, by its own id', () => {
    expect(app).toContain('if (selectionExcludes({ playlistRules: syncSetupModal.playlistRules }) && settings.syncPlaylists && Array.isArray(playlists)) {');
    expect(app).toContain('for (const externalId of uncheckedIds(playlists, selectedPlaylists)) {');
    expect(app).toContain('await window.electron.playlists.suppressSync(providerId, externalId);');
    expect(app).not.toContain("suppressSync('listenbrainz', p.externalId)");
  });
  test('the dialog shows the checkbox and pre-ticks by the rules, with the service\'s own name', () => {
    expect(dialog).toContain('offersPushLocalPlaylists(setupProvider) && React.createElement(');
    expect(dialog).toContain('if (selectionExcludes(setupProvider)) {');
    expect(dialog).toContain('`Push my Parachord playlists to ${serviceName}`');
    expect(dialog).not.toContain("syncSetupModal.providerId === 'listenbrainz'");
  });
});
