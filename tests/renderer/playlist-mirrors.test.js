// lib/playlist-mirrors.js: a playlist's remote copies, for delete cleanup.
const { getPlaylistMirrorTargets, PROVIDER_LABEL } = require('../../src/renderer/lib/playlist-mirrors');

test('the source first, then each push mirror with an id', () => {
  expect(getPlaylistMirrorTargets({
    syncedFrom: { resolver: 'spotify', externalId: 'sp1' },
    syncedTo: { applemusic: { externalId: 'am1' }, listenbrainz: {} },
  })).toEqual([
    { providerId: 'spotify', externalId: 'sp1', role: 'source' },
    { providerId: 'applemusic', externalId: 'am1', role: 'mirror' },
  ]);
});

test('nothing synced, or no playlist: no targets', () => {
  expect(getPlaylistMirrorTargets({ title: 'Local' })).toEqual([]);
  expect(getPlaylistMirrorTargets(null)).toEqual([]);
  expect(getPlaylistMirrorTargets({ syncedFrom: { resolver: 'spotify' } })).toEqual([]);
});

test('labels for the sync services', () => {
  expect(PROVIDER_LABEL.applemusic).toBe('Apple Music');
});

// The playlist page's "where it syncs" badges (#1640): one per push mirror,
// whether or not the playlist was pulled from a service. The pull source is
// left out (its "Source: X" line already says it). Mobile's rule:
// PlaylistOrigin.pushMirrors.
describe('pushMirrors', () => {
  const { pushMirrors } = require('../../src/renderer/lib/playlist-mirrors');

  test('a pulled playlist lists the services it pushes to, not its source', () => {
    expect(pushMirrors({
      syncedFrom: { resolver: 'spotify', externalId: 'sp1' },
      syncedTo: { applemusic: { externalId: 'am1' }, listenbrainz: { externalId: 'lb1' } },
    })).toEqual(['applemusic', 'listenbrainz']);
  });

  test('a source pushed back to (syncedTo of the source itself) is not a mirror', () => {
    expect(pushMirrors({
      syncedFrom: { resolver: 'spotify', externalId: 'sp1' },
      syncedTo: { spotify: { externalId: 'sp1' }, applemusic: { externalId: 'am1' } },
    })).toEqual(['applemusic']);
  });

  test('a local playlist lists every service it syncs to', () => {
    expect(pushMirrors({ syncedTo: { spotify: { externalId: 'x' }, applemusic: { externalId: 'y' } } })).toEqual(['spotify', 'applemusic']);
  });

  test('nothing to show', () => {
    expect(pushMirrors({ syncedFrom: { resolver: 'spotify' }, syncedTo: { spotify: { externalId: 'sp1' } } })).toEqual([]);
    expect(pushMirrors({ syncedFrom: { resolver: 'spotify' } })).toEqual([]);
    expect(pushMirrors(null)).toEqual([]);
  });
});

describe('the playlist page shows every push mirror (its sync line)', () => {
  const read = (p) => require('fs').readFileSync(require('path').join(__dirname, '../..', p), 'utf8');
  test('from pushMirrors, never only for playlists without a source', () => {
    const page = read('src/renderer/components/playlist-view-page.js');
    expect(page).not.toMatch(/selectedPlaylist\?\.syncedTo && !selectedPlaylist\.syncedFrom/);
    expect(page).toContain('const model = syncLineModel(selectedPlaylist, {');
    expect(read('src/renderer/lib/playlist-sync-line.js')).toContain('const mirrors = pushMirrors(playlist);');
  });
});

describe('stopSyncingTargets: what deleting a playlist here keeps from coming back', () => {
  const { stopSyncingTargets } = require('../../src/renderer/lib/playlist-mirrors');

  test('its source, every mirror, and a saved link syncedTo lost, each once', () => {
    const playlist = {
      id: 'spotify-s1',
      syncedFrom: { resolver: 'spotify', externalId: 's1' },
      syncedTo: { listenbrainz: { externalId: 'lb-1' }, applemusic: { externalId: 'am-1', pendingAction: 'remote-deleted' } },
    };
    const links = {
      'spotify-s1': { listenbrainz: { externalId: 'lb-1' }, tidal: { externalId: 'td-1' } },
      'other': { listenbrainz: { externalId: 'lb-9' } },
    };
    expect(stopSyncingTargets(playlist, links)).toEqual([
      { providerId: 'spotify', externalId: 's1' },
      { providerId: 'listenbrainz', externalId: 'lb-1' },
      { providerId: 'applemusic', externalId: 'am-1' },
      { providerId: 'tidal', externalId: 'td-1' },
    ]);
  });

  test('a playlist made here with no links has nothing to keep away', () => {
    expect(stopSyncingTargets({ id: 'local-1' }, {})).toEqual([]);
    expect(stopSyncingTargets(null, null)).toEqual([]);
  });
});

describe('unselectTargets: a deleted playlist is unticked in each service\'s sync selection', () => {
  const { unselectTargets } = require('../../src/renderer/lib/playlist-mirrors');
  // Saving a service's settings lifts the suppression of every ticked id
  // (#911), so a deleted playlist left ticked came back on the next save.
  const settings = {
    applemusic: { enabled: true, syncPlaylists: true, selectedPlaylistIds: ['p.1', 'p.2', 'p.3'] },
    spotify: { enabled: true, selectedPlaylistIds: ['s1'] },
    listenbrainz: { enabled: true },
  };

  test('only the services that had one ticked change, and only that id goes', () => {
    const changed = unselectTargets(settings, [
      { providerId: 'applemusic', externalId: 'p.2' },
      { providerId: 'listenbrainz', externalId: 'lb-1' },
      { providerId: 'spotify', externalId: 'not-ticked' },
    ]);
    expect(changed).toEqual({
      applemusic: { enabled: true, syncPlaylists: true, selectedPlaylistIds: ['p.1', 'p.3'] },
    });
    expect(settings.applemusic.selectedPlaylistIds).toEqual(['p.1', 'p.2', 'p.3']);
  });

  test('nothing ticked, nothing changes', () => {
    expect(unselectTargets(settings, [])).toEqual({});
    expect(unselectTargets(null, [{ providerId: 'spotify', externalId: 's1' }])).toEqual({});
  });
});
