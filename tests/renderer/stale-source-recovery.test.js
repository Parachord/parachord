// A saved source the plug-in no longer has (2026-12-16).
//
// A self-hosted server that re-indexes its library — Navidrome after a rescan
// — hands every song a new id. The id saved on a queue entry, a playlist row,
// a Collection row or in the track-sources cache then names nothing, and
// `stream.view` answers HTTP 200 with a Subsonic error document
// (`code 70 data not found`, `content-type: application/xml`) instead of audio.
// The shared element reports that as MEDIA_ERR_SRC_NOT_SUPPORTED, which used to
// read as "this format can't be decoded": no path re-resolved, the dead source
// was re-stamped into the cache, and the track failed for as long as it was
// played.
//
// The behaviour lives in three places, and only markers can pin the engine and
// the resolver side (the element's listeners need a real media pipeline):
//   - sourcesChangedOnRecheck compares source IDENTITY, so the 24-hour re-check
//     notices a plug-in answering the same song under a new id (unit-tested in
//     recheck-keeps-failed-sources.test.js);
//   - resolveTrack's `forceResolvers` asks a plug-in again even though the
//     saved entry has its source (which otherwise reads as "already
//     answered"), and is never answered from saved data or the local-fill gate;
//   - the element's html5Stream error branch re-resolves once and plays the
//     source the plug-in names now, before any skip or dialog.
const fs = require('fs');
const path = require('path');
const { staleSourceAttemptKey, recoveredStreamSource, sourceIdentity, replacesSavedSource, staleStreamSourceMessage } =
  require('../../src/renderer/lib/playback-helpers');

const appSrc = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'renderer', 'app.js'), 'utf8');
const engineSrc = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'renderer', 'hooks', 'use-playback-engine.js'), 'utf8');

const lineOf = (src, needle) => {
  const idx = src.indexOf(needle);
  expect(idx).toBeGreaterThan(-1); // marker moved or removed
  return src.slice(0, idx).split('\n').length;
};

const track = { id: 't1', artist: 'Type O Negative', title: 'Christian Woman' };

describe('the recovery decision (pure)', () => {
  test('one attempt per track and plug-in, not per dead source id', () => {
    expect(staleSourceAttemptKey(track, 'subsonic')).toBe('t1|subsonic');
    // The key is NOT the dead source id: a plug-in that answers a different id
    // on every call would otherwise be asked again, one failed stream per cycle.
    expect(staleSourceAttemptKey(track, 'subsonic')).toBe(staleSourceAttemptKey(track, 'subsonic'));
    expect(staleSourceAttemptKey(track, 'plex')).not.toBe(staleSourceAttemptKey(track, 'subsonic'));
  });

  test('nothing to ask about is no attempt', () => {
    expect(staleSourceAttemptKey(null, 'subsonic')).toBeNull();
    expect(staleSourceAttemptKey({ ...track, id: undefined }, 'subsonic')).toBeNull();
    expect(staleSourceAttemptKey({ ...track, artist: '' }, 'subsonic')).toBeNull();
    expect(staleSourceAttemptKey({ ...track, title: '' }, 'subsonic')).toBeNull();
    expect(staleSourceAttemptKey(track, '')).toBeNull();
  });

  const dead = { id: 'subsonic-old', subsonicId: 'old', title: 'Christian Woman', artist: 'Type O Negative' };
  const fresh = { id: 'subsonic-new', subsonicId: 'new', title: 'Christian Woman', artist: 'Type O Negative' };

  test('a different, playable source is the one to play', () => {
    expect(recoveredStreamSource(dead, fresh)).toBe(fresh);
    // A track played as a bare source (no sources[owner]) still gets the
    // plug-in's answer played: the answer is the authority.
    expect(recoveredStreamSource(null, fresh)).toBe(fresh);
  });

  test('the same source again is nothing new', () => {
    expect(recoveredStreamSource(dead, { ...dead })).toBeNull();
  });

  test('a no-match sentinel, a purchase-only source or nothing at all stops', () => {
    expect(recoveredStreamSource(dead, { noMatch: true, resolvedAt: 1 })).toBeNull();
    expect(recoveredStreamSource(dead, { id: 'bandcamp-1', streamable: false })).toBeNull();
    expect(recoveredStreamSource(dead, null)).toBeNull();
    expect(recoveredStreamSource(dead, undefined)).toBeNull();
    // An answer nobody can name is not a source to play.
    expect(recoveredStreamSource(dead, { title: '' })).toBeNull();
  });

  test('a source without an id is identified by what names the song', () => {
    const noId = (name) => ({ title: name, artist: 'A', album: '', confidence: 0.95 });
    expect(sourceIdentity(noId('One'))).toBe(sourceIdentity(noId('One')));
    expect(sourceIdentity(noId('One'))).not.toBe(sourceIdentity(noId('Two')));
  });

  test('the identity is the id the rest of the app knows the source by', () => {
    // sourceBlockId's fields, so a changed Bandcamp URL or local path is a
    // changed source even when no `id` is set.
    expect(sourceIdentity({ bandcampUrl: 'https://a.bandcamp.com/track/x' }))
      .toBe('https://a.bandcamp.com/track/x');
    expect(sourceIdentity({ filePath: '/music/a.flac' })).toBe('/music/a.flac');
    expect(sourceIdentity({ id: 'subsonic-abc', subsonicId: 'abc' })).toBe('subsonic-abc');
  });
});

