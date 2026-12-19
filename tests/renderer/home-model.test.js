const m = require('../../src/renderer/lib/home-model');

const DAY = 86400000;
const now = new Date(2026, 10, 12, 15, 0, 0).getTime();

describe('freshness', () => {
  test('falls back tracksChangedAt, lastModified, createdAt, 0', () => {
    expect(m.playlistFreshness({ tracksChangedAt: 5, lastModified: 9, createdAt: 1 })).toBe(5);
    // Never lastModified: the background save of resolved sources moves it,
    // which put untouched playlists first as "Refreshed 1m ago" (2026-11-22).
    expect(m.playlistFreshness({ lastModified: 9, createdAt: 1 })).toBe(1);
    expect(m.playlistFreshness({ lastModified: 9, addedAt: 3 })).toBe(3);
    expect(m.playlistFreshness({ lastModified: 9 })).toBe(0);
    expect(m.playlistFreshness({ createdAt: 1 })).toBe(1);
    expect(m.playlistFreshness({})).toBe(0);
  });
  test('a renamed playlist sorts by tracksChangedAt', () => {
    const renamed = { id: 'r', lastModified: now, tracksChangedAt: now - 10 * DAY };
    const edited = { id: 'e', lastModified: now - 2 * DAY, tracksChangedAt: now - 2 * DAY };
    expect(m.freshestPlaylists([renamed, edited]).map((p) => p.id)).toEqual(['e', 'r']);
  });
  test('limit defaults to 6', () => {
    const ps = Array.from({ length: 9 }, (_, i) => ({ id: i, tracksChangedAt: i + 1 }));
    expect(m.freshestPlaylists(ps)).toHaveLength(6);
    expect(m.freshestPlaylists(ps)[0].id).toBe(8);
  });
});

describe('recentLoves', () => {
  test('newest first, no addedAt last in input order', () => {
    const t = [{ id: 'x' }, { id: 'a', addedAt: 1 }, { id: 'y' }, { id: 'b', addedAt: 5 }];
    expect(m.recentLoves(t).map((x) => x.id)).toEqual(['b', 'a', 'x', 'y']);
    expect(m.recentLoves(t, 2).map((x) => x.id)).toEqual(['b', 'a']);
  });
});

describe('badge and change line', () => {
  test('null when nothing was added', () => {
    expect(m.changeBadge({ lastChangeAdded: 0, tracksChangedAt: now }, now)).toBeNull();
  });
  test('null when older than 7 days', () => {
    expect(m.changeBadge({ lastChangeAdded: 12, tracksChangedAt: now - 8 * DAY }, now)).toBeNull();
  });
  test('Δ N inside the window', () => {
    expect(m.changeBadge({ lastChangeAdded: 12, tracksChangedAt: now - 7 * DAY }, now)).toBe('Δ 12');
  });
  test('line wording', () => {
    const p = { title: 'Daily Brew', lastChangeAdded: 12, tracksChangedAt: new Date(2026, 10, 12, 8).getTime() };
    expect(m.freshChangeLine(p, now)).toBe('Daily Brew picked up 12 new tracks this morning');
    expect(m.freshChangeLine({ ...p, lastChangeAdded: 0 }, now)).toBeNull();
  });
});

