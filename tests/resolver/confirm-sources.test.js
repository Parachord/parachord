/**
 * The app picks, then the plug-in confirms the pick (parachord#1740).
 *
 * A plug-in that returns its service's results unfiltered can't have checked
 * each one: Bandcamp learns whether a track streams from one request per track.
 * So the app ranks the list and hands only its pick to the plug-in's
 * confirmSources(tracks, config), which answers the same tracks in the same
 * order, each unchanged or with details added.
 */
const { resolveAndPick, confirmPick, CONFIRM_START_BY_MS, CONFIRM_BUDGET_MS } = require('../../sync-providers/resolve-answer');
const { RESOLVE_BUDGET_MS } = require('../../resolver-limiter');
const { isPlayableSource } = require('../../src/renderer/lib/playable-source');

const target = { artist: 'Radiohead', title: 'Nude', album: 'In Rainbows' };
const row = (id, artist, title, extra) => ({ id, artist, title, ...extra });
const rows = () => [
  row('cover', 'Someone Else', 'Nude'),
  row('live', 'Radiohead', 'Nude (Live)'),
  row('own', 'Radiohead', 'Nude'),
];
const plugin = (over) => ({ id: 'shop', name: 'Shop', resolve: jest.fn(async () => rows()), ...over });
const config = { key: 'k' };

let warn;
beforeEach(() => { warn = jest.spyOn(console, 'warn').mockImplementation(() => {}); });
afterEach(() => { warn.mockRestore(); jest.useRealTimers(); });

describe('resolveAndPick', () => {
  test('asks the plug-in, picks from its list and confirms only that pick', async () => {
    const confirmSources = jest.fn(async (tracks) => tracks);
    const p = plugin({ confirmSources });
    expect((await resolveAndPick(p, target, config)).id).toBe('own');
    expect(p.resolve).toHaveBeenCalledWith('Radiohead', 'Nude', 'In Rainbows', config);
    expect(confirmSources).toHaveBeenCalledTimes(1);
    expect(confirmSources.mock.calls[0]).toEqual([[rows()[2]], config]);
  });

  test('a buy-only pick stays the pick, marked so, and is never played', async () => {
    const p = plugin({ confirmSources: async (tracks) => tracks.map(t => ({ ...t, streamable: false })) });
    const picked = await resolveAndPick(p, target, config);
    expect(picked).toEqual({ ...rows()[2], streamable: false });
    expect(isPlayableSource(picked)).toBe(false);
  });

  test('a plug-in without confirmSources answers as before, one track or a list', async () => {
    const answers = rows();
    expect(await resolveAndPick(plugin({ resolve: async () => answers }), target, config)).toBe(answers[2]);
    expect(await resolveAndPick(plugin({ resolve: async () => answers[2] }), target, config)).toBe(answers[2]);
  });

  test('nothing that matches is null, and nothing is confirmed', async () => {
    const confirmSources = jest.fn(async (tracks) => tracks);
    for (const answer of [null, undefined, [], [row('x', 'Someone Else', 'Other')], row('x', 'Someone Else', 'Other')]) {
      expect(await resolveAndPick(plugin({ resolve: async () => answer, confirmSources }), target, config)).toBeNull();
    }
    expect(confirmSources).not.toHaveBeenCalled();
    // Only a plug-in that picked a wrong track itself is worth a line.
    expect(warn).toHaveBeenCalledTimes(1);
  });

  test('a failed resolve still throws, so it is never saved as a miss', async () => {
    const p = plugin({ resolve: async () => { throw new Error('refused'); } });
    await expect(resolveAndPick(p, target, config)).rejects.toThrow('refused');
  });

  test('askAlbum: what the plug-in is asked with, when it differs from the album ranked by', async () => {
    const p = plugin();
    await resolveAndPick(p, target, config, { askAlbum: null });
    expect(p.resolve).toHaveBeenCalledWith('Radiohead', 'Nude', null, config);
  });

  test('exclude: an excluded pick gives way to the next match, which is the one confirmed', async () => {
    const confirmSources = jest.fn(async (tracks) => tracks);
    const list = [...rows(), row('second', 'Radiohead', 'Nude')];
    const exclude = (r) => r.id === 'own';
    expect((await resolveAndPick(plugin({ resolve: async () => list, confirmSources }), target, config, { exclude })).id).toBe('second');
    expect(confirmSources.mock.calls.map(([tracks]) => tracks.map(t => t.id))).toEqual([['second']]);
    expect(await resolveAndPick(plugin({ resolve: async () => list[2] }), target, config, { exclude })).toBeNull();
  });

  test('a resolution given up on meanwhile asks for no check', async () => {
    const confirmSources = jest.fn(async (tracks) => tracks);
    const stop = new AbortController();
    const p = plugin({ resolve: async () => { stop.abort(); return rows(); }, confirmSources });
    expect((await resolveAndPick(p, target, config, { signal: stop.signal })).id).toBe('own');
    expect(confirmSources).not.toHaveBeenCalled();
  });
});

describe('confirmPick keeps the pick when the check is no use', () => {
  const pick = row('own', 'Radiohead', 'Nude', { url: 'u' });

  test.each([
    ['fails', async () => { throw new Error('offline'); }],
    ['throws at once', () => { throw new Error('bug'); }],
    ['answers nothing', async () => undefined],
    ['answers an empty list', async () => []],
    ['answers null for it', async () => [null]],
    ['answers a word', async () => ['playable']],
    ['answers a bare track', async (tracks) => ({ ...tracks[0], streamable: false })],
  ])('when it %s', async (_, confirmSources) => {
    expect(await confirmPick({ id: 'shop', confirmSources }, pick, config)).toBe(pick);
  });

  test('an answer adds details and loses none', async () => {
    const confirmSources = async () => [{ streamable: true, duration: 255 }];
    expect(await confirmPick({ id: 'shop', confirmSources }, pick, config)).toEqual({ ...pick, streamable: true, duration: 255 });
  });

  test('nothing picked, nothing asked', async () => {
    const confirmSources = jest.fn();
    expect(await confirmPick({ id: 'shop', confirmSources }, null, config)).toBeNull();
    expect(confirmSources).not.toHaveBeenCalled();
  });

  test('one that never answers is given up', async () => {
    jest.useFakeTimers();
    const pending = confirmPick({ id: 'shop', confirmSources: () => new Promise(() => {}) }, pick, config);
    await jest.advanceTimersByTimeAsync(CONFIRM_BUDGET_MS);
    expect(await pending).toBe(pick);
    expect(jest.getTimerCount()).toBe(0);
  });

  test('a plug-in that took most of the time to answer is not asked again', async () => {
    const confirmSources = jest.fn(async (tracks) => tracks);
    await confirmPick({ id: 'shop', confirmSources }, pick, config, { startedAt: Date.now() - CONFIRM_START_BY_MS - 1 });
    expect(confirmSources).not.toHaveBeenCalled();
  });

  test('asking and confirming together fit the time one resolve gets', () => {
    expect(CONFIRM_START_BY_MS + CONFIRM_BUDGET_MS).toBe(RESOLVE_BUDGET_MS);
  });
});