describe('what a saved source update may replace (pure)', () => {
  const saved = { id: 'subsonic-old', title: 'Christian Woman', artist: 'Type O Negative' };

  test('a plug-in that had no saved source is added, a miss included', () => {
    expect(replacesSavedSource(undefined, { id: 'subsonic-1' })).toBe(true);
    expect(replacesSavedSource(null, { id: 'subsonic-1' })).toBe(true);
    // A first "not on this service" answer is an answer: it is what keeps the
    // plug-in from being asked again for the track (and it is what the old
    // add-only flush did too).
    expect(replacesSavedSource(undefined, { noMatch: true })).toBe(true);
    expect(replacesSavedSource(undefined, null)).toBe(false);
  });

  test('a plug-in naming a DIFFERENT source replaces its saved one', () => {
    // The re-indexed library case: same plug-in, new song id.
    expect(replacesSavedSource(saved, { id: 'subsonic-new' })).toBe(true);
  });

  test('the same source again, and a no-match answer, leave the saved one', () => {
    expect(replacesSavedSource(saved, { ...saved })).toBe(false);
    expect(replacesSavedSource(saved, { noMatch: true, resolvedAt: 1 })).toBe(false);
    expect(replacesSavedSource(saved, null)).toBe(false);
  });
});

describe('resolveTrack forceResolvers (markers)', () => {
  test('the option is read, and an empty list changes nothing', () => {
    expect(appSrc).toContain('forceResolvers = [], report = null } = options;');
    expect(appSrc).toContain('const forcedIds = new Set(forceResolvers || []);');
    // An unforced call has an empty set, so every gate below is inert.
    expect(appSrc).toContain('forcedIds.size === 0 &&');
  });

  test('a forced call asks exactly the forced plug-ins, as missing', () => {
    // Not also the active plug-ins with no answer on file (#1810): that asked
    // the plug-in the live re-resolve had just left out.
    expect(appSrc).toContain('if (forcedIds.size > 0 ? !forcedIds.has(id) : availableResolverIds.includes(id)) return false;');
    // Plan-blocked plug-ins are not asked for a source they would refuse.
    expect(appSrc).toContain('if (forcedIds.has(id) && !(playbackResolversRef.current || currentActiveResolvers).includes(id)) return false;');
  });

  test('saved data never answers a forced re-ask', () => {
    // No valid cache: the entry's own source would be served as-is.
    expect(appSrc).toContain('const cacheValid = !forceRefresh &&\n                      forcedIds.size === 0 &&');
    // Nor the "use persisted sources" early return, whose local-fill gate
    // exists to keep a visible library track from querying every other
    // service — not to keep a source the plug-in just refused.
    expect(appSrc).toContain('if (!cacheValid && hasRealPersistedSources && forcedIds.size === 0 &&');
  });

  test('a forced re-ask asks one plug-in and keeps the others', () => {
    // Only the accepted forced ids enter the fan-out...
    expect(appSrc).toContain('const forcedAsk = new Set(missingResolvers);');
    expect(appSrc).toContain('.filter(id => forcedIds.size === 0 || forcedAsk.has(id))');
    // ...and the other services' saved sources and misses are not discarded.
    expect(appSrc).toContain('const sources = forcedIds.size > 0 ? { ...persistedSources } : {};');
    // Nothing to force must not overwrite the entry with an empty answer.
    expect(appSrc).toContain('if (forcedIds.size > 0 && missingResolvers.length === 0) return {};');
  });

  test('a fresh source replaces the saved copy in the Collection and playlists', () => {
    // Both flushers only ever ADDED a plug-in that was absent, so a fresh
    // answer for a plug-in holding a dead source was dropped.
    expect((appSrc.match(/replacesSavedSource\(mergedSources\[resolverId\], sourceData\)/g) || []).length).toBe(2);
    expect(appSrc).not.toContain('if (!mergedSources[resolverId]) {');
  });
});