describe('isActiveContext', () => {
  test('playlist and mix by id', () => {
    expect(m.isActiveContext({ kind: 'playlist', id: 'a' }, { playing: { type: 'playlist', id: 'a' } })).toBe(true);
    expect(m.isActiveContext({ kind: 'playlist', id: 'a' }, { queued: { type: 'playlist', id: 'b' } })).toBe(false);
    expect(m.isActiveContext({ kind: 'mix', id: 'm' }, { queued: { type: 'mix', id: 'm' } })).toBe(true);
  });
  test('album by mbid, else normalised names', () => {
    expect(m.isActiveContext({ kind: 'album', mbid: 'x', album: 'A', artist: 'B' },
      { playing: { type: 'album', mbid: 'x', name: 'Other', artist: 'Z' } })).toBe(true);
    expect(m.isActiveContext({ kind: 'album', album: 'Hartsdale Hotbox (Deluxe)', artist: 'The Frog' },
      { queued: { type: 'album', name: 'hartsdale hotbox', artist: 'Frog' } })).toBe(true);
    expect(m.isActiveContext({ kind: 'album', album: 'Other', artist: 'Frog' },
      { queued: { type: 'album', name: 'hartsdale hotbox', artist: 'Frog' } })).toBe(false);
  });
  test('a playlist context with no id matches by title', () => {
    // Several play sites emit { type: 'playlist', name } only.
    expect(m.isActiveContext({ kind: 'playlist', id: 'a', title: 'Daily Brew' },
      { playing: { type: 'playlist', name: 'Daily Brew' } })).toBe(true);
    expect(m.isActiveContext({ kind: 'playlist', id: 'a', title: 'Daily Brew' },
      { queued: { type: 'playlist', name: 'Other' } })).toBe(false);
    // A context that has an id is compared by id, never by title.
    expect(m.isActiveContext({ kind: 'playlist', id: 'a', title: 'Daily Brew' },
      { playing: { type: 'playlist', id: 'b', name: 'Daily Brew' } })).toBe(false);
    expect(m.isActiveContext({ kind: 'playlist', id: 'a' },
      { playing: { type: 'playlist', name: 'Daily Brew' } })).toBe(false);
  });
  test('jumpBackInTiles skips a playlist playing by title only', () => {
    const playlists = [
      { id: 'p1', title: 'Daily Brew', tracksChangedAt: 10 },
      { id: 'p2', title: 'Older', tracksChangedAt: 5 },
    ];
    const { contextKey } = require('../../src/renderer/lib/recent-contexts');
    const played = (id, name, at) => {
      const context = { type: 'playlist', id, name };
      return { key: contextKey(context), context, lastPlayedAt: at, total: 10, played: ['x'], resumeKey: null, nextKey: null };
    };
    const recent = [played('p1', 'Daily Brew', now - 1000), played('p2', 'Older', now - 2000)];
    const tiles = m.jumpBackInTiles({ playlists, active: { playing: { type: 'playlist', name: 'Daily Brew' } }, recent, now });
    expect(tiles[0].item.id).toBe('p2');
  });
  test('loves by context type', () => {
    expect(m.isActiveContext({ kind: 'loves' }, { playing: { type: 'loves' } })).toBe(true);
    expect(m.isActiveContext({ kind: 'loves' }, { playing: { type: 'album' } })).toBe(false);
    expect(m.isActiveContext({ kind: 'loves' }, {})).toBe(false);
  });
});

describe('latestLoveAlbum', () => {
  test('skips singles and a queued album', () => {
    const loves = [
      { title: 'S', artist: 'A' },
      { title: 'Q', artist: 'Frog', album: 'Queued' },
      { title: 'Frog', artist: 'Hovvdy', album: 'Hotbox', releaseMbid: 'r1' },
    ];
    const active = { queued: { type: 'album', name: 'Queued', artist: 'Frog' } };
    expect(m.latestLoveAlbum(loves, active)).toEqual({ album: 'Hotbox', artist: 'Hovvdy', mbid: 'r1', trackTitle: 'Frog' });
    expect(m.latestLoveAlbum([], {})).toBeNull();
  });
});

