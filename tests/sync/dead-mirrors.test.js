/**
 * A playlist deleted on a provider only got flagged when a push hit it, and an
 * unedited playlist never pushes, so a mirror could sit dead for months (#1269).
 * Each sync now compares against the full remote list, then confirms each
 * suspect with its own request. Only a definite "gone" flags a mirror: a partial
 * fetch alone must never flag anything.
 */

const {
  suspectedDeadMirrors, flagDeadMirrors, clearReturnedMirrors, isRemoteMissing, confirmRemoteGone, DEAD_MIRROR_MASS_FLOOR,
} = require('../../sync-engine/dead-mirrors');

const mirror = (id, externalId, extra = {}) => ({ id, title: id, syncedTo: { listenbrainz: { externalId, ...extra } } });
const remote = (...ids) => ids.map((externalId) => ({ externalId }));
const statusFrom = (table) => jest.fn(async (id) => table[id] || { exists: true, isPublic: true });
const options = (over) => ({ providerId: 'listenbrainz', token: 'tok', sleep: async () => {}, log: { warn() {}, log() {} }, ...over });

describe('suspectedDeadMirrors', () => {
  test('a mirror missing from the full list is a suspect, one that is listed is not', () => {
    const playlists = [mirror('a', 'gone'), mirror('b', 'there')];
    expect(suspectedDeadMirrors(playlists, 'listenbrainz', remote('there')).map((s) => s.externalId)).toEqual(['gone']);
  });

  test('ignores other providers, playlists with no mirror, and ones already flagged', () => {
    const playlists = [
      { id: 'none', title: 'none' },
      { id: 'other', syncedTo: { spotify: { externalId: 'sp' } } },
      mirror('flagged', 'x', { pendingAction: 'remote-deleted' }),
    ];
    expect(suspectedDeadMirrors(playlists, 'listenbrainz', remote())).toEqual([]);
  });
});

describe('flagDeadMirrors', () => {
  test('flags a mirror only when the provider confirms it is gone', async () => {
    const provider = { playlistStatus: statusFrom({ gone: { exists: false, isPublic: null } }) };
    const playlists = [mirror('a', 'gone'), mirror('b', 'there')];
    const result = await flagDeadMirrors(playlists, remote('there'), provider, options());
    expect(result.flagged).toBe(1);
    expect(result.playlists[0].syncedTo.listenbrainz).toEqual({ externalId: 'gone', pendingAction: 'remote-deleted' });
    expect(result.playlists[1]).toBe(playlists[1]);
    // The suspect, then a listed playlist, to know the service is answering (#1719).
    expect(provider.playlistStatus.mock.calls).toEqual([['gone', 'tok'], ['there', 'tok']]);
  });

  test('a suspect that still exists is left alone: the fetch was just partial', async () => {
    const provider = { playlistStatus: statusFrom({}) };
    const playlists = [mirror('a', 'missing-from-list')];
    const result = await flagDeadMirrors(playlists, remote(), provider, options());
    expect(result.flagged).toBe(0);
    expect(result.playlists).toBe(playlists);
  });

  test('an unclear answer or a thrown error flags nothing', async () => {
    const playlists = [mirror('a', 'x'), mirror('b', 'y')];
    const provider = {
      playlistStatus: jest.fn(async (id) => {
        if (id === 'x') return { exists: null, isPublic: null };
        throw new Error('429');
      }),
    };
    const result = await flagDeadMirrors(playlists, remote(), provider, options());
    expect(result.flagged).toBe(0);
    expect(result.playlists).toBe(playlists);
  });

  test('keeps the rest of the mirror and the other providers', async () => {
    const provider = { playlistStatus: statusFrom({ gone: { exists: false, isPublic: null } }) };
    const playlists = [{
      id: 'a',
      title: 'a',
      tracks: [1],
      syncedTo: { listenbrainz: { externalId: 'gone', snapshotId: 's', syncedAt: 5 }, spotify: { externalId: 'sp' } },
    }];
    const { playlists: out } = await flagDeadMirrors(playlists, remote(), provider, options());
    expect(out[0]).toEqual({
      id: 'a',
      title: 'a',
      tracks: [1],
      syncedTo: {
        listenbrainz: { externalId: 'gone', snapshotId: 's', syncedAt: 5, pendingAction: 'remote-deleted' },
        spotify: { externalId: 'sp' },
      },
    });
    expect(playlists[0].syncedTo.listenbrainz.pendingAction).toBeUndefined();
  });

  test('a provider with no status check does nothing', async () => {
    const playlists = [mirror('a', 'x')];
    const result = await flagDeadMirrors(playlists, remote(), {}, options());
    expect(result).toEqual({ playlists, flagged: 0, suspects: 0 });
  });

  test('too many suspects at once means a bad fetch: no requests and no flags', async () => {
    const provider = { playlistStatus: statusFrom({}) };
    const playlists = Array.from({ length: DEAD_MIRROR_MASS_FLOOR + 1 }, (_, i) => mirror(`p${i}`, `x${i}`));
    const result = await flagDeadMirrors(playlists, remote(), provider, options());
    expect(result.flagged).toBe(0);
    expect(provider.playlistStatus).not.toHaveBeenCalled();
  });

  test('exactly the floor is still checked', async () => {
    const provider = { playlistStatus: jest.fn(async () => ({ exists: false, isPublic: null })) };
    const playlists = Array.from({ length: DEAD_MIRROR_MASS_FLOOR }, (_, i) => mirror(`p${i}`, `x${i}`));
    const result = await flagDeadMirrors(playlists, remote(), provider, options());
    expect(result.flagged).toBe(DEAD_MIRROR_MASS_FLOOR);
  });
});

