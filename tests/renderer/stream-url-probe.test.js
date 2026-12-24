// The check before a self-hosted server's stream URL reaches the player
// (lib/stream-url-probe.js, 2026-12-16).
//
// A Subsonic server that re-indexed its library answers `stream.view?id=<old id>`
// with HTTP 200 and an XML error document, so the element failed a moment after
// starting — a visibly failed play, then a re-resolve and a second start. The
// engine now asks first (one HEAD) and re-resolves before anything plays. The
// verdict has to be conservative: 'gone' costs a resolution round trip, so only
// a cleared-signed answer is one, and anything that cannot be checked is
// 'unknown' (play as before, the element decides).
const fs = require('fs');
const path = require('path');
const { streamUrlVerdict, streamVerdictForResponse } = require('../../src/renderer/lib/stream-url-probe');

const engineSrc = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'renderer', 'hooks', 'use-playback-engine.js'), 'utf8');
const lineOf = (needle) => {
  const idx = engineSrc.indexOf(needle);
  expect(idx).toBeGreaterThan(-1); // marker moved or removed
  return idx;
};

const response = (status, contentType) => ({
  status,
  headers: { get: (name) => (String(name).toLowerCase() === 'content-type' ? contentType : null) },
});

describe('streamVerdictForResponse', () => {
  test('audio, an opaque stream, or no declared type is a stream', () => {
    expect(streamVerdictForResponse(200, 'audio/mpeg')).toBe('audio');
    expect(streamVerdictForResponse(206, 'audio/flac')).toBe('audio');
    expect(streamVerdictForResponse(200, 'audio/mpeg; charset=binary')).toBe('audio');
    expect(streamVerdictForResponse(200, 'video/mp4')).toBe('audio');
    expect(streamVerdictForResponse(200, 'application/octet-stream')).toBe('audio');
    expect(streamVerdictForResponse(200, '')).toBe('audio');
    expect(streamVerdictForResponse(200, '*/*')).toBe('audio');
  });

  test('a document body is not a stream, whatever the status says', () => {
    // The reported case: 200 + the Subsonic error XML.
    expect(streamVerdictForResponse(200, 'application/xml')).toBe('gone');
    expect(streamVerdictForResponse(200, 'text/xml')).toBe('gone');
    expect(streamVerdictForResponse(200, 'application/json')).toBe('gone');
    expect(streamVerdictForResponse(200, 'text/html; charset=utf-8')).toBe('gone');
    expect(streamVerdictForResponse(200, 'application/xhtml+xml')).toBe('gone');
  });

  test('a song the server says is gone', () => {
    expect(streamVerdictForResponse(404, '')).toBe('gone');
    expect(streamVerdictForResponse(410, '')).toBe('gone');
  });

  test('a gateway that cannot reach the server is unreachable, not gone (#1810)', () => {
    // A reverse proxy in front of a server that is down, or a server that is
    // overloaded: no audio is coming, but the saved source is not dead, so it
    // is no reason to ask the plug-in again (mobile: 502/503/504 are network
    // failures, with no stale re-ask, parachord-mobile#1033).
    expect(streamVerdictForResponse(502, 'text/html')).toBe('unreachable');
    expect(streamVerdictForResponse(503, '')).toBe('unreachable');
    expect(streamVerdictForResponse(504, 'text/plain')).toBe('unreachable');
  });

  test('every other answer is no verdict, never a guessed one', () => {
    // 401/403: a credential problem a re-resolve cannot fix.
    expect(streamVerdictForResponse(401, '')).toBe('unknown');
    expect(streamVerdictForResponse(403, '')).toBe('unknown');
    // A HEAD the server does not do.
    expect(streamVerdictForResponse(405, '')).toBe('unknown');
    expect(streamVerdictForResponse(501, '')).toBe('unknown');
    // Transient or unexplained.
    expect(streamVerdictForResponse(500, '')).toBe('unknown');
    expect(streamVerdictForResponse(400, '')).toBe('unknown');
    expect(streamVerdictForResponse(302, '')).toBe('unknown');
    expect(streamVerdictForResponse(0, '')).toBe('unknown');
    // No body at all: nothing to play, but nothing to act on either.
    expect(streamVerdictForResponse(204, 'audio/mpeg')).toBe('unknown');
    expect(streamVerdictForResponse(205, '')).toBe('unknown');
  });
});

describe('streamUrlVerdict', () => {
  test('asks with HEAD and no cache, and reads only the type', async () => {
    const calls = [];
    const verdict = await streamUrlVerdict(async (url, init) => {
      calls.push({ url, init });
      return response(200, 'audio/mpeg');
    }, 'https://server.example/rest/stream.view?id=1');
    expect(verdict).toBe('audio');
    expect(calls).toHaveLength(1);
    expect(calls[0].init.method).toBe('HEAD');
    expect(calls[0].init.cache).toBe('no-store');
  });

  test('a refused or impossible request is no verdict', async () => {
    expect(await streamUrlVerdict(async () => { throw new TypeError('Failed to fetch'); }, 'https://x/y')).toBe('unknown');
    expect(await streamUrlVerdict(async () => null, 'https://x/y')).toBe('unknown');
    expect(await streamUrlVerdict(null, 'https://x/y')).toBe('unknown');
    expect(await streamUrlVerdict(async () => response(200, 'audio/mpeg'), '')).toBe('unknown');
  });

  test('a server that never answers is no verdict (and the check gives up)', async () => {
    const hung = () => new Promise(() => {});
    expect(await streamUrlVerdict(hung, 'https://x/y', { timeoutMs: 20 })).toBe('unknown');
  });

  test('the reported failure is caught before the element sees it', async () => {
    const verdict = await streamUrlVerdict(
      async () => response(200, 'application/xml'),
      'https://server.example/rest/stream.view?id=stale',
    );
    expect(verdict).toBe('gone');
  });
});

