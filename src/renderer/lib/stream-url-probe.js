// src/renderer/lib/stream-url-probe.js: does this stream URL still play?
//
// A self-hosted server (Subsonic, Plex, anything html5Stream) hands the app a
// URL built from a saved source id. When the server re-indexes its library
// every song gets a new id, and the saved one names nothing: `stream.view`
// answers HTTP 200 with an XML error document (`code 70 data not found`),
// which Chromium reports as MEDIA_ERR_SRC_NOT_SUPPORTED a moment later. The
// play then fails before a single byte of audio, and only after that does
// anything re-resolve (2026-12-16).
//
// So the engine asks first — one HEAD, before the element is given the URL —
// and re-resolves before anything plays. Four answers, not two:
//
//   'audio'   the URL will send a stream: 2xx, with an audio type, an opaque
//             binary type, or no type at all (a proxy that declares nothing).
//   'gone'    the server answered with something that is not a stream: a
//             document body (the Subsonic error XML), or 404/410 for a song
//             that is gone. The caller re-resolves and plays the new source.
//   'unreachable' a gateway's 502/503/504 (#1810): the server can't be
//             reached. The caller treats it as a network failure: the next
//             source plays, and nothing asks the plug-in again.
//   'unknown' no verdict: the request never completed (offline, a timeout), was
//             refused by CORS — a media element is not subject to CORS, a fetch
//             is, so a server that serves audio but not this request says
//             nothing about the stream — a HEAD the server refuses (405/501),
//             a 401/403 (a credential problem a re-resolve cannot fix), or any
//             other status. The caller plays the URL as it always did and lets
//             the element decide.
//
// 'gone' is only a verdict when the server clearly said so: a wrong guess costs
// a resolution round trip on every play of a track that was fine, and the
// element's own error is still handled (the recovery in use-playback-engine).
//
// Pure apart from the fetch it is handed; loads under plain Node.

'use strict';

// A response whose body is a document, not audio: the Subsonic error XML, a
// JSON error, an HTML login page from a reverse proxy.
const DOCUMENT_TYPE = /^(?:text\/|application\/(?:xml|xhtml\+xml|json|problem\+json|html\+xml|html))/i;
// "Some bytes, play them": the server does not say what the stream is.
const OPAQUE_TYPE = /^(?:application|binary)\/octet-stream$/i;

// The verdict a response carries. Status first (a 404 for a song that is gone
// never has a type worth reading), then the type.
function streamVerdictForResponse(status, contentType) {
  const code = Number(status) || 0;
  if (code === 404 || code === 410) return 'gone';
  // A gateway that couldn't reach the server, or a server too busy to
  // answer (#1810): no audio is coming, but the source isn't dead, so asking
  // the plug-in again would not help. A network failure, as on mobile.
  if (code === 502 || code === 503 || code === 504) return 'unreachable';
  if (code < 200 || code >= 300) return 'unknown';
  // No body at all: nothing to play, and nothing the caller can act on.
  if (code === 204 || code === 205) return 'unknown';
  const type = String(contentType || '').split(';')[0].trim().toLowerCase();
  if (!type || type === '*/*') return 'audio';
  if (OPAQUE_TYPE.test(type)) return 'audio';
  if (DOCUMENT_TYPE.test(type)) return 'gone';
  // audio/*, video/* (an MP4 stream) and anything else the server calls a
  // stream: the element is the judge of what it can decode.
  return 'audio';
}

// Ask `url` what it is, without downloading it. `fetchImpl` is the global
// fetch (injected so this loads and tests under plain Node). Never throws: a
// request that cannot complete is 'unknown', never 'gone'.
async function streamUrlVerdict(fetchImpl, url, { timeoutMs = 2000 } = {}) {
  if (!url || typeof fetchImpl !== 'function') return 'unknown';
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  let timer = null;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => {
      try { if (controller) controller.abort(); } catch (_e) {}
      resolve('unknown');
    }, timeoutMs);
  });
  const request = (async () => {
    try {
      const response = await fetchImpl(url, {
        method: 'HEAD',
        // The URL carries a fresh token and salt on every play, so a cached
        // answer is at best useless and at worst the previous stream's.
        cache: 'no-store',
        redirect: 'follow',
        signal: controller ? controller.signal : undefined,
      });
      if (!response) return 'unknown';
      const headers = response.headers;
      const type = headers && typeof headers.get === 'function' ? headers.get('content-type') : '';
      return streamVerdictForResponse(response.status, type);
    } catch (_e) {
      // Offline, refused by CORS, aborted, a bad host: no verdict.
      return 'unknown';
    }
  })();
  try {
    return await Promise.race([request, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

module.exports = { streamUrlVerdict, streamVerdictForResponse };
