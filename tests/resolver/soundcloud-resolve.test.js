/**
 * Which SoundCloud upload plays (#1306). From 1.4.0 the plug-in hands over the
 * uploads that are the artist's and the app picks among them (parachord#1740),
 * so these run both halves: the plug-in's resolve, then pickResolveAnswer.
 *
 * Why the rule exists: resolve took
 * the first result, so Ramones "Judy Is a Punk" resolved to the preview-only
 * "1975 Demo"; matching by containment took "ROTD-Ep100 Judy Is a Punk" by
 * "Ramones of the Day", a 29-minute podcast. The result lists are SoundCloud's,
 * logged on a Pixel 9a (Nov 2026). The vectors are mobile's SoundCloudPickTest
 * (parachord-mobile#597), whose pickSoundCloudTrack has the same rule.
 */
const fs = require('fs');
const path = require('path');

const axe = JSON.parse(fs.readFileSync(path.join(__dirname, '../../plugins/soundcloud.axe'), 'utf8'));
const { pickResolveAnswer } = require('../../sync-providers/resolve-answer');
const resolveFn = new Function('return ' + axe.implementation.resolve)();

// A row the way the plugin's search maps it.
const sc = (title, user, { access = 'playable', streamable = true, album } = {}) => ({
  title,
  artist: user,
  album,
  soundcloudUrl: `https://soundcloud.com/${encodeURIComponent(user)}/${encodeURIComponent(title)}`,
  streamable: streamable && access !== 'blocked',
  limitedPlayback: !!access && access !== 'playable',
});

const resolveWith = async (results, artist, title, album = '') => {
  const queries = [];
  const rows = await resolveFn.call({ search: async (q) => { queries.push(q); return results; } }, artist, title, album, {});
  return { rows, hit: pickResolveAnswer(rows, { artist, title, album }), queries };
};

const judyResults = [
  sc('Judy Is A Punk (1975 Demo)', 'Ramones', { access: 'preview' }),
  sc('The Ramones - Judy Is A Punk', 'xander_90'),
  sc('Sheena Is a Punk Rocker (2005 Remaster)', 'Ramones', { access: 'preview' }),
  sc('Judy Is A Punk (40th Anniversary Mono Mix)', 'Rhino Records'),
  sc('Judy Is A Punk', 'RAMONOS (Ramones Tribute)'),
  sc('ROTD-Ep100 Judy Is a Punk', 'Ramones of the Day'),
  sc('Judy is a Punk - Ramones - Cover', 'Jacob Sherrard'),
  sc('Judy Is A Punk (Ramones Cover)', 'karl neudert segundo'),
  sc('Judy Is a Punk', 'PEARS', { access: 'preview' }),
];

const herMajestyResults = [
  sc('Her Majesty - The Beatles', 'Unay Okami'),
  sc('Her Majesty (Beatles Cover Arranged by Black Francis)', 'Art Brut', { access: 'preview' }),
  sc('The Beatles - Her Majesty (Long Version)', 'J.J.'),
  sc('The Beatles - Her Majesty', 'Lucas Whitehead'),
  sc('Her Majesty - The Beatles', 'Wellsworth-Records'),
  sc('147. Her Majesty / Here Comes The Sun (Abbey Road, deel 6)', 'Fab4Cast - The Dutch Beatles Podcast'),
];