describe('the engine asks before it plays (markers)', () => {
  test('the check runs before the element is given the URL', () => {
    const check = lineOf('const verdict = await streamUrlVerdict(');
    const src = lineOf('audioRef.current.src = streamUrl;');
    expect(check).toBeLessThan(src);
    // The source the re-resolve named is chosen before the element is loaded.
    expect(lineOf('sourceToPlay = fresh;')).toBeLessThan(src);
    // The load follows the src it was given, in that same branch.
    expect(engineSrc.indexOf('audioRef.current.load();', src)).toBeGreaterThan(src);
  });

  test("a 'gone' answer re-resolves and rebuilds the URL before playing", () => {
    expect(engineSrc).toContain("if (verdict === 'gone') {");
    expect(engineSrc).toContain('const fresh = await reResolveStreamSource(resolverId, trackOrSource);');
    expect(engineSrc).toContain('resolver.getStreamUrl(fresh, config)');
    // The fresh source is what plays, and it rides on the track too.
    expect(engineSrc).toContain('sourceToPlay = fresh;');
    expect(engineSrc).toContain('sources: { ...(trackOrSource.sources || {}), [resolverId]: fresh }');
    // A newer play wins over a check that has not finished.
    expect(engineSrc).toContain("'⏹️ Playback request superseded during the stream check, aborting'");
    expect(engineSrc).toContain("'⏹️ Playback request superseded while re-resolving, aborting'");
  });

  test('it never asks twice for one failed source', () => {
    // Nothing new from the check: the element's error handler says why, and
    // must not repeat the search.
    expect(engineSrc).toContain('const askedKey = staleSourceAttemptKey(trackOrSource, resolverId);');
    expect(engineSrc).toContain('if (askedKey) staleSourceRecoveryRef.current.add(askedKey);');
  });

  test('a Widevine plain-stream fallback keeps its own path', () => {
    // The check is the html5Stream one; the DRM fallback reports through the
    // play() catch.
    expect(engineSrc).toContain('if (!drmFallback && streamUrl) {');
  });

  test('the playbar keeps loading while a re-ask is in flight', () => {
    expect(engineSrc).toContain('if (!staleStreamReAskRef.current) setTrackLoading(false);');
    // ...and the flag cannot stick: a superseded recovery clears it on the way
    // out, and every html5Stream play starts from a clear one.
    expect(engineSrc).toContain('if (playbackGenerationRef.current !== generation) {\n          staleStreamReAskRef.current = false;');
  });

  test('nothing new: the dead URL is never played, the next source plays quietly (#1775)', () => {
    const start = engineSrc.indexOf("if (verdict === 'gone') {");
    const branch = engineSrc.slice(engineSrc.indexOf('// Nothing new: the source is gone for good (#1775).', start));
    const fallback = branch.indexOf("playFallbackSource(resolverId, streamLabel, 'the saved source is gone', { quiet: true })");
    // With no next source, the chain end (#1810): one live look-up, then a
    // skip while advancing or a stop that says why.
    const end = branch.indexOf('await endFallbackChain(resolverId, `${streamLabel} playback: the saved source is gone`, staleStreamSourceMessage(streamLabel));');
    const leave = branch.indexOf('return;', end);
    expect(fallback).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(fallback);
    // ...and both leave before the element is given the URL.
    expect(leave).toBeGreaterThan(end);
    expect(leave).toBeLessThan(branch.indexOf('ensureSharedAudioElement('));
  });

  test('a quiet fallback says nothing; every other fallback still says where it plays', () => {
    expect(engineSrc).toContain("const playFallbackSource = (failedId, label, reason, { quiet = false } = {}) => {");
    expect(engineSrc).toContain('if (!quiet) showToast(`${failedName} couldn’t play this track. Playing via ${fallbackName}.`');
    // Only the gone-source path asks for quiet.
    expect((engineSrc.match(/\{ quiet: true \}/g) || []).length).toBe(1);
  });

  test("an application/html+xml body is matched as written (#1773)", () => {
    const probeSrc = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'renderer', 'lib', 'stream-url-probe.js'), 'utf8');
    // Unescaped, the + made it "htm, one or more l, xml".
    expect(probeSrc).toContain('|html\\+xml|');
    expect(probeSrc).not.toContain('|html+xml|');
    expect(streamVerdictForResponse(200, 'application/html+xml')).toBe('gone');
  });

  test('a fresh source the plug-in cannot turn into a URL is not played as the dead one', () => {
    // getStreamUrl(fresh) is a second chance to fail (the server left the
    // library selection, the config lost a field): that is the no-URL path.
    expect(engineSrc).toContain("playFallbackSource(resolverId, streamLabel, 'no stream URL for the fresh source')");
  });
});