describe('a 404 is trusted only while the service is answering (#1719)', () => {
  test('a service that answers 404 for everything flags nothing', async () => {
    const provider = { playlistStatus: jest.fn(async () => ({ exists: false, isPublic: null })) };
    const playlists = [mirror('a', 'x'), mirror('b', 'y')];
    const result = await flagDeadMirrors(playlists, remote('there'), provider, options());
    expect(result.flagged).toBe(0);
    expect(result.playlists).toBe(playlists);
    // One check covers every suspect.
    expect(provider.playlistStatus.mock.calls.map(([id]) => id)).toEqual(['x', 'y', 'there']);
  });

  test.each([
    ['unclear', async () => ({ exists: null, isPublic: null })],
    ['failing', async () => { throw new Error('503'); }],
  ])('a %s answer for the listed playlist flags nothing', async (_name, control) => {
    const provider = { playlistStatus: jest.fn(async (id) => (id === 'there' ? control() : { exists: false, isPublic: null })) };
    const playlists = [mirror('a', 'gone')];
    const result = await flagDeadMirrors(playlists, remote('there'), provider, options());
    expect(result.playlists).toBe(playlists);
  });

  test('no 404s, no extra request', async () => {
    const provider = { playlistStatus: statusFrom({}) };
    await flagDeadMirrors([mirror('a', 'x')], remote('there'), provider, options());
    expect(provider.playlistStatus).toHaveBeenCalledTimes(1);
  });

  test('every playlist deleted: the empty list that loaded is the answer', async () => {
    const provider = { playlistStatus: statusFrom({ gone: { exists: false, isPublic: null } }) };
    const result = await flagDeadMirrors([mirror('a', 'gone')], remote(), provider, options());
    expect(result.flagged).toBe(1);
  });

  test('a cancelled sync flags nothing', async () => {
    let cancelled = false;
    const provider = { playlistStatus: jest.fn(async () => { cancelled = true; return { exists: false, isPublic: null }; }) };
    const playlists = [mirror('a', 'x'), mirror('b', 'y')];
    const result = await flagDeadMirrors(playlists, remote('there'), provider, options({ isCancelled: () => cancelled }));
    expect(result.playlists).toBe(playlists);
    expect(provider.playlistStatus).toHaveBeenCalledTimes(1);
  });
});