describe('jumpBackInTiles', () => {
  const playlists = [
    { id: 'p1', title: 'One', tracksChangedAt: 300 },
    { id: 'p2', title: 'Two', tracksChangedAt: 200 },
  ];
  const loves = [{ title: 'T', artist: 'A', album: 'Al', addedAt: 1 }];
  const mixes = [{ id: 'm1' }];
  // A finished play of a saved playlist (resumeKey null: nothing left).
  const lastPlayed = (id, name, at) => {
    const context = { type: 'playlist', id, name };
    return {
      key: require('../../src/renderer/lib/recent-contexts').contextKey(context),
      context, lastPlayedAt: at, total: 10, played: ['a', 'b'], resumeKey: null, nextKey: null,
    };
  };
  test('order and one of each kind', () => {
    const recent = [lastPlayed('p2', 'Two', now - 3 * 3600000)];
    const t = m.jumpBackInTiles({ playlists, loves, mixes, active: {}, recent, now });
    expect(t.map((x) => x.kind)).toEqual(['playlist', 'loves', 'album', 'mix']);
    expect(t[0]).toMatchObject({ kind: 'playlist', item: { id: 'p2' }, subtitle: 'Playlist · played 3h ago' });
    expect(t[0].resume).toBeUndefined();
  });
  // A playlist that only refreshed itself (a hosted feed such as KCRW's) is
  // never offered: the tile is one you played, or none.
  test('a playlist you never played is never the playlist tile, however fresh', () => {
    const t = m.jumpBackInTiles({ playlists, loves, mixes, active: {}, now });
    expect(t.map((x) => x.kind)).toEqual(['loves', 'album', 'mix']);
  });
  test('the last played playlist, if it is playing, gives way to the one before', () => {
    const recent = [lastPlayed('p1', 'One', now - 1000), lastPlayed('p2', 'Two', now - 2000)];
    const t = m.jumpBackInTiles({ playlists, loves, mixes, active: { playing: { type: 'playlist', id: 'p1' } }, recent, now });
    expect(t[0].item.id).toBe('p2');
  });
  test('the last played playlist that is gone, or older than 14 days, is not offered', () => {
    const gone = [lastPlayed('deleted', 'Old', now - 1000)];
    expect(m.jumpBackInTiles({ playlists, active: {}, recent: gone, now })).toEqual([]);
    const old = [lastPlayed('p1', 'One', now - 15 * DAY)];
    expect(m.jumpBackInTiles({ playlists, active: {}, recent: old, now })).toEqual([]);
  });
  test('empty sources are left out', () => {
    expect(m.jumpBackInTiles({ playlists: [], loves: [], mixes: [], active: {}, now })).toEqual([]);
  });

  // #1768: a playlist, album or mix you started and didn't finish comes
  // first; the fresh picks are the fallback.
  describe('unfinished contexts', () => {
    const entry = (context, played, total, at = now - DAY) => ({
      key: require('../../src/renderer/lib/recent-contexts').contextKey(context),
      context, lastPlayedAt: at, total, played: Array.from({ length: played }, (_, i) => `t${i}`),
      resumeKey: `t${played}`, nextKey: `t${played + 1}`,
    });
    const mixList = [{ id: 'm1', url: 'https://lb/m1', title: 'Jams' }, { id: 'm2', url: 'https://lb/m2', title: 'Exploration' }];

    test('the unfinished playlist beats one you played since and finished, and says how far you got', () => {
      const recent = [lastPlayed('p1', 'One', now - 1000), entry({ type: 'playlist', id: 'p2', name: 'Two' }, 12, 40)];
      const t = m.jumpBackInTiles({ playlists, loves, mixes: mixList, active: {}, recent, now });
      expect(t[0]).toMatchObject({ kind: 'playlist', item: { id: 'p2' }, subtitle: 'Playlist · 12 of 40 played' });
      expect(t[0].resume).toBe(recent[1]);
    });

    test('a playlist context with only a name finds its playlist by title', () => {
      const recent = [entry({ type: 'playlist', name: 'Two' }, 3, 10)];
      const t = m.jumpBackInTiles({ playlists, loves, active: {}, recent, now });
      expect(t[0].item.id).toBe('p2');
    });

    test('an unfinished playlist that is gone, or playing, falls back to the one played before it', () => {
      const before = lastPlayed('p1', 'One', now - 2 * DAY);
      const gone = [entry({ type: 'playlist', id: 'deleted', name: 'Old' }, 3, 10), before];
      expect(m.jumpBackInTiles({ playlists, loves, active: {}, recent: gone, now })[0]).toMatchObject({ item: { id: 'p1' }, subtitle: 'Playlist · played 2d ago' });
      const playing = [entry({ type: 'playlist', id: 'p2', name: 'Two' }, 3, 10), before];
      const t = m.jumpBackInTiles({ playlists, loves, active: { playing: { type: 'playlist', id: 'p2' } }, recent: playing, now });
      expect(t[0].item.id).toBe('p1');
      expect(t[0].resume).toBeUndefined();
    });

    test('the unfinished album beats the album behind your latest love', () => {
      const recent = [entry({ type: 'album', name: 'Hotbox', artist: 'Hovvdy' }, 5, 11)];
      const t = m.jumpBackInTiles({ playlists, loves, active: {}, recent, now });
      const album = t.find((x) => x.kind === 'album');
      expect(album).toMatchObject({ item: { album: 'Hotbox', artist: 'Hovvdy' }, subtitle: 'Album · 5 of 11 played' });
      expect(album.resume).toBe(recent[0]);
    });

    test('an unfinished album that is queued falls back to the latest love', () => {
      const recent = [entry({ type: 'album', name: 'Hotbox', artist: 'Hovvdy' }, 5, 11)];
      const t = m.jumpBackInTiles({ playlists, loves, active: { queued: { type: 'album', name: 'Hotbox', artist: 'Hovvdy' } }, recent, now });
      expect(t.find((x) => x.kind === 'album').item.album).toBe('Al');
    });

    test('the unfinished mix beats the first mix, if it is still among the mixes', () => {
      const recent = [entry({ type: 'mix', id: 'https://lb/m2', name: 'Exploration' }, 4, 50)];
      const t = m.jumpBackInTiles({ playlists, loves, mixes: mixList, active: {}, recent, now });
      expect(t.find((x) => x.kind === 'mix')).toMatchObject({ item: { id: 'm2' }, subtitle: 'Made from your listening · 4 of 50 played' });
      const gone = [entry({ type: 'mix', id: 'https://lb/old', name: 'Old' }, 4, 50)];
      expect(m.jumpBackInTiles({ playlists, loves, mixes: mixList, active: {}, recent: gone, now }).find((x) => x.kind === 'mix').item.id).toBe('m1');
    });

    test('a service playlist you haven\'t saved is offered from the reference its context carries', () => {
      const ref = { id: 'eph-9', title: 'Indie Mix', isEphemeral: true, sourceUrl: 'https://open.spotify.com/playlist/xyz', tracks: [], tracksLoaded: false };
      const recent = [entry({ type: 'playlist', id: 'eph-9', name: 'Indie Mix', playlist: ref }, 6, 30)];
      const t = m.jumpBackInTiles({ playlists, loves, mixes: mixList, active: {}, recent, now });
      expect(t[0]).toMatchObject({ kind: 'playlist', unsaved: true, item: { id: 'eph-9', title: 'Indie Mix', sourceUrl: ref.sourceUrl }, subtitle: 'Playlist · 6 of 30 played' });
    });

    test('a ListenBrainz Weekly Jams played from Recommendations is offered too', () => {
      const ref = { id: 'lb-1', title: 'Weekly Jams', listenbrainzId: 'lb-1', isEphemeral: true, tracks: [] };
      const recent = [entry({ type: 'weekly-jam', name: "Week 50's Weekly Jams", playlist: ref }, 3, 50)];
      const t = m.jumpBackInTiles({ playlists, active: {}, recent, now });
      expect(t[0]).toMatchObject({ unsaved: true, item: { listenbrainzId: 'lb-1' } });
    });

    // The tile's Play plays the reference under the context it was played
    // with. The last-played fallback has no resume point, so reading the
    // context from `resume` threw and Play did nothing (#1806).
    test('an unsaved playlist tile carries its context, unfinished or last played', () => {
      const ref = { id: 'lb-1', title: 'Weekly Jams', listenbrainzId: 'lb-1', isEphemeral: true, tracks: [] };
      const started = entry({ type: 'weekly-jam', name: 'Jams', playlist: ref }, 3, 50);
      const played = { ...started, resumeKey: null };
      const [a] = m.jumpBackInTiles({ playlists, active: {}, recent: [started], now });
      expect(a).toMatchObject({ unsaved: true, resume: started, context: started.context });
      const [b] = m.jumpBackInTiles({ playlists, active: {}, recent: [played], now });
      expect(b).toMatchObject({ unsaved: true, context: played.context });
      expect(b.resume).toBeUndefined();
    });

    test('a saved playlist is never marked unsaved', () => {
      const recent = [entry({ type: 'playlist', id: 'p2', name: 'Two' }, 3, 10)];
      expect(m.jumpBackInTiles({ playlists, active: {}, recent, now })[0].unsaved).toBeUndefined();
    });

    test('a playlist played by link only (scraped) never borrows a saved playlist with its name', () => {
      const recent = [entry({ type: 'playlist', name: 'Two', url: 'https://open.spotify.com/playlist/abc' }, 3, 10)];
      const t = m.jumpBackInTiles({ playlists, active: {}, recent, now });
      expect(t.find((x) => x.kind === 'playlist')).toBeUndefined();
    });

    test('a playlist that is one of Home\'s mixes goes to the mix tile, not the playlist tile', () => {
      const ref = { id: 'eph-m2', title: 'Exploration', isEphemeral: true, sourceUrl: 'https://lb/m2', tracks: [] };
      const recent = [entry({ type: 'playlist', id: 'eph-m2', name: 'Exploration', playlist: ref }, 4, 50)];
      const t = m.jumpBackInTiles({ playlists, loves, mixes: mixList, active: {}, recent, now });
      expect(t.find((x) => x.kind === 'playlist')).toBeUndefined();
      expect(t.find((x) => x.kind === 'mix')).toMatchObject({ item: { id: 'm2' }, resume: recent[0] });
    });

    test('Weekly Jams played from its own page is the mix tile when it is one of Home\'s mixes (#1771)', () => {
      const mbid = '0f1e2d3c-4b5a-6978-8a9b-0c1d2e3f4a5b';
      const jams = { id: mbid, type: 'playlist', name: 'Weekly Jams', title: 'Weekly Jams', url: `https://listenbrainz.org/playlist/${mbid}/` };
      const ref = { id: mbid, title: 'Weekly Jams', listenbrainzId: mbid, isEphemeral: true, tracks: [] };
      const recent = [entry({ type: 'weekly-jam', name: "Week 50's Weekly Jams", playlist: ref }, 3, 50)];
      const t = m.jumpBackInTiles({ playlists, loves, mixes: [jams, ...mixList], active: {}, recent, now });
      expect(t.filter((x) => x.unsaved)).toEqual([]);
      expect(t.find((x) => x.kind === 'mix')).toMatchObject({ item: { id: mbid }, subtitle: 'Made from your listening · 3 of 50 played' });
    });

    test('an unsaved playlist that is playing, under any context with its key, is left out', () => {
      const ref = { id: 'lb-1', title: 'Weekly Jams', listenbrainzId: 'lb-1', isEphemeral: true, tracks: [] };
      const recent = [entry({ type: 'weekly-jam', name: 'Jams', playlist: ref }, 3, 50)];
      const playing = { type: 'playlist', id: 'lb-1', name: 'Weekly Jams', playlist: ref };
      expect(m.jumpBackInTiles({ playlists, active: { playing }, recent, now })).toEqual([]);
    });

    test('the newest unfinished of each kind wins, and older than 14 days is ignored', () => {
      const recent = [
        entry({ type: 'playlist', id: 'p2', name: 'Two' }, 2, 10, now - 1000),
        entry({ type: 'playlist', id: 'p1', name: 'One' }, 2, 10, now - 2000),
      ];
      expect(m.jumpBackInTiles({ playlists, active: {}, recent, now })[0].item.id).toBe('p2');
      const old = [entry({ type: 'playlist', id: 'p2', name: 'Two' }, 2, 10, now - 15 * DAY)];
      expect(m.jumpBackInTiles({ playlists, active: {}, recent: old, now })).toEqual([]);
    });
  });
});