describe('SoundCloud resolve', () => {
  test('neither the preview-only demo nor a podcast whose uploader contains the artist\'s name', async () => {
    const { hit } = await resolveWith(judyResults, 'Ramones', 'Judy Is a Punk');
    expect(hit.soundcloudUrl).toBe(judyResults[1].soundcloudUrl);
    // Reported as the artist's, with the song's own title, so the app can rank it.
    expect(hit.artist).toBe('Ramones');
    expect(hit.title).toBe('Judy Is A Punk');
    // The search row itself is left alone.
    expect(judyResults[1].artist).toBe('xander_90');
  });

  test('an "Artist - Title" upload of the song beats a longer version', async () => {
    const { hit } = await resolveWith(herMajestyResults, 'The Beatles', 'Her Majesty');
    expect(hit.soundcloudUrl).toBe(herMajestyResults[3].soundcloudUrl);
    expect(hit.title).toBe('Her Majesty');
  });

  test('the artist\'s own upload comes first', async () => {
    const own = sc('Judy Is a Punk', 'Ramones');
    const { hit } = await resolveWith([sc('The Ramones - Judy Is A Punk', 'xander_90'), own], 'Ramones', 'Judy Is a Punk');
    expect(hit.soundcloudUrl).toBe(own.soundcloudUrl);
  });

  test('a playable demo by the artist still plays when it is the only match', async () => {
    const demo = sc('Judy Is A Punk (1975 Demo)', 'Ramones');
    const { hit } = await resolveWith([sc('ROTD-Ep100 Judy Is a Punk', 'Ramones of the Day'), demo], 'Ramones', 'Judy Is a Punk');
    expect(hit.soundcloudUrl).toBe(demo.soundcloudUrl);
  });

  test('with nothing by the artist there is no SoundCloud source', async () => {
    const only = [
      sc('ROTD-Ep100 Judy Is a Punk', 'Ramones of the Day'),
      sc('Judy Is A Punk', 'RAMONOS (Ramones Tribute)'),
      sc('Judy Is A Punk (1975 Demo)', 'Ramones', { access: 'preview' }),
    ];
    expect((await resolveWith(only, 'Ramones', 'Judy Is a Punk')).rows).toEqual([]);
  });

  test('tracks that cannot be played are never picked', async () => {
    const blocked = sc('Judy Is a Punk', 'Ramones', { access: 'blocked' });
    const notStreamable = sc('Judy Is a Punk', 'Ramones', { streamable: false });
    expect((await resolveWith([blocked, notStreamable], 'Ramones', 'Judy Is a Punk')).rows).toEqual([]);
  });

  test('with no artist asked for, no upload is the artist\'s', async () => {
    expect((await resolveWith([sc('A', 'B'), sc('C', '')], '', '')).rows).toEqual([]);
    expect((await resolveWith([sc('A', '!!!')], '???', 'A')).rows).toEqual([]);
  });

  test('every upload by the artist is handed over, own uploads first, for the app to pick', async () => {
    const { rows } = await resolveWith([
      sc('The Ramones - Judy Is A Punk', 'xander_90'),
      sc('Judy Is a Punk (Live)', 'Ramones'),
      sc('Blitzkrieg Bop', 'Ramones'),
      sc('PEARS - Judy Is a Punk', 'PEARS'),
    ], 'Ramones', 'Judy Is a Punk');
    expect(rows.map((r) => [r.artist, r.title])).toEqual([
      ['Ramones', 'Judy Is a Punk (Live)'],
      ['Ramones', 'Blitzkrieg Bop'],
      ['Ramones', 'Judy Is A Punk'],
    ]);
  });

  test('a label is not an album: it never puts the artist\'s own upload below a fan\'s', async () => {
    const own = sc('Judy Is a Punk', 'Ramones', { album: 'Sire Records' });
    const { hit, rows } = await resolveWith([sc('Ramones - Judy Is a Punk', 'xander_90'), own], 'Ramones', 'Judy Is a Punk', 'Ramones');
    expect(hit.soundcloudUrl).toBe(own.soundcloudUrl);
    expect(rows.every((r) => r.album === undefined)).toBe(true);
    expect(own.album).toBe('Sire Records');
  });

  test.each([['Beatles', 'The Beatles'], ['The Beatles', 'Beatles']])('asked for %s, the plain song by %s beats a longer version above it', async (asked, credited) => {
    const song = sc(`${credited} - Her Majesty`, 'Lucas Whitehead');
    const { hit } = await resolveWith([sc(`${credited} - Her Majesty (Long Version)`, 'J.J.'), song], asked, 'Her Majesty');
    expect(hit.soundcloudUrl).toBe(song.soundcloudUrl);
  });

  test('a tribute or karaoke uploader naming the artist is not the artist', async () => {
    const only = [sc('Ramones - Judy Is a Punk', 'RAMONOS (Ramones Tribute)'), sc('Ramones - Judy Is a Punk', 'Karaoke Hits')];
    expect((await resolveWith(only, 'Ramones', 'Judy Is a Punk')).rows).toEqual([]);
    // Unless that is who was asked for.
    const band = sc('Judy Is a Punk', 'Ramones Tribute');
    expect((await resolveWith([band], 'Ramones Tribute', 'Judy Is a Punk')).hit.soundcloudUrl).toBe(band.soundcloudUrl);
  });

  test('a medley by the artist loses to the song', async () => {
    const song = sc('Her Majesty', 'The Beatles');
    const { hit } = await resolveWith([sc('Golden Slumbers/Carry That Weight/The End/Her Majesty', 'The Beatles'), song], 'The Beatles', 'Her Majesty');
    expect(hit.soundcloudUrl).toBe(song.soundcloudUrl);
  });

  test('no results is no match, and the query is "artist title"', async () => {
    const { rows, queries } = await resolveWith([], 'Ramones', 'Judy Is a Punk');
    expect(rows).toEqual([]);
    expect(queries).toEqual(['Ramones Judy Is a Punk']);
  });

  test('has no property-escape regex literal, which would stop the function parsing', () => {
    expect(axe.implementation.resolve).not.toMatch(/(?<!\\)\\p\{/);
  });
});

describe('SoundCloud search', () => {
  // A failed request throws, so a host tells "couldn't answer" from "nothing
  // matched" and asks again later (parachord-mobile#566, #598).
  const searchFn = new Function('return ' + axe.implementation.search)();
  const realFetch = global.fetch;
  afterEach(() => {
    global.fetch = realFetch;
  });
  const respond = (status, body) => {
    global.fetch = jest.fn(async () => ({ ok: status >= 200 && status < 300, status, json: async () => body }));
  };

  test('signed out is an empty answer, and asks nothing', async () => {
    global.fetch = jest.fn();
    await expect(searchFn('Ramones Judy Is a Punk', {})).resolves.toEqual([]);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  test('a list of tracks is mapped; an empty list is a miss', async () => {
    respond(200, [{ id: 7, title: 'Judy Is A Punk', user: { username: 'Ramones' }, permalink_url: 'https://soundcloud.com/r/j', streamable: true, access: 'playable', duration: 92000 }]);
    const rows = await searchFn('q', { token: 't' });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ soundcloudId: 7, artist: 'Ramones', duration: 92, streamable: true, limitedPlayback: false });
    respond(200, []);
    await expect(searchFn('q', { token: 't' })).resolves.toEqual([]);
  });

  test.each([401, 429, 500, 503])('an HTTP %i throws with its status', async (status) => {
    respond(status, {});
    await expect(searchFn('q', { token: 't' })).rejects.toThrow('SoundCloud search failed: ' + status);
  });

  test('a body that is not a list throws', async () => {
    respond(200, { error: 'nope' });
    await expect(searchFn('q', { token: 't' })).rejects.toThrow();
  });

  test('a network failure throws', async () => {
    global.fetch = jest.fn(async () => {
      throw new TypeError('Failed to fetch');
    });
    await expect(searchFn('q', { token: 't' })).rejects.toThrow('Failed to fetch');
  });

  test('resolve passes a failed search on instead of answering no match', async () => {
    const failing = { search: async () => { throw new Error('SoundCloud search failed: 503'); } };
    await expect(resolveFn.call(failing, 'Ramones', 'Judy Is a Punk', '', {})).rejects.toThrow('503');
  });
});

describe('capabilities.resolvePicks', () => {
  // Still needed with a list: without it the play-time resolve picks among
  // search's rows, which the uploader rule hasn't seen.
  test('SoundCloud declares it', () => {
    expect(axe.capabilities.resolvePicks).toBe(true);
  });

  test('the manifest asks for the first apps that accept a list', () => {
    expect(axe.manifest.minAppVersion).toEqual({ desktop: '0.9.15', android: '0.9.14', ios: '0.3.1' });
  });

  test('the play-time resolve calls the plugin\'s resolve instead of choosing among its search results', () => {
    const src = fs.readFileSync(path.join(__dirname, '../../src/renderer/hooks/use-playback-engine.js'), 'utf8');
    expect(src).toMatch(/if \(resolver\.search && typeof resolver\.search === 'function' && !resolver\.capabilities\?\.resolvePicks\) \{/);
  });
});