describe('the shared element recovers a dead stream source (markers)', () => {
  const recovery = 'const recoverStaleStreamSource = (owner, track, label, errorMessage) => {';
  const branch = engineSrc.slice(engineSrc.indexOf('if (owner && isHtml5StreamResolver(owner)) {'));

  test('it is tried for SRC_NOT_SUPPORTED before any skip or dialog', () => {
    const call = branch.indexOf('recoverStaleStreamSource(owner, html5AudioTrackRef.current, label, errorMessage)');
    expect(call).toBeGreaterThan(-1);
    expect(call).toBeLessThan(branch.indexOf('if (skipIfAdvancing(`${label} playback: ${errorMessage}`)) return;'));
    expect(call).toBeLessThan(branch.indexOf('showConfirmDialog({'));
    // Gated on the media error code: a network or decode failure is not a
    // stale source, and re-resolving it would only cost a round trip.
    expect(branch).toContain('if (mediaError?.code === MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED\n            && recoverStaleStreamSource(');
  });

  test('it re-resolves the one plug-in, forced, and only once per track', () => {
    expect(engineSrc).toContain(recovery);
    expect(engineSrc).toContain("{ forceRefresh: true, forceResolvers: [owner] },");
    expect(engineSrc).toContain('if (staleSourceRecoveryRef.current.has(attemptKey)) return false;');
    expect(engineSrc).toContain('staleSourceRecoveryRef.current.add(attemptKey);');
    expect(engineSrc).toContain('const attemptKey = staleSourceAttemptKey(track, owner);');
    // The track handed to resolveTrack leaves that plug-in's source out, so
    // the entry cannot answer for it either.
    expect(engineSrc).toContain('delete others[owner];');
    // The fan-out asks only the forced plug-in over a dead source.
    expect(appSrc).toContain('.filter(id => forcedIds.size === 0 || forcedAsk.has(id))');
  });

  test('it replays only a DIFFERENT source, and stops at the dialog otherwise', () => {
    expect(engineSrc).toContain('const fresh = recoveredStreamSource(');
    // The retry drops the failed attempt's own markers, keeps the sources
    // already ruled out in this play, plays THAT plug-in, and does not push
    // the outgoing track to history a second time.
    expect(engineSrc).toContain('...trackToHoldAfterFailure(track),');
    expect(engineSrc).toContain('preferredResolver: owner');
    expect(engineSrc).toContain('if (Array.isArray(track._fallbackExcluded)) retry._fallbackExcluded = track._fallbackExcluded;');
    expect(engineSrc).toContain('handlePlayRef.current?.(retry, { historyHandled: true });');
    // The queue's own copy of the track is what a later Play reads.
    expect(engineSrc).toContain('setCurrentQueue(prev => prev.map(t => t.id === track.id');
    // A newer play owns the element: its own attempt decides.
    expect(engineSrc).toContain('if (playbackGenerationRef.current !== generation) return;');
  });

  test('an attempt that played is forgotten, so a later death can recover', () => {
    expect(engineSrc).toContain('if (key.startsWith(prefix)) staleSourceRecoveryRef.current.delete(key);');
  });

  test('an advance that was skipping this track keeps skipping it', () => {
    // handleNext clears isAdvancingTrackRef 500ms after it starts the play, so
    // the flag is read before the ask, not after it.
    expect(engineSrc).toContain('const advancing = isAdvancingTrackRef.current || spinoffModeRef.current;');
    expect(engineSrc).toContain('const skipIfAdvancing = (reason, advancing) => {');
    // The chain end (#1810) takes the flag as read before the ask, and skips
    // only for a failure that lets an advancing queue move on.
    expect(engineSrc).toContain('if (failedPlaySkips(outcome.failure, wasAdvancing) && skipIfAdvancing(reason, wasAdvancing)) return;');
    expect(engineSrc).toContain('endElementFallbackChain(owner, track, `${label} playback: the saved source is gone`, errorMessage, advancing)');
  });

  test('the copy says what a server actually answered, not a format verdict', () => {
    expect(engineSrc).not.toContain('returned an audio format this app cannot decode');
    const message = staleStreamSourceMessage('Subsonic');
    expect(message).toContain('The Subsonic server answered without audio.');
    expect(message).toContain('may have rescanned its library');
    // The copy rule's word, as mobile's shared message has it (#1774).
    expect(message).toContain('The track may have been removed');
    expect(message).not.toMatch(/\bsong\b/i);
    // One message for both places a dead source surfaces.
    expect(engineSrc).toContain('errorMessage = staleStreamSourceMessage(label);');
    expect(engineSrc).toContain('`${streamLabel} playback: the saved source is gone`, staleStreamSourceMessage(streamLabel));');
    expect(engineSrc).not.toContain('The song may have been removed');
  });

  test('nothing new plays the next source before any skip or dialog (#1775)', () => {
    const body = engineSrc.slice(engineSrc.indexOf(recovery));
    const next = body.indexOf('if (playNextSourceAfterDeadStream(owner, track)) return;');
    expect(next).toBeGreaterThan(-1);
    expect(next).toBeLessThan(body.indexOf('endElementFallbackChain(owner, track, `${label} playback: the saved source is gone`, errorMessage, advancing)'));
    expect(next).toBeLessThan(body.indexOf('showConfirmDialog({'));
    // Only after the fresh-source retry: a source that came back plays first.
    expect(next).toBeGreaterThan(body.indexOf('handlePlayRef.current?.(retry, { historyHandled: true });'));
  });

  test('an attempt already spent still plays the next source, not the dialog (#1775)', () => {
    const recover = branch.indexOf('recoverStaleStreamSource(owner, html5AudioTrackRef.current, label, errorMessage)');
    const next = branch.indexOf('&& playNextSourceAfterDeadStream(owner, html5AudioTrackRef.current)) return;');
    expect(next).toBeGreaterThan(recover);
    expect(next).toBeLessThan(branch.indexOf('if (skipIfAdvancing(`${label} playback: ${errorMessage}`)) return;'));
    // Still only for "answered without audio": a network or decode failure is
    // not a gone source.
    expect(branch).toContain('if (mediaError?.code === MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED\n            && playNextSourceAfterDeadStream(');
  });

  test("the element's next source is handlePlay's pick, with the dead plug-in left out", () => {
    const fn = engineSrc.slice(engineSrc.indexOf('const playNextSourceAfterDeadStream = (owner, track) => {'));
    const body = fn.slice(0, fn.indexOf('\n    };\n'));
    // The same picker handlePlay's fallbacks use (one copy, at hook scope).
    expect(body).toContain('const next = otherPlayableSourcesOf(track, owner);');
    expect(body).toContain('if (next.length === 0) return false;');
    expect(engineSrc).toContain('const otherPlayableSources = (refusedId) => otherPlayableSourcesOf(trackOrSource, refusedId);');
    expect((engineSrc.match(/const otherPlayableSourcesOf = /g) || []).length).toBe(1);
    // The plug-in stays out for the rest of this play, the outgoing track is
    // not pushed to history again, and no notice is shown.
    expect(body).toContain('delete sources[owner];');
    expect(body).toContain('_fallbackExcluded: [...fallbackExcludedIdsOf(track), owner]');
    expect(body).toContain('}, { historyHandled: true });');
    expect(body).not.toContain('showToast');
    // Defined before the recovery that calls it.
    expect(lineOf(engineSrc, 'const playNextSourceAfterDeadStream = (owner, track) => {'))
      .toBeLessThan(lineOf(engineSrc, recovery));
  });

  test('the recovery lives with the element, after the helpers it uses', () => {
    const element = lineOf(engineSrc, 'const ensureSharedAudioElement = (track) => {');
    const skip = lineOf(engineSrc, 'const skipIfAdvancing = (reason, advancing) => {');
    const hold = lineOf(engineSrc, 'const holdElementTrack = (failed) => {');
    const recover = lineOf(engineSrc, recovery);
    expect(recover).toBeGreaterThan(skip);
    expect(recover).toBeGreaterThan(hold);
    expect(recover).toBeLessThan(lineOf(engineSrc, "console.log('🎵 Creating shared HTML5 audio element');"));
    // The one-per-source set is the hook's, so it outlives the first element.
    expect(lineOf(engineSrc, 'const staleSourceRecoveryRef = React.useRef(new Set());')).toBeLessThan(element);
  });
});