describe('playlistSubtitle', () => {
  // One line, "Refreshed <when the tracks last changed>"; no "since <year>"
  // (dropped to match mobile, #1632 / parachord-mobile#798).
  test('when the tracks last changed, and nothing else', () => {
    expect(m.playlistSubtitle({ tracksChangedAt: now - 2 * 3600000, createdAt: Date.UTC(2023, 0, 1) }, now)).toBe('Refreshed 2h ago');
    expect(m.playlistSubtitle({ tracksChangedAt: now - 3 * DAY }, now)).toBe('Refreshed 3d ago');
  });
  test('a playlist whose tracks never changed gets no line: a source save moving lastModified is not a change', () => {
    expect(m.playlistSubtitle({ createdAt: Date.UTC(2015, 0, 1), lastModified: now - 60000 }, now)).toBeNull();
    expect(m.playlistSubtitle({ lastModified: now - 60000 }, now)).toBeNull();
  });
});

describe('homeSections', () => {
  test('everything empty', () => {
    const s = m.homeSections({ bannerItems: [], tiles: [], mixes: [], playlists: [], albums: [], fresh: [], critical: [], concerts: [], concertsLocation: '' });
    expect(Object.keys(s).filter((k) => s[k]).sort()).toEqual(['ask', 'importCard']);
  });
  test('the import card is for a new user only: no collection and no playlists', () => {
    // Empty tiles alone don't bring it back (a collection with no loves).
    expect(m.homeSections({ tiles: [], playlists: [], hasCollection: true }).importCard).toBe(false);
    expect(m.homeSections({ tiles: [], playlists: [{ id: 'p' }], hasCollection: false }).importCard).toBe(false);
    expect(m.homeSections({ tiles: [], playlists: [], hasCollection: false }).importCard).toBe(true);
    // A new user with a service mix sees the tile and the card's flag both;
    // the row shows tiles when it has them.
    expect(m.homeSections({ tiles: [1], playlists: [], hasCollection: false })).toMatchObject({ jump: true, importCard: true });
  });
  test('albums shows with Shuffleupagus items; concerts needs a location', () => {
    const s = m.homeSections({ tiles: [1], albums: [1], concerts: [1], concertsLocation: '', hasCollection: true });
    expect(s).toMatchObject({ jump: true, importCard: false, albums: true, concerts: false, ask: true });
    expect(m.homeSections({ concerts: [1], concertsLocation: 'Austin' }).concerts).toBe(true);
  });
});

