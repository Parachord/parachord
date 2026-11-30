/**
 * #1518 step 2: the playlist push loops' rules, declared by the sync
 * providers instead of tested by name in the renderer.
 *
 * Both push loops in app.js (the background sync and the manual sync) had
 * the same inline rules, each naming ListenBrainz, Spotify and Apple Music:
 *   - a channel override is authoritative;
 *   - a playlist pulled from ListenBrainz isn't auto-mirrored elsewhere;
 *   - a hosted XSPF isn't created on ListenBrainz without an opt-in;
 *   - ListenBrainz creates your playlists only with "push local playlists"
 *     on, or an override that names it;
 *   - after 3 failed ListenBrainz writes in a row, stop until next cycle.
 * Now the provider declares `playlistRules` (sync-providers/*.js, passed on by
 * sync:get-providers) and one gate in sync-engine/playlist-push-candidate.js
 * reads them. The old name-based functions stay for the Sync menu; the
 * matrix below proves the new gate gives the same answers as the old
 * inline rules for every combination.
 */
const fs = require('fs');
const path = require('path');
const C = require('../../sync-engine/playlist-push-candidate');

const ROOT = path.join(__dirname, '../..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const pick = (p) => ({ id: p.id, displayName: p.displayName, playlistRules: p.playlistRules });
const PROVIDERS = [
  pick(require('../../sync-providers/spotify')),
  pick(require('../../sync-providers/applemusic')),
  pick(require('../../sync-providers/listenbrainz')),
];
const byId = Object.fromEntries(PROVIDERS.map(p => [p.id, p]));

describe('the providers declare their playlist rules', () => {
  test('ListenBrainz: its playlists mirror elsewhere only on opt-in, hosted and local creates need opt-in, a breaker of 3, and source rank 3', () => {
    expect(byId.listenbrainz.playlistRules).toEqual({ sourceRank: 3, mirrorsOnlyOnOptIn: true, hostedNeedsOptIn: true, createNeedsOptIn: true, pushFailureBreaker: 3, importsAllPlaylists: true });
  });
  test('Spotify and Apple Music: their source rank, and Spotify\'s description limit (#1707)', () => {
    expect(byId.spotify.playlistRules).toEqual({ sourceRank: 1, descriptionMaxLength: 300 });
    expect(byId.applemusic.playlistRules).toEqual({ sourceRank: 2, descriptionFixedAtCreate: true });
  });
  test('sync:get-providers passes them on', () => {
    const src = read('main-process/ipc/sync-start.js');
    expect(src).toContain('playlistRules: p.playlistRules || {}');
  });
});

describe('createBlockedByRules gives the old inline rules\' answer for every case', () => {
  // The two push loops' inline rules, verbatim in meaning (the oracle).
  const oldInline = (playlist, providerId, chOverride, settings) => {
    if (Array.isArray(chOverride)) {
      if (!chOverride.includes(providerId)) return true;
    } else if (playlist.id.startsWith('listenbrainz-') && (providerId === 'spotify' || providerId === 'applemusic')) {
      return true;
    } else if (playlist.id.startsWith('hosted-') && providerId === 'listenbrainz') {
      return true;
    }
    const lbOptedInByOverride = Array.isArray(chOverride) && chOverride.includes('listenbrainz');
    if (providerId === 'listenbrainz' && settings?.pushLocalPlaylists !== true && !lbOptedInByOverride) return true;
    return false;
  };
  const ids = ['playlist-1', 'hosted-x', 'spotify-a', 'applemusic-b', 'listenbrainz-c', 'ai-x'];
  const overrides = [undefined, null, [], ['spotify'], ['applemusic'], ['listenbrainz'], ['spotify', 'listenbrainz'], ['applemusic', 'listenbrainz']];
  const settingsList = [undefined, {}, { pushLocalPlaylists: true }, { pushLocalPlaylists: false }];
  const cases = [];
  for (const id of ids) for (const target of PROVIDERS) for (const o of overrides) for (const s of settingsList) cases.push([id, target.id, o, s]);

  test(`all ${cases.length} combinations agree`, () => {
    const mismatches = cases.filter(([id, t, o, s]) =>
      C.createBlockedByRules({ id }, byId[t], { providers: PROVIDERS, channelOverride: o, settings: s }) !== oldInline({ id }, t, o, s));
    expect(mismatches).toEqual([]);
  });

  test('a few read plainly', () => {
    const gate = (id, t, o, s) => C.createBlockedByRules({ id }, byId[t], { providers: PROVIDERS, channelOverride: o, settings: s });
    expect(gate('listenbrainz-c', 'spotify')).toBe(true); // a pulled LB playlist doesn't flood Spotify
    expect(gate('listenbrainz-c', 'spotify', ['spotify'])).toBe(false); // unless you chose it
    expect(gate('hosted-x', 'listenbrainz', undefined, { pushLocalPlaylists: true })).toBe(true);
    expect(gate('playlist-1', 'listenbrainz')).toBe(true); // LB creates need the opt-in
    expect(gate('playlist-1', 'listenbrainz', undefined, { pushLocalPlaylists: true })).toBe(false);
    expect(gate('playlist-1', 'spotify')).toBe(false);
  });

  test('an unknown target or no providers blocks nothing it can\'t read', () => {
    expect(C.createBlockedByRules({ id: 'playlist-1' }, { id: 'newsvc', playlistRules: {} }, { providers: PROVIDERS })).toBe(false);
    expect(C.createBlockedByRules({ id: 'playlist-1' }, null, { providers: PROVIDERS })).toBe(false);
  });
});

describe('the failure breaker', () => {
  test('trips after the provider\'s limit of consecutive failures; a success resets it', () => {
    const b = C.pushFailureBreaker(byId.listenbrainz);
    expect([b.note(false), b.note(false)]).toEqual([false, false]);
    expect(b.note(true)).toBe(false);
    expect([b.note(false), b.note(false), b.note(false)]).toEqual([false, false, true]);
  });
  test('a provider with no limit never trips', () => {
    const b = C.pushFailureBreaker(byId.spotify);
    expect(Array.from({ length: 10 }, () => b.note(false)).some(Boolean)).toBe(false);
  });
});

describe('app.js reads them, in both push loops, naming no provider', () => {
  const app = read('src/renderer/app.js');
  test('the gate and the breaker', () => {
    expect((app.match(/createBlockedByRules\(playlist, targetProvider, \{ providers: syncProviders, channelOverride: channelOverrides\[playlist\.id\], settings: /g) || []).length).toBe(2);
    expect((app.match(/const pushBreaker = pushFailureBreaker\(targetProvider\);/g) || []).length).toBe(2);
    // Fail closed: a provider main didn't describe gets no creates, so a
    // failed sync:get-providers never drops ListenBrainz's opt-ins.
    expect((app.match(/if \(!targetProvider \|\| createBlockedByRules\(/g) || []).length).toBe(2);
    expect(app).toContain('const syncTargetProvider = (list, providerId) => list.find(p => p.id === providerId) || null;');
    expect(app).not.toContain("if (providerId !== 'listenbrainz') return false;");
    expect(app).not.toContain("&& (providerId === 'spotify' || providerId === 'applemusic')");
    expect(app).not.toContain("playlist.id?.startsWith('hosted-') && providerId === 'listenbrainz'");
  });
});
