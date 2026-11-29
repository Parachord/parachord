/**
 * parachord#1705 cause 2: the post-push clear of `locallyModified` counts only
 * the mirrors the push loop actually pushes to. A mirror the loop skips (a
 * pending `remote-deleted`, a channel the user turned off) never gets a newer
 * `syncedAt`, so counting it left the flag set forever, and every sync pushed
 * the playlist again (an Apple Music copy grew by its whole list each time).
 */

const { canClearLocallyModified } = require('../../sync-engine/playlist-push-candidate');

const ENABLED = ['spotify', 'applemusic', 'listenbrainz'];

function playlist(syncedTo, extra = {}) {
  return {
    id: 'spotify-abc',
    locallyModified: true,
    lastModified: 2000,
    syncedFrom: { resolver: 'spotify', externalId: 'abc' },
    syncedTo,
    ...extra,
  };
}

describe('canClearLocallyModified', () => {
  test('clears once every pushed mirror synced after the last edit', () => {
    const p = playlist({ applemusic: { externalId: 'p.1', syncedAt: 3000 } });
    expect(canClearLocallyModified(p, { enabledProviders: ENABLED })).toBe(true);
  });

  test('keeps the flag while a pushed mirror is behind', () => {
    const p = playlist({ applemusic: { externalId: 'p.1', syncedAt: 1000 } });
    expect(canClearLocallyModified(p, { enabledProviders: ENABLED })).toBe(false);
  });

  test('a mirror with a pending remote-deleted is not counted (the push loop skips it)', () => {
    const p = playlist({
      applemusic: { externalId: 'p.1', syncedAt: 3000 },
      listenbrainz: { externalId: 'mbid', syncedAt: 500, pendingAction: 'remote-deleted' },
    });
    expect(canClearLocallyModified(p, { enabledProviders: ENABLED })).toBe(true);
  });

  test('a mirror the channel override excludes is not counted', () => {
    const p = playlist({
      applemusic: { externalId: 'p.1', syncedAt: 3000 },
      listenbrainz: { externalId: 'mbid', syncedAt: 500 },
    });
    expect(canClearLocallyModified(p, { enabledProviders: ENABLED, channelOverride: ['applemusic'] })).toBe(true);
    expect(canClearLocallyModified(p, { enabledProviders: ENABLED })).toBe(false);
  });

  test('the source provider is not counted', () => {
    const p = playlist({
      spotify: { externalId: 'abc', syncedAt: 100 },
      applemusic: { externalId: 'p.1', syncedAt: 3000 },
    });
    expect(canClearLocallyModified(p, { enabledProviders: ENABLED })).toBe(true);
  });

  test('a disabled provider or one with no remote id is not counted', () => {
    const p = playlist({
      applemusic: { externalId: 'p.1', syncedAt: 3000 },
      listenbrainz: { syncedAt: 1 },
    });
    expect(canClearLocallyModified(p, { enabledProviders: ['applemusic'] })).toBe(true);
    expect(canClearLocallyModified(p, { enabledProviders: ENABLED })).toBe(true);
  });

  test('no pushed mirrors at all: clears (the flag does nothing)', () => {
    const p = playlist({ listenbrainz: { externalId: 'mbid', syncedAt: 1, pendingAction: 'remote-deleted' } });
    expect(canClearLocallyModified(p, { enabledProviders: ENABLED })).toBe(true);
  });

  test('a playlist that is not flagged, or has no mirrors, is never "cleared"', () => {
    expect(canClearLocallyModified(playlist({ applemusic: { externalId: 'p', syncedAt: 3000 } }, { locallyModified: false }), { enabledProviders: ENABLED })).toBe(false);
    expect(canClearLocallyModified(playlist(undefined), { enabledProviders: ENABLED })).toBe(false);
  });
});