describe('exampleShufflePrompt', () => {
  test('generic with no artists', () => {
    expect(m.exampleShufflePrompt([], 0)).toBe('Make me a playlist for right now');
  });
  test('first three artists, phrasing by seed % 4', () => {
    expect(m.exampleShufflePrompt(['A', 'B', 'C', 'D'], 0)).toBe('A rainy Sunday playlist built around A, B and C');
    const all = [0, 1, 2, 3].map((s) => m.exampleShufflePrompt(['A'], s));
    expect(new Set(all).size).toBe(4);
    expect(m.exampleShufflePrompt(['A'], 4)).toBe(all[0]);
    expect(all.every((p) => !p.includes('D'))).toBe(true);
  });
});

describe('filterBySource', () => {
  const items = [{ resolverId: 'lastfm' }, { resolverId: 'x', sourceIds: ['x', 'lastfm'] }, { resolverId: 'y' }];
  test('All returns the same array', () => { expect(m.filterBySource(items, 'All')).toBe(items); });
  test('filters by resolverId or sourceIds', () => { expect(m.filterBySource(items, 'lastfm')).toHaveLength(2); });
});

describe('homeTopArtists', () => {
  test('most frequent artists among the loves, ties by recency, capped', () => {
    const loves = [
      { artist: 'Hovvdy' }, { artist: 'Nap Eyes' }, { artist: 'Hovvdy' },
      { artist: 'Frog' }, { artist: 'Nap Eyes' }, { artist: 'Frog' }, { artist: 'Frog' },
    ];
    expect(m.homeTopArtists(loves)).toEqual(['Frog', 'Hovvdy', 'Nap Eyes']);
    expect(m.homeTopArtists(loves, 1)).toEqual(['Frog']);
  });
  test('drops blank and over-long names', () => {
    expect(m.homeTopArtists([{ artist: ' ' }, { artist: 'x'.repeat(81) }, { artist: 'Frog' }])).toEqual(['Frog']);
  });
});

