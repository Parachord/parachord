/**
 * parachord#1705 causes 1 and 3: the Apple Music push never appends tracks the
 * playlist already has.
 *
 * 1. A read of the current tracks that fails fails the push (retried next
 *    sync). It used to assume the playlist was empty and POST every track,
 *    adding the whole list again on each sync.
 * 3. Apple can list a posted catalog id under another id (the same song on
 *    another release). The diff compared ids only, so it posted that song again
 *    on every push. A remote track with the same artist and title counts as
 *    present.
 */

const am = require('../../sync-providers/applemusic');

const TOKEN = JSON.stringify({ developerToken: 'dev', userToken: 'usr' });

function remoteSong(catalogId, artist, title) {
  return {
    id: `i.${catalogId}`,
    attributes: { name: title, artistName: artist, albumName: 'Album', playParams: { catalogId } },
  };
}

function want(catalogId, artist, title) {
  return { appleMusicCatalogId: catalogId, artist, title };
}

// A fake Apple Music: GET tracks answers `remote` (or fails), GET the playlist
// answers a snapshot, POST/PUT are recorded.
function fakeApple({ remote = [], readStatus = 200, putStatus = 200 } = {}) {
  const posts = [];
  const puts = [];
  global.fetch = jest.fn(async (url, init = {}) => {
    const method = init.method || 'GET';
    if (method === 'POST') {
      posts.push(JSON.parse(init.body).data.map(d => d.id));
      return { ok: true, status: 201, json: async () => ({}) };
    }
    if (method === 'PUT') {
      puts.push(JSON.parse(init.body).data.map(d => d.id));
      return { ok: putStatus < 300, status: putStatus, statusText: '', json: async () => ({}), text: async () => '' };
    }
    if (/\/tracks/.test(url)) {
      if (readStatus !== 200) {
        return { ok: false, status: readStatus, statusText: 'Server Error', headers: { get: () => null }, json: async () => ({}) };
      }
      return { ok: true, status: 200, json: async () => ({ data: remote }) };
    }
    return { ok: true, status: 200, json: async () => ({ data: [{ attributes: { lastModifiedDate: 'snap' } }] }) };
  });
  return { posts, puts };
}

