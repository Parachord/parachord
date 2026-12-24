// src/renderer/lib/plugin-fetch.js: the fetch a plug-in's code gets (#1810,
// following parachord-mobile#1033).
//
// A plug-in's fetch used to be the renderer's own, with no time limit, so a
// dead or unreachable self-hosted server (Subsonic, Jellyfin) left a lookup
// or a stream request waiting for as long as Chromium did, and the track
// loaded for minutes instead of moving on to its next source.
//
// Two profiles, mobile's numbers (PlaybackTimeouts.kt):
//   fast  8 s to a response, 12 s for the call. Every plug-in method and the
//         plug-in library by default: resolve, search, stream requests.
//   long  60 s to a response, 120 s for the call. The methods on
//         resolver-loader.js's LONG_FETCH_METHODS: AI chat, library and
//         playlist sync, recommendations, artist info, concerts.
// Mobile also has a 5 s connect limit; a browser fetch can't time the
// connection on its own, so it folds into the response limit here.
//
// One request picks either with fetch(url, { timeoutProfile: 'long' }) or
// 'fast'; the option is not sent on. The caller's own signal still aborts
// the request. A limit that runs out rejects with a TimeoutError.
//
// app.js puts the two on window (__parachordFetchFast, __parachordFetchLong),
// where resolver-loader.js binds them into each plug-in's code as it loads,
// as mobile's bootstrap does. The app's own fetch is unchanged.

const PLUGIN_FETCH_TIMEOUTS = Object.freeze({
  fast: Object.freeze({ responseMs: 8000, callMs: 12000 }),
  long: Object.freeze({ responseMs: 60000, callMs: 120000 }),
});

function timeoutError(ms, what) {
  const error = new Error(`The plug-in's request got no ${what} in ${Math.round(ms / 1000)} s`);
  error.name = 'TimeoutError';
  return error;
}

function makePluginFetch(fetchImpl, defaultProfile = 'fast') {
  if (typeof fetchImpl !== 'function') throw new TypeError('makePluginFetch needs a fetch');
  return function pluginFetch(url, options) {
    const { timeoutProfile, signal: callerSignal, ...rest } = options || {};
    const profile = PLUGIN_FETCH_TIMEOUTS[timeoutProfile] ? timeoutProfile : defaultProfile;
    const limits = PLUGIN_FETCH_TIMEOUTS[profile] || PLUGIN_FETCH_TIMEOUTS.fast;

    const controller = new AbortController();
    const onCallerAbort = () => controller.abort(callerSignal.reason);
    if (callerSignal) {
      if (callerSignal.aborted) return Promise.reject(callerSignal.reason);
      callerSignal.addEventListener('abort', onCallerAbort, { once: true });
    }
    let responseTimer = setTimeout(() => controller.abort(timeoutError(limits.responseMs, 'response')), limits.responseMs);
    // Left running after the response, while the body is read; aborting a
    // request that has finished does nothing.
    let callTimer = setTimeout(() => {
      callTimer = null;
      controller.abort(timeoutError(limits.callMs, 'complete answer'));
      if (callerSignal) callerSignal.removeEventListener('abort', onCallerAbort);
    }, limits.callMs);
    const clearAll = () => {
      clearTimeout(responseTimer);
      responseTimer = null;
      if (callTimer) clearTimeout(callTimer);
      callTimer = null;
      if (callerSignal) callerSignal.removeEventListener('abort', onCallerAbort);
    };

    let request;
    try {
      request = Promise.resolve(fetchImpl(url, { ...rest, signal: controller.signal }));
    } catch (error) {
      clearAll();
      return Promise.reject(error);
    }
    return request.then((response) => {
      clearTimeout(responseTimer);
      responseTimer = null;
      return response;
    }, (error) => {
      clearAll();
      throw error;
    });
  };
}

module.exports = { makePluginFetch, PLUGIN_FETCH_TIMEOUTS };
