// src/renderer/lib/play-failure.js: how a play whose sources all failed ends
// (#1810), as on mobile (shared/playback/PlayFailure.kt and
// PlaybackTimeouts.kt, parachord-mobile#1033). The words and the rules are
// mobile's, so both apps say and do the same thing for the same failure.
//
// A play that can't start falls through the track's saved sources by the
// user's order (use-playback-engine's fallbacks). When none is left, the
// engine looks the track up once more, leaving out every plug-in that
// already failed, and plays the best new source at once. When that finds
// nothing too, this decides what happens:
//
//   START_FAILED   offline, a settings problem, or plug-ins that couldn't
//                  answer: nothing has shown the track can't play, and the
//                  next track would likely fail the same way, so playback
//                  stops on it, advancing or not, and Play tries again.
//   SOURCE_FAILED  online, and the plug-ins answered: this track's sources
//                  are broken. A queue that is moving on skips it; a track
//                  the person tapped stops with the reason.
//
// Pure; loads under plain Node.
'use strict';

const PLAY_FAILURE = Object.freeze({
  NO_SOURCE: 'NO_SOURCE',
  START_FAILED: 'START_FAILED',
  SOURCE_FAILED: 'SOURCE_FAILED',
});

// A stream still loading after this long has stalled: a server that accepts
// the connection and sends nothing (mobile's AV_PRE_PLAY_STALL_TIMEOUT_MS).
const PRE_PLAY_STALL_TIMEOUT_MS = 8000;

const PLAY_START_FAILED_MESSAGE = "Couldn't start playing. Check your connection and try again.";
const PLAY_NO_SOURCE_MESSAGE = "Couldn't find a playable source for this track.";

// A music server that can't be reached (a stall, a refused connection, a
// gateway's 502/503/504), when nothing else plays.
function unreachableStreamServerMessage(serviceName) {
  return `Couldn't reach the ${serviceName} server. Check that it's running and reachable, or check Settings \u203A Plug-Ins.`;
}

function terminalSourceFailure({ online, isSettingsError = false, resolversCouldNotAnswer = false } = {}) {
  return (!online || isSettingsError || resolversCouldNotAnswer)
    ? PLAY_FAILURE.START_FAILED
    : PLAY_FAILURE.SOURCE_FAILED;
}

// Whether a failed play moves the queue on (the negation of mobile's
// failedPlayAwaitsLoad): only a source or no-source failure, and only while
// the queue is advancing or a spinoff runs.
function failedPlaySkips(failure, advancing) {
  return !!advancing && (failure === PLAY_FAILURE.SOURCE_FAILED || failure === PLAY_FAILURE.NO_SOURCE);
}

// Who the one live re-resolve asks: every plug-in that can play here and
// resolve, less every one that already failed in this play.
function liveReResolveIds({ playbackIds, excluded, canResolve }) {
  const out = new Set(excluded || []);
  return (Array.isArray(playbackIds) ? playbackIds : [])
    .filter((id) => id && !out.has(id) && (typeof canResolve !== 'function' || canResolve(id)));
}

// Wait for a media element's play() to start, at most `ms`. 'started', or
// 'stalled' when it is still loading; a play that fails rejects with its own
// error. After a stall the caller aborts the element, which rejects the
// pending play(): that rejection is handled here, never left unhandled.
function startsWithin(playPromise, ms) {
  let timer = null;
  const started = Promise.resolve(playPromise).then(() => 'started');
  started.catch(() => {});
  const stalled = new Promise((resolve) => { timer = setTimeout(() => resolve('stalled'), ms); });
  return Promise.race([started, stalled]).finally(() => clearTimeout(timer));
}

// Wait for a Widevine-backed media element's play() to start.
//
// Normally audio.play() resolves once playback begins, while audiblePromise
// (widevine-player.untilAudible) rejects if a critical Shaka error arrives
// before the first frame. When Shaka resets its MediaSource mid-start
// (MediaSourceEngine.reload_() / allowMediaSourceRecoveries — e.g. switching
// codecs after a VMP/plan license refusal or append failure), Shaka calls
// audio.load() and schedules its own audio.play() on recovery/canplaythrough.
// That load() rejects the caller's playPromise with AbortError moments before
// Shaka resumes. Deferring AbortError to audiblePromise (bounded so a silently
// stalled reload cannot hang trackLoading) lets Shaka finish switching while
// non-AbortError rejections (e.g. NotAllowedError) and real teardowns fail
// immediately.
function awaitAudibleStart(
  playPromise,
  audiblePromise,
  { abortTimeoutMs = PRE_PLAY_STALL_TIMEOUT_MS, isSuperseded = null } = {}
) {
  const audible = Promise.resolve(audiblePromise);
  audible.catch(() => {});

  let settled = false;
  let abortTimer = null;
  const started = Promise.resolve(playPromise).catch((err) => {
    if (!err || err.name !== 'AbortError') throw err;
    if (settled) return;
    if (typeof isSuperseded === 'function' && isSuperseded()) throw err;
    return new Promise((_, reject) => {
      abortTimer = setTimeout(() => reject(err), abortTimeoutMs);
    });
  });
  started.catch(() => {});

  return Promise.race([started, audible]).finally(() => {
    settled = true;
    if (abortTimer !== null) {
      clearTimeout(abortTimer);
      abortTimer = null;
    }
  });
}

module.exports = {
  PLAY_FAILURE,
  PRE_PLAY_STALL_TIMEOUT_MS,
  PLAY_START_FAILED_MESSAGE,
  PLAY_NO_SOURCE_MESSAGE,
  unreachableStreamServerMessage,
  terminalSourceFailure,
  failedPlaySkips,
  liveReResolveIds,
  startsWithin,
  awaitAudibleStart,
};