describe('Apple Music push never re-appends what the playlist has (#1705)', () => {
  afterEach(() => { delete global.fetch; });

  test('a failed read fails the push and posts nothing', async () => {
    const { posts, puts } = fakeApple({ readStatus: 500 });
    await expect(am.updatePlaylistTracks('p.1', [want('1', 'A', 'One'), want('2', 'B', 'Two')], TOKEN))
      .rejects.toThrow(/couldn.t read/i);
    expect(posts).toEqual([]);
    expect(puts).toEqual([]);
  });

  test('a 404 on the first page is an empty playlist (a new one), so every track is posted', async () => {
    const { posts } = fakeApple({ readStatus: 404 });
    const result = await am.updatePlaylistTracks('p.new', [want('1', 'A', 'One'), want('2', 'B', 'Two')], TOKEN);
    expect(posts).toEqual([['1', '2']]);
    expect(result).toMatchObject({ success: true, added: 2 });
  });

  test('a 404 after the first page is an incomplete read: the push fails and posts nothing', async () => {
    const posts = [];
    let page = 0;
    global.fetch = jest.fn(async (url, init = {}) => {
      if ((init.method || 'GET') === 'POST') { posts.push(url); return { ok: true, json: async () => ({}) }; }
      page += 1;
      if (page === 1) {
        return { ok: true, status: 200, json: async () => ({ data: [remoteSong('1', 'A', 'One')], next: '/v1/me/library/playlists/p.1/tracks?offset=100' }) };
      }
      return { ok: false, status: 404, statusText: 'Not Found', headers: { get: () => null }, json: async () => ({}) };
    });
    const err = await am.updatePlaylistTracks('p.1', [want('1', 'A', 'One'), want('2', 'B', 'Two')], TOKEN).catch(e => e);
    expect(err.message).toMatch(/couldn.t read/i);
    // A 404 status reads as a deleted playlist; this one is live.
    expect(err.status).toBeUndefined();
    expect(err.message).not.toMatch(/404|Not Found/);
    expect(posts).toEqual([]);
  });

  test('a 404 on the add carries its status, which is how a deleted playlist is noticed (#1719)', async () => {
    global.fetch = jest.fn(async () => ({ ok: false, status: 404, statusText: 'Not Found', headers: { get: () => null }, json: async () => ({}) }));
    const err = await am.updatePlaylistTracks('p.gone', [want('1', 'A', 'One')], TOKEN).catch(e => e);
    expect(err.status).toBe(404);
  });

  test('a read that comes back without a list fails the push too', async () => {
    const { posts } = fakeApple();
    const spy = jest.spyOn(am, 'fetchPlaylistTracks').mockResolvedValue(null);
    await expect(am.updatePlaylistTracks('p.1', [want('1', 'A', 'One')], TOKEN)).rejects.toThrow();
    expect(posts).toEqual([]);
    spy.mockRestore();
  });

  test('only the tracks the remote lacks are posted', async () => {
    const { posts } = fakeApple({ remote: [remoteSong('1', 'A', 'One')] });
    const result = await am.updatePlaylistTracks('p.1', [want('1', 'A', 'One'), want('2', 'B', 'Two')], TOKEN);
    expect(posts).toEqual([['2']]);
    expect(result).toMatchObject({ success: true, added: 1 });
  });

  test('a track Apple lists under another id counts as present', async () => {
    // Desktop posts 111; Apple's playlist shows the same song as 999.
    const { posts, puts } = fakeApple({ remote: [remoteSong('999', 'Winter Sleep', 'We’re Sleeping')] });
    const result = await am.updatePlaylistTracks('p.1', [want('111', 'Winter Sleep', "We're Sleeping")], TOKEN);
    expect(posts).toEqual([]);
    expect(puts).toEqual([]);
    expect(result).toMatchObject({ success: true, added: 0, removed: 0 });
  });

  test('an aliased track is not a removal, so it does not force a replace', async () => {
    const { posts, puts } = fakeApple({ remote: [remoteSong('999', 'Winter Sleep', 'Sleeping'), remoteSong('1', 'A', 'One')] });
    await am.updatePlaylistTracks('p.1', [want('111', 'Winter Sleep', 'Sleeping'), want('1', 'A', 'One'), want('2', 'B', 'Two')], TOKEN);
    expect(puts).toEqual([]);
    expect(posts).toEqual([['2']]);
  });

  test('a different song by the same artist is still added', async () => {
    const { posts, puts } = fakeApple({ remote: [remoteSong('999', 'Winter Sleep', 'Sleeping')] });
    await am.updatePlaylistTracks('p.1', [want('999', 'Winter Sleep', 'Sleeping'), want('111', 'Winter Sleep', 'Awake')], TOKEN);
    expect(posts).toEqual([['111']]);
    expect(puts).toEqual([]);
  });

  test('a replace keeps an aliased song under the id Apple already lists it as', async () => {
    const { puts } = fakeApple({ remote: [remoteSong('999', 'Winter Sleep', 'Sleeping'), remoteSong('3', 'C', 'Three')] });
    await am.updatePlaylistTracks('p.1', [want('111', 'Winter Sleep', 'Sleeping')], TOKEN);
    expect(puts).toEqual([['999']]);
  });

  test('a real removal still goes through PUT', async () => {
    const { puts } = fakeApple({ remote: [remoteSong('1', 'A', 'One'), remoteSong('3', 'C', 'Three')] });
    await am.updatePlaylistTracks('p.1', [want('1', 'A', 'One')], TOKEN);
    expect(puts).toEqual([['1']]);
  });
});