describe('exampleShufflePrompt hardening', () => {
  test('bidi controls and other control characters are stripped from names', () => {
    const evil = 'Frog‮evil⁦x⁩\u0007‏';
    const p = m.exampleShufflePrompt([evil], 0);
    expect(p).toBe('A rainy Sunday playlist built around Frogevilx');
    expect(p).not.toMatch(/[\u0000-\u001f\u007f-\u009f‎‏‪-‮⁦-⁩]/);
  });
  test('the Arabic letter mark and zero-width characters are stripped', () => {
    const p = m.exampleShufflePrompt(['Fr\u061Cog\u200B\u200C\u200D'], 0);
    expect(p).toBe('A rainy Sunday playlist built around Frog');
  });
  test('whitespace controls become one space', () => {
    expect(m.exampleShufflePrompt(['Nap\t\nEyes'], 0)).toBe('A rainy Sunday playlist built around Nap Eyes');
  });
  test('each name is capped at 40 characters', () => {
    const p = m.exampleShufflePrompt(['y'.repeat(60), 'Frog'], 0);
    expect(p).toBe(`A rainy Sunday playlist built around ${'y'.repeat(40)} and Frog`);
  });
  test('a name that is only controls is dropped', () => {
    expect(m.exampleShufflePrompt(['‮⁦', 'Frog'], 0)).toBe('A rainy Sunday playlist built around Frog');
    expect(m.exampleShufflePrompt(['‮'], 0)).toBe('Make me a playlist for right now');
  });
});

