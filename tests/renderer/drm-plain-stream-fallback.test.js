/**
 * #1612: a plug-in that hands the host a plain stream as well as its DRM
 * pair (getStreamUrl beside getPlaybackManifest/relayLicense: Amazon's
 * bought tracks from the library locker) plays that stream when the DRM
 * stream doesn't start. Never after a plan refusal (the track isn't the
 * account's), a sign-in prompt, or a newer play. The real engine's
 * handlePlay, with the player stubbed.
 */
const fs = require('fs');
const path = require('path');

const scoring = require('../../sync-providers/confidence-scoring');
const { trackToHoldAfterFailure } = require('../../src/renderer/lib/playback-helpers');

function engineWith({ resolvers, current, position = 42, wasPlaying = true, widevineIds = null, trackSources = {}, blocklist = [], resolveTrack = async () => ({}) }) {
  global.React = require('react');
  global.ReactDOM = require('react-dom');
  const ReactDOMServer = require('react-dom/server');
  global.window = global.window || {};
  global.window.ConfidenceScoring = scoring;
  global.window.resolverLabelById = (id) => ({ drmplug: 'Amazon Music', spotify: 'Spotify' }[id] || id);
  global.window.__parachordNotePlanRefusal = jest.fn(() => 'Amazon Music needs Music Unlimited.');

  const { usePlaybackEngine } = require('../../src/renderer/hooks/use-playback-engine.js');
  let liveToken = 0;
  const widevine = {
    play: jest.fn(async () => ({ token: 101 })),
    claimPlayToken: jest.fn(() => (liveToken += 1)),
    playPlugin: jest.fn(async (_el, opts) => {
      if (opts && typeof opts.token === 'number' && opts.token !== liveToken) {
        const err = new Error('widevine: play superseded');
        err.reason = 'superseded';
        throw err;
      }
      return { token: 202 };
    }),
    untilAudible: () => new Promise(() => {}),
    stop: jest.fn(async () => { liveToken += 1; return { stopped: true }; }),
    currentVariantFacts: () => null,
    getState: () => ({ activeResolverId: null })
  };
  global.window.__parachordWidevine = widevine;

  const ref = (value = null) => ({ current: value });
  const noop = () => {};
  const showConfirmDialog = jest.fn();
  const showToast = jest.fn();
  const setCurrentTrack = jest.fn();
  const pendingStartPositionRef = ref(null);
  const trackNeedsExplicitStart = ref(false);
  const audioEl = {
    volume: 1, currentTime: 0, duration: 0,
    play: jest.fn(() => Promise.resolve()), pause: jest.fn(), load: jest.fn(),
    addEventListener: jest.fn(), removeEventListener: jest.fn()
  };
  const ids = resolvers.map((r) => r.id);
  const volume = { volumeRef: ref(80), isMutedRef: ref(false), resolverVolumeOffsets: {}, getEffectiveVolume: (x) => x, setSpotifyVolume: noop };
  const queue = {
    currentTrack: current, currentTrackRef: ref(current), currentQueueRef: ref([]), setCurrentTrack, setCurrentQueue: noop,
    playbackContext: null, setPlaybackContext: noop, playHistoryRef: ref([]), playRequestedRef: ref(false),
    shuffleModeRef: ref(false), originalQueueRef: ref([]), repeatModeRef: ref('off'), playedSinceWrapRef: ref(false)
  };
  const ctx = {
    resolvers: {
      loadedResolversRef: ref(resolvers),
      activeResolversRef: ref(ids),
      resolverOrderRef: ref(ids),
      resolverBlocklistRef: ref(blocklist),
      resolverConfigCache: ref({}),
      getResolverConfigRef: ref(async () => ({})),
      resolveTrackRef: ref(resolveTrack),
      confidenceForSourceRef: ref((target, source) => scoring.calculateConfidence(target, source)),
      isHtml5StreamResolver: () => false,
      isWidevineResolver: (id) => (widevineIds ? widevineIds.includes(id) : ids.includes(id)),
      findLoadedResolver: (id) => resolvers.find((r) => r.id === id),
      usesSharedAudio: () => false,
      embedPlayerKind: () => null,
      resolveTracksInBackground: noop,
      buildProtocolFetchHeaders: noop,
      findSimilarTracksRef: { current: null },
      findSimilarArtistsRef: { current: null },
      getArtistTopTracksRef: ref(),
      keyForSpinoffDedupRef: ref(),
      refreshSpotifyTokenRef: ref(),
      startAutoAdvancePollingRef: ref(noop),
    },
    enrichment: {
      trackSources,
      queueTrackSources: jest.fn(),
      lookupMbidMapper: async () => null,
      enrichTrackWithMbid: noop,
      fetchArtworkViaMbid: noop,
      getAlbumArtRef: ref(noop),
      getCachedAlbumArtRef: ref(noop),
      forgetMissingLocalFile: noop,
      showExternalTrackPromptUIRef: ref(noop),
    },
    ui: { showToastRef: ref(showToast), showConfirmDialog, setActiveView: noop, setSettingsTab: noop, setProgress: jest.fn() },
    scheduling: { updateSchedulerVisibility: noop, abortSchedulerContext: noop, registerPoolContext: noop, setSchedulerPlaybackIndex: noop },
  };

  let handlePlay;
  const Probe = () => {
    const out = usePlaybackEngine({
      volume, queue, ctx,
      audioRef: ref(audioEl), localFileSeekTargetRef: ref(), progressRef: ref(position), seekingRef: ref(),
      isPlayingRef: ref(wasPlaying), streamingPlaybackActiveRef: ref(false),
      pendingStartPositionRef,
      spotifyToken: null, extensionConnected: null, audioContext: null,
      spinoffMode: false, setSpinoffMode: noop, spinoffSourceTrack: null, setSpinoffSourceTrack: noop, setSpinoffLoading: noop,
      spinoffModeRef: ref(false), spinoffSourceTrackRef: ref(),
      handleNextRef: ref(noop), handlePreviousRef: ref(noop), handlePlayPauseRef: ref(noop), handlePlayRef: ref(noop),
      startSpinoffRef: ref(), playbackPollerRef: ref(), pollingRecoveryRef: ref(), externalTrackTimeoutRef: ref(),
      externalTrackIntervalRef: ref(), waitingForBrowserPlaybackRef: ref(), pendingCloseTabIdRef: ref(),
      trackNeedsExplicitStart, spotifyProgressBaselineRef: ref(),
      listenAlongFriend: null, setListenAlongFriend: noop, listenAlongFriendRef: ref(), listenAlongLastTrackRef: ref(),
      listenAlongPendingTrackRef: ref(), listenAlongUserPausedRef: ref(), listenAlongEndAfterSongRef: ref(),
    });
    handlePlay = out.handlePlay;
    return null;
  };
  ReactDOMServer.renderToStaticMarkup(global.React.createElement(Probe));
  return { handlePlay, widevine, setCurrentTrack, showConfirmDialog, showToast, pendingStartPositionRef, trackNeedsExplicitStart, trackSources, playHistoryRef: queue.playHistoryRef, audioEl };
}


