/**
 * #1810: how a play whose sources all failed ends, as on mobile
 * (shared/playback/PlayFailure.kt, parachord-mobile#1033). The words and
 * the start-or-skip rule are mobile's verbatim, so both apps say and do the
 * same thing for the same failure.
 */
const {
  PLAY_FAILURE,
  PRE_PLAY_STALL_TIMEOUT_MS,
  PLAY_START_FAILED_MESSAGE,
  PLAY_NO_SOURCE_MESSAGE,
  terminalSourceFailure,
  failedPlaySkips,
  unreachableStreamServerMessage,
  liveReResolveIds,
  startsWithin,
  awaitAudibleStart,
} = require('../../src/renderer/lib/play-failure');
const { OFFLINE_PLAY_MESSAGE } = require('../../src/renderer/lib/playback-helpers');

describe("mobile's numbers and words", () => {
  test('an item still loading after 8 s has stalled', () => {
    expect(PRE_PLAY_STALL_TIMEOUT_MS).toBe(8000);
  });

  test('the messages', () => {
    expect(PLAY_START_FAILED_MESSAGE).toBe("Couldn't start playing. Check your connection and try again.");
    expect(PLAY_NO_SOURCE_MESSAGE).toBe("Couldn't find a playable source for this track.");
    expect(unreachableStreamServerMessage('Subsonic')).toBe(
      "Couldn't reach the Subsonic server. Check that it's running and reachable, or check Settings \u203A Plug-Ins.",
    );
    // The offline stop says the same thing (it is a START_FAILED).
    expect(OFFLINE_PLAY_MESSAGE).toBe(PLAY_START_FAILED_MESSAGE);
  });
});

describe('terminalSourceFailure', () => {
  test('online, with plug-ins that answered: the source failed', () => {
    expect(terminalSourceFailure({ online: true })).toBe(PLAY_FAILURE.SOURCE_FAILED);
  });
  test('offline, a settings problem, or plug-ins that could not answer: it could not start', () => {
    expect(terminalSourceFailure({ online: false })).toBe(PLAY_FAILURE.START_FAILED);
    expect(terminalSourceFailure({ online: true, isSettingsError: true })).toBe(PLAY_FAILURE.START_FAILED);
    expect(terminalSourceFailure({ online: true, resolversCouldNotAnswer: true })).toBe(PLAY_FAILURE.START_FAILED);
  });
});

describe('failedPlaySkips', () => {
  test('a source failure skips only while the queue is moving on', () => {
    expect(failedPlaySkips(PLAY_FAILURE.SOURCE_FAILED, true)).toBe(true);
    expect(failedPlaySkips(PLAY_FAILURE.SOURCE_FAILED, false)).toBe(false);
    expect(failedPlaySkips(PLAY_FAILURE.NO_SOURCE, true)).toBe(true);
  });
  test('a start failure stops on the track even while advancing: the next one would fail the same way', () => {
    expect(failedPlaySkips(PLAY_FAILURE.START_FAILED, true)).toBe(false);
    expect(failedPlaySkips(PLAY_FAILURE.START_FAILED, false)).toBe(false);
  });
});

describe('liveReResolveIds', () => {
  const canResolve = (id) => id !== 'nosearch';
  test('every plug-in that can play and resolve, less those that already failed', () => {
    expect(liveReResolveIds({
      playbackIds: ['subsonic', 'spotify', 'youtube', 'nosearch'],
      excluded: ['subsonic'],
      canResolve,
    })).toEqual(['spotify', 'youtube']);
  });
  test('nothing left to ask', () => {
    expect(liveReResolveIds({ playbackIds: ['subsonic'], excluded: ['subsonic'], canResolve })).toEqual([]);
    expect(liveReResolveIds({ playbackIds: null, excluded: [], canResolve })).toEqual([]);
  });
});

