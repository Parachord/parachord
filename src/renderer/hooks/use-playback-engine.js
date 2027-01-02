// src/renderer/hooks/use-playback-engine.js — the playback engine state
// domain, extracted from app.js (Track 2b slice 3: the big one, parachord#1098).
// Slices 1-2 extracted volume (useVolume) and the queue (usePlaybackQueue);
// this is the engine: handlePlay and friends, the shared HTML5 audio wiring,
// and the spinoff/listen-along session machinery, behind a small inputs
// signature the #1098 design settled (volume hook object + queue hook object +
// a render-scoped services object ctx — Option A from the census comment).
//
// STRAIGHT MOVE, per the maintainer's slice-3 constraint: every function below

// WIDEVINE LAYER ADDENDUM (post-slice): this file now also hosts the
// capabilities.widevine play branch (Shaka on the shared element via the
// widevine bridge), the Widevine-aware ownerOf fallback (src-less MSE), the
// widevine play-token teardown, and the __parachordWidevine family registrations.
// Those are NEW behaviors written FOR the hook, not byte-for-byte moves —
// everything around them still is.
// is a byte-for-byte move out of Parachord; only their inputs now come from
// destructuring the three input objects at the hook's top (the destructure
// header is the whole "wiring" — bodies below it are verbatim, and a normalized
// review can strip-hook-prefixes + diff). The handler-ref dance
// (handlePlayRef/handleNextRef/handlePlayPauseRef/handlePreviousRef/startSpinoffRef
// and their no-dep sync effects) is NOT collapsed here — it moved in as-is;
// collapsing it inside the hook is the follow-up PR.
//
// Rules for this file (the extracted-module rule for hooks):
//   - React.-qualified hooks only (React.useState etc.), never bare destructured hooks.
//   - No window access at module import time (the render-smoke test requires
//     this file under plain Node).
//   - Inputs arrive as refs/objects/parameters, never component-state closures.
//
// Effect-order note (see use-volume.js for the full version): the hook's
// effects run wherever Parachord calls usePlaybackEngine, ahead of every
// effect declared below the call — the four handler-ref syncs below used to
// sit in the handler-sync cluster; they now run at the engine-hook call point
// in the same every-render cadence, and the shared-audio listeners they wire
// all read through refs at call time (the reason the dance tolerated any
// declaration position in the first place).

const { pickTrackMatch } = require('../../../sync-providers/track-match');
const { resolveAndPick, confirmPick } = require('../../../sync-providers/resolve-answer');
const { sourceBlockId } = require('../lib/bad-match-report');
const { isPlayableSource } = require('../lib/playable-source');
const { knownSources } = require('../lib/known-sources');
const { sourceSwitchMarker, switchFailedMessage, replayTrackForSwitch, heldTrackForSwitch } = require('../lib/source-switch');
const { fallbackAfter, trackToHoldAfterFailure, staleSourceAttemptKey, recoveredStreamSource, staleStreamSourceMessage, OFFLINE_PLAY_MESSAGE, isDeviceOffline, unsupportedAudioMessage, dropSubsonicSecrets, playbackDurationSeconds, compareCandidateSources, playableSourceIds, previousAction, RADIO_SEED_PROBE_COUNT, noPlayableSimilarTracksMessage, hasPlayableSource, advanceAction, leaveSessionTrigger, repeatLap, pushPlayHistory, historyForReplacedTrack, isSameTrack, pendingStartAt, trackPositionKey } = require('../lib/playback-helpers');
const { PRE_PLAY_STALL_TIMEOUT_MS, PLAY_START_FAILED_MESSAGE, unreachableStreamServerMessage, terminalSourceFailure, failedPlaySkips, liveReResolveIds, startsWithin, awaitAudibleStart } = require('../lib/play-failure');
const { reconcileEnginePlayState, musicKitStatePlaying, musicKitWebHoldsTrack, playStartPending, restartPositionForResume, PLAY_START_PATIENCE_MS, nativeAppleMusicPlaying, spotifyPlayingTrack, EXTERNAL_RESUME_POLL_MS } = require('../lib/play-state');
// The shared Widevine player (Shaka on audioRef's element; manifest + license
// via the main-process bridge). Registered on window for resolvers/cleanup;
// the error hook installs inside the engine's component so it can showToast.
const __widevinePlayer = require('../lib/widevine-player');
if (typeof window !== 'undefined') window.__parachordWidevine = __widevinePlayer;

// Resolvers that play through a service's own embeddable player
// (capabilities.embedPlayer: SoundCloud's widget, Bandcamp's embed). The
// adapters live in lib/embed-players.js; app.js reaches a player's
// media-element facade through window.__parachordEmbedPlayer for seek and
// volume.
const { embedPlayer, embedLinkFor, stopAllEmbedPlayers } = require('../lib/embed-players');
// Spinoff's pool: similar tracks, topped up from similar artists (#1281).
const { buildSpinoffPool } = require('../lib/spinoff-pool');
if (typeof window !== 'undefined') window.__parachordEmbedPlayer = embedPlayer;

// The measured-bitrate meter behind the shared players' streamQuality
// records (lib/stream-bitrate-meter.js): decoded audio bytes sampled against
// media time, reduced to a running median. Fed by the shared HTML5 element
// (html5Stream resolvers) and the Bandcamp embed adapter — never by
// resolver code. See the streamQuality contract in root stream-quality.js.
const { createStreamBitrateMeter } = require('../lib/stream-bitrate-meter');
// Is a self-hosted server's stream URL still a stream? (lib/stream-url-probe.js)
// Asked before the element plays, so a dead saved source (a re-indexed
// library's song id) never reaches the player at all.
const { streamUrlVerdict } = require('../lib/stream-url-probe');

// The 30s stream-error toast throttle — module scope so re-renders don't
// reset it (the hook body runs on every render; a hook-local let resets at
// 0 each time, voiding the throttle on the first error after any progress
// tick). Round-7 review.
const widevineErrorToastState = { at: 0 };

// Resolvers whose plan refusal (reason 'plan-ineligible', #1220) has already
// been explained this session. When another source plays instead, the toast
// says why once, not on every track of a queue. Module scope for the same
// reason as the throttle above.
const planRefusalExplained = new Set();

// The plugin manifest budget (#1356 M4 review): getPlaybackManifest is a
// plugin's own network code, and a plugin hung in it must not leave
// trackLoading up forever — past the budget the play fails as an ordinary
// playback error. The resolver limiter's RESOLVE_BUDGET_MS (8 s, one search
// round trip) spirit, sized for a manifest fetch's heavier sequence
// (auth, catalog, MPD); documented in plugins.md.
const PLUGIN_MANIFEST_BUDGET_MS = 10000;

// The MBID Mapper enrichment (app.js enrichTrackWithMbid) writes the track's
// MBID identity — recording (`mbid`), release (`releaseMbid`) and artist
// (`artistMbids`) MBIDs — on the track record (the queue / collection /
// playlist object), never on the source record the engine plays. The played
// track is built from `...sourceToPlay` plus named identity fields, so
// without this spread those MBIDs were dropped on every play (the local-file
// art revalidation below was the one path that re-added them), and almost no
// listen carried recording_mbid / release_mbid / artist_mbids in its
// scrobble payload (scrobbler-loader.js _deriveSourceEnrichment reads them
// off the played track). Spread into every trackToSet build, after
// ...sourceToPlay so the track record's identity wins: the one resolver that
// stamps its own `mbid` on a source record (Plex, from its library metadata)
// deliberately loses to it, because the mapper's identity is the one every
// other surface (the Achordion submit, loves, MB links) already treats as
// the track's.
const mbidIdentity = (track) => {
  const out = {};
  if (track) {
    if (track.mbid) out.mbid = track.mbid;
    if (track.releaseMbid) out.releaseMbid = track.releaseMbid;
    if (Array.isArray(track.artistMbids)) out.artistMbids = track.artistMbids;
  }
  return out;
};

