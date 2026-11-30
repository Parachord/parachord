/**
 * Deleting the playlist that's open goes back to Playlists, whichever way it
 * was deleted. The page's Delete button and the synced-delete dialog did; the
 * right-click menu's Delete and "Delete locally too" (a playlist deleted on a
 * service) didn't, and left the deleted playlist's page open, empty. The
 * right-click listener is registered once, so the helper reads the open
 * playlist and navigation through refs, never through its render's closure.
 *
 * Runs deletePlaylistLocally's own source from src/renderer/app.js with fakes.
 */

const fs = require('fs');
const path = require('path');

const src = fs.readFileSync(path.join(__dirname, '../../src/renderer/app.js'), 'utf8');
const start = src.indexOf('const deletePlaylistLocally = async (playlist) => {');
const end = src.indexOf('\n  };\n', start);
const fnSource = src.slice(start + 'const deletePlaylistLocally = '.length, end + '\n  }'.length);

function harness({ openId }) {
  const calls = [];
  const deps = {
    setPlaylists: (fn) => calls.push(['setPlaylists', fn([{ id: 'p1' }, { id: 'p2' }]).map(p => p.id)]),
    playlistCoverCache: { current: {} },
    setAllPlaylistCovers: () => {},
    selectedPlaylistRef: { current: openId ? { id: openId } : null },
    navigateToRef: { current: (view) => calls.push(['navigateTo', view]) },
    setSelectedPlaylist: (v) => calls.push(['setSelectedPlaylist', v]),
    setPlaylistTracks: (v) => calls.push(['setPlaylistTracks', v]),
    setPlaylistCoverArt: (v) => calls.push(['setPlaylistCoverArt', v]),
    setPlaylistEditMode: (v) => calls.push(['setPlaylistEditMode', v]),
    setEditedPlaylistData: (v) => calls.push(['setEditedPlaylistData', v]),
    window: { electron: { playlists: { delete: async () => {} }, store: { get: async () => [], set: async () => {} } } },
  };
  // eslint-disable-next-line no-new-func
  const make = new Function(...Object.keys(deps), `return (${fnSource});`);
  return { run: make(...Object.values(deps)), calls };
}

describe('deletePlaylistLocally', () => {
  test('deleting the open playlist clears its page and goes back to Playlists', async () => {
    const { run, calls } = harness({ openId: 'p1' });
    await run({ id: 'p1' });
    expect(calls).toContainEqual(['setPlaylists', ['p2']]);
    expect(calls).toContainEqual(['setSelectedPlaylist', null]);
    expect(calls).toContainEqual(['setPlaylistTracks', []]);
    expect(calls).toContainEqual(['setPlaylistEditMode', false]);
    expect(calls).toContainEqual(['navigateTo', 'playlists']);
  });

  test('deleting another playlist leaves the page you\'re on alone', async () => {
    const { run, calls } = harness({ openId: 'p2' });
    await run({ id: 'p1' });
    expect(calls.map(c => c[0])).not.toContain('navigateTo');
    expect(calls.map(c => c[0])).not.toContain('setSelectedPlaylist');
  });
});