describe('startsWithin', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  test('a play that starts in time', async () => {
    const pending = startsWithin(Promise.resolve(), 8000);
    await expect(pending).resolves.toBe('started');
    expect(jest.getTimerCount()).toBe(0);
  });

  test('a play still loading at the limit has stalled', async () => {
    const pending = startsWithin(new Promise(() => {}), 8000);
    jest.advanceTimersByTime(8000);
    await expect(pending).resolves.toBe('stalled');
  });

  test("a play that fails rejects with the play's own error", async () => {
    const error = new Error('NotSupportedError');
    await expect(startsWithin(Promise.reject(error), 8000)).rejects.toBe(error);
    expect(jest.getTimerCount()).toBe(0);
  });

  test("the play's rejection after a stall is not left unhandled", async () => {
    let reject;
    const play = new Promise((_, r) => { reject = r; });
    const pending = startsWithin(play, 8000);
    jest.advanceTimersByTime(8000);
    await expect(pending).resolves.toBe('stalled');
    // The engine aborts the element, which rejects the pending play().
    reject(new DOMException('The play() request was interrupted', 'AbortError'));
    await Promise.resolve();
  });
});

describe('awaitAudibleStart', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  const abortErr = () => new DOMException(
    'The play() request was interrupted by a new load request.',
    'AbortError'
  );

  test('resolves immediately when play() resolves, with no timer and safe late audible rejection', async () => {
    let rejectAudible;
    const audible = new Promise((_, r) => { rejectAudible = r; });
    await expect(awaitAudibleStart(Promise.resolve(), audible)).resolves.toBeUndefined();
    expect(jest.getTimerCount()).toBe(0);
    // A subsequent stop() rejecting the already-lost audible waiter must not be unhandled.
    rejectAudible(Object.assign(new Error('superseded'), { reason: 'superseded' }));
    await Promise.resolve();
  });

  test('defers AbortError from Shaka MediaSource reload to untilAudible and resolves once playing fires', async () => {
    let resolveAudible;
    const audible = new Promise((r) => { resolveAudible = r; });
    const pending = awaitAudibleStart(Promise.reject(abortErr()), audible, { abortTimeoutMs: 8000 });
    await Promise.resolve();
    expect(jest.getTimerCount()).toBe(1);
    resolveAudible();
    await expect(pending).resolves.toBeUndefined();
    expect(jest.getTimerCount()).toBe(0);
  });

  test('defers AbortError and propagates a fatal error or supersession from untilAudible promptly', async () => {
    let rejectAudible;
    const audible = new Promise((_, r) => { rejectAudible = r; });
    const pending = awaitAudibleStart(Promise.reject(abortErr()), audible, { abortTimeoutMs: 8000 });
    await Promise.resolve();
    const fatal = Object.assign(new Error('shaka 6007'), { reason: 'playback-failed' });
    rejectAudible(fatal);
    await expect(pending).rejects.toBe(fatal);
    expect(jest.getTimerCount()).toBe(0);
  });

  test('rejects with AbortError after abortTimeoutMs if a reload stalls silently', async () => {
    const err = abortErr();
    const pending = awaitAudibleStart(Promise.reject(err), new Promise(() => {}), { abortTimeoutMs: 8000 });
    // Attach expectation handler before advancing timers so rejection is never unhandled.
    const assertion = expect(pending).rejects.toBe(err);
    await jest.advanceTimersByTimeAsync(8000);
    await assertion;
    expect(jest.getTimerCount()).toBe(0);
  });

  test('rejects immediately on AbortError when the play is already superseded', async () => {
    const err = abortErr();
    await expect(
      awaitAudibleStart(Promise.reject(err), new Promise(() => {}), {
        abortTimeoutMs: 8000,
        isSuperseded: () => true,
      })
    ).rejects.toBe(err);
    expect(jest.getTimerCount()).toBe(0);
  });

  test('rejects immediately on non-AbortError (e.g. NotAllowedError) without waiting on untilAudible', async () => {
    const err = new DOMException('play() failed because the user did not interact', 'NotAllowedError');
    await expect(
      awaitAudibleStart(Promise.reject(err), new Promise(() => {}), { abortTimeoutMs: 8000 })
    ).rejects.toBe(err);
    expect(jest.getTimerCount()).toBe(0);
  });

  test('a late AbortError after untilAudible already rejected schedules no dangling timer', async () => {
    let rejectPlay;
    const play = new Promise((_, r) => { rejectPlay = r; });
    const fatal = Object.assign(new Error('shaka 6007'), { reason: 'playback-failed' });
    await expect(awaitAudibleStart(play, Promise.reject(fatal), { abortTimeoutMs: 8000 })).rejects.toBe(fatal);
    // stopWidevineIfActive() unloads the element after the fatal catch, aborting play().
    rejectPlay(abortErr());
    await Promise.resolve();
    expect(jest.getTimerCount()).toBe(0);
  });
});