const track = {
  id: 'bought', artist: 'Kara Jackson', title: 'no fun',
  sources: { drmplug: { id: 'd1', artist: 'Kara Jackson', title: 'no fun', confidence: 1, amazonAsin: 'B0OWNED001' } },
};
const STREAM = 'https://cdn.example/obj.mp3?Signature=s';
const drmPlugin = ({ manifest, streamUrl }) => ({
  id: 'drmplug', name: 'drmplug', capabilities: { resolve: true, widevine: true },
  getPlaybackManifest: jest.fn(manifest),
  relayLicense() { return 'x'; },
  ...(streamUrl ? { getStreamUrl: jest.fn(streamUrl) } : {}),
});
const refusal = (reason, message = 'refused') => Object.assign(new Error(message), { reason });
const settle = async (rounds = 8) => { for (let i = 0; i < rounds; i++) await new Promise((r) => setImmediate(r)); };
const committed = (setCurrentTrack) => setCurrentTrack.mock.calls.map(([t]) => t).filter((t) => t && typeof t === 'object');
// Every saved source failed and the one live re-resolve found nothing
// (#1810): the play stops on the track with mobile's couldn't-start message,
// a toast where the "Couldn't play the track" dialog was.
const COULDNT_START = "Couldn't start playing. Check your connection and try again.";
const stoppedWithCouldntStart = (e) => {
  expect(e.showConfirmDialog).not.toHaveBeenCalled();
  expect(e.showToast).toHaveBeenCalledWith(COULDNT_START, 'error', null, expect.anything());
};
const announcedFallback = (e) => e.showToast.mock.calls.some(([m]) => /Playing via/.test(String(m)));