describe('albumsNeedingArt', () => {
  const mk = (src, n, extra = {}) => Array.from({ length: n }, (_, i) => ({ title: `${src}${i}`, resolverId: src, ...extra }));
  test('the first six overall plus the first six of each source', () => {
    const albums = [...mk('lastfm', 10), ...mk('applemusic', 10)];
    const want = m.albumsNeedingArt(albums, 6);
    expect(want.map((a) => a.title)).toEqual([
      'lastfm0', 'lastfm1', 'lastfm2', 'lastfm3', 'lastfm4', 'lastfm5',
      'applemusic0', 'applemusic1', 'applemusic2', 'applemusic3', 'applemusic4', 'applemusic5',
    ]);
  });
  test('a pick two sources share counts for both', () => {
    const shared = { title: 'shared', resolverId: 'lastfm', sourceIds: ['lastfm', 'listenbrainz'] };
    const albums = [...mk('lastfm', 8), ...mk('listenbrainz', 3), shared];
    const titles = m.albumsNeedingArt(albums, 6).map((a) => a.title);
    expect(titles).toContain('shared');
    expect(titles.filter((t) => t === 'shared')).toHaveLength(1);
  });
  test('empty and missing input', () => {
    expect(m.albumsNeedingArt(null)).toEqual([]);
    expect(m.albumsNeedingArt([])).toEqual([]);
  });
});

describe('shouldLoadHomeRecommendations', () => {
  const t = 1_000_000_000;
  const ok = { loading: false, loadStarted: true, lastFullLoadAt: 0, now: t };
  test('loads when idle and no full load has finished', () => {
    expect(m.shouldLoadHomeRecommendations(ok)).toBe(true);
    // `loading` is true before any load has run: the first visit still loads.
    expect(m.shouldLoadHomeRecommendations({ ...ok, loading: true, loadStarted: false })).toBe(true);
  });
  test('skips while a load runs', () => {
    expect(m.shouldLoadHomeRecommendations({ ...ok, loading: true })).toBe(false);
  });
  test('skips within 10 minutes of a finished full load, loads after', () => {
    expect(m.HOME_RECOMMENDATIONS_THROTTLE_MS).toBe(10 * 60 * 1000);
    expect(m.shouldLoadHomeRecommendations({ ...ok, lastFullLoadAt: t - 9 * 60 * 1000 })).toBe(false);
    expect(m.shouldLoadHomeRecommendations({ ...ok, lastFullLoadAt: t - 10 * 60 * 1000 })).toBe(true);
  });
});

describe('shouldStampHomeRecommendationsLoad', () => {
  test('every asked provider failed: no stamp', () => {
    expect(m.shouldStampHomeRecommendationsLoad({ fetched: 3, failed: 3, sectionCount: 0 })).toBe(false);
    // Even with stale cached sections still on screen.
    expect(m.shouldStampHomeRecommendationsLoad({ fetched: 2, failed: 2, sectionCount: 4 })).toBe(false);
  });
  test('some answered: a stamp', () => {
    expect(m.shouldStampHomeRecommendationsLoad({ fetched: 3, failed: 1, sectionCount: 2 })).toBe(true);
  });
  test('all served from the cache: a stamp', () => {
    expect(m.shouldStampHomeRecommendationsLoad({ fetched: 0, failed: 0, sectionCount: 5 })).toBe(true);
  });
  test('no section ended up on the page: no stamp', () => {
    expect(m.shouldStampHomeRecommendationsLoad({ fetched: 2, failed: 0, sectionCount: 0 })).toBe(false);
  });
});