describe('isRemoteMissing', () => {
  test('a 404 status only, never the digits in a message', () => {
    expect(isRemoteMissing(Object.assign(new Error('x'), { status: 404 }))).toBe(true);
    expect(isRemoteMissing(new Error('LB add tracks returned 400: bad id 4a04-404c'))).toBe(false);
    expect(isRemoteMissing(new Error('404 Not Found'))).toBe(false);
    expect(isRemoteMissing(Object.assign(new Error('404'), { status: 500 }))).toBe(false);
    expect(isRemoteMissing(null)).toBe(false);
  });
});

describe('confirmRemoteGone (a push got a 404)', () => {
  const ask = (provider, list, log = { warn() {} }) => confirmRemoteGone('gone', provider, { token: 'tok', fetchList: async () => list, log });

  test('gone: missing from the list, and a listed playlist still answers', async () => {
    await expect(ask({ playlistStatus: statusFrom({}) }, remote('there'))).resolves.toBe(true);
  });

  test('not gone when the list still has it', async () => {
    await expect(ask({ playlistStatus: statusFrom({}) }, remote('there', 'gone'))).resolves.toBe(false);
  });

  test('unknown when the service 404s a listed playlist too', async () => {
    await expect(ask({ playlistStatus: async () => ({ exists: false }) }, remote('there'))).resolves.toBe(false);
  });

  test('unknown when the list fails to load', async () => {
    const provider = { playlistStatus: statusFrom({}) };
    await expect(confirmRemoteGone('gone', provider, { token: 'tok', fetchList: async () => { throw new Error('503'); }, log: { warn() {} } })).resolves.toBe(false);
    await expect(ask(provider, undefined)).resolves.toBe(false);
  });

  test('a provider with no status check goes by its list', async () => {
    await expect(ask({}, remote('there'))).resolves.toBe(true);
    await expect(ask({}, remote('gone'))).resolves.toBe(false);
  });
});

describe('clearReturnedMirrors', () => {
  const flagged = (id, externalId, extra) => ({ ...mirror(id, externalId, { pendingAction: 'remote-deleted', syncedAt: 100 }), ...extra });

  test('a flagged mirror back in the list loses the flag; one still missing keeps it', () => {
    const playlists = [flagged('a', 'back'), flagged('b', 'gone')];
    const { playlists: out, cleared } = clearReturnedMirrors(playlists, 'listenbrainz', remote('back'));
    expect(cleared).toBe(1);
    expect(out[0].syncedTo.listenbrainz).toEqual({ externalId: 'back', syncedAt: 100 });
    expect(out[0].locallyModified).toBeUndefined();
    expect(out[1]).toBe(playlists[1]);
    expect(playlists[0].syncedTo.listenbrainz.pendingAction).toBe('remote-deleted');
  });

  test('edits made while it was flagged are sent on the next push', () => {
    const { playlists: out } = clearReturnedMirrors([flagged('a', 'back', { lastModified: 200, locallyModified: false })], 'listenbrainz', remote('back'));
    expect(out[0]).toMatchObject({ locallyModified: true, lastModified: 200 });
  });

  test('leaves other providers and other pending actions, and returns the same array when nothing changed', () => {
    const playlists = [
      { id: 'sp', syncedTo: { spotify: { externalId: 'back', pendingAction: 'remote-deleted' } } },
      mirror('other', 'back', { pendingAction: 'something-else' }),
      { id: 'none' },
    ];
    expect(clearReturnedMirrors(playlists, 'listenbrainz', remote('back'))).toEqual({ playlists, cleared: 0 });
    expect(clearReturnedMirrors(playlists, 'listenbrainz', remote('back')).playlists).toBe(playlists);
  });
});