beforeEach(() => {
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

describe('handlePlay: the DRM stream didn\'t start, the plug-in\'s plain stream plays (#1612)', () => {
  test('a failed DRM play falls back to getStreamUrl on the same source, with no error', async () => {
    const plugin = drmPlugin({ manifest: async () => { throw refusal('playback-failed', 'licence refused'); }, streamUrl: async () => STREAM });
    const e = engineWith({ resolvers: [plugin], current: null, position: 0, wasPlaying: false });
    await e.handlePlay(track);
    await settle();
    expect(plugin.getStreamUrl).toHaveBeenCalledTimes(1);
    expect(plugin.getStreamUrl.mock.calls[0][0]).toMatchObject({ amazonAsin: 'B0OWNED001' });
    expect(e.showConfirmDialog).not.toHaveBeenCalled();
    expect(committed(e.setCurrentTrack).pop()).toMatchObject({ id: 'bought', _activeResolver: 'drmplug' });
  });

  test('no plain stream for the track (not a purchase): the DRM failure\'s own message', async () => {
    const plugin = drmPlugin({ manifest: async () => { throw refusal('playback-failed'); }, streamUrl: async () => null });
    const e = engineWith({ resolvers: [plugin], current: null, position: 0, wasPlaying: false });
    await e.handlePlay(track);
    await settle();
    stoppedWithCouldntStart(e);
  });

  test('a plan refusal never tries the plain stream (the track isn\'t the account\'s)', async () => {
    const plugin = drmPlugin({ manifest: async () => { throw refusal('plan-ineligible'); }, streamUrl: async () => STREAM });
    const e = engineWith({ resolvers: [plugin], current: null, position: 0, wasPlaying: false });
    await e.handlePlay(track);
    await settle();
    expect(plugin.getStreamUrl).not.toHaveBeenCalled();
  });

  test('a DRM play that starts never asks for the plain stream', async () => {
    const plugin = drmPlugin({ manifest: async () => ({ manifest: '<MPD/>', type: 'dash', drm: 'widevine', context: {} }), streamUrl: async () => STREAM });
    const e = engineWith({ resolvers: [plugin], current: null, position: 0, wasPlaying: false });
    await e.handlePlay(track);
    await settle();
    expect(plugin.getStreamUrl).not.toHaveBeenCalled();
    expect(e.widevine.playPlugin).toHaveBeenCalledTimes(1);
  });

  test('a plug-in without getStreamUrl fails as before', async () => {
    const plugin = drmPlugin({ manifest: async () => { throw refusal('playback-failed'); } });
    const e = engineWith({ resolvers: [plugin], current: null, position: 0, wasPlaying: false });
    await e.handlePlay(track);
    await settle();
    stoppedWithCouldntStart(e);
  });
});

describe('handlePlay: failed Widevine play falls back to another playable source (#1753)', () => {
  const altPlugin = (id = 'altplug') => ({
    id, name: id === 'spotify' ? 'Spotify' : 'Alt Service',
    capabilities: { resolve: true, stream: true },
    play: jest.fn(async () => true),
  });
  const altSource = { id: 'alt-1', artist: 'Kara Jackson', title: 'no fun', confidence: 1 };

  test('when DRM fails and another active source is present, falls back instead of showing Couldn’t play', async () => {
    const plugin = drmPlugin({ manifest: async () => { throw refusal('playback-failed', 'widevine failed'); }, streamUrl: async () => null });
    const alt = altPlugin('spotify');
    const e = engineWith({
      resolvers: [plugin, alt], widevineIds: ['drmplug'], current: null, position: 0, wasPlaying: false,
    });
    await e.handlePlay({
      ...track,
      sources: { ...track.sources, spotify: altSource },
    });
    await settle();
    expect(plugin.getStreamUrl).toHaveBeenCalledTimes(1);
    expect(alt.play).toHaveBeenCalledTimes(1);
    expect(e.showConfirmDialog).not.toHaveBeenCalled();
    expect(e.showToast).toHaveBeenCalledWith(expect.stringMatching(/Amazon Music couldn’t play this track\. Playing via Spotify\./), 'info');
    expect(committed(e.setCurrentTrack).pop()).toMatchObject({ id: 'bought', _activeResolver: 'spotify' });
  });

  test('falls back even without getStreamUrl, and does not re-try the failed DRM source from trackSources', async () => {
    const plugin = drmPlugin({ manifest: async () => { throw refusal('playback-failed', 'widevine failed'); } });
    const alt = altPlugin('spotify');
    const sharedSources = { bought: { drmplug: track.sources.drmplug, spotify: altSource } };
    const e = engineWith({
      resolvers: [plugin, alt], widevineIds: ['drmplug'], trackSources: sharedSources,
      current: null, position: 0, wasPlaying: false,
    });
    await e.handlePlay({ ...track, sources: { drmplug: track.sources.drmplug } });
    await settle();
    expect(plugin.getPlaybackManifest).toHaveBeenCalledTimes(1);
    expect(alt.play).toHaveBeenCalledTimes(1);
    expect(e.showConfirmDialog).not.toHaveBeenCalled();
    expect(committed(e.setCurrentTrack).pop()).toMatchObject({ id: 'bought', _activeResolver: 'spotify' });
  });

  test('picks up sources resolved in trackSources while Widevine was in flight', async () => {
    const sharedSources = {};
    const plugin = drmPlugin({
      manifest: async () => {
        // Simulate background resolveTrack finishing while startWidevine awaits.
        sharedSources.bought = { drmplug: track.sources.drmplug, spotify: altSource };
        throw refusal('playback-failed', 'widevine failed');
      },
      streamUrl: async () => null,
    });
    const alt = altPlugin('spotify');
    const e = engineWith({
      resolvers: [plugin, alt], widevineIds: ['drmplug'], trackSources: sharedSources,
      current: null, position: 0, wasPlaying: false,
    });
    await e.handlePlay({ ...track, sources: { drmplug: track.sources.drmplug } });
    await settle();
    expect(alt.play).toHaveBeenCalledTimes(1);
    expect(e.showConfirmDialog).not.toHaveBeenCalled();
    expect(committed(e.setCurrentTrack).pop()).toMatchObject({ id: 'bought', _activeResolver: 'spotify' });
  });

  test('does not duplicate playHistory when falling back from a failing source while another track is current', async () => {
    const plugin = drmPlugin({ manifest: async () => { throw refusal('playback-failed', 'widevine failed'); }, streamUrl: async () => null });
    const alt = altPlugin('spotify');
    const prevTrack = { id: 'prev', artist: 'Other', title: 'Previous' };
    const e = engineWith({
      resolvers: [plugin, alt], widevineIds: ['drmplug'],
      current: prevTrack, position: 0, wasPlaying: true,
    });
    await e.handlePlay({ ...track, sources: { ...track.sources, spotify: altSource } });
    await settle();
    expect(alt.play).toHaveBeenCalledTimes(1);
    expect(e.playHistoryRef.current).toHaveLength(1);
    expect(e.playHistoryRef.current[0]).toMatchObject({ id: 'prev' });
  });

  test('drmFallback plain stream play failure with audio.error falls back to another active source instead of stalling', async () => {
    const plugin = drmPlugin({ manifest: async () => { throw refusal('playback-failed', 'widevine failed'); }, streamUrl: async () => STREAM });
    const alt = altPlugin('spotify');
    const e = engineWith({
      resolvers: [plugin, alt], widevineIds: ['drmplug'],
      current: null, position: 0, wasPlaying: false,
    });
    e.audioEl.play.mockImplementationOnce(async () => {
      e.audioEl.error = { code: 4 };
      throw new Error('NotSupportedError');
    });
    await e.handlePlay({ ...track, sources: { ...track.sources, spotify: altSource } });
    await settle();
    expect(plugin.getStreamUrl).toHaveBeenCalledTimes(1);
    expect(alt.play).toHaveBeenCalledTimes(1);
    expect(e.showConfirmDialog).not.toHaveBeenCalled();
    expect(committed(e.setCurrentTrack).pop()).toMatchObject({ id: 'bought', _activeResolver: 'spotify' });
  });

  test('skips blocklisted or sub-floor sources instead of announcing a doomed fallback', async () => {
    const plugin = drmPlugin({ manifest: async () => { throw refusal('playback-failed', 'widevine failed'); }, streamUrl: async () => null });
    const alt = altPlugin('spotify');
    const badMatch = { id: 'alt-bad', artist: 'Someone Else', title: 'Wrong Song', confidence: 0.4 };
    const e1 = engineWith({
      resolvers: [plugin, alt], widevineIds: ['drmplug'], current: null, position: 0, wasPlaying: false,
    });
    await e1.handlePlay({ ...track, sources: { ...track.sources, spotify: badMatch } });
    await settle();
    expect(alt.play).not.toHaveBeenCalled();
    expect(announcedFallback(e1)).toBe(false);
    stoppedWithCouldntStart(e1);

    const e2 = engineWith({
      resolvers: [plugin, alt], widevineIds: ['drmplug'],
      blocklist: [{ resolverId: 'spotify', artist: 'kara jackson', title: 'no fun', sourceId: 'alt-1' }],
      current: null, position: 0, wasPlaying: false,
    });
    await e2.handlePlay({ ...track, sources: { ...track.sources, spotify: altSource } });
    await settle();
    expect(alt.play).not.toHaveBeenCalled();
    expect(announcedFallback(e2)).toBe(false);
    stoppedWithCouldntStart(e2);
  });

  // #1810: no saved source left, so the track is looked up once more without
  // the plug-in that failed, and what that finds plays at once (it used to
  // re-resolve with every plug-in and ask for another tap).
  test('every saved source failed: one look-up without the failed plug-in, and its find plays', async () => {
    const plugin = drmPlugin({ manifest: async () => { throw refusal('playback-failed', 'widevine failed'); }, streamUrl: async () => null });
    const alt = altPlugin();
    const resolveTrack = jest.fn(async () => ({ altplug: altSource }));
    const e = engineWith({
      resolvers: [plugin, alt], widevineIds: ['drmplug'], current: null, position: 0, wasPlaying: false, resolveTrack,
    });
    await e.handlePlay(track);
    await settle();
    expect(resolveTrack).toHaveBeenCalledTimes(1);
    const [asked, , options] = resolveTrack.mock.calls[0];
    expect(options).toMatchObject({ forceRefresh: true, forceResolvers: ['altplug'] });
    // The failed plug-in's saved source is passed in, kept, not asked about.
    expect(Object.keys(asked.sources)).toEqual(['drmplug']);
    expect(alt.play).toHaveBeenCalledTimes(1);
    expect(e.showConfirmDialog).not.toHaveBeenCalled();
    expect(committed(e.setCurrentTrack).pop()).toMatchObject({ id: 'bought', _activeResolver: 'altplug' });
  });

  test('the look-up happens once: a source it found that fails too ends the play', async () => {
    const plugin = drmPlugin({ manifest: async () => { throw refusal('playback-failed', 'widevine failed'); }, streamUrl: async () => null });
    const alt = altPlugin();
    alt.play = jest.fn(async () => false);
    const resolveTrack = jest.fn(async () => ({ altplug: altSource }));
    const e = engineWith({
      resolvers: [plugin, alt], widevineIds: ['drmplug'], current: null, position: 0, wasPlaying: false, resolveTrack,
    });
    await e.handlePlay(track);
    await settle();
    expect(resolveTrack).toHaveBeenCalledTimes(1);
    expect(alt.play).toHaveBeenCalledTimes(1);
    stoppedWithCouldntStart(e);
  });

  test('budgetExpired skips plain stream fallback (getStreamUrl) and falls back to another source', async () => {
    const timeoutErr = refusal('playback-failed', 'Amazon Music: getPlaybackManifest timed out');
    timeoutErr.budgetExpired = true;
    const plugin = drmPlugin({
      manifest: async () => { throw timeoutErr; },
      streamUrl: async () => STREAM,
    });
    const alt = altPlugin('spotify');
    const e = engineWith({
      resolvers: [plugin, alt], widevineIds: ['drmplug'],
      current: null, position: 0, wasPlaying: false,
    });
    await e.handlePlay({ ...track, sources: { ...track.sources, spotify: altSource } });
    await settle();
    expect(plugin.getStreamUrl).not.toHaveBeenCalled();
    expect(alt.play).toHaveBeenCalledTimes(1);
    expect(e.showConfirmDialog).not.toHaveBeenCalled();
    expect(committed(e.setCurrentTrack).pop()).toMatchObject({ id: 'bought', _activeResolver: 'spotify' });
  });

  test('PLUGIN_MANIFEST_BUDGET_MS timeout sets budgetExpired, skips getStreamUrl, and clears budgetTimer in finally', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] });
    const clearTimeoutSpy = jest.spyOn(global, 'clearTimeout');
    try {
      const plugin = drmPlugin({
        manifest: () => new Promise(() => {}),
        streamUrl: async () => STREAM,
      });
      const alt = altPlugin('spotify');
      const e = engineWith({
        resolvers: [plugin, alt], widevineIds: ['drmplug'],
        current: null, position: 0, wasPlaying: false,
      });
      const playPromise = e.handlePlay({ ...track, sources: { ...track.sources, spotify: altSource } });
      await settle(2);
      await jest.advanceTimersByTimeAsync(10000);
      await playPromise;
      await settle();
      expect(plugin.getStreamUrl).not.toHaveBeenCalled();
      expect(alt.play).toHaveBeenCalledTimes(1);
      expect(committed(e.setCurrentTrack).pop()).toMatchObject({ id: 'bought', _activeResolver: 'spotify' });
      expect(clearTimeoutSpy).toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  test('non-timeout playback-failed still tries plain stream fallback (getStreamUrl)', async () => {
    const plugin = drmPlugin({
      manifest: async () => { throw refusal('playback-failed', 'widevine failed'); },
      streamUrl: async () => STREAM,
    });
    const alt = altPlugin('spotify');
    const e = engineWith({
      resolvers: [plugin, alt], widevineIds: ['drmplug'],
      current: null, position: 0, wasPlaying: false,
    });
    await e.handlePlay({ ...track, sources: { ...track.sources, spotify: altSource } });
    await settle();
    expect(plugin.getStreamUrl).toHaveBeenCalledTimes(1);
    expect(alt.play).not.toHaveBeenCalled();
  });

  test('trackToHoldAfterFailure strips _fallbackExcluded so a manual retry asks all sources again', () => {
    const held = trackToHoldAfterFailure({
      ...track,
      _activeResolver: 'spotify',
      _streamOwner: 'drmplug',
      _spotifyFallback: true,
      _appleMusicFallback: true,
      _fallbackExcluded: ['drmplug'],
      _liveResolved: { couldNotAnswer: false },
      status: 'error',
    });
    expect(held._fallbackExcluded).toBeUndefined();
    // A later tap may look the track up again (#1810).
    expect(held._liveResolved).toBeUndefined();
    expect(held._activeResolver).toBeUndefined();
    expect(held._spotifyFallback).toBeUndefined();
    expect(held._appleMusicFallback).toBeUndefined();
    expect(held.status).toBeUndefined();
    expect(held.sources).toEqual(track.sources);
  });
});

describe('the wiring', () => {
  const engine = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'renderer', 'hooks', 'use-playback-engine.js'), 'utf8');
  test('the fallback is chosen by the method, never by an id, and only past the plan, sign-in and supersession exits', () => {
    const branch = engine.slice(engine.indexOf('widevinePath: if (isWidevineResolver(resolverId)) {'));
    expect(branch.length).toBeGreaterThan(100);
    const fallback = branch.indexOf("if (typeof resolver.getStreamUrl === 'function') {");
    expect(fallback).toBeGreaterThan(branch.indexOf('if (handlePlanRefusal(error, resolverId, streamLabel)) return;'));
    expect(fallback).toBeGreaterThan(branch.indexOf("error.reason === 'not-signed-in'"));
    expect(engine).toContain('if (drmFallback || isHtml5StreamResolver(resolverId)) {');
  });
});
