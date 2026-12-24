/**
 * #1810: a plug-in's fetch fails fast, as on mobile (parachord-mobile#1033).
 * A dead self-hosted server used to leave a lookup or a stream request
 * waiting for as long as Chromium did, because a plug-in's fetch had no time
 * limit. lib/plugin-fetch.js wraps the renderer's fetch in mobile's two
 * profiles (PlaybackTimeouts.kt): fast, 8 s to a response and 12 s for the
 * call; long, 60 s and 120 s. A browser fetch can't time the connection on
 * its own, so mobile's 5 s connect limit folds into the 8 s.
 */
const { makePluginFetch, PLUGIN_FETCH_TIMEOUTS } = require('../../src/renderer/lib/plugin-fetch');

// A fetch that answers when told to, and rejects when its signal aborts, as
// the real one does.
function controllableFetch() {
  const calls = [];
  const fetchImpl = jest.fn((url, options = {}) => new Promise((resolve, reject) => {
    const call = { url, options, resolve };
    calls.push(call);
    const { signal } = options;
    if (signal) {
      if (signal.aborted) { reject(signal.reason); return; }
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    }
  }));
  return { fetchImpl, calls };
}

describe('the profiles', () => {
  test("mobile's numbers", () => {
    expect(PLUGIN_FETCH_TIMEOUTS).toEqual({
      fast: { responseMs: 8000, callMs: 12000 },
      long: { responseMs: 60000, callMs: 120000 },
    });
  });
});

describe('makePluginFetch', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  test('passes the request through and answers with the response', async () => {
    const { fetchImpl, calls } = controllableFetch();
    const fetch = makePluginFetch(fetchImpl, 'fast');
    const pending = fetch('https://example.com/a', { method: 'POST', headers: { a: '1' } });
    expect(calls[0].url).toBe('https://example.com/a');
    expect(calls[0].options).toMatchObject({ method: 'POST', headers: { a: '1' } });
    const response = { ok: true, status: 200 };
    calls[0].resolve(response);
    await expect(pending).resolves.toBe(response);
  });

  test('a fast request with no response in 8 s fails as a timeout', async () => {
    const { fetchImpl } = controllableFetch();
    const pending = makePluginFetch(fetchImpl, 'fast')('https://dead.example/rest/search3');
    const result = expect(pending).rejects.toMatchObject({ name: 'TimeoutError' });
    jest.advanceTimersByTime(7999);
    jest.advanceTimersByTime(1);
    await result;
  });

  test('a response in time is not cut off at 8 s', async () => {
    const { fetchImpl, calls } = controllableFetch();
    const pending = makePluginFetch(fetchImpl, 'fast')('https://example.com/a');
    jest.advanceTimersByTime(7000);
    calls[0].resolve({ ok: true });
    await expect(pending).resolves.toEqual({ ok: true });
    // Its signal stays live until the 12 s call limit, for the body's read.
    jest.advanceTimersByTime(4999);
    expect(calls[0].options.signal.aborted).toBe(false);
    jest.advanceTimersByTime(1);
    expect(calls[0].options.signal.aborted).toBe(true);
  });

  test('the long profile waits 60 s for a response', async () => {
    const { fetchImpl } = controllableFetch();
    const pending = makePluginFetch(fetchImpl, 'long')('https://api.example.com/chat');
    let settled = false;
    pending.catch(() => { settled = true; });
    jest.advanceTimersByTime(59999);
    await Promise.resolve();
    expect(settled).toBe(false);
    jest.advanceTimersByTime(1);
    await expect(pending).rejects.toMatchObject({ name: 'TimeoutError' });
  });

  test('one request picks its profile with timeoutProfile, which is not sent on', async () => {
    const { fetchImpl, calls } = controllableFetch();
    const fast = makePluginFetch(fetchImpl, 'fast');
    const pending = fast('https://example.com/big', { timeoutProfile: 'long' });
    expect(calls[0].options).not.toHaveProperty('timeoutProfile');
    let settled = false;
    pending.catch(() => { settled = true; });
    jest.advanceTimersByTime(30000);
    await Promise.resolve();
    expect(settled).toBe(false);

    const long = makePluginFetch(fetchImpl, 'long');
    const quick = long('https://example.com/small', { timeoutProfile: 'fast' });
    const result = expect(quick).rejects.toMatchObject({ name: 'TimeoutError' });
    jest.advanceTimersByTime(8000);
    await result;
  });

  test("an unknown timeoutProfile keeps the method's own profile", async () => {
    const { fetchImpl } = controllableFetch();
    const pending = makePluginFetch(fetchImpl, 'fast')('https://example.com/a', { timeoutProfile: 'forever' });
    const result = expect(pending).rejects.toMatchObject({ name: 'TimeoutError' });
    jest.advanceTimersByTime(8000);
    await result;
  });

  test("the caller's own signal still aborts the request", async () => {
    const { fetchImpl } = controllableFetch();
    const controller = new AbortController();
    const pending = makePluginFetch(fetchImpl, 'fast')('https://example.com/a', { signal: controller.signal });
    controller.abort(new Error('stopped by the caller'));
    await expect(pending).rejects.toThrow('stopped by the caller');
  });

  test('an already-aborted signal fails at once', async () => {
    const { fetchImpl } = controllableFetch();
    const controller = new AbortController();
    controller.abort(new Error('too late'));
    await expect(makePluginFetch(fetchImpl, 'fast')('https://example.com/a', { signal: controller.signal })).rejects.toThrow('too late');
  });

  test('a failed request clears its timers', async () => {
    const fetchImpl = jest.fn(() => Promise.reject(new TypeError('Failed to fetch')));
    await expect(makePluginFetch(fetchImpl, 'fast')('https://example.com/a')).rejects.toThrow('Failed to fetch');
    expect(jest.getTimerCount()).toBe(0);
  });

  test('a fetch is required', () => {
    expect(() => makePluginFetch(null, 'fast')).toThrow();
  });
});