describe('pluginColors', () => {
  test('maps every plugin in the registry, meta services included, to its colour', () => {
    const registry = [
      { id: 'spotify', color: '#1DB954' },
      { id: 'listenbrainz', manifest: { color: '#353070' } },
      { id: 'lastfm', color: '#D51007', manifest: { color: '#000000' } },
    ];
    expect(m.pluginColors(registry)).toEqual({ spotify: '#1DB954', listenbrainz: '#353070', lastfm: '#D51007' });
  });
  test('skips entries with no id or no colour, and tolerates no registry', () => {
    expect(m.pluginColors([{ id: 'x' }, { color: '#fff' }, null])).toEqual({});
    expect(m.pluginColors(undefined)).toEqual({});
  });
});

describe('history mix mosaics', () => {
  const jams = { id: 'lb-1', name: 'Weekly Jams', url: 'https://listenbrainz.org/playlist/lb-1' };
  const replay = { id: 'am-1', name: 'Replay', url: 'https://music.apple.com/x', imageUrl: 'https://img/replay.jpg' };
  test('a mix with no cover of its own needs a mosaic, once', () => {
    expect(m.mixesNeedingMosaic([jams, replay], new Set())).toEqual([jams]);
    expect(m.mixesNeedingMosaic([jams], new Set(['lb-1']))).toEqual([]);
    expect(m.mixesNeedingMosaic([{ ...jams, mosaic: ['a'] }], new Set())).toEqual([]);
    expect(m.mixesNeedingMosaic([{ ...jams, url: '' }], new Set())).toEqual([]);
    expect(m.mixesNeedingMosaic(undefined, new Set())).toEqual([]);
  });
  test('an unsaved playlist with no cover needs one too, from its ListenBrainz id or its link (#1806)', () => {
    const lb = { id: 'lb-9', title: 'Weekly Exploration', listenbrainzId: 'lb-9', isEphemeral: true, tracks: [] };
    const service = { id: 'svc-9', title: 'Indie Mix', isEphemeral: true, sourceUrl: 'https://open.spotify.com/playlist/xyz', tracks: [] };
    expect(m.unsavedNeedingMosaic(lb, new Set())).toEqual([{ id: 'lb-9', name: 'Weekly Exploration', ref: lb }]);
    expect(m.unsavedNeedingMosaic(service, new Set())).toEqual([{ id: 'svc-9', name: 'Indie Mix', ref: service }]);
    // Once per session, never over its own cover, never with nothing to load from.
    expect(m.unsavedNeedingMosaic(lb, new Set(['lb-9']))).toEqual([]);
    expect(m.unsavedNeedingMosaic({ ...service, coverArt: 'https://img/c.jpg' }, new Set())).toEqual([]);
    expect(m.unsavedNeedingMosaic({ id: 'x', title: 'X', isEphemeral: true }, new Set())).toEqual([]);
    expect(m.unsavedNeedingMosaic(null, new Set())).toEqual([]);
  });
  test('covers attach as each mix\'s mosaic; a mix without covers is unchanged', () => {
    const mixes = [jams, replay];
    const out = m.withMixMosaics(mixes, { 'lb-1': ['a', 'b', 'c', 'd', 'e'] });
    expect(out[0]).toEqual({ ...jams, mosaic: ['a', 'b', 'c', 'd'] });
    expect(out[1]).toBe(replay);
    expect(m.withMixMosaics(mixes, {})).toBe(mixes);
  });
});

describe('recent loves in Made from your listening', () => {
  test('the mosaic takes the newest distinct albums, at most four', () => {
    const loves = [
      { artist: 'A', album: 'X', albumArt: 'ax' }, { artist: 'A', album: 'X' }, { artist: 'B', album: '' },
      { artist: 'B', album: 'Y' }, { artist: 'C', album: 'Z' }, { artist: 'D', album: 'W' }, { artist: 'E', album: 'V' },
    ];
    expect(m.lovesMosaicAlbums(loves)).toEqual([
      { artist: 'A', album: 'X', albumArt: 'ax' }, { artist: 'B', album: 'Y', albumArt: null },
      { artist: 'C', album: 'Z', albumArt: null }, { artist: 'D', album: 'W', albumArt: null },
    ]);
    expect(m.lovesMosaicAlbums(undefined)).toEqual([]);
  });
  test('the row shows with loves even when no service has mixes', () => {
    expect(m.homeSections({ mixes: [], loves: [{ title: 't' }] }).mixes).toBe(true);
    expect(m.homeSections({ mixes: [], loves: [] }).mixes).toBe(false);
  });
});