function usePlaybackEngine({// --- Hook objects (slice 1 & 2 composables) ---
  volume,        // useVolume's return object
  queue,         // usePlaybackQueue's return object
  // --- Services object (render-scoped, Option A of the census comment) ---
  ctx,           // ctx.resolvers | ctx.enrichment | ctx.ui | ctx.scheduling
  // --- App-owned shared values/refs the engine consumes ---
  audioRef,
  localFileSeekTargetRef,
  progressRef,
  seekingRef,
  isPlayingRef,
  streamingPlaybackActiveRef,
  spotifyToken,
  extensionConnected,
  audioContext,
  spinoffMode,
  setSpinoffMode,
  spinoffSourceTrack,
  setSpinoffSourceTrack,
  setSpinoffLoading,
  spinoffModeRef,
  spinoffSourceTrackRef,
  handleNextRef,
  handlePreviousRef,
  handlePlayPauseRef,
  handlePlayRef,
  startSpinoffRef,
  playbackPollerRef,
  pollingRecoveryRef,
  externalTrackTimeoutRef,
  externalTrackIntervalRef,
  waitingForBrowserPlaybackRef,
  pendingCloseTabIdRef,
  trackNeedsExplicitStart,
  spotifyProgressBaselineRef,
  // --- Listen-along session (the friends domain; engine reads/writes it, the
  //     friends surface owns it — passed through, like the shared refs) ---
  listenAlongFriend,
  setListenAlongFriend,
  listenAlongFriendRef,
  listenAlongLastTrackRef,
  listenAlongPendingTrackRef,
  listenAlongUserPausedRef,
  listenAlongEndAfterSongRef,
  listenAlongWaitingRef,
  listenAlongLastPollTrackRef,
  pendingStartPositionRef,
}) {
  // ---------------------------------------------------------------
  // Input-destructure — the only "wiring". Names below are the exact
  // component-scope identifiers the moved bodies use verbatim.
  // ---------------------------------------------------------------
  const {
    volumeRef,
    isMutedRef,
    resolverVolumeOffsets,
    getEffectiveVolume,
    setSpotifyVolume,
  } = volume;

  const {
    currentTrack,
    currentTrackRef,
    currentQueueRef,
    setCurrentTrack,
    setCurrentQueue,
    playbackContext,
    setPlaybackContext,
    playHistoryRef,
    playRequestedRef,
    shuffleModeRef,
    originalQueueRef,
    repeatModeRef,
    playedSinceWrapRef,
  } = queue;

  // Confidence module side-load (dual-load in index.html / require in sync
  // providers); reading inside the hook body keeps it call-time safe.
  const { MIN_CONFIDENCE_THRESHOLD, calculateConfidence } = window.ConfidenceScoring;

  const {
    loadedResolversRef,
    activeResolversRef,
    resolverOrderRef,
    resolverBlocklistRef,
    resolverConfigCache,
    getResolverConfigRef,
    resolveTrackRef,
    confidenceForSourceRef,
    isHtml5StreamResolver,
    isWidevineResolver,
    isLocalResolver,
    findLoadedResolver,
    usesSharedAudio,
    embedPlayerKind,
    resolveTracksInBackground,
    buildProtocolFetchHeaders,
    findSimilarTracksRef,
    findSimilarArtistsRef,
    getArtistTopTracksRef,
    keyForSpinoffDedupRef,
    refreshSpotifyTokenRef,
    startAutoAdvancePollingRef,
  } = ctx.resolvers;

  const {
    trackSources,
    queueTrackSources,
    lookupMbidMapper,
    enrichTrackWithMbid,
    fetchArtworkViaMbid,
    getAlbumArtRef,
    getCachedAlbumArtRef,
    forgetMissingLocalFile,
    showExternalTrackPromptUIRef,
  } = ctx.enrichment;

  const trackSourcesRef = React.useRef(trackSources);
  trackSourcesRef.current = trackSources;

  // Late-function bridges: the hooks the moved bodies call directly are
  // declared FAR below this hook's call site in app.js, so a direct binding
  // is a TDZ throw on every render. The refs below are synced no-dep after
  // their declarations in app.js; the wrappers preserve late-reference
  // semantics identical to the pre-extraction current-render closure.
  const getResolverConfig = (...args) => getResolverConfigRef.current.apply(null, args);
  const resolveTrack = (...args) => resolveTrackRef.current.apply(null, args);
  const confidenceForSource = (...args) => confidenceForSourceRef.current.apply(null, args);
  const getAlbumArt = (...args) => getAlbumArtRef.current.apply(null, args);
  const getCachedAlbumArt = (...args) => getCachedAlbumArtRef.current.apply(null, args);
  const showExternalTrackPromptUI = (...args) => showExternalTrackPromptUIRef.current.apply(null, args);
  const getArtistTopTracks = (...args) => getArtistTopTracksRef.current.apply(null, args);
  const keyForSpinoffDedup = (...args) => keyForSpinoffDedupRef.current.apply(null, args);
  const refreshSpotifyToken = (...args) => refreshSpotifyTokenRef.current.apply(null, args);
  const startAutoAdvancePolling = (...args) => startAutoAdvancePollingRef.current.apply(null, args);

  const {
    showToastRef,
    showConfirmDialog,
    skipUnplayablePromptRef,
    setSkipUnplayablePrompt,
    setActiveView,
    setSettingsTab,
    setProgress,
  } = ctx.ui;

  const {
    updateSchedulerVisibilityRef,
    abortSchedulerContextRef,
    registerPoolContextRef,
    setSchedulerPlaybackIndexRef,
  } = ctx.scheduling;

  // showToast/scheduling are declared below the ctx literal too — same
  // late-function bridge idiom as the art-cluster refs.
  // NOTE: the bridge refs below are Parachord-owned and start `null` —
  // they're synced by the app-side effect block (~L15685), which runs on
  // first commit AFTER the engine's own effects. Nothing engine-internal
  // calls through them on mount today, but an app-side effect added between
  // the engine call and that block that synchronously invokes one of these
  // would hit `null.apply`. Keep engine effect-time calls going through the
  // wrappers only where the call happens post-commit.
  const showToast = (...args) => showToastRef.current.apply(null, args);
  const updateSchedulerVisibility = (...args) => updateSchedulerVisibilityRef.current.apply(null, args);
  const abortSchedulerContext = (...args) => abortSchedulerContextRef.current.apply(null, args);
  const registerPoolContext = (...args) => registerPoolContextRef.current.apply(null, args);
  const setSchedulerPlaybackIndex = (...args) => setSchedulerPlaybackIndexRef.current.apply(null, args);

  // ---------------------------------------------------------------
  // Engine-owned state — returned under the same names Parachord destructures
  // (the reason no call site changes: identical binds, new home).
  // ---------------------------------------------------------------
  const [isPlaying, setIsPlaying] = React.useState(false);
  // A switch whose pick has started is over: a later failure of that source
  // follows the ordinary rules (it is the source playing now).
  React.useEffect(() => {
    const open = sourceSwitchRef.current;
    if (open && isPlaying && currentTrack && currentTrack._activeResolver === open.to) sourceSwitchRef.current = null;
  }, [currentTrack, isPlaying]);
  // isPlayingRef is a Parachord-owned input (volume-hook consumes it first —
  // the engine syncs it here every render from the engine-owned isPlaying)
  const [trackLoading, setTrackLoading] = React.useState(false);
  // The track the load in progress is starting (playbarShowsTrack): a play of
  // the track already in the playbar keeps its cover and title on screen.
  const [loadingTrack, setLoadingTrack] = React.useState(null);
  React.useEffect(() => {
    if (!trackLoading) setLoadingTrack(null);
  }, [trackLoading]);
  // A resume waiting on its engine (handlePlayPause): Spotify's Web API, the
  // native Apple Music helper, MusicKit JS, the shared element's play(). The
  // playbar shimmers the title and artist until it plays (playStartPending),
  // and another Play click waits for it instead of sending a second resume.
  const [resumePending, setResumePendingState] = React.useState(false);
  const resumePendingRef = React.useRef(false);
  // When the last start of the on-screen track was asked for: a click while
  // it is pending waits, unless it has been pending this long, when the
  // start is taken as lost and the click starts the track again.
  const playStartRequestedAtRef = React.useRef(0);
  const setResumePending = (pending) => {
    resumePendingRef.current = pending;
    setResumePendingState(pending);
  };
  React.useEffect(() => {
    if (isPlaying && resumePendingRef.current) setResumePending(false);
  }, [isPlaying]);
  const [browserPlaybackActive, setBrowserPlaybackActive] = React.useState(false); // Track confirmed playing in the user's browser
  const [activeExtensionTabId, setActiveExtensionTabId] = React.useState(null); // Which extension tab is playing
  // (spinoff session state is Parachord-owned input — its mode evaluates in
  // a deps array above every legal position for this hook's call (slice 3
  // layout note in the module header). ONLY the spinoff *pool* refs are
  // engine-owned below.)
  const [currentSource, setCurrentSource] = React.useState(null);
  const startTimeState = React.useState(0); // (startTime returned, only its setter is used inside the engine)
  const setStartTime = startTimeState[1];
  const [isExternalPlayback, setIsExternalPlayback] = React.useState(false);
  const showExternalPromptState = React.useState(false); // (showExternalPrompt returned, only its setter is used inside the engine)
  const setShowExternalPrompt = showExternalPromptState[1];
  const pendingExternalTrackState = React.useState(null); // (pendingExternalTrack returned, only its setter is used inside the engine)
  const setPendingExternalTrack = pendingExternalTrackState[1];
  const pendingExternalResolverIdState = React.useState(null); // (pendingExternalResolverId returned, only its setter is used inside the engine)
  const setPendingExternalResolverId = pendingExternalResolverIdState[1];
  const insertedTrackIdState = React.useState(null); // (insertedTrackId returned, only its setter is used inside the engine)
  const setInsertedTrackId = insertedTrackIdState[1];

  // ---------------------------------------------------------------
  // Engine-internal refs — audit-driven: no outside-the-engine consumers.
  // ---------------------------------------------------------------
  const playbackGenerationRef = React.useRef(0);
  // The Play from switch in flight (#1607, lib/source-switch.js): its marker
  // until the pick starts, fails (handed back) or another play replaces it.
  const sourceSwitchRef = React.useRef(null);
  const isAdvancingTrackRef = React.useRef(false);
  const html5AudioTrackRef = React.useRef(null); // Track that element is actually playing
  const localFilePlaybackTrackRef = React.useRef(null); // Track being played for fallback handling
  const localFileFallbackInProgressRef = React.useRef(false); // Prevent duplicate error dialogs during fallback
  const localFileNetworkRetryRef = React.useRef(0); // MEDIA_ERR_NETWORK retries for a stalled network mount
  const localFileRetryCommitRef = React.useRef(null); // Post-play state commit, deferred until a MEDIA_ERR_NETWORK retry succeeds
  const spotifyPlaySentRef = React.useRef(false); // A play() call actually went out this session
  const spinoffTracksRef = React.useRef([]); // Pool of similar tracks to play
  const spinoffPreviousContextRef = React.useRef(null); // Store previous playback context to restore on exit
  const spinoffRefillUrlRef = React.useRef(null); // Optional refill endpoint for pool-based spinoff (parachord://play-radio)
  const spinoffRefillEmptyCountRef = React.useRef(0); // Consecutive empty/failed refill attempts; stop after 3
  const spinoffRefillLastFetchAtRef = React.useRef(0); // Timestamp of last refill attempt for 5s rate-limit

  // ---------------------------------------------------------------
  // Handler refs — INPUTS this slice: Parachord-owned shared refs (queue and
  // volume hooks consume them first; this hook writes them every render via
  // the syncs below). The collapse of the ref-dance class is the follow-up.)
  // ---------------------------------------------------------------

  // Keep state-bound refs in sync (each was a one-line entry in the old
  // Parachord ref-sync cluster; they move with the state they mirror).
  React.useEffect(() => { isPlayingRef.current = isPlaying; }, [isPlaying]);
  React.useEffect(() => { spinoffModeRef.current = spinoffMode; }, [spinoffMode]);
  React.useEffect(() => { spinoffSourceTrackRef.current = spinoffSourceTrack; }, [spinoffSourceTrack]);

  // Handler-ref syncs: no-dep every-render, identical to the four (five)
  // entries pulled out of the handler-sync cluster. See the effect-order
  // note above for why position changed nothing.
  React.useEffect(() => { handleNextRef.current = handleNext; });
  React.useEffect(() => { handlePreviousRef.current = handlePrevious; });
  React.useEffect(() => { handlePlayPauseRef.current = handlePlayPause; });
  React.useEffect(() => { handlePlayRef.current = handlePlay; });
  React.useEffect(() => { startSpinoffRef.current = startSpinoff; });

  // ---------------------------------------------------------------
  // Load on Play (#1295). A play that fails and stops on its track (no
  // auto-skip) leaves that track in the playbar, paused, and marked so Play
  // starts it through handlePlay, the way a restored queue's first track waits
  // (app.js sets the same mark on restore). Before this, the playbar kept the
  // previous track (its engine already stopped by handlePlay's teardown) or
  // the failed one with no engine, and Play fell through to a stale engine or
  // to the no-resolver branch and did nothing. Mobile does the same
  // (parachord-mobile#569).
  // ---------------------------------------------------------------
  const holdTrackForPlay = (track) => {
    const held = trackToHoldAfterFailure(track);
    if (!held) return;
    setCurrentTrack(held);
    setIsPlaying(false);
    setProgress(0);
    trackNeedsExplicitStart.current = true;
  };
  // Give the queue back paused (#1319, Listen Along's rule for a friend who
  // stops while the user has paused): the queue's first playable track goes
  // on screen, held for Play, instead of starting by itself. The track that
  // was current goes to the play history. Returns whether there was one.
  const holdNextQueueTrack = () => {
    const queue = currentQueueRef.current;
    const index = queue.findIndex(t => t.status !== 'error');
    if (index === -1) return false;
    const next = queue[index];
    const track = currentTrackRef.current;
    if (track) playHistoryRef.current = pushPlayHistory(playHistoryRef.current, track);
    setCurrentQueue(queue.filter((_, i) => i !== index));
    setPlaybackContext(next._playbackContext || null);
    holdTrackForPlay(next);
    return true;
  };
  // Anything that starts playing clears the mark. Every handlePlay success
  // clears it too; this catches a path that doesn't, which would otherwise
  // make a later pause and resume restart the track.
  React.useEffect(() => {
    if (isPlaying) trackNeedsExplicitStart.current = false;
  }, [isPlaying]);

  // Offline (#1297): a failed play stops on its track for Play instead of
  // skipping, advancing or not, since the next track would fail the same way
  // and skipping only empties the queue. isDeviceOffline is the OS's "no
  // network"; a local file isn't asked (offline is no reason it failed, and
  // the next local file plays). Mobile does the same (failedPlayAwaitsLoad,
  // parachord-mobile#572/#573).
  const deviceOffline = () => isDeviceOffline(typeof navigator !== 'undefined' ? navigator : null);
  const announceOfflineStop = (track) => {
    console.log(`📴 Offline: stopping on "${track?.title || 'track'}" for Play instead of skipping`);
    showToast(OFFLINE_PLAY_MESSAGE, 'error', null, { duration: 8000 });
  };

  // ---------------------------------------------------------------
  // Stream-quality facts (the root stream-quality.js contract): measured
  // facts from the shared players merge into the PLAYING track's own source
  // record — keyed by the resolver ACTUALLY playing, never a preferred one
  // (the pickStreamQuality rule). The widevine branch's attachStreamQuality
  // does this for Shaka's variant facts on its own track guard; this is the
  // shared entry for everything measured: the shared element's decoded-byte
  // meter below, and the embedded players' onStreamQuality handler. The
  // isStreamQualityChange save-guard applies to every path through here (a
  // measured VBR bitrate moves on almost every window; only a >10% move is
  // worth re-creating currentTrack). The merge is withStreamQualityFacts in
  // stream-quality.js, which also handles a track with no keyed entry for the
  // resolver (one played straight from a search result).
  // ---------------------------------------------------------------
  const attachStreamQualityFacts = (resolverId, facts) => {
    setCurrentTrack(prev => window.withStreamQualityFacts(prev, resolverId, facts));
  };

  const playDemoAudio = (track) => {
    if (!audioContext) return;
    if (currentSource) {
      try { currentSource.stop(); } catch (_e) {}
    }
    const oscillator = audioContext.createOscillator();
    const gainNode = audioContext.createGain();
    oscillator.type = 'sine';
    oscillator.frequency.setValueAtTime(440 + (track.id * 100), audioContext.currentTime);
    gainNode.gain.setValueAtTime(volume / 100, audioContext.currentTime);
    oscillator.connect(gainNode);
    gainNode.connect(audioContext.destination);
    oscillator.start();
    setCurrentSource(oscillator);
    setStartTime(audioContext.currentTime);
  };

  // One stale-source recovery per track and plug-in at a time, for the
  // session: the key is `track.id|plug-in` (staleSourceAttemptKey), deleted
  // again once a source actually plays, so a recoverable death later (another
  // rescan) is not blocked by this one. See recoverStaleStreamSource in
  // ensureSharedAudioElement below (a re-indexed server's song ids). A hook
  // ref rather than a module-level Set: it belongs to this app instance.
  const staleSourceRecoveryRef = React.useRef(new Set());
  // True while one of those re-asks is in flight, so the play that failed keeps
  // its loading state: the recovery either replays (no visible failure) or
  // stops on the track itself.
  const staleStreamReAskRef = React.useRef(false);
  // False from the moment a stream is handed to the shared element until it
  // first plays: a network error before that is a server that can't be
  // reached, and the track's next source plays (#1810); after it, the stream
  // dropped mid-song.
  const streamStartedRef = React.useRef(true);

  // The sources a failed play may fall back to, for any track. handlePlay's
  // fallbacks read them for the track it is playing, and the shared element
  // for the track it was loaded with (#1775), so both pick the same next
  // source.
  //
  // What this attempt already ruled out: the ids a fallback stripped
  // (_fallbackExcluded) and the per-service fallback flags.
  const fallbackExcludedIdsOf = (track) => new Set([
    ...(Array.isArray(track?._fallbackExcluded) ? track._fallbackExcluded : []),
    ...(track?._appleMusicFallback ? ['applemusic'] : []),
    ...(track?._spotifyFallback ? ['spotify'] : []),
  ]);

  // The track's own sources over its live track-sources entry, less those.
  const fallbackCandidateSourcesOf = (track) => {
    const live = (track?.id && trackSourcesRef.current?.[track.id]) || {};
    const own = (track?.sources && typeof track.sources === 'object' && !Array.isArray(track.sources))
      ? track.sources
      : {};
    const merged = { ...live, ...own };
    for (const id of fallbackExcludedIdsOf(track)) delete merged[id];
    return merged;
  };

  // The track's other playable sources, best first, leaving out the one
  // that refused it (matching sortedSources' active, confidence, and
  // blocklist filters so we never announce a fallback that handlePlay drops).
  const otherPlayableSourcesOf = (track, refusedId) => {
    const candidateSources = fallbackCandidateSourcesOf(track);
    const currentBlocklist = (resolverBlocklistRef && resolverBlocklistRef.current) || [];
    const trackArtistNorm = (track?.artist || '').toLowerCase().trim();
    const trackTitleNorm = (track?.title || '').toLowerCase().trim();
    const ids = Object.keys(candidateSources).filter(id => {
      if (id === refusedId) return false;
      const src = candidateSources[id];
      if (!isPlayableSource(src) || !activeResolversRef.current.includes(id)) return false;
      if (typeof confidenceForSourceRef?.current === 'function') {
        const confidence = confidenceForSource(
          { artist: track?.artist, title: track?.title },
          src
        );
        if (confidence < MIN_CONFIDENCE_THRESHOLD) return false;
      }
      const srcId = sourceBlockId(src);
      if (currentBlocklist.some(entry =>
        entry.resolverId === id &&
        entry.artist === trackArtistNorm &&
        entry.title === trackTitleNorm &&
        entry.sourceId === srcId
      )) return false;
      return true;
    });
    const order = resolverOrderRef.current;
    const rank = (id) => {
      const idx = order.indexOf(id);
      return idx === -1 ? Infinity : idx;
    };
    return ids.sort((x, y) => rank(x) - rank(y));
  };

  // Ask a plug-in for this track again and hand back the source it names now,
  // or null when it names nothing new (or cannot be asked). The one question
  // behind both places a dead saved source surfaces: the check before the
  // element plays (lib/stream-url-probe.js) and the element's error handler,
  // after. `resolveTrack`'s forceResolvers is what makes it possible — the
  // saved entry holding that plug-in's source otherwise answers for it — and
  // it hands back the merged sources synchronously. The queue's own copy of the
  // track is updated here, because a later play of that row reads it.
  const reResolveStreamSource = async (owner, track) => {
    if (!track || !owner) return null;
    let answer = null;
    try {
      const others = { ...(track.sources || {}) };
      delete others[owner];
      answer = await resolveTrack(
        { ...track, sources: others },
        track.artist || track.artistName || '',
        { forceRefresh: true, forceResolvers: [owner] },
      );
    } catch (e) {
      console.warn(`📡 ${owner}: couldn't ask for this track again:`, e?.message || e);
    }
    const fresh = recoveredStreamSource((track.sources || {})[owner] || null, answer && answer[owner]);
    // The same rule as any other resolved source that is saved: a stream URL,
    // a cover URL or a token baked into the record never goes to disk.
    if (fresh) dropSubsonicSecrets(fresh);
    if (fresh && track.id) {
      setCurrentQueue(prev => prev.map(t => t.id === track.id
        ? { ...t, sources: { ...(t.sources || {}), [owner]: fresh } }
        : t));
    }
    return fresh;
  };

  // When every saved source of a track has failed before playing (#1810,
  // as on mobile, parachord-mobile#1033): look the track up once more,
  // asking every plug-in that can play here except those that already failed
  // in this play, and hand back the track with what they found, ready to
  // play. Once per play: the track it hands back carries `_liveResolved`
  // (with whether some plug-in couldn't answer), which the rest of the chain
  // keeps, so a source it found that fails too ends the chain rather than
  // asking again. With nothing to play, `failure` says how the play ends
  // (lib/play-failure.js): START_FAILED offline or when a plug-in couldn't
  // answer (stop on the track), SOURCE_FAILED when they all answered.
  // `resolveTrack` keeps the failed plug-ins' saved sources (they're passed
  // in, not asked), so a server that is only down for now isn't forgotten.
  const liveReResolve = async (track, failedId) => {
    const already = track && track._liveResolved;
    if (deviceOffline() || !track || already || !track.title) {
      return {
        track: null,
        failure: terminalSourceFailure({ online: !deviceOffline(), resolversCouldNotAnswer: !!(already && already.couldNotAnswer) }),
      };
    }
    const excluded = [...new Set([...fallbackExcludedIdsOf(track), failedId].filter(Boolean))];
    const ask = liveReResolveIds({
      playbackIds: activeResolversRef.current,
      excluded,
      canResolve: (id) => !!findLoadedResolver(id)?.capabilities?.resolve,
    });
    if (ask.length === 0) {
      console.log(`🔎 "${track.title}": every source failed and no other plug-in can look it up`);
      return { track: null, failure: terminalSourceFailure({ online: true }) };
    }
    console.log(`🔎 "${track.title}": every saved source failed; asking ${ask.join(', ')} once more`);
    const kept = Object.fromEntries(Object.entries(track.sources || {}).filter(([id]) => excluded.includes(id)));
    const report = {};
    let answer = null;
    try {
      answer = await resolveTrack(
        { ...track, sources: kept },
        track.artist || track.artistName || '',
        { forceRefresh: true, forceResolvers: ask, report },
      );
    } catch (e) {
      console.warn(`🔎 "${track.title}": the lookup failed:`, e?.message || e);
      report.unanswered = ask;
    }
    const couldNotAnswer = Array.isArray(report.unanswered) && report.unanswered.length > 0;
    const fresh = Object.fromEntries(Object.entries(answer || {})
      .filter(([id, src]) => !excluded.includes(id) && isPlayableSource(src)));
    const candidate = {
      ...trackToHoldAfterFailure(track),
      sources: fresh,
      _fallbackExcluded: excluded,
      _liveResolved: { couldNotAnswer },
    };
    const next = otherPlayableSourcesOf(candidate, null);
    if (next.length > 0) {
      console.log(`🔎 "${track.title}": playing the source ${next[0]} found now`);
      return { track: candidate, failure: null };
    }
    return { track: null, failure: terminalSourceFailure({ online: !deviceOffline(), resolversCouldNotAnswer: couldNotAnswer }) };
  };

  // A stream still loading when its time runs out (#1810): stop the load
  // without the element reporting an error (an emptied src would, as
  // SRC_NOT_SUPPORTED, and read as a dead source).
  const abortStalledElement = () => {
    const el = audioRef.current;
    if (!el) return;
    try {
      el.pause();
      el.removeAttribute('src');
      el.load();
    } catch (e) {
      console.warn('📡 Couldn’t stop the stalled stream:', e?.message || e);
    }
  };

  const ensureSharedAudioElement = (track) => {
    if (track) html5AudioTrackRef.current = track;
    if (audioRef.current) return audioRef.current;

    const ownerOf = (el) => {
      if (!el) return null;
      const src = el.src || '';
      // local-audio: is a local-library resolver's file (capabilities.local);
      // its play branch tags the track with _streamOwner like the others.
      if (src.startsWith('local-audio:')) return html5AudioTrackRef.current?._streamOwner || html5AudioTrackRef.current?._activeResolver || null;
      // blob: is Shaka's MediaSource attach — the _streamOwner tag decides.
      // (SoundCloud's downloaded-blob path is gone: it plays in its widget.)
      if (src.startsWith('blob:')) return html5AudioTrackRef.current?._streamOwner || html5AudioTrackRef.current?._activeResolver || null;
      if (/^https?:/i.test(src)) return html5AudioTrackRef.current?._streamOwner || html5AudioTrackRef.current?._activeResolver || null;
      // MSE playback (Shaka's Widevine/DASH on the shared element) attaches
      // through MediaSource with NO readable src or srcObject exposed here —
      // observed live: el.src === '' and el.srcObject == null while decoding.
      // These listeners only ever listen on THIS element, so the tagged
      // owner (set when the element was loaded) IS the attribution.
      if (html5AudioTrackRef.current && (html5AudioTrackRef.current._streamOwner || html5AudioTrackRef.current._activeResolver)) {
        return html5AudioTrackRef.current._streamOwner || html5AudioTrackRef.current._activeResolver;
      }
      return null;
    };

    // Same shape as handlePlay's autoSkipIfAdvancing, but the track is the
    // one this element is playing (html5AudioTrackRef), not the closure of
    // whichever play created the element. `advancing` is passed when the
    // caller decided it before an await: handleNext clears the ref 500ms after
    // it started this play, so reading it late turns a skip into a dialog.
    const skipIfAdvancing = (reason, advancing) => {
      if (!(advancing ?? (isAdvancingTrackRef.current || spinoffModeRef.current))) return false;
      const playing = html5AudioTrackRef.current;
      console.log(`⏭️ Auto-skip "${playing?.title || 'track'}" — ${reason}`);
      setTrackLoading(false);
      if (playing?.id) {
        setCurrentQueue(prev => prev.map(t => t.id === playing.id ? { ...t, status: 'error' } : t));
      }
      setTimeout(() => { if (handleNextRef.current) handleNextRef.current(false, { trigger: 'unplayable' }); }, 600);
      return true;
    };

    // An error that stops on the track (the dialog below) leaves it for Play
    // to load again (#1295): the element is dead, so resuming it would report
    // playing over silence. The failing track is the one the element was
    // loaded with; the playbar's own copy when it is that track.
    const holdElementTrack = (failed) => {
      const shown = currentTrackRef.current;
      holdTrackForPlay(shown && failed && shown.id === failed.id ? shown : (failed || shown));
    };

    // A stream source that is gone for good (the plug-in names nothing new,
    // #1775) is a refused source: the track plays from its next source by the
    // user's order, with no notice, because they never picked the dead one.
    // The same pick as handlePlay's fallbacks (otherPlayableSourcesOf), and
    // the plug-in stays excluded for the rest of this play. A Play from pick
    // still goes back to where it was: the _sourceSwitch marker rides along.
    // False when the track has no other source, so the caller skips or says
    // why.
    const playNextSourceAfterDeadStream = (owner, track) => {
      if (!owner || !track) return false;
      const next = otherPlayableSourcesOf(track, owner);
      if (next.length === 0) return false;
      console.log(`🔄 ${owner}: the saved source is gone; playing "${track.title}" from ${next[0]}`);
      const sources = fallbackCandidateSourcesOf(track);
      delete sources[owner];
      handlePlayRef.current?.({
        ...trackToHoldAfterFailure(track),
        sources,
        _fallbackExcluded: [...fallbackExcludedIdsOf(track), owner],
        ...(track._liveResolved ? { _liveResolved: track._liveResolved } : {}),
      }, { historyHandled: true });
      return true;
    };

    // No saved source is left for the track the element was playing (#1810):
    // the one live re-resolve (liveReResolve), then how the play ends. A
    // queue that is moving on skips a track whose sources failed while the
    // plug-ins answered; anything else stops on it with `message` (a toast,
    // as on mobile, where the "Track re-resolved" dialog used to be) and Play
    // tries it again. The playbar keeps loading meanwhile. `advancing` is
    // decided by the caller before any await (see skipIfAdvancing).
    const endElementFallbackChain = (owner, track, reason, message, advancing) => {
      const generation = playbackGenerationRef.current;
      const wasAdvancing = advancing ?? (isAdvancingTrackRef.current || spinoffModeRef.current);
      staleStreamReAskRef.current = true;
      (async () => {
        const outcome = await liveReResolve(track, owner);
        staleStreamReAskRef.current = false;
        if (playbackGenerationRef.current !== generation) return;
        if (outcome.track) {
          handlePlayRef.current?.(outcome.track, { historyHandled: true });
          return;
        }
        if (failedPlaySkips(outcome.failure, wasAdvancing) && skipIfAdvancing(reason, wasAdvancing)) return;
        setTrackLoading(false);
        holdElementTrack(track);
        showToast(deviceOffline() ? PLAY_START_FAILED_MESSAGE : message, 'error', null, { duration: 8000 });
      })();
      return true;
    };

    // A source the plug-in no longer has (2026-12-16). A self-hosted server
    // that re-indexes its library — Navidrome after a rescan — hands every
    // song a new id, so the id saved on a queue entry, a playlist row, a
    // Collection row or in the track-sources cache names nothing. `stream.view`
    // answers 200 with an XML error document ('data not found'), which the
    // element reports as SRC_NOT_SUPPORTED: it read as "this format can't be
    // decoded", no path re-resolved, and the dead source stayed saved for as
    // long as nothing rewrote it.
    //
    // So ask the plug-in once more and play the source it names now.
    // `forceResolvers` makes resolveTrack ask it even though the saved entry
    // has its source (which otherwise reads as "already answered"), and it
    // hands back the merged sources synchronously, so the retry needs no state
    // to settle. One attempt per track and plug-in for the session
    // (staleSourceAttemptKey): a retry that fails stops at the dialog rather
    // than round-tripping again, and a plug-in answering a fresh id every call
    // still gets one attempt. False when there is nothing to ask about, or this
    // track's attempt is spent.
    const recoverStaleStreamSource = (owner, track, label, errorMessage) => {
      const attemptKey = staleSourceAttemptKey(track, owner);
      if (!attemptKey) return false;
      if (staleSourceRecoveryRef.current.has(attemptKey)) return false;
      staleSourceRecoveryRef.current.add(attemptKey);
      const generation = playbackGenerationRef.current;
      // Decided now, not after the ask: handleNext clears the ref 500ms after
      // it starts the play, and a queue advance that was skipping this track
      // would otherwise stop on it with a dialog.
      const advancing = isAdvancingTrackRef.current || spinoffModeRef.current;
      staleStreamReAskRef.current = true;
      (async () => {
        const fresh = await reResolveStreamSource(owner, track);
        // A newer play owns the element now: its own attempt decides (and it
        // owns the loading state from here).
        if (playbackGenerationRef.current !== generation) {
          staleStreamReAskRef.current = false;
          return;
        }
        if (fresh) {
          staleStreamReAskRef.current = false;
          console.log(`📡 ${label}: the saved source is gone; playing the one it names now`);
          // The attempt's own markers (its engine tag, its status) come off,
          // as a held track's do; the fresh source is the one to play, and the
          // sources already ruled out in this play stay ruled out.
          const retry = {
            ...trackToHoldAfterFailure(track),
            sources: { ...(track.sources || {}), [owner]: fresh },
            preferredResolver: owner
          };
          if (Array.isArray(track._fallbackExcluded)) retry._fallbackExcluded = track._fallbackExcluded;
          if (track._liveResolved) retry._liveResolved = track._liveResolved;
          // The play this replaces already sent the outgoing track to history.
          handlePlayRef.current?.(retry, { historyHandled: true });
          return;
        }
        staleStreamReAskRef.current = false;
        console.error(`📡 ${label}: still no playable source for "${track.title}" after asking again`);
        if (playNextSourceAfterDeadStream(owner, track)) return;
        endElementFallbackChain(owner, track, `${label} playback: the saved source is gone`, errorMessage, advancing);
      })();
      return true;
    };

    console.log('🎵 Creating shared HTML5 audio element');
    const audio = new Audio();
    audioRef.current = audio;

    // Measured stream bitrate for html5Stream resolvers (Subsonic): what the
    // element has ACTUALLY decoded (webkitAudioDecodedByteCount, via
    // lib/stream-bitrate-meter) — the direct stream has no manifest to read
    // facts from, and the resolver's API-tagged fields are held back because
    // the server may transcode (see the subsonic plugin's search). localfiles
    // (file-parse facts) and the Widevine branch (Shaka's active variant)
    // attach exact records and never come through here.
    const bitrateMeter = createStreamBitrateMeter();
    let lastAttachedBitrate = null;
    const sampleStreamBitrate = () => {
      try {
        const el = audioRef.current;
        const owner = ownerOf(el);
        if (!el || !owner || !isHtml5StreamResolver(owner)) return;
        const decoded = el.webkitAudioDecodedByteCount;
        if (typeof decoded !== 'number' || !Number.isFinite(decoded) || decoded < 0) return;
        const bitrate = bitrateMeter.sample(el.currentTime, decoded);
        if (!bitrate || bitrate === lastAttachedBitrate) return;
        lastAttachedBitrate = bitrate;
        attachStreamQualityFacts(owner, { bitrate, origin: 'measured' });
      } catch { /* bitrate is best-effort */ }
    };
    // Every new load on the element (a new track for any owner) funnels through
    // `emptied`: restart the meter AND the attach dedup there, or a second
    // track whose median lands on the same integer as the previous track's
    // last attach — a CBR transcode, the common subsonic case — never gets a
    // record (the fresh currentTrack carries no streamQuality; the dedup
    // would still hold the old value).
    audio.addEventListener('emptied', () => {
      bitrateMeter.reset();
      lastAttachedBitrate = null;
    });

    // Read-only debug accessors (CDP/console) — diagnosing progress/owner
    // issues has repeatedly required reaching this element.
    if (typeof window !== 'undefined') {
      window.__parachordSharedAudioElement = () => audioRef.current;
      window.__parachordHtml5AudioTrack = () => html5AudioTrackRef.current;
    }

    audio.addEventListener('timeupdate', () => {
      if (!ownerOf(audioRef.current)) return;
      if (audioRef.current && !seekingRef.current) {
        const currentTime = audioRef.current.currentTime;
        setProgress(currentTime);
        if (window.scrobbleManager) {
          window.scrobbleManager.onProgressUpdate(currentTime);
        }
      }
      // The measured-bitrate sample rides the same tick (html5Stream owners
      // only; seeks and loads self-correct inside the meter).
      sampleStreamBitrate();
    });
    const adoptElementDuration = () => {
      if (!ownerOf(audioRef.current)) return;
      const audioDuration = audioRef.current?.duration;
      if (!(audioDuration && !isNaN(audioDuration) && isFinite(audioDuration))) return;
      setCurrentTrack(prev => prev ? { ...prev, duration: audioDuration } : prev);
      // Search-resolved tracks often arrive with duration 0. onProgressUpdate
      // returns early on 0, so the scrobble never fires unless this patches
      // the track the scrobble manager holds (the React patch does not).
      if (window.scrobbleManager && typeof window.scrobbleManager.updateTrackDuration === 'function') {
        window.scrobbleManager.updateTrackDuration(audioDuration);
      }
    };
    audio.addEventListener('loadedmetadata', adoptElementDuration);
    audio.addEventListener('durationchange', adoptElementDuration);
    audio.addEventListener('ended', () => {
      const owner = ownerOf(audioRef.current);
      if (!owner) return;
      // Display labels by owner — via lookup, never inline === 'service'
      // comparisons (the capability-not-id invariant test bars those).
      const OWNER_LABELS = { localfiles: 'Local file', soundcloud: 'SoundCloud', subsonic: 'Subsonic' };
      const label = OWNER_LABELS[owner] || `Stream (${owner})`;
      console.log(`🎵 ${label} playback ended`);
      handleNextRef.current?.(false, { trigger: 'ended' });
    });
    // The button follows the element (play-state.js). Something other than
    // handlePlayPause can start or pause it, and the progress bar (fed by
    // timeupdate above) then moved while the button said Play. Only for the
    // track on screen: an element a newer play left behind changes nothing,
    // and a pause Parachord made on the way to another track (marked by
    // pauseSharedElementForSwitch) is the next play's to report.
    const syncElementPlayState = (playing) => {
      const el = audioRef.current;
      if (!el) return;
      const parachordStopped = !playing && !!el.__parachordStopping;
      if (!playing) el.__parachordStopping = false;
      const track = currentTrackRef.current;
      const engineOwnsTrack = !!ownerOf(el) && !!track && usesSharedAudio(track._activeResolver)
        && isSameTrack(html5AudioTrackRef.current, track);
      const next = reconcileEnginePlayState({
        enginePlaying: playing,
        engineOwnsTrack,
        isPlaying: isPlayingRef.current,
        parachordStopped,
        ended: el.ended,
      });
      if (next === null) return;
      console.log(`🔄 Shared audio ${playing ? 'started' : 'paused'} outside the play button; the playbar follows it`);
      isPlayingRef.current = next;
      setIsPlaying(next);
    };
    audio.addEventListener('playing', () => syncElementPlayState(true));
    audio.addEventListener('playing', () => { streamStartedRef.current = true; });
    audio.addEventListener('pause', () => syncElementPlayState(false));
    // A stale-source recovery that actually played clears this track's attempt,
    // so a source that dies later (another rescan) can be recovered again; the
    // attempt only holds while it has not produced a playing stream.
    audio.addEventListener('playing', () => {
      const played = html5AudioTrackRef.current;
      if (!played?.id || staleSourceRecoveryRef.current.size === 0) return;
      const prefix = `${played.id}|`;
      for (const key of [...staleSourceRecoveryRef.current]) {
        if (key.startsWith(prefix)) staleSourceRecoveryRef.current.delete(key);
      }
    });
    audio.addEventListener('playing', () => {
      // Reset the network-retry budget only after local-file playback has
      // held. Clearing it on this event itself loops: a seek retry sets
      // currentTime from loadedmetadata, 'playing' fires, the budget drops
      // to 0, and the seek error immediately retries again.
      if (!isLocalResolver(ownerOf(audioRef.current))) return;
      const generation = playbackGenerationRef.current;
      setTimeout(() => {
        const el = audioRef.current;
        if (!el || playbackGenerationRef.current !== generation) return;
        if (!el.error && !el.paused && el.src.startsWith('local-audio:')) {
          localFileNetworkRetryRef.current = 0;
          localFileSeekTargetRef.current = null;
        }
      }, 1500);
    });
    audio.addEventListener('error', (e) => {
      const owner = ownerOf(e.target);
      const mediaError = e.target.error;
      if (owner && isLocalResolver(owner)) {
        console.error('🎵 Audio error:', mediaError);
        if (localFileFallbackInProgressRef.current) {
          console.log('🔄 Audio error during fallback attempt, skipping dialog');
          return;
        }
        let errorMessage = 'Could not play this file. It may have been moved or deleted.';
        if (mediaError?.code === MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED) {
          const failed = localFilePlaybackTrackRef.current;
          const filePath = failed?.filePath || failed?.sources?.[owner]?.filePath || '';
          const ext = filePath.split('.').pop()?.toLowerCase();
          errorMessage = unsupportedAudioMessage(ext);
        } else if (mediaError?.code === MediaError.MEDIA_ERR_NETWORK) {
          const el = audioRef.current;
          const src = el?.src || '';
          // A seek (or a stalled read) on a network mount surfaces as
          // MEDIA_ERR_NETWORK even when the file is still there. Retry once
          // from the position the user asked for before telling them the
          // file was deleted.
          if (src.startsWith('local-audio:')) {
            if (localFileNetworkRetryRef.current < 1) {
              localFileNetworkRetryRef.current += 1;
              const fromElement = el.currentTime;
              const resumeAt = (fromElement > 0.25 ? fromElement : null)
                ?? localFileSeekTargetRef.current
                ?? progressRef.current
                ?? 0;
              const generation = playbackGenerationRef.current;
              const wasPlaying = !!localFileRetryCommitRef.current || isPlayingRef.current || !el.paused;
              console.warn(`🎵 Local file network error — retrying at ${Number(resumeAt).toFixed(2)}s${wasPlaying ? '' : ' (paused)'}`);
              setTimeout(() => {
                const retryEl = audioRef.current;
                if (!retryEl || playbackGenerationRef.current !== generation) return;
                if (!retryEl.src.startsWith('local-audio:')) return;
                const base = src.split('?')[0];
                const onReady = () => {
                  retryEl.removeEventListener('loadedmetadata', onReady);
                  if (playbackGenerationRef.current !== generation) return;
                  try {
                    if (resumeAt > 0) retryEl.currentTime = resumeAt;
                  } catch (err) {
                    console.warn('🎵 Local file retry seek failed:', err);
                  }
                  if (!wasPlaying) return;
                  retryEl.play().then(() => {
                    const commit = localFileRetryCommitRef.current;
                    localFileRetryCommitRef.current = null;
                    if (commit && playbackGenerationRef.current === generation) commit();
                  }).catch(err => console.warn('🎵 Local file retry play failed:', err));
                };
                retryEl.addEventListener('loadedmetadata', onReady);
                retryEl.src = base + '?r=' + Date.now();
                retryEl.load();
              }, 400);
              return;
            }
            localFileRetryCommitRef.current = null;
            const failedTrack = localFilePlaybackTrackRef.current;
            const fallback = failedTrack?.sources ? fallbackAfter(failedTrack.sources, owner) : { ids: [] };
            if (fallback.ids.length > 0 && !localFileFallbackInProgressRef.current && handlePlayRef.current) {
              console.log('🔄 Local file still failing after retry — falling back to next available source...');
              localFileFallbackInProgressRef.current = true;
              handlePlayRef.current({
                ...failedTrack,
                sources: fallback.sources
              });
              return;
            }
            errorMessage = 'Network error while reading the file. If it is on a network drive, the connection may have stalled — try again. Otherwise the file may have been moved or deleted.';
          } else {
            errorMessage = 'Network error while loading the file. The file may have been moved or deleted.';
          }
        } else if (mediaError?.code === MediaError.MEDIA_ERR_DECODE) {
          errorMessage = 'Error decoding the audio file. The file may be corrupted or use an unsupported format.';
        }
        if (skipIfAdvancing(`local file playback: ${errorMessage}`)) return;
        holdElementTrack(localFilePlaybackTrackRef.current);
        showConfirmDialog({
          type: 'error',
          title: 'Playback error',
          message: errorMessage
        });
        return;
      }
      if (owner && isHtml5StreamResolver(owner)) {
        const label = findLoadedResolver(owner)?.name || owner;
        console.error(`📡 ${label} audio error:`, mediaError);
        let errorMessage = `Could not play this track from your ${label} server. Check that the server is reachable and that you are still signed in.`;
        if (mediaError?.code === MediaError.MEDIA_ERR_NETWORK) {
          errorMessage = `Network error while streaming from your ${label} server. It may be unreachable.`;
        } else if (mediaError?.code === MediaError.MEDIA_ERR_DECODE) {
          errorMessage = `Error decoding the audio stream from your ${label} server.`;
        } else if (mediaError?.code === MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED) {
          // Says what a self-hosted server actually answered with (an error
          // document, not audio) rather than blaming the format: the song id
          // it was asked for may be gone (see recoverStaleStreamSource).
          errorMessage = staleStreamSourceMessage(label);
        }
        // Offline (#1297): stop on the track for Play, advancing or not; the
        // next stream would fail the same way.
        if (deviceOffline()) {
          setTrackLoading(false);
          holdElementTrack(html5AudioTrackRef.current);
          announceOfflineStop(html5AudioTrackRef.current);
          return;
        }
        // Nothing decodable came back: before stopping on it, ask the plug-in
        // once more and play the source it names now (a re-indexed library's
        // ids). It owns its own skip/dialog when that finds nothing new.
        if (mediaError?.code === MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED
            && recoverStaleStreamSource(owner, html5AudioTrackRef.current, label, errorMessage)) return;
        // Already asked (or nothing to ask about): the source is gone all
        // the same, so the track's next source plays (#1775).
        if (mediaError?.code === MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED
            && playNextSourceAfterDeadStream(owner, html5AudioTrackRef.current)) return;
        // Every saved source is gone: look the track up once more (#1810).
        if (mediaError?.code === MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED) {
          endElementFallbackChain(owner, html5AudioTrackRef.current, `${label} playback: the saved source is gone`, errorMessage);
          return;
        }
        // The server couldn't be reached before a note played (#1810, a
        // network failure on mobile): no re-ask, since the source isn't dead;
        // the track's next source plays, then the one live re-resolve.
        if (mediaError?.code === MediaError.MEDIA_ERR_NETWORK && streamStartedRef.current === false) {
          if (playNextSourceAfterDeadStream(owner, html5AudioTrackRef.current)) return;
          endElementFallbackChain(owner, html5AudioTrackRef.current, `${label} playback: the server can't be reached`, unreachableStreamServerMessage(label));
          return;
        }
        if (skipIfAdvancing(`${label} playback: ${errorMessage}`)) return;
        setTrackLoading(false);
        holdElementTrack(html5AudioTrackRef.current);
        showConfirmDialog({
          type: 'error',
          title: `${label} Playback Error`,
          message: errorMessage
        });
      }
    });
    return audio;
  };

  // historyHandled: the caller has already put the outgoing track where it
  // belongs (Next pushes it in the lap, Previous puts it back on the queue, the
  // repeat-all wrap starts a fresh history). fromQueue: a jump to a track in
  // the queue (the queue panel), so the outgoing track goes to history as
  // it is, keeping its lap mark, like Next (mobile's skipToIndex). Every other
  // play replaces the current track from outside the queue's order, so the
  // outgoing track goes to history out of the lap (#1329, mobile's
  // QueueManager after parachord-mobile#630): Previous reaches it, repeat all
  // doesn't wrap it. Playing the same track again adds nothing.
  const handlePlay = async (trackOrSource, { historyHandled = false, fromQueue = false, sourceSwitch = false } = {}) => {
    // Any play this run keeps the launch-time queue restore from replacing it (#1287).
    if (playRequestedRef) playRequestedRef.current = true;
    if (!historyHandled) {
      const outgoing = currentTrackRef.current;
      playHistoryRef.current = fromQueue
        ? (outgoing && !isSameTrack(outgoing, trackOrSource) ? pushPlayHistory(playHistoryRef.current, outgoing) : playHistoryRef.current)
        : historyForReplacedTrack(playHistoryRef.current, outgoing, trackOrSource);
    }
    // A Play from pick (#1607): remember what is playing, so a pick that can't
    // start hands it back. The marker rides on the track, so a fallback that
    // re-enters with { ...trackOrSource, sources } is known as this switch's.
    // Any other play ends a switch in flight.
    let switchOpen = null;
    if (sourceSwitch) {
      switchOpen = sourceSwitchMarker({
        track: trackOrSource,
        current: currentTrackRef.current,
        position: progressRef.current,
        wasPlaying: isPlayingRef.current,
      });
      sourceSwitchRef.current = switchOpen;
      if (switchOpen) trackOrSource = { ...trackOrSource, _sourceSwitch: switchOpen };
    } else if (trackOrSource && trackOrSource._sourceSwitch && sourceSwitchRef.current
      && trackOrSource._sourceSwitch.id === sourceSwitchRef.current.id) {
      switchOpen = sourceSwitchRef.current;
    } else {
      sourceSwitchRef.current = null;
      if (trackOrSource && trackOrSource._sourceSwitch) {
        const { _sourceSwitch: _stale, ...rest } = trackOrSource;
        trackOrSource = rest;
      }
    }
    // Where this play starts: a restored queue's resume or a seek before Play
    // (#1319) leaves a pending position for this track. An engine that can
    // start there does (startedAtPosition), so no audio from 0:00 plays first
    // and the bar doesn't jump to 0:00 and back. For the others, the resume
    // effect in app.js seeks once the track plays, as every engine used to.
    const pendingStart = pendingStartPositionRef ? pendingStartPositionRef.current : null;
    const startAt = pendingStartAt(pendingStart, trackOrSource);
    const startedAtPosition = () => {
      if (startAt > 0 && pendingStartPositionRef.current === pendingStart) pendingStartPositionRef.current = null;
    };
    // Resuming a listen that was scrobbled before the restart (the saved
    // position records it): the scrobbler doesn't submit it again.
    const scrobbleStart = { continuesScrobbled: startAt > 0 && !!pendingStart.scrobbled };
    // If user manually plays something while listening along, end the listen-along session
    // Listen-along tracks are tagged with _playbackContext.type === 'listenAlong'
    const listenAlongFriendNow = listenAlongFriendRef.current;
    if (listenAlongFriendNow && trackOrSource?._playbackContext?.type !== 'listenAlong') {
      console.log(`🎧 User played a different track - ending listen-along with ${listenAlongFriendNow.displayName}`);
      showToast(`Stopped listening along with ${listenAlongFriendNow.displayName}`);
      abortSchedulerContext('listen-along');
      setListenAlongFriend(null);
      listenAlongLastTrackRef.current = null;
      listenAlongPendingTrackRef.current = null;
      listenAlongUserPausedRef.current = false;
      listenAlongEndAfterSongRef.current = null;
      setPlaybackContext(null);
    }

    // Increment playback generation to mark this as the current play request
    // Any previously-started play request will detect this and abort
    playbackGenerationRef.current++;
    const thisGeneration = playbackGenerationRef.current;

    // A failure that stops on this track leaves it in the playbar for Play to
    // load again (holdTrackForPlay, #1295). trackOrSource is read when this
    // runs, so it is the track as resolved so far. A superseded play holds
    // nothing: the newer play owns the playbar.
    const holdFailedTrack = () => {
      if (playbackGenerationRef.current !== thisGeneration) return;
      holdTrackForPlay(trackOrSource);
    };

    // A Play from pick that can't start (#1607): no fallback to a third
    // source, no error, no failure recorded on the track. The track plays
    // again from its own source where it was, or, paused, waits there for
    // Play; a toast says so. True when it handled the failure (the caller
    // returns). A switch a newer play replaced is dropped silently.
    const recoverFailedSwitch = (reason) => {
      if (!switchOpen) return false;
      if (sourceSwitchRef.current !== switchOpen) return playbackGenerationRef.current !== thisGeneration;
      sourceSwitchRef.current = null;
      if (playbackGenerationRef.current !== thisGeneration) return true;
      setTrackLoading(false);
      const label = (id) => (window.resolverLabelById ? window.resolverLabelById(id) : id);
      console.warn(`🔀 "${switchOpen.track.title}" couldn't switch to ${switchOpen.to} (${reason}); back to ${switchOpen.from}`);
      showToast(switchFailedMessage({ pickedName: label(switchOpen.to), currentName: label(switchOpen.from), wasPlaying: switchOpen.wasPlaying }));
      const trackKey = trackPositionKey(switchOpen.track);
      const scrobbled = !!(trackKey && window.scrobbleManager?.hasScrobbled?.((t) => trackPositionKey(t) === trackKey));
      const pending = restartPositionForResume(switchOpen.track, switchOpen.position, scrobbled);
      if (pendingStartPositionRef) pendingStartPositionRef.current = pending;
      if (switchOpen.wasPlaying) {
        handlePlay(replayTrackForSwitch(switchOpen), { historyHandled: true });
      } else {
        setCurrentTrack(heldTrackForSwitch(switchOpen));
        setIsPlaying(false);
        setProgress(switchOpen.position);
        trackNeedsExplicitStart.current = true;
      }
      return true;
    };

    // Offline (#1297): stop on this track for Play with the connection
    // message, before any skip, source fallback or forced re-resolve (offline
    // that re-resolve reaches nothing, and a plugin that answers null on a
    // network error would have its miss stored as a no-match marker). True
    // when it handled the failure; a superseded play's failure is dropped.
    // needsNetwork: false for a local file.
    const stopIfOffline = ({ needsNetwork = true } = {}) => {
      if (!needsNetwork || !deviceOffline()) return false;
      if (recoverFailedSwitch('offline')) return true;
      if (playbackGenerationRef.current !== thisGeneration) return true;
      setTrackLoading(false);
      holdFailedTrack();
      announceOfflineStop(trackOrSource);
      return true;
    };

    // In auto-advance contexts (handleNext-driven progression OR spinoff/radio
    // mode) any playback failure should silently skip to the next track
    // instead of disrupting the user with a dialog. spinoffModeRef captures
    // protocol-radio and right-click-spinoff sessions; isAdvancingTrackRef
    // captures handleNext flight for queue/album/playlist auto-advance. Call
    // sites use this helper at every failure path: returns true when the
    // failure was handled silently (caller should `return` immediately),
    // false when the caller should fall through to its dialog. A failure
    // that doesn't skip stops on this track, so it is held for Play first.
    // advancing: decided by the caller before an await, as the element's
    // skipIfAdvancing takes it (handleNext clears its ref 500ms into a play).
    const autoSkipIfAdvancing = (reason, { needsNetwork = true, advancing } = {}) => {
      const isAdvancing = advancing ?? (isAdvancingTrackRef.current || spinoffModeRef.current);
      if (recoverFailedSwitch(reason)) return true;
      if (stopIfOffline({ needsNetwork })) return true;
      // A friend's track that can't play here (#1319, mobile's
      // onTrackUnplayable): play the track they've moved on to if one is
      // held, else wait for the next poll with this one on screen (Play
      // does nothing meanwhile). Never skip into the queue: that ended the
      // session with "hasn't moved on" when they simply hadn't.
      if (listenAlongFriendRef.current && trackOrSource?._playbackContext?.type === 'listenAlong') {
        setTrackLoading(false);
        const held = listenAlongPendingTrackRef.current;
        if (held && playbackGenerationRef.current === thisGeneration) {
          console.log(`🎧 Listen-along: "${trackOrSource?.title}" can't play here; playing the friend's next track`);
          listenAlongPendingTrackRef.current = null;
          listenAlongLastTrackRef.current = { name: held.title, artist: held.artist };
          listenAlongLastPollTrackRef.current = null;
          listenAlongWaitingRef.current = null;
          setTimeout(() => handlePlayRef.current?.(held), 0);
          return true;
        }
        console.log(`🎧 Listen-along: "${trackOrSource?.title}" can't play here; waiting for the friend's next track`);
        listenAlongWaitingRef.current = 'unplayable';
        holdFailedTrack();
        return isAdvancing;
      }
      if (!isAdvancing) {
        holdFailedTrack();
        return false;
      }
      console.log(`⏭️ Auto-skip "${trackOrSource?.title || 'track'}" — ${reason}`);
      setTrackLoading(false);
      if (trackOrSource?.id) {
        setCurrentQueue(prev => prev.map(t => t.id === trackOrSource.id ? { ...t, status: 'error' } : t));
      }
      setTimeout(() => { if (handleNextRef.current) handleNextRef.current(false, { trigger: 'unplayable' }); }, 600);
      return true;
    };

    // A track with no playable source. Normally a dialog; with its "Don't
    // show this again" ticked (skip_unplayable_prompt), a toast and on to the
    // next track, the way an auto-advance skips it.
    const reportUnplayable = (title, message) => {
      if (skipUnplayablePromptRef && skipUnplayablePromptRef.current) {
        console.log(`⏭️ Skip "${trackOrSource?.title || 'track'}" — ${title} (prompt turned off)`);
        setTrackLoading(false);
        if (trackOrSource?.id) {
          setCurrentQueue(prev => prev.map(t => t.id === trackOrSource.id ? { ...t, status: 'error' } : t));
        }
        if (showToastRef?.current) showToastRef.current(`Skipped “${trackOrSource?.title || 'track'}”: no playable source`, 'info');
        setTimeout(() => { if (handleNextRef.current) handleNextRef.current(false, { trigger: 'unplayable' }); }, 600);
        return;
      }
      showConfirmDialog({
        type: 'error',
        title,
        message,
        actionButton: {
          label: 'Open Plug-Ins',
          onClick: () => { setActiveView('settings'); setSettingsTab('plugins'); },
        },
        dontShowAgain: {
          label: 'Don’t show this again. Skip tracks with no source.',
          onChange: (on) => {
            if (setSkipUnplayablePrompt) setSkipUnplayablePrompt(on);
            window.electron?.store?.set('skip_unplayable_prompt', on);
          },
        },
      });
    };

    // A plug-in that just signed in is back in playback once the render with
    // its new status lands (playbackResolvers is a ref of that render's
    // list). Waits up to 3s for it.
    const backInPlayback = async (id) => {
      for (let waited = 0; waited <= 3000; waited += 100) {
        if (activeResolversRef.current.includes(id)) return true;
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      return false;
    };

    const excludedFallbackIds = () => fallbackExcludedIdsOf(trackOrSource);
    const currentTrackSourcesForFallback = () => fallbackCandidateSourcesOf(trackOrSource);
    const otherPlayableSources = (refusedId) => otherPlayableSourcesOf(trackOrSource, refusedId);

    // A source refused the play: play the track from its next source, the
    // way a refused SoundCloud track falls back. explain(fallbackName) is the
    // toast, shown once per refusing plug-in a session (action: its button).
    // False when the track has no other source. A "Play from" switch that
    // failed goes back to the source it left instead, like every fallback.
    const playOtherSource = (refusedId, explain, action = null) => {
      if (recoverFailedSwitch(`${refusedId} refused the play`)) return true;
      const fallbackSources = otherPlayableSources(refusedId);
      if (fallbackSources.length === 0) return false;
      if (!planRefusalExplained.has(refusedId)) {
        planRefusalExplained.add(refusedId);
        const fallbackName = window.resolverLabelById ? window.resolverLabelById(fallbackSources[0]) : fallbackSources[0];
        showToast(explain(fallbackName), 'info', action, { duration: 8000 });
      }
      handlePlay({
        ...trackOrSource,
        sources: Object.fromEntries(Object.entries(trackOrSource.sources).filter(([id]) => id !== refusedId)),
        _fallbackExcluded: [...excludedFallbackIds(), refusedId]
      }, { historyHandled: true });
      return true;
    };

    // Playback failed on this resolver after starting (e.g. a Widevine DRM /
    // plain-stream failure when another resolved active service exists): fall
    // back to the next best playable source instead of halting on an error.
    // quiet: no "Playing via" toast, for a source the user never picked and
    // that is simply gone (#1775): playback takes the best source left by
    // their order, as it would have if the dead one had never been saved.
    const playFallbackSource = (failedId, label, reason, { quiet = false } = {}) => {
      if (stopIfOffline()) return true;
      if (recoverFailedSwitch(reason)) return true;
      const fallbackSources = otherPlayableSources(failedId);
      if (fallbackSources.length === 0) return false;
      const fallbackName = window.resolverLabelById ? window.resolverLabelById(fallbackSources[0]) : fallbackSources[0];
      const failedName = (window.resolverLabelById && window.resolverLabelById(failedId)) || label;
      console.log(`🔄 ${failedName} playback failed (${reason}), falling back to ${fallbackSources[0]}`);
      if (!quiet) showToast(`${failedName} couldn’t play this track. Playing via ${fallbackName}.`, 'info');
      const candidateSources = currentTrackSourcesForFallback();
      handlePlay({
        ...trackOrSource,
        sources: Object.fromEntries(Object.entries(candidateSources).filter(([id]) => id !== failedId)),
        _fallbackExcluded: [...excludedFallbackIds(), failedId]
      }, { historyHandled: true });
      return true;
    };

    // The track has no saved source left that could play (#1810, as on
    // mobile): look it up once more without the plug-ins that failed
    // (liveReResolve) and play what that finds. With nothing, a queue moving
    // on skips a track whose sources failed while the plug-ins answered; any
    // other failure stops on it with `message` in a toast (it replaced the
    // "Track re-resolved" dialog), and Play tries it again. Offline, or a
    // Play from pick that failed, ends as before.
    const endFallbackChain = async (failedId, reason, message) => {
      if (recoverFailedSwitch(reason)) return;
      if (stopIfOffline()) return;
      const advancing = isAdvancingTrackRef.current || spinoffModeRef.current;
      const outcome = await liveReResolve(trackOrSource, failedId);
      if (playbackGenerationRef.current !== thisGeneration) return;
      if (outcome.track) {
        handlePlay(outcome.track, { historyHandled: true });
        return;
      }
      // The skip helper still decides (a Play from pick, offline, a friend's
      // track in listen-along); told "not advancing" for a failure that
      // shouldn't skip, it holds the track and leaves the rest to us.
      if (autoSkipIfAdvancing(reason, { advancing: failedPlaySkips(outcome.failure, advancing) && advancing })) return;
      setTrackLoading(false);
      showToast(message, 'error', null, { duration: 8000 });
    };

    // A plug-in that needs a sign-in refused the play as signed out (#1624)
    // and the track has another source: it plays from that one, with no
    // question first; the sign-in flow has already taken the plug-in out of
    // playback (onSignedOut). The toast says so and carries the Sign in.
    const playPastSignedOut = (refusedId) => {
      const name = window.resolverLabelById ? window.resolverLabelById(refusedId) : refusedId;
      return playOtherSource(refusedId, (fallbackName) => `You’re signed out of ${name}. Playing via ${fallbackName}.`, {
        label: 'Sign in',
        onClick: () => window.__parachordPromptPluginSignIn?.(refusedId, { explicit: true, reason: 'not-signed-in', forcePrompt: true }),
      });
    };

    // The account's plan doesn't cover playback on this service
    // (reason 'plan-ineligible': Amazon off Music Unlimited, #1220, or a
    // plugin's play() on a plan its service can't play on demand). The app
    // records the plan (lib/playback-limits.js) and supplies the wording; then
    // another enabled source plays, the way a refused SoundCloud track falls
    // back, and with none the message is shown. True when it handled err.
    const handlePlanRefusal = (err, refusedId, label) => {
      if (!err || err.reason !== 'plan-ineligible') return false;
      const noted = typeof window.__parachordNotePlanRefusal === 'function'
        ? window.__parachordNotePlanRefusal(refusedId, err.planKey) : null;
      const message = noted || err.message;
      console.warn(`🔐 ${label}: ${message}`);
      if (recoverFailedSwitch(`plan refusal: ${message}`)) return true;
      if (playOtherSource(refusedId, (fallbackName) => `${message} Playing via ${fallbackName}.`)) return true;
      if (autoSkipIfAdvancing(`${label}: ${message}`)) return true;
      setTrackLoading(false);
      showToast(message, 'error', null, { duration: 8000 });
      return true;
    };

    console.log('🎵 Playing track:', trackOrSource.title, 'by', trackOrSource.artist);
    setLoadingTrack(trackOrSource);
    setTrackLoading(true); // Show loading state in playbar
    // The bar starts the new track at 0:00 as soon as it is clicked, not when
    // it starts playing: the old track is paused from here on, and its
    // position under the loading shimmer read as still playing. A resume
    // (startAt) shows where it will start instead, so a restored queue's Play
    // never jumps to 0:00 and back (#1346). The Spotify / Apple Music
    // estimates hold while loading (lib/progress-interpolation.js).
    setProgress(startAt > 0 ? startAt : 0);
    playStartRequestedAtRef.current = Date.now();
    if (resumePendingRef.current) setResumePending(false);

    // Stop all local audio sources (HTML5 Audio) - do this first to prevent overlap
    // Always stop regardless of paused state to handle edge cases
    stopAllLocalAudio();

    // Stop any active browser playback before starting new track
    if (browserPlaybackActive && activeExtensionTabId) {
      console.log('⏹️ Stopping browser playback before playing new track');
      window.electron.extension.sendCommand({
        type: 'command',
        action: 'pause'
      });
      pendingCloseTabIdRef.current = activeExtensionTabId;
      setBrowserPlaybackActive(false);
      setActiveExtensionTabId(null);
    }

    // ALWAYS stop all streaming playback sources unconditionally to prevent overlap
    // This handles race conditions where streamingPlaybackActiveRef may already be reset
    // by handleNext but playback is still in progress or loading
    //
    // We await these pause operations to ensure they complete before starting new playback.
    // This prevents race conditions when rapidly switching resolvers.
    const pausePromises = [];

    // Always pause Spotify if we have a token
    // Only when Parachord's current playback is on Spotify. "Always pause"
    // paused the user's own Spotify session while Parachord was playing
    // something else, and answered 403 (already paused) in the console on
    // every skip.
    if (spotifyToken && (currentTrackRef.current?._activeResolver === 'spotify' || spotifyPlaySentRef.current)) {
      spotifyPlaySentRef.current = false;
      console.log('⏹️ Pausing Spotify before playing new track');
      pausePromises.push(
        fetch('https://api.spotify.com/v1/me/player/pause', {
          method: 'PUT',
          headers: { 'Authorization': `Bearer ${spotifyToken}` }
        }).catch(() => {}) // Silently ignore - may not be playing
      );
    }

    // Always pause Apple Music native playback (macOS MusicKit)
    if (window.electron?.musicKit) {
      console.log('⏹️ Pausing Apple Music (native) before playing new track');
      pausePromises.push(
        window.electron.musicKit.pause().catch(() => {}) // Silently ignore - may not be playing
      );
    }

    // Always pause Apple Music web playback (MusicKit JS)
    const musicKitWeb = window.getMusicKitWeb ? window.getMusicKitWeb() : null;
    if (musicKitWeb) {
      try {
        console.log('⏹️ Pausing Apple Music (web) before playing new track');
        if (musicKitWeb.musicKit && musicKitWeb.musicKit.playbackState === 2) musicKitWeb.__parachordStopping = true;
        // Waited for with the other engines' pauses: a pause landing after the
        // next play had started cut into it ("play() request was interrupted
        // by a call to pause()").
        pausePromises.push(Promise.resolve(musicKitWeb.pause()).catch(() => {}));
      } catch (_e) {} // Silently ignore - may not be configured or playing
    }

    // Always stop Apple Music preview audio if it exists
    if (window._appleMusicPreviewAudio) {
      console.log('⏹️ Stopping Apple Music preview audio');
      window._appleMusicPreviewAudio.pause();
      window._appleMusicPreviewAudio.currentTime = 0;
    }

    const widevineStop = stopWidevineIfActive('⏹️ Stopping the native Music player before playing new track');
    pausePromises.push(widevineStop);

    // Always stop main process polling for both Spotify and Apple Music
    stopMainProcessPolling();

    // Reset streaming flag
    streamingPlaybackActiveRef.current = false;

    // Wait for all pause operations to settle (with timeout to prevent indefinite blocking)
    if (pausePromises.length > 0) {
      await Promise.race([
        Promise.allSettled(pausePromises),
        new Promise(resolve => setTimeout(resolve, 500)) // Max 500ms wait
      ]);
    }
    // Shaka's unload removes src. It must finish BEFORE the next source sets
    // src — the 500ms cap above used to let a late unload strip a local file.
    await widevineStop;

    // Check if another play request has superseded this one while we were stopping playback
    if (playbackGenerationRef.current !== thisGeneration) {
      console.log('⏹️ Playback request superseded by newer request, aborting');
      // Don't clear loading state - the newer request will manage it
      return;
    }

    // Exit spinoff mode if playing a track that isn't from the spinoff pool
    // (unless this is being called FROM spinoff mode's handleNext)
    // Use ref instead of state to avoid race condition when handleNext calls exitSpinoff then handlePlay
    if (spinoffModeRef.current && !trackOrSource._playbackContext?.type?.includes('spinoff')) {
      exitSpinoff();
    }

    // Use ref to avoid stale closure issues when called from extension message handler
    const currentResolvers = loadedResolversRef.current;

    // Determine if we were passed a track with multiple sources or a specific source
    let resolverId;
    let sourceToPlay = trackOrSource;

    // Handle tracks without sources property (e.g., AI-added queue tracks that haven't been resolved yet)
    // Initialize empty sources object so they go through on-demand resolution
    if (!trackOrSource.sources && trackOrSource.artist && trackOrSource.title) {
      console.log('🔄 Track has no sources, initializing for on-demand resolution:', trackOrSource.title);
      trackOrSource = { ...trackOrSource, sources: {} };
    }
    // A purchase-only source handed over as the thing to play (a buy-only
    // Bandcamp track, `streamable: false`; lib/playable-source.js) is nothing
    // to play: resolve the track like one with no sources, so another service
    // plays it or it shows as unplayable.
    if ((!trackOrSource.sources || Array.isArray(trackOrSource.sources)) && !isPlayableSource(trackOrSource)) {
      console.log('🛒 Purchase-only source, resolving the track elsewhere:', trackOrSource.title);
      trackOrSource = { ...trackOrSource, sources: {} };
    }

    if (trackOrSource.sources && typeof trackOrSource.sources === 'object' && !Array.isArray(trackOrSource.sources)) {
      // Merge in resolved sources from trackSources state if available
      // This ensures we have all available sources including those resolved in background
      // Guard: only merge when track has a defined id, otherwise trackSources["undefined"]
      // could contain stale sources from unrelated tracks (e.g. listen-along queue tracks)
      const resolvedSources = trackOrSource.id
        ? ((trackSourcesRef.current && trackSourcesRef.current[trackOrSource.id]) || trackSources[trackOrSource.id] || {})
        : {};
      if (Object.keys(resolvedSources).length > 0) {
        // Don't merge back sources that were explicitly removed by fallback logic
        // (otherwise the fallback's filtered sources get overwritten and we loop)
        const filteredResolved = { ...resolvedSources };
        if (trackOrSource._appleMusicFallback) delete filteredResolved.applemusic;
        if (trackOrSource._spotifyFallback) delete filteredResolved.spotify;
        if (Array.isArray(trackOrSource._fallbackExcluded)) {
          for (const excludedId of trackOrSource._fallbackExcluded) delete filteredResolved[excludedId];
        }
        trackOrSource = { ...trackOrSource, sources: { ...trackOrSource.sources, ...filteredResolved } };
        sourceToPlay = trackOrSource;
      }

      // We have a track with multiple sources - select the best one
      let availableResolvers = playableSourceIds(trackOrSource.sources);

      // The icon of a match the track came with, clicked before its lookup is
      // done: play that match. Only the service that was picked, and not
      // after one has failed; a plain play still asks every service below, so
      // the user's source order decides (#1808).
      const pickedKnown = availableResolvers.length === 0 && trackOrSource.preferredResolver
        && excludedFallbackIds().size === 0
        && knownSources(trackOrSource)[trackOrSource.preferredResolver];
      if (pickedKnown) {
        trackOrSource = { ...trackOrSource, sources: { [trackOrSource.preferredResolver]: pickedKnown } };
        sourceToPlay = trackOrSource;
        availableResolvers = playableSourceIds(trackOrSource.sources);
      }

      if (availableResolvers.length === 0) {
        // No sources available - show track immediately, then resolve
        console.log('🔄 No sources found, showing track and resolving...');

        // Immediately set as current track so user sees feedback
        const placeholderTrack = {
          ...trackOrSource,
          status: 'resolving'
        };
        setCurrentTrack(placeholderTrack);

        // Resolve across all enabled resolvers in parallel (like ChatCard does)
        const currentResolvers = loadedResolversRef.current;
        const currentActiveResolvers = activeResolversRef.current;
        const currentResolverOrder = resolverOrderRef.current;
        const orderedIds = currentResolverOrder.filter(id => currentActiveResolvers.includes(id));
        const unorderedIds = currentActiveResolvers.filter(id => !orderedIds.includes(id));
        const enabledResolvers = [...orderedIds, ...unorderedIds]
          .map(id => currentResolvers.find(r => r.id === id))
          .filter(r => r && r.capabilities?.resolve);

        // Helper to validate resolved track matches requested metadata
        // Module-scope aliases (window.ConfidenceScoring) serve the pipeline;
        // the old local duplicate had drifted from the canonical guard.

        // Helper to find best matching result from search results. The album is
        // part of the pick: two recordings of one song can share artist and
        // title exactly (a studio cut and the live album's copy, both tagged
        // without a "(Live)"), and only the album separates them.
        const findBestMatch = (results, targetArtist, targetTitle, mbid, isrc, album) =>
          pickTrackMatch(results, targetArtist, targetTitle, { mbid, isrc, album });

        // Fire MBID Mapper lookup in parallel with resolver searches
        // This gives us a canonical recording identity to improve cross-resolver matching
        const mbidLookupPromise = lookupMbidMapper(
          trackOrSource.artist, trackOrSource.title, trackOrSource.album
        ).catch(() => null);

        const freshSources = {};
        const resolvePromises = enabledResolvers.map(async (resolver) => {
          try {
            // Priority lane: the track the user clicked resolves ahead of the
            // page's own rows in the resolver queues (laneRunOptions).
            const config = {
              ...(getResolverConfigRef.current ? await getResolverConfigRef.current(resolver.id) : {}),
              __lane: 'priority'
            };

            let bestMatch = null;

            // Prefer search() to get all results and find best match, unless the
            // plugin picks in its own resolve (capabilities.resolvePicks): its
            // rule knows the service, as SoundCloud's knows a fan's podcast
            // whose name contains the artist's is not the artist (#1306). Its
            // answer is only a candidate either way — pickResolveAnswer checks it
            // like any other, so the capability picks among the plugin's own
            // results, never what plays.
            if (resolver.search && typeof resolver.search === 'function' && !resolver.capabilities?.resolvePicks) {
              const query = `${trackOrSource.artist} ${trackOrSource.title}`;
              const startedAt = Date.now();
              const results = await resolver.search(query, config);
              if (results && results.length > 0) {
                bestMatch = await confirmPick(resolver, findBestMatch(results, trackOrSource.artist, trackOrSource.title, trackOrSource.mbid || trackOrSource.recordingMbid, (window.pickTrackIsrc && window.pickTrackIsrc(trackOrSource)) || trackOrSource.isrc, trackOrSource.album), config, { startedAt });
                if (!bestMatch) {
                  console.warn(`  ⚠️ ${resolver.id} returned ${results.length} results but none matched "${trackOrSource.title}" by "${trackOrSource.artist}"`);
                }
              }
            } else {
              // Fallback to resolve() for resolvers without search, or one that
              // picks itself. Its answer may be one track or a list
              // (parachord#1258 step 2), so the shared helper decides.
              // One line per field on purpose: the rebuild tests count the
              // `album: trackOrSource.album,` pairs in this file.
              bestMatch = await resolveAndPick(resolver, {
                album: trackOrSource.album, artist: trackOrSource.artist, title: trackOrSource.title,
                mbid: trackOrSource.mbid || trackOrSource.recordingMbid,
                isrc: (window.pickTrackIsrc && window.pickTrackIsrc(trackOrSource)) || trackOrSource.isrc,
              }, config);
            }

            if (bestMatch) {
              freshSources[resolver.id] = {
                ...bestMatch,
                // Canonical tiers: 1.0 for the identity tier (same ISRC or
                // recording MBID), else the 0.95 "both-axis fuzzy validated"
                // one matches calculateConfidence and
                // tests/helpers/confidence-scoring.js. max() keeps a
                // single-axis answer at 0.95, never lower, and a
                // resolver-supplied higher value (a direct-ID 1.0) is kept.
                confidence: bestMatch.confidence
                  || Math.max(0.95, (calculateConfidence && calculateConfidence(trackOrSource, bestMatch)) || 0),
                resolvedAt: Date.now()
              };
            }
          } catch (error) {
            console.error(`  ❌ ${resolver.name || resolver.id} resolve error:`, error);
          }
        });

        // Wait for both resolver searches and MBID lookup to complete
        const [, mbidResult] = await Promise.all([
          Promise.all(resolvePromises),
          mbidLookupPromise
        ]);

        // Check if another play request superseded this one during resolution
        if (playbackGenerationRef.current !== thisGeneration) {
          console.log('⏹️ Playback request superseded during resolution, aborting');
          return;
        }

        // Enrich track with MBID metadata if mapper returned a result
        if (mbidResult && mbidResult.recording_mbid) {
          trackOrSource.mbid = mbidResult.recording_mbid;
          trackOrSource.artistMbids = mbidResult.artist_credit_mbids;
          if (mbidResult.release_mbid) trackOrSource.releaseMbid = mbidResult.release_mbid;
          if (mbidResult.confidence >= 0.9) {
            console.log(`🎯 MBID Mapper: "${trackOrSource.title}" → ${mbidResult.recording_mbid} (confidence: ${mbidResult.confidence})`);
          }
        }

        // The matches the track came with stay when a service's search misses
        // them, as in resolveTrack: its icon was on the row, and the source
        // order still decides. Never one that has just failed (#1808).
        const failedIds = excludedFallbackIds();
        for (const [resolverId, source] of Object.entries(knownSources(trackOrSource))) {
          if (!freshSources[resolverId] && currentActiveResolvers.includes(resolverId) && !failedIds.has(resolverId)) {
            freshSources[resolverId] = source;
          }
        }

        if (Object.keys(freshSources).length > 0) {
          trackOrSource.sources = freshSources;
          // Update trackSources state so resolver dropdown shows all options
          if (trackOrSource.id) {
            queueTrackSources(trackOrSource.id, freshSources, { immediate: true });
          }
        }

        // Update availableResolvers after resolution
        availableResolvers = playableSourceIds(trackOrSource.sources);

        // If no sources found but MBID mapper returned canonical names, retry with those
        // This helps when the original metadata has typos, alternate spellings, or non-standard formatting
        if (availableResolvers.length === 0 && mbidResult && mbidResult.confidence >= 0.7) {
          const canonicalArtist = mbidResult.artist_credit_name;
          const canonicalTitle = mbidResult.recording_name;
          const origArtistNorm = (trackOrSource.artist || '').toLowerCase().trim();
          const origTitleNorm = (trackOrSource.title || '').toLowerCase().trim();
          // Only retry if canonical names actually differ from what we searched
          if ((canonicalArtist || '').toLowerCase().trim() !== origArtistNorm ||
              (canonicalTitle || '').toLowerCase().trim() !== origTitleNorm) {
            console.log(`🔄 MBID Mapper: retrying with canonical names "${canonicalArtist} - ${canonicalTitle}"`);
            const retryPromises = enabledResolvers.map(async (resolver) => {
              try {
                // Priority lane: the track the user clicked resolves ahead of the
                // page's own rows in the resolver queues (laneRunOptions).
                const config = {
                  ...(getResolverConfigRef.current ? await getResolverConfigRef.current(resolver.id) : {}),
                  __lane: 'priority'
                };
                let bestMatch = null;
                // Same route as the first attempt: a plug-in that picks its
                // own result (capabilities.resolvePicks) is asked once more
                // through resolve, never re-picked by the shared matcher.
                if (resolver.search && typeof resolver.search === 'function' && !resolver.capabilities?.resolvePicks) {
                  const query = `${canonicalArtist} ${canonicalTitle}`;
                  const startedAt = Date.now();
                  const results = await resolver.search(query, config);
                  if (results && results.length > 0) {
                    bestMatch = await confirmPick(resolver, findBestMatch(results, canonicalArtist, canonicalTitle, mbidResult.recording_mbid || trackOrSource.mbid, (window.pickTrackIsrc && window.pickTrackIsrc(trackOrSource)) || trackOrSource.isrc, mbidResult.release_name || trackOrSource.album), config, { startedAt });
                  }
                } else if (resolver.resolve) {
                  bestMatch = await resolveAndPick(resolver, {
                    artist: canonicalArtist, title: canonicalTitle, album: mbidResult.release_name || trackOrSource.album,
                    mbid: mbidResult.recording_mbid || trackOrSource.mbid || trackOrSource.recordingMbid,
                    isrc: (window.pickTrackIsrc && window.pickTrackIsrc(trackOrSource)) || trackOrSource.isrc,
                  }, config, { askAlbum: mbidResult.release_name });
                }
                if (bestMatch) {
                  freshSources[resolver.id] = {
                    ...bestMatch,
                    confidence: (bestMatch.confidence || 0.9) * mbidResult.confidence,
                    resolvedAt: Date.now(),
                    mbidResolved: true
                  };
                }
              } catch (_error) {
                // Silently fail canonical retry
              }
            });
            await Promise.all(retryPromises);
            if (Object.keys(freshSources).length > 0) {
              trackOrSource.sources = freshSources;
              if (trackOrSource.id) {
                queueTrackSources(trackOrSource.id, freshSources, { immediate: true });
              }
            }
            availableResolvers = playableSourceIds(trackOrSource.sources);
          }
        }

        if (availableResolvers.length === 0) {
          console.error('❌ No resolver found for track after on-demand resolution');
          setTrackLoading(false); // Clear loading state
          setCurrentTrack(prev => prev?.id === placeholderTrack.id ? { ...prev, status: 'error' } : prev);
          if (autoSkipIfAdvancing('no playable source')) return;
          reportUnplayable('No source found', 'Could not find a playable source for this track. Try enabling more plug-ins.');
          return;
        }

        // Update current track with resolved sources
        setCurrentTrack(prev => {
          if (prev?.id === placeholderTrack.id || prev?.title === placeholderTrack.title) {
            return { ...trackOrSource, status: 'resolved' };
          }
          return prev;
        });
      }

      // Sort sources by: 1) preferred resolver (if specified), 2) sources the
      // plugin flagged limitedPlayback last, 3) resolver priority, 4) confidence
      // (compareCandidateSources)
      // Use refs to avoid stale closure issues when called from callbacks
      const currentActiveResolvers = activeResolversRef.current;
      const currentResolverOrder = resolverOrderRef.current;
      const currentBlocklist = resolverBlocklistRef.current;
      const preferredResolver = trackOrSource.preferredResolver;
      const trackArtistNorm = (trackOrSource.artist || '').toLowerCase().trim();
      const trackTitleNorm = (trackOrSource.title || '').toLowerCase().trim();
      const sortedSources = availableResolvers.map(resId => {
        const src = trackOrSource.sources[resId];
        // Defense in depth: cached sources from older code paths (notably
        // pre-fix resolveFriendTrack) may lack a `confidence` field. Without
        // this fallback they'd evaluate to 0 and get dropped by the floor
        // filter below — even when they'd validate cleanly. Re-score on the
        // fly using the canonical (track artist, track title) target so
        // legacy cache entries survive until they age out (7-day TTL).
        const confidence = confidenceForSource(
          { artist: trackOrSource.artist, title: trackOrSource.title },
          src
        );
        return {
          resolverId: resId,
          source: src,
          priority: currentResolverOrder.indexOf(resId),
          confidence
        };
      })
      .filter(s => currentActiveResolvers.includes(s.resolverId)) // Only enabled resolvers
      // Drop wrong-song matches (single-axis title-only or artist-only matches
      // score 0.50). Without this floor, a higher-priority resolver's wrong
      // match outranks a lower-priority resolver's correct match because
      // confidence is otherwise only a within-priority tiebreaker.
      // Mirrors Android's ResolverScoring.MIN_CONFIDENCE_THRESHOLD.
      .filter(s => s.confidence >= MIN_CONFIDENCE_THRESHOLD)
      .filter(s => {  // Filter blocklisted specific source results
        const srcId = sourceBlockId(s.source);
        return !currentBlocklist.some(entry =>
          entry.resolverId === s.resolverId &&
          entry.artist === trackArtistNorm &&
          entry.title === trackTitleNorm &&
          entry.sourceId === srcId
        );
      })
      .sort((a, b) => compareCandidateSources(a, b, preferredResolver));

      if (sortedSources.length === 0) {
        console.error('❌ No enabled resolvers found for track. Available sources:', Object.keys(trackOrSource.sources), 'Active resolvers:', currentActiveResolvers);
        // Per-candidate scorecard for the empty selection — the dialog above
        // is blind to the reason. NOTE: availableResolvers is every resolver
        // that has a source on the track, so entries here cover confidence-
        // floor drops (failed artist/title containment), INACTIVE resolvers
        // and BLOCKLISTED sources alike — a scorecard, not a floor-drop log.
        console.warn('⬇️ Source selection scorecard (target vs candidates):', availableResolvers.map(id => {
          const src = trackOrSource.sources[id];
          return {
            id,
            storedConfidence: src && typeof src.confidence !== 'undefined' ? src.confidence : null,
            rescored: src ? confidenceForSource({ artist: trackOrSource.artist, title: trackOrSource.title }, src) : null,
            source: src ? `${src.artist || '?'} — ${src.title || '?'}` : null,
            target: `${trackOrSource.artist || '?'} — ${trackOrSource.title || '?'}`
          };
        }));
        if (autoSkipIfAdvancing('no enabled source matches')) return;
        // Its only sources are from a plug-in that's out of playback because
        // it's signed out (#1624): ask to sign in to it, and play once it's
        // back in playback. Never while the queue advances on its own (that
        // skipped above).
        const promptSignIn = window.__parachordPromptPluginSignIn;
        const signedOutId = typeof promptSignIn?.isSignedOut === 'function'
          ? availableResolvers.find(id => promptSignIn.isSignedOut(id)) : null;
        if (signedOutId) {
          // forcePrompt: the refusal is already known, so no hiccup retry.
          const ok = await promptSignIn(signedOutId, { explicit: true, reason: 'not-signed-in', forcePrompt: true, refused: true });
          if (playbackGenerationRef.current !== thisGeneration) return;
          if (ok && await backInPlayback(signedOutId)) {
            if (playbackGenerationRef.current === thisGeneration) handlePlay(trackOrSource);
            return;
          }
          setTrackLoading(false);
          holdFailedTrack();
          return;
        }
        setTrackLoading(false); // Clear loading state
        reportUnplayable('No enabled source', 'This track has sources, but none from the plug-ins you have enabled.');
        return;
      }

      const best = sortedSources[0];
      resolverId = best.resolverId;
      sourceToPlay = best.source;
      // A switch plays its pick or nothing: anything else is a fallback.
      if (switchOpen && resolverId !== switchOpen.to && recoverFailedSwitch('the pick was not selectable')) return;

      console.log(`🎵 Selected ${resolverId} (priority #${best.priority + 1}, confidence: ${(best.confidence * 100).toFixed(0)}%)`);
    } else {
      // We were passed a specific source object - detect resolver from it
      // Check which resolver this source came from by examining resolver-specific fields
      if (trackOrSource.spotifyId) resolverId = 'spotify';
      else if (trackOrSource.appleMusicId) resolverId = 'applemusic';
      else if (trackOrSource.youtubeId) resolverId = 'youtube';
      else if (trackOrSource.bandcampUrl) resolverId = 'bandcamp';
      else if (trackOrSource.soundcloudId) resolverId = 'soundcloud';
      else if (trackOrSource.filePath || trackOrSource.fileUrl) resolverId = 'localfiles';
      // A resolver result tags itself with `sources: ['<id>']` (every bundled
      // .axe does), which covers plugins with no host-known id field.
      else if (Array.isArray(trackOrSource.sources) && typeof trackOrSource.sources[0] === 'string') resolverId = trackOrSource.sources[0];
      // Fallback: use the 'source' property if set (added by search tagging)
      else if (trackOrSource.source && typeof trackOrSource.source === 'string') {
        resolverId = trackOrSource.source;
        console.log(`🎵 Using 'source' property as resolver: ${resolverId}`);
      }
      else {
        console.error('❌ Could not determine resolver for source');
        setTrackLoading(false); // Clear loading state
        return;
      }
    }

    const resolver = currentResolvers.find(r => r.id === resolverId);
    if (!resolver) {
      console.error(`❌ Resolver ${resolverId} not found`);
      console.error(`   Available resolvers:`, currentResolvers.map(r => r.id));
      setTrackLoading(false); // Clear loading state
      return;
    }

    // YouTube embedding is blocked in Electron, use resolver's play method instead
    // (which opens in external browser)

    // Local-library resolvers (capabilities.local: Local Files today) play
    // the file directly through the shared HTML5 element (#1520).
    if (resolver.capabilities?.local) {
      console.log('🎵 Playing local file:', sourceToPlay.filePath || sourceToPlay.fileUrl);
      console.log('🎵 Source details:', JSON.stringify(sourceToPlay, null, 2));

      // A deleted file reaches the audio element as a 404, which Chromium
      // reports as "source not supported", so the user was told the file
      // could not be decoded (#1002). Check first: a missing file falls back
      // to the track's other sources, or says plainly that it is gone.
      const localPath = sourceToPlay.filePath;
      if (localPath && window.electron?.localFiles?.fileStatus) {
        const fileStatus = await window.electron.localFiles.fileStatus(localPath).catch(() => 'unknown');
        if (playbackGenerationRef.current !== thisGeneration) return;
        if (fileStatus === 'missing') {
          console.warn('🎵 Local file is no longer on disk:', localPath);
          forgetMissingLocalFile(localPath);
          if (recoverFailedSwitch('local file missing')) return;
          const fallback = trackOrSource.sources ? fallbackAfter(trackOrSource.sources, resolverId) : { ids: [] };
          if (fallback.ids.length > 0) {
            handlePlay({
              ...trackOrSource,
              sources: fallback.sources
            });
            return;
          }
          setTrackLoading(false);
          if (autoSkipIfAdvancing(`local file missing: ${localPath}`, { needsNetwork: false })) return;
          showConfirmDialog({
            type: 'error',
            title: 'File not found',
            message: `This file is no longer on disk, so it can't be played:\n${localPath}`
          });
          return;
        }
      }

      // Stop Spotify polling when switching to local file playback
      if (playbackPollerRef.current) {
        console.log('⏹️ Stopping Spotify polling for local file playback');
        clearInterval(playbackPollerRef.current);
        playbackPollerRef.current = null;
      }
      if (pollingRecoveryRef.current) {
        clearInterval(pollingRecoveryRef.current);
        pollingRecoveryRef.current = null;
      }
      // Also stop main process polling
      if (window.electron?.spotify?.polling) {
        window.electron.spotify.polling.stop();
      }

      // Stop Apple Music preview audio if playing
      if (window._appleMusicPreviewAudio) {
        window._appleMusicPreviewAudio.pause();
        window._appleMusicPreviewAudio.currentTime = 0;
      }

      // Stop native MusicKit if playing
      if (window.electron?.musicKit?.pause) {
        window.electron.musicKit.pause().catch(() => {});
      }

      // Pause Spotify if it's playing
      if (spotifyToken && streamingPlaybackActiveRef.current) {
        console.log('⏹️ Pausing Spotify for local file playback');
        fetch('https://api.spotify.com/v1/me/player/pause', {
          method: 'PUT',
          headers: { 'Authorization': `Bearer ${spotifyToken}` }
        }).catch(e => console.error('Failed to pause Spotify:', e));
        streamingPlaybackActiveRef.current = false;
      }

      // Tagged with its owner, like the stream branch: the element's
      // listeners read the owner from the tag, never from a named id.
      ensureSharedAudioElement({ ...trackOrSource, _streamOwner: resolverId });
      // Store the track for potential fallback handling
      localFilePlaybackTrackRef.current = trackOrSource;
      localFileFallbackInProgressRef.current = false;

      // Use custom local-audio:// protocol for secure local file playback.
      // Encode the path (localAudioUrlFromPath) so '#', '?', and '%' in
      // filenames aren't eaten by the media element's URL parser — a standard
      // scheme, which seeks require, treats those as delimiters.
      const filePath = sourceToPlay.filePath || sourceToPlay.fileUrl?.replace('file://', '');
      const audioUrl = window.localAudioUrlFromPath
        ? window.localAudioUrlFromPath(filePath)
        : `local-audio://${filePath}`;
      localFileNetworkRetryRef.current = 0;
      localFileSeekTargetRef.current = null;
      localFileRetryCommitRef.current = null;
      console.log('🎵 Audio URL:', audioUrl);
      audioRef.current.src = audioUrl;
      // Apply normalized volume for local files (respect mute state)
      const volumeToApply = isMutedRef.current ? 0 : volumeRef.current;
      const effectiveVolume = getEffectiveVolume(volumeToApply, resolverId, sourceToPlay.id || trackOrSource.id);
      audioRef.current.volume = effectiveVolume / 100;
      console.log(`🔊 Applied volume: ${volumeToApply}% -> ${effectiveVolume.toFixed(1)}% (offset: ${resolverVolumeOffsets[resolverId] || 0}dB)${isMutedRef.current ? ' [MUTED]' : ''}`);

      // Explicitly load to trigger metadata events
      audioRef.current.load();
      // Before metadata, this sets where playback starts.
      if (startAt > 0) audioRef.current.currentTime = startAt;

      // Post-play state commit. Also run by the audio error listener when a
      // MEDIA_ERR_NETWORK retry succeeds (localFileRetryCommitRef), so a track
      // that only starts on the second attempt still gets currentTrack /
      // isPlaying / scrobbling.
      const commitLocalPlayback = () => {

        // Set current track state
        // Duration from local files is already in seconds
        const duration = playbackDurationSeconds(sourceToPlay, trackOrSource);
        console.log('🎵 Track duration from source:', duration, 'sourceToPlay.duration:', sourceToPlay.duration, 'trackOrSource.duration:', trackOrSource.duration);
        const trackToSet = trackOrSource.sources ? {
          ...sourceToPlay,
          ...mbidIdentity(trackOrSource),
          id: trackOrSource.id,
          artist: trackOrSource.artist,
          title: trackOrSource.title,
          album: trackOrSource.album,
          albumArtist: trackOrSource.albumArtist,
          duration: duration,
          albumArt: getCachedAlbumArt(trackOrSource.artist, trackOrSource.album) || sourceToPlay.albumArt || trackOrSource.albumArt,
          sources: trackOrSource.sources,
          _playbackContext: trackOrSource._playbackContext, // Preserve playback context
          _activeResolver: resolverId // Track which resolver is actually playing
        } : { ...sourceToPlay, _playbackContext: trackOrSource._playbackContext, _activeResolver: resolverId };

        setCurrentTrack(trackToSet);
        setIsPlaying(true);
        setProgress(startAt);
        startedAtPosition();
        setTrackLoading(false); // Clear loading state
        streamingPlaybackActiveRef.current = false;
        setBrowserPlaybackActive(false);
        setIsExternalPlayback(false);
        // Clear explicit start flag since we're playing a new track
        trackNeedsExplicitStart.current = false;
        playedSinceWrapRef.current = true; // a track played: repeat all may wrap (#1319)

        console.log('✅ Local file playing');

        // Notify scrobble manager of track start
        if (window.scrobbleManager) {
          window.scrobbleManager.onTrackStart(trackToSet, scrobbleStart);
        }

        // If audio element has duration now, update the track
        const audioDuration = audioRef.current?.duration;
        if (audioDuration && !isNaN(audioDuration) && isFinite(audioDuration) && audioDuration > 0) {
          console.log('🎵 Setting duration from audio element:', audioDuration);
          setCurrentTrack(prev => prev ? { ...prev, duration: audioDuration } : prev);
        }

        // Revalidate artwork for local files missing album art at playback time
        // Fast path: use releaseMbid from MBID enrichment to fetch from Cover Art Archive
        // Fallback: full getAlbumArt() flow (MusicBrainz search -> CAA -> resolvers)
        if (!trackToSet.albumArt && trackToSet.artist && trackToSet.album) {
          const myGen = thisGeneration;
          (async () => {
            try {
              // First try MBID fast path - enrich if needed, then fetch art via releaseMbid
              let artUrl = null;
              if (!trackToSet.releaseMbid && !trackToSet.mbid) {
                // Background lane: a cover is never what the user clicked for
                await enrichTrackWithMbid(trackToSet, { background: true });
              }
              if (trackToSet.releaseMbid) {
                artUrl = await fetchArtworkViaMbid(trackToSet);
              }
              // Fallback to full getAlbumArt flow if MBID path didn't yield art
              if (!artUrl) {
                artUrl = await getAlbumArt(trackToSet.artist, trackToSet.album);
              }
              if (artUrl && playbackGenerationRef.current === myGen) {
                setCurrentTrack(prev => {
                  if (prev && prev.artist === trackToSet.artist && prev.title === trackToSet.title && !prev.albumArt) {
                    return { ...prev, albumArt: artUrl };
                  }
                  return prev;
                });
              }
            } catch (_e) {
              // Artwork revalidation is non-critical
            }
          })();
        }
      };

      try {
        await audioRef.current.play();
        commitLocalPlayback();
      } catch (error) {
        console.error('❌ Local file playback failed:', error);

        // Network errors are owned by the audio element's error listener,
        // which retries a stalled mount before showing a dialog. Falling
        // through here would also pop a dialog (or abandon the local file
        // for another resolver) for a blip the retry can absorb.
        if (audioRef.current?.error?.code === MediaError.MEDIA_ERR_NETWORK) {
          // The listener commits the track state if its retry succeeds; if
          // the retry is spent too, it falls back to another source or
          // shows the dialog.
          localFileRetryCommitRef.current = commitLocalPlayback;
          setTrackLoading(false);
          return;
        }

        if (recoverFailedSwitch(`local file playback: ${error && error.message}`)) {
          localFileFallbackInProgressRef.current = false;
          return;
        }
        // Try fallback to next available source if we have the original track with sources
        if (trackOrSource.sources && Object.keys(trackOrSource.sources).filter(id => isPlayableSource(trackOrSource.sources[id])).length > 1) {
          const fallback = fallbackAfter(trackOrSource.sources, resolverId);
          if (fallback.ids.length > 0) {
            console.log('🔄 Falling back to next available source...');
            // Set flag to prevent error event listener from showing duplicate dialog
            localFileFallbackInProgressRef.current = true;
            // Create a modified track without the local source to trigger fallback
            const fallbackTrack = {
              ...trackOrSource,
              sources: fallback.sources
            };
            handlePlay(fallbackTrack);
            return;
          }
        }

        localFileFallbackInProgressRef.current = false;
        setTrackLoading(false); // Clear loading state on error

        // Provide helpful error message based on error type
        let errorMessage = 'Could not play this file: ' + error.message;
        if (error.name === 'NotSupportedError' || error.message?.includes('no supported source')) {
          const filePath = sourceToPlay.filePath || sourceToPlay.fileUrl || '';
          const ext = filePath.split('.').pop()?.toLowerCase();
          errorMessage = unsupportedAudioMessage(ext);
        }

        if (autoSkipIfAdvancing(`local file playback: ${errorMessage}`, { needsNetwork: false })) return;
        showConfirmDialog({
          type: 'error',
          title: 'Playback error',
          message: errorMessage
        });
      }
      return;
    }

    // Embedded-player resolvers (capabilities.embedPlayer, SoundCloud's
    // widget today) play in the service's own player, driven by a host
    // adapter (lib/embed-players.js).
    const embedKind = embedPlayerKind(resolverId);
    if (embedKind) {
      const serviceName = resolver?.name || resolverId;
      console.log(`🎵 Playing ${serviceName} track via its embedded player:`, sourceToPlay.title);

      // Stop Spotify polling when switching to embedded playback
      if (playbackPollerRef.current) {
        console.log(`⏹️ Stopping Spotify polling for ${serviceName} playback`);
        clearInterval(playbackPollerRef.current);
        playbackPollerRef.current = null;
      }
      if (pollingRecoveryRef.current) {
        clearInterval(pollingRecoveryRef.current);
        pollingRecoveryRef.current = null;
      }
      // Also stop main process polling
      if (window.electron?.spotify?.polling) {
        window.electron.spotify.polling.stop();
      }

      // Stop Apple Music preview audio if playing
      if (window._appleMusicPreviewAudio) {
        window._appleMusicPreviewAudio.pause();
        window._appleMusicPreviewAudio.currentTime = 0;
      }

      // Stop native MusicKit if playing
      if (window.electron?.musicKit?.pause) {
        window.electron.musicKit.pause().catch(() => {});
      }

      // Pause Spotify if it's playing
      if (spotifyToken && streamingPlaybackActiveRef.current) {
        console.log(`⏹️ Pausing Spotify for ${serviceName} playback`);
        try {
          await fetch('https://api.spotify.com/v1/me/player/pause', {
            method: 'PUT',
            headers: { 'Authorization': `Bearer ${spotifyToken}` }
          });
        } catch (e) {
          console.log('Could not pause Spotify:', e.message);
        }
      }

      // The embedded player can refuse a track the service won't let it
      // play (for SoundCloud's widget: a track it may not embed never
      // starts). That counts as a failed SOURCE: another source plays, or
      // the user can open the track on the service's site.
      const link = embedLinkFor(embedKind, sourceToPlay);
      const widget = embedPlayer(embedKind);
      const isCurrentPlay = () => playbackGenerationRef.current === thisGeneration;
      try {
        if (!link) {
          const noLink = new Error(`this ${serviceName} match has no track link`);
          noLink.reason = 'unplayable';
          throw noLink;
        }
        const volumeToApply = isMutedRef.current ? 0 : volumeRef.current;
        const effectiveVolume = getEffectiveVolume(volumeToApply, resolverId, sourceToPlay.id || trackOrSource.id);
        widget.element.volume = effectiveVolume / 100;

        const started = await widget.load(link, {
          onProgress: (seconds) => {
            if (!isCurrentPlay() || seekingRef.current) return;
            setProgress(seconds);
            if (window.scrobbleManager) window.scrobbleManager.onProgressUpdate(seconds);
          },
          onDuration: (seconds) => {
            if (!isCurrentPlay()) return;
            setCurrentTrack(prev => prev ? { ...prev, duration: seconds } : prev);
            if (window.scrobbleManager && typeof window.scrobbleManager.updateTrackDuration === 'function') {
              window.scrobbleManager.updateTrackDuration(seconds);
            }
          },
          // The widget's own controls are hidden, but media keys routed to
          // its frame can still pause it: keep the UI in step.
          onPause: () => { if (isCurrentPlay()) setIsPlaying(false); },
          onPlay: () => { if (isCurrentPlay()) setIsPlaying(true); },
          // Measured stream-quality facts when the adapter's player can
          // produce them (Bandcamp's embed reports its page's decoded audio
          // bytes; SoundCloud's widget reports nothing). Merged into the
          // playing track's source record keyed by this resolver.
          onStreamQuality: (facts) => {
            if (!isCurrentPlay()) return;
            attachStreamQualityFacts(resolverId, facts);
          },
          onFinish: () => {
            if (!isCurrentPlay()) return;
            console.log(`🎵 ${serviceName} playback ended`);
            handleNextRef.current?.(false, { trigger: 'ended' });
          }
        }, sourceToPlay);
        if (!isCurrentPlay()) return;

        const duration = (started && started.durationSeconds) || playbackDurationSeconds(sourceToPlay, trackOrSource);
        const trackToSet = trackOrSource.sources ? {
          ...sourceToPlay,
          ...mbidIdentity(trackOrSource),
          id: trackOrSource.id,
          artist: trackOrSource.artist,
          title: trackOrSource.title,
          album: trackOrSource.album,
          albumArtist: trackOrSource.albumArtist,
          duration: duration,
          albumArt: getCachedAlbumArt(trackOrSource.artist, trackOrSource.album) || sourceToPlay.albumArt || trackOrSource.albumArt,
          sources: trackOrSource.sources,
          _playbackContext: trackOrSource._playbackContext,
          _activeResolver: resolverId
        } : { ...sourceToPlay, _playbackContext: trackOrSource._playbackContext, _activeResolver: resolverId };

        setCurrentTrack(trackToSet);
        setIsPlaying(true);
        setTrackLoading(false);
        streamingPlaybackActiveRef.current = false;
        setBrowserPlaybackActive(false);
        setIsExternalPlayback(false);
        trackNeedsExplicitStart.current = false;
        playedSinceWrapRef.current = true; // a track played: repeat all may wrap (#1319)
        console.log(`✅ ${serviceName} playing via its embedded player (${effectiveVolume.toFixed(1)}% volume)`);

        if (window.scrobbleManager) {
          window.scrobbleManager.onTrackStart(trackToSet, scrobbleStart);
        }
      } catch (error) {
        if ((error && error.reason === 'superseded') || !isCurrentPlay()) return;
        console.warn(`🎵 ${serviceName} can't play "${trackOrSource.title}": ${error && error.message}`);
        widget.stop();
        // Offline it isn't this service refusing the track (#1297): no
        // "can't play this track here, playing via …", stop on the track.
        if (stopIfOffline()) return;
        if (recoverFailedSwitch(`${serviceName}: ${error && error.message}`)) return;

        // Another enabled source for this track plays instead (the
        // Spotify-unavailable fallback's shape: drop this source, replay).
        const fallbackSources = trackOrSource.sources
          ? Object.keys(trackOrSource.sources).filter(id => id !== resolverId
            && isPlayableSource(trackOrSource.sources[id]) && activeResolversRef.current.includes(id))
          : [];
        if (fallbackSources.length > 0) {
          const order = resolverOrderRef.current;
          fallbackSources.sort((x, y) => order.indexOf(x) - order.indexOf(y));
          const fallbackName = window.resolverLabelById ? window.resolverLabelById(fallbackSources[0]) : fallbackSources[0];
          showToast(`${serviceName} can't play this track here. Playing via ${fallbackName}.`);
          handlePlay({
            ...trackOrSource,
            sources: Object.fromEntries(Object.entries(trackOrSource.sources).filter(([id]) => id !== resolverId))
          });
          return;
        }

        if (autoSkipIfAdvancing(`${serviceName}: ${error && error.message}`)) return;
        setTrackLoading(false);
        // reason 'preview': the service lets its player play only a snippet.
        showToast(
          error && error.reason === 'preview'
            ? `${serviceName} only lets Parachord play a preview of "${trackOrSource.title}".`
            : `${serviceName} only plays "${trackOrSource.title}" on its own site.`,
          'error',
          link ? { label: `Open in ${serviceName}`, onClick: () => window.electron?.shell?.openExternal?.(link) } : null
        );
      }
      return;
    }

    // Subsonic: stream directly from the user's self-hosted server through the
    // shared HTML5 audio element (the same engine local files and SoundCloud
    // use, so progress / seek / auto-advance / scrobbling all come from the
    // element's listeners). Auth rides in the query string (u/t/s token auth,
    // built by the resolver's getStreamUrl), so no proxy or blob hop is
    // needed — the media element fetches cross-origin without CORS and the
    // server supports Range requests, so seeking works natively.
    // Widevine resolvers (capabilities.widevine: Amazon Music today): the
    // host plays the shared element through Shaka — manifest from the
    // resolver's main-side provider (window.electron.widevine.getManifest),
    // license bytes relayed the same way, variant per the global quality
    // setting. The .axe never touches audio (same host-owned shape as
    // html5Stream above it).
    // The plugin-mediated path (#1356 M4): a resolver that implements
    // getPlaybackManifest + relayLicense supplies that DRM plumbing itself,
    // renderer-side — the engine passes the WHOLE track (the plugin extracts
    // its own identifier; the host stops pre-digesting it here) plus the
    // resolver config, then declares the reply UP via playPlugin so main
    // opens the licence session under its existing gates (the manifest text
    // and the plugin's context stay renderer-side). No shipped plugin
    // implements the pair yet — Amazon keeps the provider path below until
    // its dmls moves.
    // A Widevine plug-in that also hands the host a plain stream
    // (getStreamUrl: Amazon's bought tracks from the library locker, #1612)
    // plays that through the html5Stream branch below when the DRM stream
    // doesn't start. Chosen by the method, like the DRM pair itself.
    let drmFallback = false;
    widevinePath: if (isWidevineResolver(resolverId)) {
      const streamLabel = resolver.name || resolverId;
      console.log(`🔐 Playing ${streamLabel} track via Widevine:`, sourceToPlay.title);

      // Stop Spotify polling when switching
      if (playbackPollerRef.current) {
        clearInterval(playbackPollerRef.current);
        playbackPollerRef.current = null;
      }
      if (pollingRecoveryRef.current) {
        clearInterval(pollingRecoveryRef.current);
        pollingRecoveryRef.current = null;
      }
      if (window.electron?.spotify?.polling) {
        window.electron.spotify.polling.stop();
      }

      // Stop Apple Music preview audio if playing
      if (window._appleMusicPreviewAudio) {
        window._appleMusicPreviewAudio.pause();
        window._appleMusicPreviewAudio.currentTime = 0;
      }

      // Stop native MusicKit if playing
      if (window.electron?.musicKit?.pause) {
        window.electron.musicKit.pause().catch(() => {});
      }

      // Pause Spotify if it's playing
      if (spotifyToken && streamingPlaybackActiveRef.current) {
        try {
          await fetch('https://api.spotify.com/v1/me/player/pause', {
            method: 'PUT',
            headers: { 'Authorization': `Bearer ${spotifyToken}` }
          });
        } catch (e) {
          console.log('Could not pause Spotify:', e.message);
        }
      }

      // The plugin path needs BOTH methods (checked by presence, like every
      // other capability gate): a half-implemented resolver falls back to the
      // provider path rather than opening a session whose licences cannot
      // relay.
      const pluginWidevine = typeof resolver.getPlaybackManifest === 'function'
        && typeof resolver.relayLicense === 'function';

      // The provider path's identifier, dug out host-side (the plugin path
      // digs its own out of the whole track below — the host stops
      // pre-extracting there).
      let asin = null;
      if (!pluginWidevine) {
        asin = trackOrSource.amazonAsin
          || trackOrSource.sources?.[resolverId]?.amazonAsin
          || trackOrSource.sources?.amazonmusic?.amazonAsin
          || trackOrSource.asin;
        if (!asin) {
          console.error(`❌ ${streamLabel}: track carries no playable identifier`);
          if (autoSkipIfAdvancing(`${streamLabel}: no stream identifier`)) return;
          setTrackLoading(false);
          return;
        }
      }

      let widevinePlayToken = null;
      const startWidevine = async () => {
        // Tag the stream owner like html5Stream does (error dialogs key on it).
        ensureSharedAudioElement({ ...trackOrSource, _streamOwner: resolverId });
        let wvResult;
        if (pluginWidevine) {
          // Claim the play token BEFORE the plugin's manifest fetch (the
          // provider path's play() claims ahead of its manifest mint): a
          // bare stop() during the fetch — the sign-out path, which bumps no
          // playback generation — makes the play superseded instead of
          // loading onto a stopped engine. The token rides into playPlugin,
          // which refuses it when stale.
          const claimedToken = window.__parachordWidevine.claimPlayToken();
          // The plugin's manifest fetch is a DIRECT renderer call — the thrown
          // error fields (reason/planKey on plan-ineligible, not-signed-in, …)
          // survive the plugin boundary because no IPC serializes them, so
          // the catch below routes them through the same handlers the
          // provider path's bridge replies feed.
          const pluginConfig = await getResolverConfig(resolverId);
          // The budget above: a hung fetch fails the play instead of leaving
          // trackLoading up forever.
          let budgetTimer = null;
          let manifestResult;
          try {
            manifestResult = await Promise.race([
              resolver.getPlaybackManifest({ ...trackOrSource }, pluginConfig),
              new Promise((_resolve, reject) => {
                budgetTimer = setTimeout(() => {
                  const err = new Error(`${streamLabel}: getPlaybackManifest timed out`);
                  err.reason = 'playback-failed';
                  err.budgetExpired = true;
                  reject(err);
                }, PLUGIN_MANIFEST_BUDGET_MS);
              })
            ]);
          } finally {
            clearTimeout(budgetTimer);
          }
          // The manifest fetch can outlive its play: a newer handlePlay may
          // have started while it was in flight. The token claimed above is
          // this play's OWN, so an older play reaching playPlugin is refused
          // there as superseded — but abort here anyway, the same generation
          // check every other await in handlePlay carries, so the dead play
          // never mints a session at all.
          if (playbackGenerationRef.current !== thisGeneration) {
            const err = new Error('widevine: plugin manifest superseded');
            err.reason = 'superseded';
            throw err;
          }
          wvResult = await window.__parachordWidevine.playPlugin(audioRef.current, {
            resolverId,
            manifestResult,
            // Bound: the router calls it detached later, and plugin methods
            // use `this.` freely (the subsonic plugin does).
            relayLicense: resolver.relayLicense.bind(resolver),
            // The token claimed above the manifest fetch: a play that a
            // stop() superseded during the fetch is refused here.
            token: claimedToken,
            startTime: startAt,
            // The plugin's player-event handler (telemetry), bound the same
            // way: on the plugin path no main-side provider exists to receive
            // the bridge's player-event channel, so the shared engine fans
            // lifecycle events out to the plugin itself.
            playerEvents: typeof resolver.handlePlayerEvent === 'function'
              ? resolver.handlePlayerEvent.bind(resolver)
              : null,
            trackContext: {
              albumAsin: sourceToPlay.albumAsin || trackOrSource.albumAsin || null,
              durationMs: (sourceToPlay.duration || trackOrSource.duration || 0) * 1000
            }
          });
        } else {
          wvResult = await window.__parachordWidevine.play(audioRef.current, {
            resolverId,
            startTime: startAt,
            entity: { asin },
            trackContext: {
              albumAsin: sourceToPlay.albumAsin || trackOrSource.albumAsin || null,
              durationMs: (sourceToPlay.duration || trackOrSource.duration || 0) * 1000
            }
          });
        }
        widevinePlayToken = (wvResult && wvResult.token) || null;
        const volumeToApply = isMutedRef.current ? 0 : volumeRef.current;
        const effectiveVolume = getEffectiveVolume(volumeToApply, resolverId, sourceToPlay.id || trackOrSource.id);
        audioRef.current.volume = effectiveVolume / 100;
        console.log(`🔊 Applied ${streamLabel} volume: ${volumeToApply}% -> ${effectiveVolume.toFixed(1)}%${isMutedRef.current ? ' [MUTED]' : ''}`);
        audioRef.current.currentTime = 0;
        // audio.play() can sit pending while Shaka waits on a license that
        // will never come (a 4xx arrives as an error event, not a rejection),
        // or reject with AbortError when Shaka resets its MediaSource mid-start
        // (MediaSourceEngine.reload_() during a codec switch after a refused
        // rendition group or append failure) before resuming playback itself.
        // Deferring AbortError to untilAudible lets Shaka finish the switch
        // while critical errors, supersession, and stalls still settle promptly.
        const audible = window.__parachordWidevine.untilAudible();
        const started = audioRef.current.play();
        try {
          await awaitAudibleStart(started, audible, {
            abortTimeoutMs: PRE_PLAY_STALL_TIMEOUT_MS,
            isSuperseded: () => playbackGenerationRef.current !== thisGeneration
          });
        } catch (startErr) {
          // Tear down this play's Widevine session before propagating so a
          // slow Shaka recovery (e.g. after an AbortError stall timeout)
          // cannot resume audio behind a failed UI. Token-gated so a stale
          // failure can never cancel a newer play.
          if (window.__parachordWidevine && widevinePlayToken != null && (!startErr || startErr.reason !== 'superseded')) {
            await window.__parachordWidevine.stop({ token: widevinePlayToken }).catch(() => {});
          }
          throw startErr;
        }
      };

      try {
        await startWidevine();
      } catch (error) {
        // Sign-in prompts are the resolver's UX (the .axe's old play path did
        // prompt-then-retry-once — mirrored here so the widevine branch keeps
        // that contract).
        // Superseded — or a generation that already moved — is not a failure.
        // autoSkipIfAdvancing does not generation-check, so a 7000 from a
        // skipped load used to skip the track the user just picked.
        if ((error && error.reason === 'superseded') || playbackGenerationRef.current !== thisGeneration) {
          setTrackLoading(false);
          return;
        }
        if (handlePlanRefusal(error, resolverId, streamLabel)) return;
        // Not signed in: prompt for the plug-in that refused, then retry
        // once. Routed by the registry (#1523): app.js's
        // promptPluginSignIn asks the plug-in that's playing, only if it is
        // on the status surface with a signIn method, and runs that
        // plug-in's sign-in (Amazon's carries the consent dialog and the
        // hiccup rule). One plug-in's not-signed-in never opens another's
        // sign-in window.
        if (error && error.reason === 'not-signed-in' && typeof window.__parachordPromptPluginSignIn === 'function'
          && window.__parachordPromptPluginSignIn.canPrompt(resolverId)) {
          // reason is what #1172's quiet-retry keys on. explicit skips the
          // radio/hidden gates; forcePrompt is NOT set, so live cookies
          // retry once instead of opening the sign-in window. A track with
          // another source asks nothing (ask: false): it plays from that one
          // (#1624), and the question is only for a track this plug-in alone
          // can play.
          const hasOtherSource = otherPlayableSources(resolverId).length > 0;
          const ok = await window.__parachordPromptPluginSignIn(resolverId, { explicit: true, reason: error.reason, ask: !hasOtherSource });
          if (playbackGenerationRef.current !== thisGeneration) {
            setTrackLoading(false);
            return;
          }
          if (!ok && hasOtherSource && playPastSignedOut(resolverId)) return;
          if (ok) {
            try {
              await startWidevine();
            } catch (retryError) {
              if ((retryError && retryError.reason === 'superseded') || playbackGenerationRef.current !== thisGeneration) {
                setTrackLoading(false);
                return;
              }
              // Signed in, but to an account whose plan doesn't play.
              if (handlePlanRefusal(retryError, resolverId, streamLabel)) return;
              // The quiet retry (a hiccup) was refused again: the next source.
              if (retryError && retryError.reason === 'not-signed-in' && hasOtherSource
                && playPastSignedOut(resolverId)) return;
              if (playFallbackSource(resolverId, streamLabel, retryError && retryError.message)) return;
              console.error(`❌ ${streamLabel} retry after sign-in failed:`, retryError);
              if (autoSkipIfAdvancing(`${streamLabel} playback: ${retryError.message}`)) return;
              setTrackLoading(false);
              showConfirmDialog({
                type: 'error',
                title: 'Playback error',
                message: `Failed to play this ${streamLabel} track: ` + retryError.message
              });
              return;
            }
          } else {
            // Sign-in closed without signing in: Play asks again.
            setTrackLoading(false);
            holdFailedTrack();
            return;
          }
        } else {
          // The DRM stream didn't start (a licence refused, a load that
          // failed). A plug-in with a plain stream for this track plays that
          // instead (#1612); past the plan refusal and the sign-in prompt
          // above, so never for a track the account can't play. Skip when the
          // manifest budget expired (a timed-out manifest usually means
          // WebSession is still busy, so calling getStreamUrl() would queue
          // /my/purchases behind it and add 15+ s of dead air before falling
          // back to another service).
          if (typeof resolver.getStreamUrl === 'function') {
            if (error && error.budgetExpired === true) {
              console.warn(`🔐 ${streamLabel}: manifest timed out; skipping plain stream fallback`);
            } else {
              console.warn(`🔐 ${streamLabel}: the DRM stream didn't start (${error && error.message}); trying its plain stream`);
              await stopWidevineIfActive();
              if (playbackGenerationRef.current !== thisGeneration) {
                setTrackLoading(false);
                return;
              }
              drmFallback = true;
              break widevinePath;
            }
          }
          if (playFallbackSource(resolverId, streamLabel, error && error.message)) return;
          console.error(`❌ ${streamLabel} playback error:`, error);
          await endFallbackChain(resolverId, `${streamLabel} playback: ${error && error.message}`, PLAY_START_FAILED_MESSAGE);
          return;
        }
      }

      // Check if another play request superseded this one while loading —
      // and tear the engine down so a late Shaka load cannot keep playing
      // behind the newer track (in-flight plays are token-invalidated).
      if (playbackGenerationRef.current !== thisGeneration) {
        console.log('⏹️ Playback request superseded during Widevine load, aborting');
        // A null token is unconditional and cancels the newer play. Only
        // tear down a play that actually started (it returned a token).
        if (window.__parachordWidevine && widevinePlayToken != null) {
          await window.__parachordWidevine.stop({ token: widevinePlayToken }).catch(() => {});
        }
        return;
      }

      const duration = sourceToPlay.duration || trackOrSource.duration || 0;
      const trackToSet = trackOrSource.sources ? {
        ...sourceToPlay,
        ...mbidIdentity(trackOrSource),
        id: trackOrSource.id,
        artist: trackOrSource.artist,
        title: trackOrSource.title,
        album: trackOrSource.album,
        albumArtist: trackOrSource.albumArtist,
        duration: duration,
        albumArt: getCachedAlbumArt(trackOrSource.artist, trackOrSource.album) || sourceToPlay.albumArt || trackOrSource.albumArt,
        sources: currentTrackSourcesForFallback(),
        _playbackContext: trackOrSource._playbackContext,
        _activeResolver: resolverId
      } : { ...sourceToPlay, duration: duration, _playbackContext: trackOrSource._playbackContext, _activeResolver: resolverId };

      setCurrentTrack(trackToSet);
      setIsPlaying(true);
      setProgress(startAt);
      startedAtPosition();
      setTrackLoading(false);
      streamingPlaybackActiveRef.current = false;
      setBrowserPlaybackActive(false);
      setIsExternalPlayback(false);
      trackNeedsExplicitStart.current = false;
      playedSinceWrapRef.current = true; // a track played: repeat all may wrap (#1319)

      console.log(`✅ ${streamLabel} playing via Widevine (shared element)`);

      // Attach the initial stream-quality record (codec/rate/channels from the
      // active variant; ABR changes refresh it through the variant listener).
      const attachStreamQuality = () => {
        try {
          const facts = window.__parachordWidevine.currentVariantFacts();
          if (facts && facts.bitrate) {
            setCurrentTrack(prev => {
              if (!prev || prev.id !== trackToSet.id) return prev;
              const existing = prev.sources?.[resolverId]?.streamQuality;
              if (!window.isStreamQualityChange(existing, facts)) return prev;
              return {
                ...prev,
                sources: {
                  ...(prev.sources || {}),
                  [resolverId]: {
                    ...(prev.sources?.[resolverId] || {}),
                    streamQuality: facts
                  }
                }
              };
            });
          }
        } catch { /* quality facts are best-effort */ }
      };
      attachStreamQuality();
      if (window.__parachordWidevineSetVariantListener) {
        window.__parachordWidevineSetVariantListener(attachStreamQuality);
      }

      // Notify scrobble manager of track start
      if (window.scrobbleManager) {
        window.scrobbleManager.onTrackStart(trackToSet, scrobbleStart);
      }
      return;
    }

    // HTML5 stream resolvers (capabilities.html5Stream: Subsonic, Plex, or any
    // self-hosted server): the .axe's getStreamUrl builds a direct stream URL
    // from the saved config (never from the track) and the shared element
    // fetches it cross-origin with Range support. The host does not name them.
    if (drmFallback || isHtml5StreamResolver(resolverId)) {
      const streamLabel = resolver.name || resolverId;
      console.log(`📡 Playing ${streamLabel} track${drmFallback ? ' (its plain stream)' : ''}:`, sourceToPlay.title);

      // Stop Spotify polling when switching to Subsonic playback
      if (playbackPollerRef.current) {
        clearInterval(playbackPollerRef.current);
        playbackPollerRef.current = null;
      }
      if (pollingRecoveryRef.current) {
        clearInterval(pollingRecoveryRef.current);
        pollingRecoveryRef.current = null;
      }
      if (window.electron?.spotify?.polling) {
        window.electron.spotify.polling.stop();
      }

      // Stop Apple Music preview audio if playing
      if (window._appleMusicPreviewAudio) {
        window._appleMusicPreviewAudio.pause();
        window._appleMusicPreviewAudio.currentTime = 0;
      }

      // Stop native MusicKit if playing
      if (window.electron?.musicKit?.pause) {
        window.electron.musicKit.pause().catch(() => {});
      }

      // Pause Spotify if it's playing
      if (spotifyToken && streamingPlaybackActiveRef.current) {
        console.log('⏹️ Pausing Spotify for Subsonic playback');
        try {
          await fetch('https://api.spotify.com/v1/me/player/pause', {
            method: 'PUT',
            headers: { 'Authorization': `Bearer ${spotifyToken}` }
          });
        } catch (e) {
          console.log('Could not pause Spotify:', e.message);
        }
      }

      const config = await getResolverConfig(resolverId);
      let streamUrl = null;
      try {
        streamUrl = resolver.getStreamUrl
          ? await resolver.getStreamUrl(sourceToPlay, config)
          : null;
      } catch (e) {
        console.warn(`📡 ${streamLabel} getStreamUrl failed:`, e?.message || e);
      }
      // A baked stream URL is a replayable token. Never use one, and drop any
      // an older Subsonic resolve stored on this track before it is saved
      // again (a no-op for every other resolver's records).
      dropSubsonicSecrets(sourceToPlay);
      dropSubsonicSecrets(trackOrSource);
      if (trackOrSource.sources) dropSubsonicSecrets(trackOrSource.sources.subsonic);

      // Check if another play request superseded this one while building the URL
      if (playbackGenerationRef.current !== thisGeneration) {
        console.log('⏹️ Playback request superseded during Subsonic URL build, aborting');
        return;
      }

      if (!streamUrl && drmFallback) {
        // No plain stream for this track either: fall back to another playable
        // source if one exists, otherwise surface the DRM failure message.
        if (playFallbackSource(resolverId, streamLabel, 'no DRM or plain stream')) return;
        console.error(`❌ ${streamLabel}: no plain stream for this track`);
        await endFallbackChain(resolverId, `${streamLabel} playback: no DRM or plain stream`, PLAY_START_FAILED_MESSAGE);
        return;
      }
      if (!streamUrl) {
        console.error(`❌ No ${streamLabel} stream URL available`);
        if (autoSkipIfAdvancing(`${streamLabel}: no stream URL (check its settings in Settings › Plug-Ins)`)) return;
        setTrackLoading(false);
        showConfirmDialog({
          type: 'error',
          title: `${streamLabel} Not Configured`,
          message: `Could not get a stream URL from ${streamLabel}. Check its settings in Settings › Plug-Ins (server reachable, signed in, library selected) and try again.`
        });
        return;
      }

      // Ask the server what it will send before the element does
      // (lib/stream-url-probe.js): a saved source the server no longer has
      // answers 200 with an error document, and the element reports that as a
      // failure a moment later — a play that visibly fails, then re-resolves
      // and starts again. Re-resolving here means the dead id never reaches the
      // player at all. A request that cannot complete (offline, CORS, a HEAD the
      // server refuses, a slow server) is NOT a verdict: the URL plays as it
      // always did and the element decides.
      if (!drmFallback && streamUrl) {
        const verdict = await streamUrlVerdict(typeof fetch === 'function' ? fetch : null, streamUrl);
        if (playbackGenerationRef.current !== thisGeneration) {
          console.log('⏹️ Playback request superseded during the stream check, aborting');
          return;
        }
        // A gateway's 502/503/504 (#1810): the server can't be reached, which
        // is no reason to ask the plug-in again. The next source plays.
        if (verdict === 'unreachable') {
          console.warn(`📡 ${streamLabel}: the server can't be reached (a gateway error); trying the next source`);
          if (playFallbackSource(resolverId, streamLabel, 'the server can’t be reached')) return;
          await endFallbackChain(resolverId, `${streamLabel} playback: the server can't be reached`, unreachableStreamServerMessage(streamLabel));
          return;
        }
        if (verdict === 'gone') {
          console.log(`📡 ${streamLabel}: the saved source isn't there any more, asking again before playing`);
          const fresh = await reResolveStreamSource(resolverId, trackOrSource);
          if (playbackGenerationRef.current !== thisGeneration) {
            console.log('⏹️ Playback request superseded while re-resolving, aborting');
            return;
          }
          if (fresh) {
            sourceToPlay = fresh;
            trackOrSource = { ...trackOrSource, sources: { ...(trackOrSource.sources || {}), [resolverId]: fresh } };
            let freshUrl = null;
            try {
              freshUrl = resolver.getStreamUrl ? await resolver.getStreamUrl(fresh, config) : null;
            } catch (e) {
              console.warn(`📡 ${streamLabel} getStreamUrl (fresh source) failed:`, e?.message || e);
            }
            if (freshUrl) {
              streamUrl = freshUrl;
              console.log(`📡 ${streamLabel}: playing the source it names now`);
            } else {
              // The plug-in named a source but cannot build a URL for it now
              // (the server left the library selection, the config lost a
              // field). The URL just proved dead must not be played: take
              // another source, or say so the way the no-URL path does.
              streamUrl = null;
              if (playFallbackSource(resolverId, streamLabel, 'no stream URL for the fresh source')) return;
              setTrackLoading(false);
              showConfirmDialog({
                type: 'error',
                title: `${streamLabel} Not Configured`,
                message: `Could not get a stream URL from ${streamLabel} for this track. Check its settings in Settings › Plug-Ins (server reachable, signed in, library selected) and try again.`
              });
              return;
            }
          } else {
            // Nothing new: the source is gone for good (#1775). The URL just
            // judged gone is never played. It is a refused source: the track
            // plays from its next source by the user's order, with no notice
            // (they never picked this one). With none, an advance skips it and
            // anything else stops on it and says why. The attempt is marked so
            // nothing asks this plug-in again for the track this session.
            const askedKey = staleSourceAttemptKey(trackOrSource, resolverId);
            if (askedKey) staleSourceRecoveryRef.current.add(askedKey);
            if (playFallbackSource(resolverId, streamLabel, 'the saved source is gone', { quiet: true })) return;
            await endFallbackChain(resolverId, `${streamLabel} playback: the saved source is gone`, staleStreamSourceMessage(streamLabel));
            return;
          }
        }
      }

      // This play owns the loading state now; a re-ask left in flight by a
      // superseded play must not keep it (or hold it back).
      staleStreamReAskRef.current = false;

      try {
        // Tag which stream resolver owns the element: both play http(s) URLs,
        // so the element's src alone cannot tell them apart for error dialogs.
        ensureSharedAudioElement({ ...trackOrSource, _streamOwner: resolverId });
        audioRef.current.src = streamUrl;
        const volumeToApply = isMutedRef.current ? 0 : volumeRef.current;
        const effectiveVolume = getEffectiveVolume(volumeToApply, resolverId, sourceToPlay.id || trackOrSource.id);
        audioRef.current.volume = effectiveVolume / 100;
        console.log(`🔊 Applied ${streamLabel} volume: ${volumeToApply}% -> ${effectiveVolume.toFixed(1)}%${isMutedRef.current ? ' [MUTED]' : ''}`);

        streamStartedRef.current = false;
        audioRef.current.load();
        // Before metadata, this sets where playback starts.
        if (startAt > 0) audioRef.current.currentTime = startAt;

        // A server that takes the connection and sends nothing would leave
        // play() pending for as long as Chromium waits (#1810): past
        // PRE_PLAY_STALL_TIMEOUT_MS it is a server that can't be reached, as
        // on mobile, and the next source plays.
        const start = await startsWithin(audioRef.current.play(), PRE_PLAY_STALL_TIMEOUT_MS);

        // Check if another play request superseded this one while the stream was starting
        if (playbackGenerationRef.current !== thisGeneration) {
          console.log('⏹️ Playback request superseded during Subsonic start, aborting');
          return;
        }
        if (start === 'stalled') {
          console.warn(`📡 ${streamLabel}: no audio after ${PRE_PLAY_STALL_TIMEOUT_MS / 1000} s; the server can't be reached`);
          abortStalledElement();
          if (playFallbackSource(resolverId, streamLabel, 'no audio in time')) return;
          await endFallbackChain(resolverId, `${streamLabel} playback: no audio in time`, unreachableStreamServerMessage(streamLabel));
          return;
        }

        const duration = sourceToPlay.duration || trackOrSource.duration || 0;
        const trackToSet = trackOrSource.sources ? {
          ...sourceToPlay,
          ...mbidIdentity(trackOrSource),
          id: trackOrSource.id,
          artist: trackOrSource.artist,
          title: trackOrSource.title,
          album: trackOrSource.album,
          albumArtist: trackOrSource.albumArtist,
          duration: duration,
          albumArt: getCachedAlbumArt(trackOrSource.artist, trackOrSource.album) || sourceToPlay.albumArt || trackOrSource.albumArt,
          sources: currentTrackSourcesForFallback(),
          _playbackContext: trackOrSource._playbackContext,
          _activeResolver: resolverId
        } : { ...sourceToPlay, duration: duration, _playbackContext: trackOrSource._playbackContext, _activeResolver: resolverId };

        setCurrentTrack(trackToSet);
        setIsPlaying(true);
        setProgress(startAt);
        startedAtPosition();
        setTrackLoading(false);
        streamingPlaybackActiveRef.current = false;
        setBrowserPlaybackActive(false);
        setIsExternalPlayback(false);
        trackNeedsExplicitStart.current = false;
        playedSinceWrapRef.current = true; // a track played: repeat all may wrap (#1319)

        console.log(`✅ ${streamLabel} playing via HTML5 Audio`);

        // Notify scrobble manager of track start
        if (window.scrobbleManager) {
          window.scrobbleManager.onTrackStart(trackToSet, scrobbleStart);
        }
      } catch (error) {
        console.error(`❌ ${streamLabel} playback error:`, error);
        // A failed load rejects play() AND fires the element's 'error' event.
        // The error listener owns that UX for html5Stream resolvers (auto-skip
        // in advance contexts, dialog otherwise) — don't double-handle it here.
        // Widevine drmFallback isn't an html5Stream owner in the listener, so it
        // continues to playFallbackSource / error UI here.
        if (audioRef.current?.error && !drmFallback) {
          // A dead source's re-ask is already in flight: the playbar keeps
          // loading until it either replays or stops on the track itself.
          if (!staleStreamReAskRef.current) setTrackLoading(false);
          return;
        }
        if (playFallbackSource(resolverId, streamLabel, error && error.message)) return;
        await endFallbackChain(resolverId, `${streamLabel} playback: ${error && error.message}`, PLAY_START_FAILED_MESSAGE);
      }
      return;
    }

    // Check if resolver can stream
    if (!resolver.capabilities.stream) {
      // For non-streaming resolvers (YouTube), show prompt first
      console.log('🌐 External browser track detected, showing prompt...');
      streamingPlaybackActiveRef.current = false; // Allow browser events for external playback

      // Stop all local audio sources before switching to browser playback
      stopAllLocalAudio();

      // Stop MusicKit when switching to external browser playback
      if (window.electron?.musicKit?.pause) {
        window.electron.musicKit.pause().catch(() => {});
      }
      if (window.getMusicKitWeb) {
        try {
          const musicKitWeb = window.getMusicKitWeb();
          if (musicKitWeb?.stop) {
            musicKitWeb.stop().catch(() => {});
          }
        } catch (_e) {
          // Ignore errors
        }
      }

      // Stop Spotify polling when switching to external browser playback
      if (playbackPollerRef.current) {
        console.log('⏹️ Stopping Spotify polling for external browser playback');
        clearInterval(playbackPollerRef.current);
        playbackPollerRef.current = null;
      }
      if (pollingRecoveryRef.current) {
        clearInterval(pollingRecoveryRef.current);
        pollingRecoveryRef.current = null;
      }
      // Also stop main process polling
      if (window.electron?.spotify?.polling) {
        window.electron.spotify.polling.stop();
      }
      // CRITICAL: Update currentTrack BEFORE showing prompt so handleNext() can find it in queue
      // Merge source with original track, explicitly preserving queue-essential properties
      const trackToSet = trackOrSource.sources ?
        {
          ...sourceToPlay,
          ...mbidIdentity(trackOrSource),
          id: trackOrSource.id,  // MUST preserve queue ID
          artist: trackOrSource.artist,
          title: trackOrSource.title,
          album: trackOrSource.album,
          albumArtist: trackOrSource.albumArtist,
          duration: playbackDurationSeconds(sourceToPlay, trackOrSource),
          albumArt: getCachedAlbumArt(trackOrSource.artist, trackOrSource.album) || sourceToPlay.albumArt || trackOrSource.albumArt,
          sources: currentTrackSourcesForFallback(),
          _playbackContext: trackOrSource._playbackContext, // Preserve playback context
          _activeResolver: resolverId // Track which resolver is actually playing
        } :
        { ...sourceToPlay, duration: playbackDurationSeconds(sourceToPlay, trackOrSource), _playbackContext: trackOrSource._playbackContext, _activeResolver: resolverId };
      console.log(`🔍 trackToSet.id="${trackToSet.id}", trackOrSource.id="${trackOrSource.id}", sourceToPlay.id="${sourceToPlay.id}"`);
      setCurrentTrack(trackToSet);
      setTrackLoading(false); // Clear loading state when showing prompt
      // Clear explicit start flag since we're playing a new track
      trackNeedsExplicitStart.current = false;
      showExternalTrackPromptUI(trackToSet, resolverId);
      return; // Don't play yet, wait for user confirmation
    }

    // Use resolver's play method
    try {
      // Stop all local audio sources before switching to streaming resolver
      // This is a second safety check in case audio wasn't stopped earlier
      stopAllLocalAudio();

      // Stop MusicKit when switching to a non-Apple-Music streaming resolver
      // We do this explicitly here (not in stopAllLocalAudio) to avoid race conditions
      // when playing Apple Music tracks
      if (resolverId !== 'applemusic') {
        if (window.electron?.musicKit?.pause) {
          window.electron.musicKit.pause().catch(() => {});
        }
        if (window.getMusicKitWeb) {
          try {
            const musicKitWeb = window.getMusicKitWeb();
            if (musicKitWeb?.stop) {
              musicKitWeb.stop().catch(() => {});
            }
          } catch (_e) {
            // Ignore errors
          }
        }
      }

      const config = await getResolverConfig(resolverId);
      console.log(`▶️ Using ${resolver.name} to play track...`);

      if (resolverId === 'spotify') spotifyPlaySentRef.current = true;
      // A plugin that can start mid-track reads _startAt and, once playback
      // started there, sets _startedAt on this same object (play returns only
      // success). One that doesn't starts at 0:00 and the resume effect seeks.
      const playSource = startAt > 0 ? { ...sourceToPlay, _startAt: startAt } : sourceToPlay;
      const success = await resolver.play(playSource, config);
      const startedThere = startAt > 0 && playSource._startedAt === startAt;

      // Check if another play request superseded this one during play
      if (playbackGenerationRef.current !== thisGeneration) {
        console.log('⏹️ Playback request superseded during resolver.play(), aborting');
        // If we just started playback on a resolver, we need to stop it
        if (success && resolver.capabilities.stream) {
          if (resolverId === 'spotify' && spotifyToken) {
            fetch('https://api.spotify.com/v1/me/player/pause', {
              method: 'PUT',
              headers: { 'Authorization': `Bearer ${spotifyToken}` }
            }).catch(() => {});
          } else if (resolverId === 'applemusic' && window.electron?.musicKit) {
            window.electron.musicKit.pause().catch(() => {});
          }
        }
        return;
      }

      if (success) {
        console.log(`✅ Playing on ${resolver.name}`);

        // Apply normalized volume for Spotify (respect mute state)
        if (resolverId === 'spotify') {
          const trackId = sourceToPlay.id || trackOrSource.id;
          const volumeToApply = isMutedRef.current ? 0 : volumeRef.current;
          const effectiveVolume = getEffectiveVolume(volumeToApply, 'spotify', trackId);
          console.log(`🔊 Applied Spotify volume: ${volumeToApply}% -> ${effectiveVolume.toFixed(1)}% (offset: ${resolverVolumeOffsets.spotify || 0}dB)${isMutedRef.current ? ' [MUTED]' : ''}`);
          setSpotifyVolume(volumeToApply, !isMutedRef.current); // Apply with normalization only if not muted
        }

        // Apply volume for Apple Music preview audio (native MusicKit uses system volume)
        if (resolverId === 'applemusic') {
          const volumeToApply = isMutedRef.current ? 0 : volumeRef.current;
          const trackId = sourceToPlay.id || trackOrSource.id;
          const effectiveVolume = getEffectiveVolume(volumeToApply, 'applemusic', trackId);
          if (window._appleMusicPreviewAudio) {
            window._appleMusicPreviewAudio.volume = effectiveVolume / 100;
          }
        }

        // Reset browser playback state when playing via streaming resolver (Spotify, etc.)
        // This ensures we don't show "Playing in browser" for Spotify Connect playback
        if (resolver.capabilities.stream) {
          streamingPlaybackActiveRef.current = true; // Mark streaming active to ignore browser events
          setBrowserPlaybackActive(false);
          setIsExternalPlayback(false);
        }

        // Merge source with original track, explicitly preserving queue-essential properties
        const trackToSet = trackOrSource.sources ?
          {
            ...sourceToPlay,
            ...mbidIdentity(trackOrSource),
            id: trackOrSource.id,  // MUST preserve queue ID
            artist: trackOrSource.artist,
            title: trackOrSource.title,
            album: trackOrSource.album,
            albumArtist: trackOrSource.albumArtist,
            duration: playbackDurationSeconds(sourceToPlay, trackOrSource),
            albumArt: getCachedAlbumArt(trackOrSource.artist, trackOrSource.album) || sourceToPlay.albumArt || trackOrSource.albumArt,
            sources: currentTrackSourcesForFallback(),
            _playbackContext: trackOrSource._playbackContext, // Preserve playback context
            _activeResolver: resolverId // Track which resolver is actually playing
          } :
          { ...sourceToPlay, duration: playbackDurationSeconds(sourceToPlay, trackOrSource), _playbackContext: trackOrSource._playbackContext, _activeResolver: resolverId };
        setCurrentTrack(trackToSet);
        setIsPlaying(true);
        setProgress(startedThere ? startAt : 0);
        if (startedThere) startedAtPosition();
        setTrackLoading(false); // Clear loading state on success
        // Clear explicit start flag since we're playing a new track
        trackNeedsExplicitStart.current = false;
        playedSinceWrapRef.current = true; // a track played: repeat all may wrap (#1319)
        // Reset baseline for smooth progress interpolation
        spotifyProgressBaselineRef.current = { progress: startedThere ? startAt : 0, timestamp: Date.now(), isPlaying: true };
        // Reset Amazon Music interpolation baseline as well (resolverId !== 'spotify'
        // never reaches this line — spotify branch only; kept for symmetry below)

        // Notify scrobble manager of track start
        if (window.scrobbleManager) {
          window.scrobbleManager.onTrackStart(trackToSet, scrobbleStart);
        }

        if (audioContext) {
          setStartTime(audioContext.currentTime);
        }

      }

      // Start auto-advance polling for streaming tracks
      if (resolver.capabilities.stream && success) {
        startAutoAdvancePolling(resolverId, { ...sourceToPlay, duration: playbackDurationSeconds(sourceToPlay, trackOrSource) }, config);
      }

      if (!success) {
        setTrackLoading(false); // Clear loading state on failure
        console.error(`❌ ${resolver.name} playback failed`);
        // Offline: no retry, no "not available on Apple Music" fallback, no
        // forced re-resolve; stop on the track (#1297).
        if (stopIfOffline({ needsNetwork: !resolver.capabilities?.local })) return;

        // For Spotify, retry once after a short delay (device may need to wake up)
        if (resolverId === 'spotify' && !sourceToPlay._spotifyRetried) {
          console.log('🔄 Spotify playback failed, retrying in 2 seconds...');
          await new Promise(resolve => setTimeout(resolve, 2000));

          // Check if superseded during retry delay
          if (playbackGenerationRef.current !== thisGeneration) {
            console.log('⏹️ Playback request superseded during Spotify retry delay, aborting');
            return;
          }

          // Mark as retried to prevent infinite loop
          const retrySource = { ...sourceToPlay, _spotifyRetried: true };
          const _retryTrack = trackOrSource.sources ? {
            ...trackOrSource,
            sources: { ...trackOrSource.sources, spotify: retrySource }
          } : retrySource;

          console.log('🔄 Retrying Spotify playback with fresh token...');
          // Clear config cache and get a fresh token for the retry
          delete resolverConfigCache.current['spotify'];
          const freshConfig = await getResolverConfig(resolverId);
          const retrySuccess = await resolver.play(retrySource, freshConfig);

          // Check if superseded during retry play
          if (playbackGenerationRef.current !== thisGeneration) {
            console.log('⏹️ Playback request superseded during Spotify retry, aborting');
            if (retrySuccess && spotifyToken) {
              fetch('https://api.spotify.com/v1/me/player/pause', {
                method: 'PUT',
                headers: { 'Authorization': `Bearer ${spotifyToken}` }
              }).catch(() => {});
            }
            return;
          }

          if (retrySuccess) {
            console.log('✅ Spotify retry successful');
            streamingPlaybackActiveRef.current = true;
            setBrowserPlaybackActive(false);
            setIsExternalPlayback(false);

            const trackToSet = trackOrSource.sources ? {
              ...sourceToPlay,
              ...mbidIdentity(trackOrSource),
              id: trackOrSource.id,
              artist: trackOrSource.artist,
              title: trackOrSource.title,
              album: trackOrSource.album,
              albumArtist: trackOrSource.albumArtist,
              duration: playbackDurationSeconds(sourceToPlay, trackOrSource),
              sources: currentTrackSourcesForFallback(),
              _playbackContext: trackOrSource._playbackContext, // Preserve playback context
              _activeResolver: resolverId // Track which resolver is actually playing
            } : { ...sourceToPlay, duration: playbackDurationSeconds(sourceToPlay, trackOrSource), _playbackContext: trackOrSource._playbackContext, _activeResolver: resolverId };
            setCurrentTrack(trackToSet);
            setIsPlaying(true);
            setProgress(0);
            trackNeedsExplicitStart.current = false;
            playedSinceWrapRef.current = true; // a track played: repeat all may wrap (#1319)
            // Reset baseline for smooth progress interpolation
            spotifyProgressBaselineRef.current = { progress: 0, timestamp: Date.now(), isPlaying: true };

            // Notify scrobble manager of track start
            if (window.scrobbleManager) {
              window.scrobbleManager.onTrackStart(trackToSet, scrobbleStart);
            }

            if (audioContext) {
              setStartTime(audioContext.currentTime);
            }
            startAutoAdvancePolling(resolverId, { ...sourceToPlay, duration: playbackDurationSeconds(sourceToPlay, trackOrSource) }, config);
            return; // Success on retry, don't fall through to re-resolve
          }
          console.error('❌ Spotify retry also failed');
          if (recoverFailedSwitch('Spotify retry failed')) return;

          // Spotify failed after retry - try to fall back to next best source
          if (trackOrSource.sources && Object.keys(trackOrSource.sources).filter(id => isPlayableSource(trackOrSource.sources[id])).length > 1) {
            // Use refs for current resolver settings
            const fallbackActiveResolvers = activeResolversRef.current;
            const fallbackResolverOrder = resolverOrderRef.current;
            const otherSources = Object.keys(trackOrSource.sources).filter(id => id !== 'spotify' && isPlayableSource(trackOrSource.sources[id]) && fallbackActiveResolvers.includes(id));

            if (otherSources.length > 0) {
              // Sort by resolver priority
              const sortedFallbacks = otherSources
                .map(resId => ({
                  resolverId: resId,
                  source: trackOrSource.sources[resId],
                  priority: fallbackResolverOrder.indexOf(resId)
                }))
                .sort((a, b) => a.priority - b.priority);

              const fallback = sortedFallbacks[0];
              const fallbackResolver = currentResolvers.find(r => r.id === fallback.resolverId);

              console.log(`🔄 Spotify unavailable, falling back to ${fallbackResolver?.name || fallback.resolverId}`);

              // Show toast with option to retry Spotify (e.g., after opening app)
              showToast(
                `Spotify device unavailable. Playing via ${fallbackResolver?.name || fallback.resolverId}.`,
                'info',
                {
                  label: 'Open Spotify',
                  onClick: wakeSpotifyApp
                }
              );

              // Create fallback track without spotify source to prevent loop
              const fallbackTrack = {
                ...trackOrSource,
                sources: Object.fromEntries(
                  Object.entries(trackOrSource.sources).filter(([id]) => id !== 'spotify')
                ),
                _spotifyFallback: true // Mark that we fell back from Spotify
              };

              // Play via the fallback source
              handlePlay(fallbackTrack);
              return;
            }
          }
        }

        // A Play from pick hands the playback back here: no fallback, no
        // re-resolve (#1607).
        if (recoverFailedSwitch(`${resolver.name} play() failed`)) return;

        // For Apple Music, fall back to next best source (track may not be available in region)
        if (resolverId === 'applemusic' && !trackOrSource._appleMusicFallback) {
          if (trackOrSource.sources && Object.keys(trackOrSource.sources).filter(id => isPlayableSource(trackOrSource.sources[id])).length > 1) {
            // Use refs for current resolver settings
            const fallbackActiveResolvers = activeResolversRef.current;
            const fallbackResolverOrder = resolverOrderRef.current;
            const otherSources = Object.keys(trackOrSource.sources).filter(id => id !== 'applemusic' && isPlayableSource(trackOrSource.sources[id]) && fallbackActiveResolvers.includes(id));

            if (otherSources.length > 0) {
              // Sort by resolver priority
              const sortedFallbacks = otherSources
                .map(resId => ({
                  resolverId: resId,
                  source: trackOrSource.sources[resId],
                  priority: fallbackResolverOrder.indexOf(resId)
                }))
                .sort((a, b) => a.priority - b.priority);

              const fallback = sortedFallbacks[0];
              const fallbackResolver = currentResolvers.find(r => r.id === fallback.resolverId);

              console.log(`🔄 Apple Music unavailable for this track, falling back to ${fallbackResolver?.name || fallback.resolverId}`);

              showToast(
                `Track not available on Apple Music. Playing via ${fallbackResolver?.name || fallback.resolverId}.`,
                'info'
              );

              // Create fallback track without applemusic source to prevent loop
              const fallbackTrack = {
                ...trackOrSource,
                sources: Object.fromEntries(
                  Object.entries(trackOrSource.sources).filter(([id]) => id !== 'applemusic')
                ),
                _appleMusicFallback: true // Mark that we fell back from Apple Music
              };

              // Play via the fallback source
              handlePlay(fallbackTrack);
              return;
            }
          }
        }

        // The track's next saved source by the user's order, then, with none
        // left, one look-up without the plug-ins that failed, playing what
        // that finds (#1810). It used to be looked up again with every
        // plug-in, and a "Track re-resolved, try playing it again" dialog
        // asked for another tap. The log still names the plug-in whose
        // play() refused.
        console.log(`🔄 ${resolver.name} couldn't play "${trackOrSource.title}"`);
        if (playFallbackSource(resolverId, resolver.name, 'play() refused')) return;
        await endFallbackChain(resolverId, `${resolver.name} play() failed`, PLAY_START_FAILED_MESSAGE);
      }
    } catch (error) {
      // A plugin refusing for the account's plan (plan-ineligible, see
      // docs/architecture/plugins.md): not an error to re-resolve. A
      // superseded play's refusal is dropped.
      if (error && error.reason === 'plan-ineligible') {
        if (playbackGenerationRef.current === thisGeneration) handlePlanRefusal(error, resolverId, resolver.name);
        return;
      }
      console.error(`❌ Error playing with ${resolver.name}:`, error);
      setTrackLoading(false); // Clear loading state on error
      if (stopIfOffline({ needsNetwork: !resolver.capabilities?.local })) return;
      if (recoverFailedSwitch(`${resolver.name}: ${error && error.message}`)) return;

      // The same end as a play() that refused (#1810): the track's next
      // saved source first, then one live re-resolve.
      if (playFallbackSource(resolverId, resolver.name, error && error.message)) return;
      setTrackLoading(true);
      await endFallbackChain(resolverId, `${resolver.name}: ${error && error.message}`, PLAY_START_FAILED_MESSAGE);
    }
  };

  // What moved the queue (#1319, for repeat): userInitiated is the playbar's
  // Next; trigger is 'ended' from the engines' end-of-track events,
  // 'unplayable' from the auto-skips, and 'next' (the default) from every
  // other caller: media keys, MPRIS, the DJ and MCP, links, the embed.
  const handleNext = async (userInitiated = false, { trigger = 'next' } = {}) => {
    // BROWSER PLAYBACK GUARD: Block handleNext while waiting for browser to connect
    // This prevents race conditions when opening external tracks (YouTube, Bandcamp, etc.)
    if (waitingForBrowserPlaybackRef.current) {
      console.log('⏳ handleNext() blocked - waiting for browser playback to connect');
      return;
    }

    // RE-ENTRANCY GUARD: Prevent multiple simultaneous handleNext() calls
    // This can happen when events fire in rapid succession (e.g., tab close + ended event)
    if (isAdvancingTrackRef.current) {
      console.log('⚠️ handleNext() already in progress, skipping duplicate call');
      return;
    }

    let advanceTrigger = userInitiated ? 'next' : trigger;

    // If user manually clicked next while listening along, end the session
    let listenAlongEnded = false;
    const listenAlongFriendNow = listenAlongFriendRef.current;
    if (userInitiated && listenAlongFriendNow) {
      console.log(`🎧 User skipped track - ending listen-along with ${listenAlongFriendNow.displayName}`);
      showToast(`Stopped listening along with ${listenAlongFriendNow.displayName}`);
      // Abort and cleanup pool context
      abortSchedulerContext('listen-along');
      setListenAlongFriend(null);
      listenAlongLastTrackRef.current = null;
      listenAlongPendingTrackRef.current = null;
      listenAlongUserPausedRef.current = false;
      setPlaybackContext(null);
      listenAlongEnded = true;
      // Fall through to play from queue
    }
    isAdvancingTrackRef.current = true;

    try {
      // FIRST: Clean up any active polling to prevent race conditions
      // This must happen BEFORE any async operations to prevent duplicate handleNext calls
      if (playbackPollerRef.current) {
        clearInterval(playbackPollerRef.current);
        playbackPollerRef.current = null;
      }
      if (pollingRecoveryRef.current) {
        clearInterval(pollingRecoveryRef.current);
        pollingRecoveryRef.current = null;
      }
      // Also stop main process polling (both Spotify and Apple Music)
      if (window.electron?.spotify?.polling) {
        window.electron.spotify.polling.stop();
      }
      if (window.electron?.musicKit?.polling) {
        window.electron.musicKit.polling.stop().catch(() => {});
      }
      stopWidevineIfActive('⏹️ Stopping the native player before next track');

      // Stop all local audio sources (HTML5 Audio for local files/SoundCloud)
      // Always stop regardless of paused state to handle edge cases and prevent overlap
      stopAllLocalAudio();

      // Notify scrobble manager that current track is ending
      if (window.scrobbleManager) {
        window.scrobbleManager.onTrackEnd();
      }

      // ALWAYS stop all streaming playback sources unconditionally to prevent overlap
      // This handles race conditions during async track loading

      // Pause Spotify only if Parachord's current playback is on it (see handlePlay)
      if (spotifyToken && (currentTrackRef.current?._activeResolver === 'spotify' || spotifyPlaySentRef.current)) {
        spotifyPlaySentRef.current = false;
        console.log('⏹️ Pausing Spotify before next track');
        fetch('https://api.spotify.com/v1/me/player/pause', {
          method: 'PUT',
          headers: { 'Authorization': `Bearer ${spotifyToken}` }
        }).catch(() => {}); // Silently ignore
      }

      // Always pause Apple Music native playback
      if (window.electron?.musicKit) {
        console.log('⏹️ Pausing Apple Music (native) before next track');
        window.electron.musicKit.pause().catch(() => {}); // Silently ignore
      }

      // Always pause Apple Music web playback (MusicKit JS)
      const musicKitWebNext = window.getMusicKitWeb ? window.getMusicKitWeb() : null;
      if (musicKitWebNext) {
        try {
          console.log('⏹️ Pausing Apple Music (web) before next track');
          musicKitWebNext.pause();
        } catch (_e) {} // Silently ignore
      }

      // Always stop Apple Music preview audio if it exists
      if (window._appleMusicPreviewAudio) {
        console.log('⏹️ Stopping Apple Music preview audio');
        window._appleMusicPreviewAudio.pause();
        window._appleMusicPreviewAudio.currentTime = 0;
      }

      // CRITICAL: Reset streaming playback flag when advancing tracks
      // This ensures browser extension events are not ignored when switching
      // from a streaming track (Spotify) to a browser track (YouTube/Bandcamp)
      streamingPlaybackActiveRef.current = false;

      // Stop browser extension playback if active (YouTube external browser)
      if (browserPlaybackActive && activeExtensionTabId) {
        console.log('⏹️ Stopping browser playback before next track');
        window.electron.extension.sendCommand({
          type: 'command',
          action: 'pause'
        });
        // Store the tab ID to close when next track connects
        pendingCloseTabIdRef.current = activeExtensionTabId;
        setBrowserPlaybackActive(false);
        setActiveExtensionTabId(null);
      }

      // Clean up external track timeouts
      if (externalTrackTimeoutRef.current) {
        clearTimeout(externalTrackTimeoutRef.current);
        externalTrackTimeoutRef.current = null;
      }
      if (externalTrackIntervalRef.current) {
        clearInterval(externalTrackIntervalRef.current);
        externalTrackIntervalRef.current = null;
      }
      setIsExternalPlayback(false);
      setShowExternalPrompt(false);
      setPendingExternalTrack(null);
      setPendingExternalResolverId(null);

      // LISTEN-ALONG DEFERRED END: Friend went offline while we were playing - now the song has finished
      const listenAlongEndingFriend = listenAlongEndAfterSongRef.current;
      if (listenAlongEndingFriend) {
        console.log(`🎧 Listen-along: Song finished, ending deferred listen-along session`);
        listenAlongEndAfterSongRef.current = null;
        setPlaybackContext(null);
        showToast(`${listenAlongEndingFriend} stopped listening`);
        advanceTrigger = leaveSessionTrigger(advanceTrigger);
        // Fall through to play from queue below
      }

      // LISTEN-ALONG MODE: Handle track progression when listening along with a friend
      // Skip this block if we already ended listen-along above (user clicked next)
      if (listenAlongFriendNow && !listenAlongEnded) {
        // Check if there's a pending track queued (friend moved ahead while we were still playing)
        const pendingTrack = listenAlongPendingTrackRef.current;
        if (pendingTrack) {
          console.log(`🎧 Listen-along: Playing pending track "${pendingTrack.title}"`);
          listenAlongPendingTrackRef.current = null;
          listenAlongLastTrackRef.current = {
            name: pendingTrack.title,
            artist: pendingTrack.artist
          };
          listenAlongLastPollTrackRef.current = null;
          listenAlongWaitingRef.current = null;
          handlePlay(pendingTrack);
          return;
        }

        // Check if friend's current track is the same as what we just finished
        // If so, they haven't moved on yet - end listen-along and go to queue.
        // "Current" is the last poll since our song started (#1319): the
        // friend object's cachedRecentTrack is the snapshot taken when the
        // session began, which never moves on.
        const friendTrack = listenAlongLastPollTrackRef.current;
        const lastTrack = listenAlongLastTrackRef.current;
        const friendStillOnSameTrack = friendTrack && lastTrack &&
          friendTrack.name === lastTrack.name &&
          friendTrack.artist === lastTrack.artist;

        if (friendStillOnSameTrack) {
          console.log(`🎧 Listen-along: Song ended but ${listenAlongFriendNow.displayName} hasn't moved on - ending listen-along`);
          showToast(`${listenAlongFriendNow.displayName} hasn't moved on - resuming your queue`);
          // Abort and cleanup pool context
          abortSchedulerContext('listen-along');
          setListenAlongFriend(null);
          listenAlongLastTrackRef.current = null;
          listenAlongPendingTrackRef.current = null;
          setPlaybackContext(null);
          advanceTrigger = leaveSessionTrigger(advanceTrigger);
          // Fall through to play from queue below
        } else {
          // We don't know where the friend is: wait for the next poll, which
          // decides (#1319, refreshPinnedFriends): another track plays, the
          // same one ends the session. Play does nothing meanwhile.
          console.log(`🎧 Listen-along active with ${listenAlongFriendNow.displayName} - waiting for their next track`);
          listenAlongWaitingRef.current = 'song-ended';
          setIsPlaying(false);
          return;
        }
      }

      // Always use our local queue for navigation
      // (Spotify doesn't know about our queue - tracks may resolve to different services)
      // Use refs to get current values (avoids stale closure when called from event handlers)
      const queue = currentQueueRef.current;
      const track = currentTrackRef.current;

      // Check if we're in spinoff mode - play from spinoff pool instead of queue
      // Use refs to avoid stale closure issues
      if (spinoffModeRef.current && spinoffTracksRef.current.length > 0) {
        const nextSimilar = spinoffTracksRef.current.shift();
        console.log(`🔀 Spinoff: playing next similar track "${nextSimilar.title}"`);

        // Trigger refill in background when pool is low and refillUrl is set (fire-and-forget).
        if (spinoffTracksRef.current.length < 3 && spinoffRefillUrlRef.current) {
          refillSpinoffPool().catch(err => console.warn('refill error:', err));
        }

        // Update pool visibility for resolution - next 5 tracks
        // Use track ID as key to avoid re-resolution when tracks shift
        const poolTracks = spinoffTracksRef.current.slice(0, 5).map((t) => ({
          key: t.id || `${t.artist}-${t.title}`,
          data: { track: t, artistName: t.artist || 'Unknown Artist' }
        }));
        updateSchedulerVisibility('spinoff', poolTracks);
        setSchedulerPlaybackIndex('spinoff', 0);

        // Preserve the track's existing _playbackContext when present. Pool
        // tracks from the protocol radio path (parachord://play/radio Mode C)
        // arrive with a full radioContext including refillUrl; the seed-mode
        // spinoff (Mode B / in-app right-click) tags tracks without
        // _playbackContext, so we synthesize one as a fallback. Don't blindly
        // rebuild — that drops refillUrl and any other context the radio
        // setup put there.
        const inheritedContext = nextSimilar._playbackContext || {
          type: 'spinoff',
          sourceTrack: spinoffSourceTrackRef.current,
        };
        handlePlay({
          ...nextSimilar,
          _offLap: true, // pool tracks aren't the queue's: repeat all never wraps them (#1319)
          sources: nextSimilar.sources || {}, // Ensure sources object exists for on-demand resolution
          _playbackContext: inheritedContext,
        });
        return;
      }

      // If spinoff mode but no tracks left, exit spinoff and continue with queue
      if (spinoffModeRef.current && spinoffTracksRef.current.length === 0) {
        console.log('🔀 Spinoff pool exhausted, returning to queue');
        exitSpinoff();
        advanceTrigger = leaveSessionTrigger(advanceTrigger);
      }

      // End of the queue (parachord#1319, the mobile apps' shared rule):
      // nothing left to play, so playback stops and the current track is
      // cleared. It goes to the play history first, so Previous brings it
      // back. (A Listen Along session waiting for the friend's next track
      // returned above and keeps its track: that isn't the end of the queue.)
      const endOfQueue = (why) => {
        console.log(`⏹️ ${why}: stopping and clearing the current track`);
        if (track) {
          playHistoryRef.current = pushPlayHistory(playHistoryRef.current, track);
          console.log(`📚 Added "${track.title}" to play history (${playHistoryRef.current.length} tracks)`);
        }
        setIsPlaying(false);
        isPlayingRef.current = false;
        setProgress(0);
        setPlaybackContext(null);
        setCurrentTrack(null);
        currentTrackRef.current = null;
      };

      console.log(`🔍 Queue navigation: currentTrack.id="${track?.id}", queueLength=${queue.length}`);

      // Queue represents upcoming tracks - current track is NOT in the queue
      // Find the first playable track in the queue
      const nextTrackIndex = queue.findIndex(t => t.status !== 'error');

      // Repeat and the end of the queue (#1319, the mobile apps' shared
      // rule, advanceAction in lib/playback-helpers.js).
      const action = advanceAction({
        trigger: advanceTrigger,
        repeatMode: repeatModeRef.current,
        hasNext: nextTrackIndex !== -1,
        hasCurrent: !!track,
        playedSinceWrap: playedSinceWrapRef.current
      });
      if (action === 'replay') {
        console.log(`🔂 Repeat one: playing "${track.title}" again`);
        handlePlay(track);
        return;
      }
      if (action === 'wrap') {
        const lap = repeatLap({ history: playHistoryRef.current, current: track, queue, shuffle: shuffleModeRef.current });
        if (!lap) {
          endOfQueue('Nothing in this queue to repeat');
          return;
        }
        console.log(`🔁 Repeat all: back to the start of the queue with "${lap.first.title}" (${lap.rest.length} more)`);
        playHistoryRef.current = [];
        playedSinceWrapRef.current = false;
        originalQueueRef.current = lap.originalOrder;
        setCurrentQueue(lap.rest);
        setPlaybackContext(lap.first._playbackContext || null);
        handlePlay(lap.first, { historyHandled: true });
        return;
      }
      if (action === 'stop') {
        endOfQueue(queue.length === 0 ? 'End of the queue' : 'No playable tracks left in the queue');
        return;
      }

      const nextTrack = queue[nextTrackIndex];

      // Push current track to history before moving to next (for "previous" navigation)
      if (track) {
        playHistoryRef.current = pushPlayHistory(playHistoryRef.current, track);
        console.log(`📚 Added "${track.title}" to play history (${playHistoryRef.current.length} tracks)`);
      }

      // Remove the track we're about to play from the queue
      const newQueue = queue.filter((_, index) => index !== nextTrackIndex);
      setCurrentQueue(newQueue);

      // Update playback context if the next track has a different context
      console.log(`🎯 Next track context:`, nextTrack._playbackContext);
      if (nextTrack._playbackContext) {
        setPlaybackContext(nextTrack._playbackContext);
        console.log(`🎯 Updated playback context to:`, nextTrack._playbackContext.type);
      }

      console.log(`➡️ Playing next track: "${nextTrack.title}", remaining queue: ${newQueue.length}`);
      handlePlay(nextTrack, { historyHandled: true });
    } finally {
      // Reset re-entrancy guard after a delay to allow state updates and async operations to complete
      // This prevents re-entry from race conditions (e.g., in-flight Spotify polls, browser events)
      setTimeout(() => {
        isAdvancingTrackRef.current = false;
      }, 500);
    }
  };

  const handlePrevious = async () => {
    // Use refs to get current values (avoids stale closure when called from event handlers)
    const track = currentTrackRef.current;

    // Restart, go back, or nothing (previousAction: more than 3 s in restarts;
    // with no current track — the end of the queue cleared it — Previous
    // brings back the last track played).
    const action = previousAction({
      hasCurrentTrack: !!track,
      positionSeconds: progressRef.current,
      historyLength: playHistoryRef.current.length
    });
    if (action === 'none') return;
    // A track that isn't loaded yet (#1319, as on mobile): restarting it moves
    // where Play will start back to the beginning, without starting it.
    if (action === 'restart' && trackNeedsExplicitStart.current && !isPlayingRef.current) {
      pendingStartPositionRef.current = null;
      setProgress(0);
      return;
    }

    // If user clicked previous while listening along, end the session
    const listenAlongFriendNow = listenAlongFriendRef.current;
    if (listenAlongFriendNow) {
      console.log(`🎧 User went back - ending listen-along with ${listenAlongFriendNow.displayName}`);
      showToast(`Stopped listening along with ${listenAlongFriendNow.displayName}`);
      // Abort and cleanup pool context
      abortSchedulerContext('listen-along');
      setListenAlongFriend(null);
      listenAlongLastTrackRef.current = null;
      listenAlongPendingTrackRef.current = null;
      setPlaybackContext(null);
    }

    // Clear deferred listen-along ending if user navigated manually
    if (listenAlongEndAfterSongRef.current) {
      listenAlongEndAfterSongRef.current = null;
      setPlaybackContext(null);
    }

    // Notify scrobble manager that current track is ending (none is, when the
    // end of the queue cleared it)
    if (track && window.scrobbleManager) {
      window.scrobbleManager.onTrackEnd();
    }

    // ALWAYS stop all streaming playback sources unconditionally to prevent overlap
    // This prevents race conditions where the streamingPlaybackActiveRef flag may be stale

    // Pause Spotify only if Parachord's current playback is on it (see handlePlay)
    if (spotifyToken && (currentTrackRef.current?._activeResolver === 'spotify' || spotifyPlaySentRef.current)) {
      spotifyPlaySentRef.current = false;
      console.log('⏹️ Pausing Spotify before previous track');
      fetch('https://api.spotify.com/v1/me/player/pause', {
        method: 'PUT',
        headers: { 'Authorization': `Bearer ${spotifyToken}` }
      }).catch(() => {}); // Silently ignore - may not be playing
    }

    // Always pause Apple Music native playback (macOS MusicKit)
    if (window.electron?.musicKit) {
      console.log('⏹️ Pausing Apple Music (native) before previous track');
      window.electron.musicKit.pause().catch(() => {}); // Silently ignore
    }

    // Always pause Apple Music web playback (MusicKit JS)
    const musicKitWebPrev = window.getMusicKitWeb ? window.getMusicKitWeb() : null;
    if (musicKitWebPrev) {
      try {
        console.log('⏹️ Pausing Apple Music (web) before previous track');
        musicKitWebPrev.pause();
      } catch (_e) {} // Silently ignore
    }

    // Always stop Apple Music preview audio if it exists
    if (window._appleMusicPreviewAudio) {
      console.log('⏹️ Stopping Apple Music preview audio');
      window._appleMusicPreviewAudio.pause();
      window._appleMusicPreviewAudio.currentTime = 0;
    }

    stopWidevineIfActive('⏹️ Stopping the native player before previous track');

    // CRITICAL: Reset streaming playback flag when changing tracks
    streamingPlaybackActiveRef.current = false;

    // Stop browser playback if active
    if (browserPlaybackActive && activeExtensionTabId) {
      console.log('⏹️ Stopping browser playback before restarting track');
      window.electron.extension.sendCommand({
        type: 'command',
        action: 'pause'
      });
      pendingCloseTabIdRef.current = activeExtensionTabId;
      setBrowserPlaybackActive(false);
      setActiveExtensionTabId(null);
    }

    // Clean up any active polling or timeouts
    if (playbackPollerRef.current) {
      clearInterval(playbackPollerRef.current);
      playbackPollerRef.current = null;
    }
    if (pollingRecoveryRef.current) {
      clearInterval(pollingRecoveryRef.current);
      pollingRecoveryRef.current = null;
    }
    // Also stop main process polling (both Spotify and Apple Music)
    if (window.electron?.spotify?.polling) {
      window.electron.spotify.polling.stop();
    }
    if (window.electron?.musicKit?.polling) {
      window.electron.musicKit.polling.stop().catch(() => {});
    }
    if (externalTrackTimeoutRef.current) {
      clearTimeout(externalTrackTimeoutRef.current);
      externalTrackTimeoutRef.current = null;
    }
    if (externalTrackIntervalRef.current) {
      clearInterval(externalTrackIntervalRef.current);
      externalTrackIntervalRef.current = null;
    }

    // Stop HTML5 Audio if playing (local files, SoundCloud)
    if (audioRef.current && !audioRef.current.paused) {
      console.log('⏹️ Stopping HTML5 audio before previous track');
      pauseSharedElementForSwitch(audioRef.current);
      audioRef.current.currentTime = 0;
    }
    setIsExternalPlayback(false);
    setShowExternalPrompt(false);
    setPendingExternalTrack(null);
    setPendingExternalResolverId(null);

    // Check if we have history to go back to
    const history = playHistoryRef.current;
    if (action === 'previous') {
      // Pop the previous track from history
      const previousTrack = history[history.length - 1];
      playHistoryRef.current = history.slice(0, -1);

      // Put current track at the front of the queue so it plays next after the previous track
      // This maintains proper playback order: previous -> current -> rest of queue
      if (track) {
        // Check if track is already in queue before inserting
        const queue = currentQueueRef.current;
        const isDuplicate = queue.some(t =>
          t.title === track.title && t.artist === track.artist
        );

        if (isDuplicate) {
          console.log(`⏭️ Track "${track.title}" already in queue, skipping duplicate`);
        } else {
          setCurrentQueue(prev => [track, ...prev]);
          console.log(`📥 Returned "${track.title}" to front of queue`);
          // Trigger insert animation
          setInsertedTrackId(track.id);
          setTimeout(() => setInsertedTrackId(null), 1000); // Clear after animation
        }
      }

      console.log(`⬅️ Going back to previous track: "${previousTrack.title}" (${playHistoryRef.current.length} tracks remaining in history)`);
      handlePlay(previousTrack, { historyHandled: true });
    } else {
      // Restart the current track: more than 3 s in, or nothing before it.
      console.log(`⬅️ Restarting the current track: "${track.title}"`);
      handlePlay(track);
    }
  };

  // MusicKit JS reports its own play and pause (playbackStateDidChange,
  // relayed by musickit-web.js as musickit-playback-state). Nothing listened,
  // so a MusicKit JS track resumed by its own controls left the button on
  // Play. The pause handlePlay sends on the way to another track is marked,
  // like the shared element's, so it doesn't flip the button in between.
  React.useEffect(() => {
    const onMusicKitState = (event) => {
      const state = event && event.detail ? event.detail.state : null;
      const playing = musicKitStatePlaying(state);
      if (playing === null) return;
      const musicKitWeb = window.getMusicKitWeb ? window.getMusicKitWeb() : null;
      const parachordStopped = !playing && !!(musicKitWeb && musicKitWeb.__parachordStopping);
      if (!playing && musicKitWeb) musicKitWeb.__parachordStopping = false;
      const track = currentTrackRef.current;
      const next = reconcileEnginePlayState({
        enginePlaying: playing,
        engineOwnsTrack: !!track && track._activeResolver === 'applemusic' && musicKitWebHoldsTrack(musicKitWeb && musicKitWeb.musicKit, track),
        isPlaying: isPlayingRef.current,
        parachordStopped,
      });
      if (next === null) return;
      console.log(`🍎 MusicKit JS ${playing ? 'started' : 'paused'} outside the play button; the playbar follows it`);
      isPlayingRef.current = next;
      setIsPlaying(next);
    };
    window.addEventListener('musickit-playback-state', onMusicKitState);
    return () => window.removeEventListener('musickit-playback-state', onMusicKitState);
  }, []);

  // The engines that play outside the renderer, the Spotify app and the
  // native Apple Music helper, can be resumed without Parachord: macOS sends a
  // media key to the app it considers Now Playing, which is that app while it
  // plays the track, and the Spotify app, a phone or Control Center resume it
  // too. Their pollers stop on pause, so nothing noticed and the button
  // stayed on Play. While paused on such a track, ask the engine every
  // EXTERNAL_RESUME_POLL_MS whether it is playing this track again; if it is,
  // the playbar plays and the end-of-track poller starts again.
  React.useEffect(() => {
    if (isPlaying || trackLoading || !currentTrack) return undefined;
    const resolverId = currentTrack._activeResolver;
    const watchSpotify = resolverId === 'spotify' && !!spotifyToken;
    const watchNative = resolverId === 'applemusic' && !!window.electron?.musicKit?.getPlaybackState;
    if (!watchSpotify && !watchNative) return undefined;
    let cancelled = false;
    const check = async () => {
      const track = currentTrackRef.current;
      if (cancelled || !track || isPlayingRef.current || resumePendingRef.current || trackNeedsExplicitStart.current) return;
      let playing = false;
      try {
        if (watchSpotify) {
          const response = await fetch('https://api.spotify.com/v1/me/player', {
            headers: { 'Authorization': `Bearer ${spotifyToken}` }
          });
          if (response.ok && response.status !== 204) playing = spotifyPlayingTrack(await response.json(), track);
        } else {
          const musicKitWeb = window.getMusicKitWeb ? window.getMusicKitWeb() : null;
          // MusicKit JS reports its own state (the listener above).
          if (musicKitWebHoldsTrack(musicKitWeb && musicKitWeb.musicKit, track)) return;
          playing = nativeAppleMusicPlaying(await window.electron.musicKit.getPlaybackState(), track);
        }
      } catch (_e) {
        return;
      }
      if (cancelled || !playing || isPlayingRef.current || !isSameTrack(currentTrackRef.current, track)) return;
      console.log(`🔄 ${watchSpotify ? 'Spotify' : 'Apple Music'} resumed "${track.title}" outside Parachord; the playbar follows it`);
      isPlayingRef.current = true;
      setIsPlaying(true);
      if (watchSpotify) {
        startAutoAdvancePolling('spotify', track, { token: spotifyToken });
      } else if (window.electron.musicKit.polling) {
        window.electron.musicKit.polling.start({
          songId: track.appleMusicId,
          trackTitle: track.title,
          trackArtist: track.artist,
          duration: track.duration || 0
        }).catch(() => {});
      }
    };
    const timer = setInterval(check, EXTERNAL_RESUME_POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [isPlaying, trackLoading, currentTrack?.id, currentTrack?._activeResolver, spotifyToken]);

  // A resume the engine refuses (Spotify answers 404 when its device went
  // idle during the pause, the native Apple Music helper has lost its queue,
  // the shared element's play() rejects) used to leave the button on Play
  // with nothing on screen, so it took a second click, which often went the
  // same way. The track starts again through handlePlay instead, where it
  // was: handlePlay wakes the device or picks the source again, and the
  // pending position starts it there (pendingStartAt), keeping the
  // scrobbler's record that this listen was already submitted. Not when a
  // newer play or a track change came first.
  const restartAfterRefusedResume = (track, generation, label) => {
    setResumePending(false);
    if (playbackGenerationRef.current !== generation) return;
    const shown = currentTrackRef.current;
    if (!shown || isPlayingRef.current || !isSameTrack(shown, track)) return;
    const trackKey = trackPositionKey(shown);
    const scrobbled = !!(trackKey && window.scrobbleManager?.hasScrobbled?.((t) => trackPositionKey(t) === trackKey));
    const pending = restartPositionForResume(shown, progressRef.current, scrobbled);
    if (pending && pendingStartPositionRef) pendingStartPositionRef.current = pending;
    console.log(`🔄 ${label} didn't resume; starting "${shown.title}" again where it was`);
    handlePlay(trackToHoldAfterFailure(shown) || shown);
  };
  const beginResume = () => {
    playStartRequestedAtRef.current = Date.now();
    setResumePending(true);
    return { track: currentTrack, generation: playbackGenerationRef.current };
  };

  const handlePlayPause = async () => {
    if (!currentTrack) return;

    // A start of this track is already on its way (playStartPending: a resume
    // waiting on its engine, or handlePlay loading the track on screen). With
    // nothing on screen to say so, people clicked again, and the second click
    // reached an engine arm with nothing loaded: a bare Spotify resume of
    // whatever Spotify played last, or the no-resolver branch. Play now waits
    // for the first start. One that never finished doesn't lock the button:
    // after PLAY_START_PATIENCE_MS a click starts the track again.
    if (playStartPending({ currentTrack, isPlaying, trackLoading, loadingTrack, resumePending: resumePendingRef.current })) {
      if (Date.now() - playStartRequestedAtRef.current < PLAY_START_PATIENCE_MS) {
        console.log('⏳ Play: this track is already starting');
        return;
      }
      console.log('⏳ Play: the last start never finished; starting the track again');
      setResumePending(false);
      handlePlay(trackToHoldAfterFailure(currentTrack) || currentTrack);
      return;
    }

    // Track explicit user pause/resume during listen-along
    if (listenAlongFriendRef.current) {
      // Waiting for the next poll after our song ended or the friend's track
      // couldn't play (#1319): Play does nothing until the poll decides.
      if (!isPlaying && listenAlongWaitingRef.current) {
        console.log('🎧 Listen-along: waiting for the friend\'s next track; Play does nothing yet');
        return;
      }
      if (isPlaying) {
        // User is pausing
        listenAlongUserPausedRef.current = true;
        console.log('🎧 Listen-along: User paused playback');
      } else {
        // User is resuming — if friend moved to a different track while we were paused, play that instead
        listenAlongUserPausedRef.current = false;
        const pendingTrack = listenAlongPendingTrackRef.current;
        if (pendingTrack) {
          console.log(`🎧 Listen-along: Resuming with friend's current track "${pendingTrack.title}"`);
          listenAlongPendingTrackRef.current = null;
          listenAlongLastTrackRef.current = {
            name: pendingTrack.title,
            artist: pendingTrack.artist
          };
          listenAlongLastPollTrackRef.current = null;
          handlePlay(pendingTrack);
          return;
        }
      }
    }

    // A track with no engine behind it starts through handlePlay instead of
    // resuming: the first track of a restored queue, or one a failed play left
    // in the playbar (holdTrackForPlay, #1295). Not while another track is
    // loading: that play owns the playbar, and this would cancel it.
    if (!isPlaying && trackNeedsExplicitStart.current && !trackLoading) {
      console.log('🔄 Loading the playbar track via handlePlay:', currentTrack.title);
      trackNeedsExplicitStart.current = false;
      handlePlay(currentTrack);
      return;
    }

    // Check if browser extension is controlling playback
    if (browserPlaybackActive && extensionConnected) {
      console.log('🌐 Sending play/pause to browser extension');
      window.electron.extension.sendCommand({
        type: 'command',
        action: isPlaying ? 'pause' : 'play'
      });
      // State will be updated when extension sends back playing/paused event
      return;
    }

    // Embedded players (SoundCloud's widget) play outside the shared element.
    // Checked before the shared-element arm, which would otherwise pause a
    // stale <audio>.
    const activeEmbedKind = embedPlayerKind(currentTrack?._activeResolver);
    if (activeEmbedKind) {
      const player = embedPlayer(activeEmbedKind);
      const widgetEl = player && player.element;
      // The player was stopped (another source played, sign-out): start over.
      if (!widgetEl || !player.isActive()) {
        if (!isPlaying) handlePlay(currentTrack);
        return;
      }
      if (isPlaying) {
        widgetEl.pause();
        setIsPlaying(false);
      } else {
        widgetEl.play();
        setIsPlaying(true);
      }
      return;
    }

    // Handle local file and html5/Widevine stream playback (shared HTML5 Audio)
    // IMPORTANT: Check _activeResolver (not sources) to determine what's actually playing.
    // A track may have sources.soundcloud from resolution but be playing via Apple Music.
    // Previously this checked sources.localfiles/soundcloud which caused it to hijack
    // pause for Apple Music tracks when audioRef.current lingered from a prior play.
    if (audioRef.current && usesSharedAudio(currentTrack?._activeResolver)) {
      // The engine was stopped (track ended into an empty queue, or sign-out).
      // audio.play() on the unloaded element reports playing over silence.
      const widevineSilent = isWidevineResolver(currentTrack._activeResolver)
        && window.__parachordWidevine
        && !window.__parachordWidevine.getState().activeResolverId;
      if (!isPlaying && widevineSilent) {
        handlePlay(currentTrack);
        return;
      }
      if (isPlaying) {
        isPlayingRef.current = false;
        audioRef.current.pause();
        setIsPlaying(false);
      } else {
        // The button turns to Pause when the element plays (its play()
        // resolves, or its playing event: syncElementPlayState), not before:
        // a Widevine stream may rebuffer first, and the playbar shimmers
        // meanwhile. A refused play() starts the track again.
        const attempt = beginResume();
        audioRef.current.play().then(() => {
          setResumePending(false);
          if (playbackGenerationRef.current !== attempt.generation || isPlayingRef.current) return;
          isPlayingRef.current = true;
          setIsPlaying(true);
        }).catch((err) => {
          console.warn('▶️ The audio element refused to resume:', err?.message || err);
          restartAfterRefusedResume(attempt.track, attempt.generation, 'The audio element');
        });
      }
      return;
    }

    // Check _activeResolver first to determine what's actually playing
    // Handle Apple Music playback (must check before Spotify since tracks can have both sources)
    // Also detect Apple Music if preview audio is actively playing (defensive fallback
    // for cases where _activeResolver was lost, e.g. after source switching)
    const isAppleMusicActive = currentTrack._activeResolver === 'applemusic' ||
      (window._appleMusicPreviewAudio && !window._appleMusicPreviewAudio.paused && currentTrack.sources?.applemusic);
    if (isAppleMusicActive && window.electron?.musicKit) {
      // Which Apple Music engine holds the track: MusicKit JS (the fallback
      // when the native helper can't play) or the native helper. Pause and
      // resume go to that one. Both used to go to the native helper only, so a
      // MusicKit JS track went on playing under a paused button.
      const musicKitWeb = window.getMusicKitWeb ? window.getMusicKitWeb() : null;
      const webEngine = musicKitWebHoldsTrack(musicKitWeb?.musicKit, currentTrack);
      if (isPlaying) {
        try {
          // Pause both native MusicKit AND preview audio — when native MusicKit fails,
          // playback falls back to preview via window._appleMusicPreviewAudio but this
          // handler was only pausing native MusicKit, leaving the preview stream running
          if (webEngine) {
            await musicKitWeb.pause();
          } else {
            await window.electron.musicKit.pause();
          }
          if (window._appleMusicPreviewAudio && !window._appleMusicPreviewAudio.paused) {
            window._appleMusicPreviewAudio.pause();
            console.log('🍎 Paused Apple Music preview audio');
          }
          setIsPlaying(false);
          // Stop polling so stale state checks don't trigger auto-advance
          if (window.electron.musicKit.polling) {
            window.electron.musicKit.polling.stop();
          }
          console.log(`🍎 Paused Apple Music playback${webEngine ? ' (MusicKit JS)' : ''}`);
        } catch (error) {
          console.error('Apple Music pause error:', error);
          // Update UI state even on error to avoid stuck state
          setIsPlaying(false);
        }
        return;
      }

      const attempt = beginResume();
      let resumed = false;
      try {
        if (webEngine) {
          await musicKitWeb.resume();
          resumed = true;
        } else {
          const reply = await window.electron.musicKit.resume();
          resumed = !reply || reply.success !== false;
          if (!resumed) console.warn('🍎 Native MusicKit refused to resume:', reply.error || 'no reason given');
        }
      } catch (error) {
        console.error('Apple Music resume error:', error);
      }
      // Resume preview audio if it was the active playback method
      if (window._appleMusicPreviewAudio && window._appleMusicPreviewAudio.src && window._appleMusicPreviewAudio.paused) {
        try {
          await window._appleMusicPreviewAudio.play();
          resumed = true;
          console.log('🍎 Resumed Apple Music preview audio');
        } catch (previewErr) {
          console.warn('🍎 Could not resume preview audio:', previewErr.message);
        }
      }
      if (!resumed) {
        restartAfterRefusedResume(attempt.track, attempt.generation, 'Apple Music');
        return;
      }
      if (playbackGenerationRef.current !== attempt.generation) return;
      setIsPlaying(true);
      // Restart polling for progress updates and auto-advance (the native
      // helper's; MusicKit JS reports its own time and end)
      if (!webEngine && window.electron.musicKit.polling) {
        window.electron.musicKit.polling.start({
          songId: currentTrack.appleMusicId,
          trackTitle: currentTrack.title,
          trackArtist: currentTrack.artist,
          duration: currentTrack.duration || 0
        }).catch(err => console.warn('🍎 Could not restart polling:', err.message));
      }
      console.log(`🍎 Resumed Apple Music playback${webEngine ? ' (MusicKit JS)' : ''}`);
      return;
    }

    const isSpotifyTrack = currentTrack._activeResolver === 'spotify' ||
      (!currentTrack._activeResolver && !isAppleMusicActive && (currentTrack.sources?.spotify || currentTrack.spotifyUri));

    // Amazon Music: NO handlePlayPause arm — a widevine Amazon track reaches
    // the shared-element branch above (usesSharedAudio includes widevine).
    // The hornet-era fallback here called IPC methods deleted with the
    // hornet player (pause/resume/playTrack/setVolume/polling.*) and its
    // catch flipped the playing UI anyway — audio/UI desync, and a
    // contradiction of the 'leaving an Amazon track stops, never pauses'
    // invariant. Round-7 review.
    if (isSpotifyTrack && spotifyToken) {
      // Control Spotify playback
      const attemptSpotifyControl = async (token, isRetry = false) => {
        try {
          if (isPlaying) {
            // Pausing - simple pause request
            const response = await fetch('https://api.spotify.com/v1/me/player/pause', {
              method: 'PUT',
              headers: {
                'Authorization': `Bearer ${token}`
              }
            });

            if (response.ok || response.status === 204) {
              setIsPlaying(false);
              console.log('Paused Spotify playback');
              // Stop polling so stale state checks don't trigger auto-advance
              if (window.electron?.spotify?.polling) {
                window.electron.spotify.polling.stop();
              }
              return true;
            } else if (response.status === 401 && !isRetry) {
              // Token expired - try to refresh
              console.log('🔄 Spotify token expired on pause, attempting refresh...');
              const newToken = await refreshSpotifyToken();
              if (newToken) {
                return attemptSpotifyControl(newToken, true);
              }
            }
            // If we can't control Spotify, at least update UI to reflect user intent
            // This prevents the "can't pause" issue
            if (!isRetry) {
              console.log('⚠️ Could not pause Spotify, updating UI state anyway');
              setIsPlaying(false);
              // Stop polling since we're trying to pause
              if (playbackPollerRef.current) {
                clearInterval(playbackPollerRef.current);
                playbackPollerRef.current = null;
              }
              // Also stop main process polling
              if (window.electron?.spotify?.polling) {
                window.electron.spotify.polling.stop();
              }
            }
          } else {
            // Resume Spotify playback
            const response = await fetch('https://api.spotify.com/v1/me/player/play', {
              method: 'PUT',
              headers: {
                'Authorization': `Bearer ${token}`
              }
            });

            if (response.ok || response.status === 204) {
              setIsPlaying(true);
              console.log('Resumed Spotify playback');
              // The pause stopped the end-of-track poller; without it the
              // queue didn't advance after this track. The bar's
              // interpolation restarts from where it stopped until the next
              // poll re-anchors it.
              if (spotifyProgressBaselineRef) {
                spotifyProgressBaselineRef.current = { progress: progressRef.current, timestamp: Date.now(), isPlaying: true };
              }
              startAutoAdvancePolling('spotify', currentTrack, { token });
              return true;
            } else if (response.status === 401 && !isRetry) {
              // Token expired - try to refresh
              console.log('🔄 Spotify token expired on play, attempting refresh...');
              const newToken = await refreshSpotifyToken();
              if (newToken) {
                return attemptSpotifyControl(newToken, true);
              }
            }
          }
          return false;
        } catch (error) {
          console.error('Spotify play/pause error:', error);
          return false;
        }
      };

      if (isPlaying) {
        await attemptSpotifyControl(spotifyToken);
        return;
      }
      const attempt = beginResume();
      if (!(await attemptSpotifyControl(spotifyToken))) {
        restartAfterRefusedResume(attempt.track, attempt.generation, 'Spotify');
      }
      return;
    }

    // Toggle local playback (demo audio fallback)
    if (!audioContext) return;
    if (isPlaying) {
      setIsPlaying(false);
      if (currentSource) {
        try { currentSource.stop(); setCurrentSource(null); } catch (_e) {}
      }
    } else {
      if (audioContext.state === 'suspended') await audioContext.resume();
      setIsPlaying(true);
      playDemoAudio(currentTrack);
    }
  };

  const wakeSpotifyApp = React.useCallback(() => {
    console.log('🎵 Attempting to wake Spotify app...');
    if (window.electron?.shell?.openExternal) {
      window.electron.shell.openExternal('spotify:');
    } else {
      // Fallback for web - open Spotify web player
      window.open('https://open.spotify.com', '_blank');
    }
  }, []);

  // A pause on the way to another track: the element's pause event must not
  // flip the playbar to paused in between (syncElementPlayState). pause() on a
  // playing element fires exactly one pause event; on a paused one, none, so
  // the mark is only set when one will come to clear it.
  const pauseSharedElementForSwitch = (el) => {
    if (!el) return;
    if (!el.paused) el.__parachordStopping = true;
    el.pause();
  };

  const stopAllLocalAudio = () => {
    // Halt embedded players (SoundCloud's widget); a no-op when idle.
    stopAllEmbedPlayers();

    // Stop HTML5 Audio element (used by local files and html5/Widevine streams)
    // Always call pause() regardless of paused state to handle edge cases
    if (audioRef.current) {
      try {
        pauseSharedElementForSwitch(audioRef.current);
        audioRef.current.currentTime = 0;
        console.log('⏹️ Stopped HTML5 audio element');
      } catch (e) {
        console.error('Error stopping HTML5 audio:', e);
      }
    }

    // Stop Apple Music preview audio if it exists (used for 30-second previews)
    if (window._appleMusicPreviewAudio) {
      try {
        window._appleMusicPreviewAudio.pause();
        window._appleMusicPreviewAudio.currentTime = 0;
        console.log('⏹️ Stopped Apple Music preview audio');
      } catch (e) {
        console.error('Error stopping Apple Music preview audio:', e);
      }
    }

    // NOTE: We intentionally do NOT stop native MusicKit or MusicKit Web here.
    // MusicKit playback state is managed by the resolver system, and pausing it
    // here causes a race condition where the async pause() completes AFTER
    // a new track starts playing, effectively stopping the newly started track.
  };

  const stopMainProcessPolling = () => {
    // Stop Spotify polling
    if (window.electron?.spotify?.polling) {
      window.electron.spotify.polling.stop().catch((err) => {
        console.error('Error stopping Spotify main process polling:', err);
      });
    }
    // Stop Apple Music polling
    if (window.electron?.musicKit?.polling) {
      window.electron.musicKit.polling.stop().catch((err) => {
        console.error('Error stopping Apple Music main process polling:', err);
      });
    }
    // Amazon Music: the hornet poller is DELETED (native Widevine playback
    // has no main-process polling) — nothing to stop here.
  };

  // Stops the shared widevine engine when Amazon Music owns it (the shared
  // element otherwise tears down on the next play the way any html5 source
  // does — engine unload, element pause). No-op otherwise: a generation that
  // already lost the shared element cannot touch the replacement track.
  const stopWidevineIfActive = (reason) => {
    if (!window.__parachordWidevine) return Promise.resolve();
    // Gate on the engine owning the element, not on Amazon being enabled.
    // An enabled resolver that is not playing must not unload — Shaka's
    // teardown strips src from whatever the shared element holds now.
    const state = typeof window.__parachordWidevine.getState === 'function'
      ? window.__parachordWidevine.getState() : null;
    if (!state || !state.activeResolverId) return Promise.resolve();
    if (reason) console.log(reason);
    return window.__parachordWidevine.stop().catch(() => {});
  };

  // Shaka's async error channel (segment 404s mid-play, license expiry): log
  // through the ring buffer; at most one toast per 30s so failing segments
  // don't storm the UI. showToast is component-scope.
  if (typeof window !== 'undefined') {
    // Label reads the resolver registry LIVE at event time (never inline
    // === arms); the 30s throttle state is module-scoped — a hook-local
    // let re-initialized on every render, voiding the throttle.
    window.__parachordWidevineError = (message, resolverId) => {
      console.error(`[Widevine] ${resolverId || 'player'} stream error:`, message);
      if (Date.now() - widevineErrorToastState.at > 30000) {
        widevineErrorToastState.at = Date.now();
        showToast(`${(window.resolverLabelById || ((id) => id || 'Stream'))(resolverId)} stream error — playback may stall`, 'error');
      }
    };
    // CRITICAL after the element was audible: the buffer will drain and
    // ended will never fire. Skip, but only while this engine still owns
    // the element (a late error must not skip the replacement track).
    window.__parachordWidevineFatal = (message, resolverId) => {
      const state = window.__parachordWidevine && window.__parachordWidevine.getState();
      if (!state || !state.activeResolverId) return;
      console.error(`[Widevine] ${resolverId || 'player'} fatal:`, message);
      showToast(`${(window.resolverLabelById || ((id) => id || 'Stream'))(resolverId)} playback failed`, 'error');
      handleNextRef.current?.(false, { trigger: 'unplayable' });
    };
    window.__parachordWidevineSetVariantListener = (cb) => __widevinePlayer.setVariantListener(cb);
  }

  const resolveSpinoffSeed = async (seed) => {
    if (!seed || !seed.artist) {
      console.log('🔀 Cannot start spinoff: missing track info');
      return null;
    }
    if (seed.title) return { artist: seed.artist, title: seed.title };
    const top = await getArtistTopTracks(seed.artist, 1);
    if (!top.length) {
      showToast(`Couldn't find a track by ${seed.artist} to seed the radio`, 'error');
      return null;
    }
    console.log(`🔀 Seeding spinoff for ${seed.artist} from top track "${top[0].title}"`);
    return { artist: seed.artist, title: top[0].title };
  };

  // A radio from a track pool (parachord://play-radio with tracks or a URL).
  // Finds a playable first track BEFORE anything changes (#1319): only then
  // does beforeStart run (the protocol handler passes clearQueue) and spinoff
  // mode begin. A pool with nothing playable, or a refill that brings nothing,
  // leaves the queue and current playback alone. Returns whether it started.
  const activateSpinoffFromPool = async (initialPool, { displayName, refillUrl, beforeStart } = {}) => {
    if (!initialPool.length && !refillUrl) {
      showToast(`No tracks for radio: ${displayName || 'Untitled'}`);
      return false;
    }

    // Build the playback context first so we can tag every track with it.
    // handlePlay reads track._playbackContext to decide whether to call
    // exitSpinoff() — without the tag, the very first handlePlay call
    // tears down spinoff mode (because !undefined?.type?.includes('spinoff')
    // evaluates true) and restores playbackContext to null.
    //
    // Also: stable id + empty sources object are required for
    // resolveTracksInBackground (mutates track.sources[resolverId] and
    // calls Object.keys(track.sources) — throws if undefined). Tracks
    // from parseProtocolTracklist arrive without any of these fields.
    const radioContext = {
      type: 'spinoff',
      sourceTrack: { title: displayName || 'Radio', artist: '' },
      refillUrl: refillUrl || null,
    };
    const baseId = `protocol-radio-${Date.now()}`;
    // The pool and refill refs are filled before spinoff mode starts (the
    // refill reads them); handleNext only reads the pool in spinoff mode, so
    // nothing plays from it until the mode is on. A spinoff already running
    // gets its refs back if this radio doesn't start.
    const previousRefs = {
      pool: spinoffTracksRef.current,
      refillUrl: spinoffRefillUrlRef.current,
      emptyCount: spinoffRefillEmptyCountRef.current,
      lastFetchAt: spinoffRefillLastFetchAtRef.current,
    };
    spinoffTracksRef.current = initialPool.map((t, i) => ({
      ...t,
      id: t.id || `${baseId}-${i}`,
      sources: t.sources || {},
      _playbackContext: radioContext,
    }));
    spinoffRefillUrlRef.current = refillUrl || null;
    spinoffRefillEmptyCountRef.current = 0;
    spinoffRefillLastFetchAtRef.current = 0;
    const abandon = (message) => {
      spinoffTracksRef.current = previousRefs.pool;
      spinoffRefillUrlRef.current = previousRefs.refillUrl;
      spinoffRefillEmptyCountRef.current = previousRefs.emptyCount;
      spinoffRefillLastFetchAtRef.current = previousRefs.lastFetchAt;
      showToast(message);
      return false;
    };

    // If pool was empty but refillUrl is set, fetch immediately for first batch.
    if (initialPool.length === 0 && refillUrl) {
      await refillSpinoffPool();
      if (spinoffTracksRef.current.length === 0) {
        console.log('🔁 Initial refill returned no tracks, not starting the radio');
        return abandon(`Radio source returned no tracks: ${displayName || 'Untitled'}`);
      }
    }

    // Find a playable first track: pre-resolve via the resolver pipeline,
    // skip tracks that no enabled resolver can match (common for obscure
    // LB-radio results, live recordings, remixes that aren't on Spotify
    // or Apple Music). Caps attempts so a fully-unresolvable pool doesn't
    // loop forever.
    let first = null;
    let skipped = 0;
    const MAX_SKIP = 20;
    while (spinoffTracksRef.current.length > 0 && skipped < MAX_SKIP) {
      const candidate = spinoffTracksRef.current.shift();
      try {
        await resolveTracksInBackground([candidate]);
      } catch (err) {
        console.warn(`🔁 Resolution threw for "${candidate.title}" by ${candidate.artist}:`, err?.message || err);
      }
      if (hasPlayableSource(candidate)) {
        console.log(`🔁 Found playable: "${candidate.title}" by ${candidate.artist}`);
        first = candidate;
        break;
      }
      console.log(`🔁 Skipping "${candidate.title}" by ${candidate.artist} — no playable source`);
      skipped++;
    }

    if (!first) {
      console.log(`🔁 Radio: no playable tracks found after ${skipped} attempts, not starting it`);
      return abandon(`No playable tracks for radio: ${displayName || 'Untitled'}`);
    }

    // Something plays: now replace what was there.
    if (beforeStart) beforeStart();

    // Save previous context to restore on exit (mirrors seed path)
    if (playbackContext?.type !== 'listenAlong') {
      spinoffPreviousContextRef.current = playbackContext;
    } else {
      spinoffPreviousContextRef.current = null;
    }

    spinoffModeRef.current = true;
    setSpinoffMode(true);
    setSpinoffSourceTrack({ title: displayName || 'Radio', artist: '' });

    registerPoolContext('spinoff', 5);
    const poolTracks = spinoffTracksRef.current.slice(0, 5).map((t) => ({
      key: t.id || `${t.artist}-${t.title}`,
      data: { track: t, artistName: t.artist || 'Unknown Artist' }
    }));
    updateSchedulerVisibility('spinoff', poolTracks);

    setPlaybackContext(radioContext);

    showToast(`Playing radio: ${displayName || 'Untitled'}`);

    // Pre-resolve the next 2 lookahead tracks BEFORE handing the first track
    // to handlePlay. Without this, on heavy-CPU systems track 2's resolution
    // may not finish before track 1 ends — handlePlay then falls into the
    // on-demand resolution path, which races against the previous track's
    // teardown and produces the "skip after a couple of seconds" symptom.
    // Awaiting two lookahead tracks adds bounded latency (~1s parallel) but
    // makes the auto-advance path deterministic. The remainder is fire-and-
    // forget — tracks 4+ resolve while track 1 plays, well before they're
    // needed.
    const LOOKAHEAD = 2;
    const lookaheadTracks = spinoffTracksRef.current.slice(0, LOOKAHEAD);
    if (lookaheadTracks.length > 0) {
      try {
        await resolveTracksInBackground(lookaheadTracks);
      } catch (err) {
        console.warn('🔁 Lookahead resolution error:', err?.message || err);
      }
    }
    const remainingPool = spinoffTracksRef.current.slice(LOOKAHEAD);
    if (remainingPool.length > 0) {
      resolveTracksInBackground(remainingPool)
        .catch(err => console.warn('🔁 Background pool resolution error:', err?.message));
    }

    // handlePlay only takes one arg; the radio context is already on the
    // track via _playbackContext (tagged in the pool setup above) and in
    // React state via setPlaybackContext(radioContext) earlier in this
    // function. Don't pass extra args — they'd be silently dropped.
    handlePlay(first);
    return true;
  };

  const refillSpinoffPool = async () => {
    const url = spinoffRefillUrlRef.current;
    if (!url) return;
    const now = Date.now();
    if (now - spinoffRefillLastFetchAtRef.current < 5000) return; // 5s soft rate-limit
    spinoffRefillLastFetchAtRef.current = now;

    try {
      if (!window.isPublicHttpUrl || !window.isPublicHttpUrl(url)) {
        console.warn('🔁 Refill URL failed SSRF check, stopping');
        spinoffRefillUrlRef.current = null;
        return;
      }
      const resp = await fetch(url, {
        redirect: 'error',
        headers: buildProtocolFetchHeaders(url),
      });
      if (!resp.ok) {
        spinoffRefillEmptyCountRef.current++;
        if (spinoffRefillEmptyCountRef.current >= 3) spinoffRefillUrlRef.current = null;
        return;
      }
      const ct = resp.headers.get('content-type') || '';
      const body = await resp.text();
      if (body.length > 100 * 1024) {
        console.warn('🔁 Refill response > 100KB, treating as empty');
        spinoffRefillEmptyCountRef.current++;
        if (spinoffRefillEmptyCountRef.current >= 3) spinoffRefillUrlRef.current = null;
        return;
      }
      const parsed = (window.parseProtocolTracklist && window.parseProtocolTracklist(body, ct)) || { tracks: [] };
      const tracks = parsed.tracks || [];

      // Dedupe against existing pool by mbid → isrc → (artist|title) lowercase
      const existing = new Set(spinoffTracksRef.current.map(keyForSpinoffDedup));
      const fresh = tracks.filter(t => !existing.has(keyForSpinoffDedup(t)));

      if (fresh.length === 0) {
        spinoffRefillEmptyCountRef.current++;
        if (spinoffRefillEmptyCountRef.current >= 3) {
          console.log('🔁 Refill returned empty 3× in a row, stopping');
          spinoffRefillUrlRef.current = null;
        }
        return;
      }

      spinoffRefillEmptyCountRef.current = 0;
      // Tag refilled tracks with the same shape as the initial pool: stable
      // id, empty sources (for resolveTracksInBackground), and the same
      // _playbackContext as the existing pool tracks (so handlePlay's
      // spinoff guard doesn't tear down spinoff mode when these are played).
      const existingFirst = spinoffTracksRef.current[0];
      const inheritedContext = existingFirst?._playbackContext || { type: 'spinoff' };
      const refillBaseId = `protocol-radio-refill-${Date.now()}`;
      const tagged = fresh.map((t, i) => ({
        ...t,
        id: t.id || `${refillBaseId}-${i}`,
        sources: t.sources || {},
        _playbackContext: inheritedContext,
      }));
      spinoffTracksRef.current = [...spinoffTracksRef.current, ...tagged];
      console.log(`🔁 Refilled spinoff pool with ${tagged.length} tracks`);
    } catch (err) {
      console.warn('🔁 Refill failed:', err && err.message);
      spinoffRefillEmptyCountRef.current++;
      if (spinoffRefillEmptyCountRef.current >= 3) spinoffRefillUrlRef.current = null;
    }
  };

  // Start a spinoff from a seed track, or a radio from a track pool.
  // Options (the radio link passes both, #1319):
  //   requirePlayable — probe the first RADIO_SEED_PROBE_COUNT similar tracks
  //     and refuse, leaving everything as it was, when none of them plays.
  //     The in-app Spinoff button doesn't: Last.fm answering is enough there,
  //     as on mobile (an unplayable pool track is skipped when it comes up).
  //   beforeStart — run once the spinoff will start, before it does; the
  //     radio link passes clearQueue, so a refusal never empties the queue.
  // Returns whether the spinoff started.
  const startSpinoff = async (track, { requirePlayable = false, beforeStart = null } = {}) => {
    // New path: pre-resolved pool (used by parachord://play-radio)
    if (track && Array.isArray(track.pool)) {
      return activateSpinoffFromPool(track.pool, {
        displayName: track.displayName,
        refillUrl: track.refillUrl || null,
        beforeStart,
      });
    }

    if (track && track.artist && !track.title) {
      // Artist-only seed (protocol Mode B or any caller with just a name).
      track = await resolveSpinoffSeed(track);
    }
    if (!track || !track.artist || !track.title) {
      console.log('🔀 Cannot start spinoff: missing track info');
      return false;
    }

    setSpinoffLoading(true);
    console.log(`🔀 Starting spinoff from "${track.title}" by ${track.artist}`);

    try {
      // Similar tracks from every plug-in that names them, topped up from the
      // seed artist's similar artists' top tracks when there are fewer than a
      // handful (lib/spinoff-pool.js, #1281; lib/similar-music.js, #1539).
      const pool = await buildSpinoffPool({
        similarTracks: (q) => findSimilarTracksRef.current(q),
        similarArtists: (q) => findSimilarArtistsRef.current(q),
        topTracks: (artist, limit) => getArtistTopTracks(artist, limit),
        artist: track.artist,
        title: track.title
      });
      if (pool.failed) {
        showToast('Failed to fetch similar tracks', 'error');
        return false;
      }
      const similarTracks = pool.tracks;
      if (similarTracks.length === 0) {
        showToast(`No similar tracks found for "${track.title}"`);
        return false;
      }
      if (pool.usedFallback) {
        console.log(`🔀 Few similar tracks for "${track.title}": topped up from similar artists`);
      }

      // The radio link's check (#1319): something in the first few must play
      // before the link replaces the user's queue. The probe's resolutions
      // stay on the pool tracks, so they don't resolve again.
      if (requirePlayable) {
        const probe = similarTracks.slice(0, RADIO_SEED_PROBE_COUNT).map(t => {
          if (!t.sources) t.sources = {};
          return t;
        });
        try {
          await resolveTracksInBackground(probe);
        } catch (err) {
          console.warn('🔀 Spinoff probe resolution error:', err?.message || err);
        }
        if (!probe.some(hasPlayableSource)) {
          console.log(`🔀 None of the first ${probe.length} similar tracks for "${track.title}" plays: not starting`);
          showToast(noPlayableSimilarTracksMessage(track.title));
          return false;
        }
      }

      // It will start: replace what was there, and leave Listen Along (we're
      // off to explore similar music).
      if (beforeStart) beforeStart();
      if (listenAlongFriend) {
        console.log(`🔀 Exiting listen-along with ${listenAlongFriend.displayName} to start spinoff`);
        abortSchedulerContext('listen-along');
        setListenAlongFriend(null);
        listenAlongLastTrackRef.current = null;
        // Don't show the "stopped listening along" toast since we'll show the spinoff toast
      }
      // Clear deferred listen-along ending
      listenAlongEndAfterSongRef.current = null;

      // Save current playback context to restore when spinoff ends
      // (but not if it was a listenAlong context - that session is over)
      if (playbackContext?.type !== 'listenAlong') {
        spinoffPreviousContextRef.current = playbackContext;
      } else {
        spinoffPreviousContextRef.current = null;
      }

      // Enter spinoff mode. The ref is set here too, not only by its sync
      // effect after the next render: the radio link calls handleNext right
      // after this returns (#1319), and handleNext reads the ref.
      spinoffModeRef.current = true;
      setSpinoffMode(true);
      setSpinoffSourceTrack({ title: track.title, artist: track.artist });
      spinoffTracksRef.current = similarTracks;

      // Register pool context for spinoff resolution
      registerPoolContext('spinoff', 5);

      // Update pool visibility for resolution - next 5 tracks
      // Use track ID as key to avoid re-resolution when tracks shift
      const poolTracks = spinoffTracksRef.current.slice(0, 5).map((t) => ({
        key: t.id || `${t.artist}-${t.title}`,
        data: { track: t, artistName: t.artist || 'Unknown Artist' }
      }));
      updateSchedulerVisibility('spinoff', poolTracks);

      // Set playback context
      setPlaybackContext({
        type: 'spinoff',
        sourceTrack: { title: track.title, artist: track.artist }
      });

      showToast(`Spinning off of ${track.title} - ${track.artist}`);
      console.log(`🔀 Spinoff mode activated with ${similarTracks.length} tracks`);
      return true;
    } catch (error) {
      console.error('Failed to start spinoff:', error);
      showToast('Failed to fetch similar tracks', 'error');
      return false;
    } finally {
      setSpinoffLoading(false);
    }
  };

  const exitSpinoff = () => {
    // Set ref immediately to prevent race conditions with handlePlay
    // (state update is async but handlePlay may check spinoffMode before it updates)
    spinoffModeRef.current = false;

    // Abort and cleanup pool context
    abortSchedulerContext('spinoff');

    console.log('🔀 Exiting spinoff mode, restoring previous context...');
    setSpinoffMode(false);
    setSpinoffSourceTrack(null);
    spinoffTracksRef.current = [];
    // Restore the previous playback context (if any)
    const previousContext = spinoffPreviousContextRef.current;
    setPlaybackContext(previousContext);
    spinoffPreviousContextRef.current = null;
    spinoffRefillUrlRef.current = null;
    spinoffRefillEmptyCountRef.current = 0;
    spinoffRefillLastFetchAtRef.current = 0;
    console.log('🔀 Spinoff state cleared, restored context:', previousContext?.type || 'none');
  };



  return {
    // the handlers (call sites keep these names)
    handlePlay,
    handleNext,
    handlePrevious,
    handlePlayPause,
    startSpinoff,
    exitSpinoff,
    holdNextQueueTrack,
    // handler refs (protocol handler + embed + tool contexts)
    // engine state back under the old names
    isPlaying,
    setIsPlaying,
    trackLoading,
    setTrackLoading,
    loadingTrack,
    resumePending,
    browserPlaybackActive,
    setBrowserPlaybackActive,
    activeExtensionTabId,
    setActiveExtensionTabId,
    currentSource,
    setCurrentSource,
    startTime: startTimeState[0],
    setStartTime,
    isExternalPlayback,
    setIsExternalPlayback,
    showExternalPrompt: showExternalPromptState[0],
    setShowExternalPrompt,
    pendingExternalTrack: pendingExternalTrackState[0],
    setPendingExternalTrack,
    pendingExternalResolverId: pendingExternalResolverIdState[0],
    setPendingExternalResolverId,
    insertedTrackId: insertedTrackIdState[0],
    setInsertedTrackId,
    resolveSpinoffSeed,
      };
}

module.exports = { usePlaybackEngine };
