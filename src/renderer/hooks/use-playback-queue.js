// src/renderer/hooks/use-playback-queue.js — the playback queue state domain,
// extracted from app.js (Track 2b slice 2: state domains as hooks;
// parachord#1098). Slice 1 was the volume domain (src/renderer/hooks/use-volume.js).
//
// Owns: currentQueue/currentTrack/playbackContext/shuffleMode state + their
// refs + the original-queue-before-shuffle ref, the Fisher-Yates queue
// helpers (toggle/restore/scatter variants — deliberate copies, NOT deduped:
// each pre-extraction copy had its own subtly different "first track /
// original ref / console line" shape and byte-parity is the extraction
// invariant; consolidation is a later, reviewable change), the queue
// actions (add/remove/move/clear/context tag/play-collection), the play
// history ref, and the memento effect that persists the queue
// (saved_queue / saved_playback_context / saved_shuffle_state) for restart
// restore — keyed on currentTrack?.id, reading the latest track object via
// currentTrackRef, exactly the parachord#1100 shape.
//
// Rules for this file (the extracted-module rule for hooks):
//   - React.-qualified hooks only (React.useState etc.) — never bare
//     destructured hooks.
//   - No window access at module import time (the render-smoke test requires
//     this file under plain Node).
//   - Inputs arrive as refs/parameters, never component-state closures.
//
// Effect-order note (see use-volume.js for the full version): these effects
// run wherever Parachord calls this hook, ahead of every effect declared
// below the call. The saved-queue effect's dep-key (currentTrack?.id) is
// read during render the same way it was at its old position; moving it
// earlier changes NOTHING about what it keys on.

const { markOffLap, withoutLapMark, normalizeRepeatMode, trackBehindPlaceholder } = require('../lib/playback-helpers');
const { resumeTracks } = require('../lib/recent-contexts');

function usePlaybackQueue({
  cacheLoaded,
  rememberQueue,
  handlePlayRef,
  enrichTracksWithMbidsRef,
}) {
  const [currentTrack, setCurrentTrack] = React.useState(null);
  const [currentQueue, setCurrentQueue] = React.useState([]); // Current playing queue
  // Playback context - tracks where the current track originated from
  // Shape: { type: 'playlist' | 'album' | 'search' | 'library' | 'recommendations', id?, name?, artist? }
  const [playbackContext, setPlaybackContext] = React.useState(null);
  // Shuffle mode - randomize queue order
  const [shuffleMode, setShuffleMode] = React.useState(false);
  const shuffleModeRef = React.useRef(false); // Ref for shuffle mode to avoid stale closures in callbacks
  const originalQueueRef = React.useRef(null); // Store original queue order before shuffle for restore
  const currentQueueRef = React.useRef([]);
  const currentTrackRef = React.useRef(null);
  const playHistoryRef = React.useRef([]); // Stack of previously played tracks for "previous" navigation
  // True once a play has started in this run (set by handlePlay): the
  // launch-time queue restore then stays out of its way (#1287,
  // shouldRestoreQueue).
  const playRequestedRef = React.useRef(false);
  // Repeat (parachord#1319): 'off' | 'all' | 'one'. The ref is what
  // handleNext reads; set both through setRepeatMode.
  const [repeatMode, setRepeatModeState] = React.useState('off');
  const repeatModeRef = React.useRef('off');
  const setRepeatMode = (mode) => {
    const next = normalizeRepeatMode(mode);
    repeatModeRef.current = next;
    setRepeatModeState(next);
  };
  // Whether a track started playing since this queue was set or last wrapped:
  // repeat all wraps after an unplayable last track only when one did, so a
  // queue where nothing plays can't loop (mobile's playedSinceWrap).
  const playedSinceWrapRef = React.useRef(false);
  // A new queue is a new lap (#1319): the history from before it stays for
  // Previous but is no longer this queue's, so repeat all won't wrap into it.
  const startNewLap = () => {
    playHistoryRef.current = playHistoryRef.current.map(markOffLap);
    playedSinceWrapRef.current = false;
  };
  const [queueAnimating, setQueueAnimating] = React.useState(false);

  // Keep refs in sync with state
  React.useEffect(() => { currentQueueRef.current = currentQueue; }, [currentQueue]);
  React.useEffect(() => { currentTrackRef.current = currentTrack; }, [currentTrack]);
  React.useEffect(() => { shuffleModeRef.current = shuffleMode; }, [shuffleMode]);

  // Save queue when it changes (if remember queue is enabled)
  // Include currentTrack so it can be restored as the playing track
  React.useEffect(() => {
    // Skip until cache is fully loaded to avoid overwriting saved queue with empty data.
    // Previously used resolverSettingsLoaded ref, but that is set before queue restoration
    // completes (especially with no resolvers configured), causing a race condition where
    // the save effect fires with empty queue state and overwrites persisted data.
    if (!cacheLoaded) return;
    if (!rememberQueue) return;

    // Debounce the save to avoid saving too frequently
    const timeoutId = setTimeout(async () => {
      if (window.electron?.store) {
        // Save currentTrack + queue together so we restore the correct playing track.
        // Keyed on the track's id, not the object: the playing track is re-created
        // by in-place updates (Amazon's measured stream quality, duration repair,
        // art backfill), and each one re-saved the whole queue. The ref still
        // saves the latest version of it.
        // A link's loading placeholder is saved as the track behind it: a quit
        // mid-lookup restored "Loading album…" as the current track.
        const currentTrack = trackBehindPlaceholder(currentTrackRef.current);
        const fullQueue = currentTrack ? [currentTrack, ...currentQueue] : currentQueue;
        await window.electron.store.set('saved_queue', fullQueue);
        // Also save playback context
        await window.electron.store.set('saved_playback_context', playbackContext);
        // Save shuffle state and original queue for restore
        await window.electron.store.set('saved_shuffle_state', {
          shuffleMode: shuffleMode,
          originalQueue: originalQueueRef.current
        });
        console.log(`💾 Saved queue: ${currentTrack ? `"${currentTrack.title}" playing + ` : ''}${currentQueue.length} tracks in queue${playbackContext ? ` (from ${playbackContext.type})` : ''}${shuffleMode ? ' (shuffled)' : ''}`);
      }
    }, 500);

    return () => clearTimeout(timeoutId);
  }, [currentTrack?.id, currentQueue, rememberQueue, playbackContext, shuffleMode]);

  // Queue management functions
  // With `index` (the row's position in the queue), removes that one entry:
  // the same song can be queued more than once, and every copy has the same
  // id, so removing by id alone took out all of them. Without an index (or if
  // the queue moved and the row no longer holds that track), removes every
  // entry with the id, as before.
  const removeFromQueue = React.useCallback((trackId, index) => {
    const oneRow = Number.isInteger(index);
    setCurrentQueue(prev => {
      if (oneRow && prev[index] && prev[index].id === trackId) {
        const next = [...prev];
        next.splice(index, 1);
        return next;
      }
      return prev.filter(t => t.id !== trackId);
    });
    // Also remove from original queue if shuffle is active: one copy for a
    // single row (its position differs there), every copy otherwise.
    if (shuffleMode && originalQueueRef.current) {
      const original = originalQueueRef.current;
      const at = oneRow ? original.findIndex(t => t.id === trackId) : -1;
      originalQueueRef.current = at !== -1
        ? [...original.slice(0, at), ...original.slice(at + 1)]
        : original.filter(t => t.id !== trackId);
    }
    console.log(`🗑️ Removed track ${trackId} from queue${oneRow ? ` (row ${index})` : ''}`);
  }, [shuffleMode]);

  const moveInQueue = React.useCallback((fromIndex, toIndex) => {
    if (fromIndex === toIndex) return;
    setCurrentQueue(prev => {
      const newQueue = [...prev];
      const [removed] = newQueue.splice(fromIndex, 1);
      newQueue.splice(toIndex, 0, removed);
      console.log(`🔀 Moved track from index ${fromIndex} to ${toIndex}`);
      return newQueue;
    });
  }, []);

  const clearQueue = () => {
    setCurrentQueue([]);
    startNewLap();
    // Reset shuffle state when queue is cleared
    setShuffleMode(false);
    originalQueueRef.current = null;
    // Preserve playback context if in spinoff or listen-along mode
    // Only clear context for regular queue scenarios
    if (playbackContext?.type !== 'spinoff' && playbackContext?.type !== 'listenAlong') {
      setPlaybackContext(null);
    }
    console.log('🗑️ Cleared queue');
  };

  // Toggle shuffle mode - shuffles queue in place, stores original for restore
  const toggleShuffle = () => {
    if (shuffleMode) {
      // Turn off shuffle - restore original order if available
      if (originalQueueRef.current) {
        // Filter to only include tracks that still exist in current queue
        const currentIds = new Set(currentQueue.map(t => t.id));
        const restoredQueue = originalQueueRef.current.filter(t => currentIds.has(t.id));
        setCurrentQueue(restoredQueue);
        console.log('🔀 Shuffle OFF - restored original order');
      }
      originalQueueRef.current = null;
      setShuffleMode(false);
    } else {
      // Turn on shuffle - store original and shuffle
      if (currentQueue.length > 1) {
        originalQueueRef.current = [...currentQueue];
        // Fisher-Yates shuffle
        const shuffled = [...currentQueue];
        for (let i = shuffled.length - 1; i > 0; i--) {
          const j = Math.floor(Math.random() * (i + 1));
          [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
        }
        setCurrentQueue(shuffled);
        console.log('🔀 Shuffle ON - queue randomized');
      }
      setShuffleMode(true);
    }
  };

  // Restore original queue order (used from queue header button)
  const restoreOriginalOrder = () => {
    if (originalQueueRef.current && shuffleMode) {
      const currentIds = new Set(currentQueue.map(t => t.id));
      const restoredQueue = originalQueueRef.current.filter(t => currentIds.has(t.id));
      setCurrentQueue(restoredQueue);
      setShuffleMode(false);
      originalQueueRef.current = null;
      console.log('🔀 Restored original queue order');
    }
  };

  // Helper to set queue with playback context tagged on each track
  // This allows the context to update when tracks from different sources come up
  // respectShuffle: if true and shuffle is ON, shuffle the new queue (for "Play All" actions)
  //                 if false (default) and shuffle is ON, turn off shuffle (for clicking specific tracks)
  const setQueueWithContext = (tracks, context, respectShuffle = false) => {
    startNewLap();
    const taggedTracks = tracks.map(track => ({
      ...withoutLapMark(track),
      _playbackContext: context
    }));
    console.log(`🏷️ Tagged ${taggedTracks.length} tracks with context:`, context.type);

    if (respectShuffle && shuffleMode && taggedTracks.length > 1) {
      // "Play All" action with shuffle ON - shuffle the new queue
      originalQueueRef.current = [...taggedTracks];
      // Fisher-Yates shuffle
      const shuffled = [...taggedTracks];
      for (let i = shuffled.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
      }
      setCurrentQueue(shuffled);
      console.log('🔀 Shuffle ON - new queue shuffled');
    } else {
      // Click specific track OR shuffle is off - set queue in order
      setCurrentQueue(taggedTracks);
      // Turn off shuffle when clicking a specific track (not respecting shuffle)
      if (!respectShuffle && shuffleMode) {
        setShuffleMode(false);
        originalQueueRef.current = null;
        console.log('🔀 Shuffle OFF - user selected specific track');
      }
    }
    setPlaybackContext(context);
  };

  // Helper to add tracks to existing queue with context
  const addToQueueWithContext = (tracks, context) => {
    const taggedTracks = tracks.map(track => ({
      ...withoutLapMark(track),
      _playbackContext: context
    }));
    setCurrentQueue(prev => [...prev, ...taggedTracks]);
  };

  // Play a list from the top with no track picked (Play on a playlist, an
  // album, an artist's or a listener's top tracks), respecting shuffle mode:
  // with shuffle on it starts on a random track and shuffles every other one
  // behind it, the ones before it included (#1761; mobile's PLAY_ALL_START).
  // Every such Play comes through here: a handler that plays tracks[0] and
  // shuffles only the rest always starts on track 1. Clicking a track row is
  // a different path (setQueueWithContext without respectShuffle). Returns
  // the index of the track it started on, or -1 for an empty list.
  // `resume`: an unfinished entry of the recently played record (Home's Jump
  // back in, #1768); the list picks up where it was left (resumeTracks: from
  // the resume point on, or with shuffle on every track not yet played).
  const playTrackCollection = (tracks, context = null, { resume = null } = {}) => {
    if (resume) tracks = resumeTracks(tracks, resume, { shuffle: !!shuffleModeRef.current });
    if (!tracks || tracks.length === 0) return -1;
    startNewLap();

    let tracksToPlay = tracks.map(track => withoutLapMark(track));

    // Tag tracks with context if provided
    if (context) {
      tracksToPlay = tracksToPlay.map(track => ({
        ...track,
        _playbackContext: context
      }));
    }

    let firstTrack;
    let remainingTracks;
    let startIndex = 0;

    if (shuffleModeRef.current && tracksToPlay.length > 1) {
      // Shuffle mode: pick random first track, shuffle the rest
      const randomIndex = Math.floor(Math.random() * tracksToPlay.length);
      startIndex = randomIndex;
      firstTrack = tracksToPlay[randomIndex];

      // Get remaining tracks (excluding the randomly picked one)
      const remaining = [...tracksToPlay.slice(0, randomIndex), ...tracksToPlay.slice(randomIndex + 1)];
      // The list's own order minus the playing track, for turning shuffle
      // off (taken before the shuffle below reorders `remaining` in place).
      originalQueueRef.current = [...remaining];

      // Fisher-Yates shuffle the remaining tracks
      for (let i = remaining.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [remaining[i], remaining[j]] = [remaining[j], remaining[i]];
      }
      remainingTracks = remaining;
      console.log('🔀 Shuffle ON - playing random track first, queue shuffled');
    } else {
      // Normal mode: play first track, queue rest in order
      firstTrack = tracksToPlay[0];
      remainingTracks = tracksToPlay.slice(1);
    }

    // Set queue and play
    setCurrentQueue(remainingTracks);
    if (context) {
      setPlaybackContext(context);
    }
    handlePlayRef.current(firstTrack);
    return startIndex;
  };

  const addToQueue = (tracks, context = null, options = {}) => {
    const { skipAutoPlay = false } = options;
    const tracksArray = Array.isArray(tracks) ? tracks : [tracks];

    // Tag tracks with context if provided
    const taggedTracks = context
      ? tracksArray.map(track => ({ ...withoutLapMark(track), _playbackContext: context }))
      : tracksArray.map(track => withoutLapMark(track));

    // Check if nothing is currently playing BEFORE updating queue
    const nothingPlaying = !currentTrackRef.current;

    // If shuffle mode is active, update the original queue ref (or initialize it)
    if (shuffleMode) {
      if (originalQueueRef.current) {
        originalQueueRef.current = [...originalQueueRef.current, ...taggedTracks];
      } else {
        // Initialize original queue if shuffle was enabled before any tracks were added
        originalQueueRef.current = [...currentQueue, ...taggedTracks];
      }
    }

    // Append to queue (shuffle mode inserts at random positions)
    if (shuffleMode) {
      if (currentQueue.length > 0) {
        // Insert new tracks at random positions in existing queue
        setCurrentQueue(prev => {
          const newQueue = [...prev];
          taggedTracks.forEach(track => {
            const randomIndex = Math.floor(Math.random() * (newQueue.length + 1));
            newQueue.splice(randomIndex, 0, track);
          });
          return newQueue;
        });
      } else if (taggedTracks.length > 1) {
        // Shuffle the new tracks before adding to empty queue
        const shuffled = [...taggedTracks];
        for (let i = shuffled.length - 1; i > 0; i--) {
          const j = Math.floor(Math.random() * (i + 1));
          [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
        }
        setCurrentQueue(prev => [...prev, ...shuffled]);
      } else {
        // Single track, just append
        setCurrentQueue(prev => [...prev, ...taggedTracks]);
      }
    } else {
      // Normal append to end
      setCurrentQueue(prev => [...prev, ...taggedTracks]);
    }
    // Trigger queue animation
    setQueueAnimating(true);
    setTimeout(() => setQueueAnimating(false), 600);
    console.log(`➕ Added ${tracksArray.length} track(s) to queue${shuffleMode ? ' (shuffled)' : ''}`);

    // Queue track resolution is now handled by ResolutionScheduler via queue context visibility

    // Background-enrich queued tracks with MBIDs (so they're ready by playback/scrobble time)
    // (ref bridge: enrichTracksWithMbids is declared below this hook's call
    // site in app.js, so a direct binding would TDZ-throw on every render)
    enrichTracksWithMbidsRef.current(taggedTracks);

    // If nothing is playing, auto-start the first track (unless skipAutoPlay is set)
    if (nothingPlaying && taggedTracks.length > 0 && !skipAutoPlay) {
      const firstTrack = taggedTracks[0];
      console.log(`▶️ Auto-starting playback: "${firstTrack.title}" by ${firstTrack.artist}`);
      // Remove from queue and play
      setCurrentQueue(prev => prev.slice(1));
      handlePlayRef.current(firstTrack);
    }
  };

  return {
    currentTrack,
    setCurrentTrack,
    currentQueue,
    setCurrentQueue,
    playbackContext,
    setPlaybackContext,
    shuffleMode,
    setShuffleMode,
    shuffleModeRef,
    originalQueueRef,
    currentQueueRef,
    currentTrackRef,
    playHistoryRef,
    playRequestedRef,
    repeatMode,
    setRepeatMode,
    repeatModeRef,
    playedSinceWrapRef,
    startNewLap,
    queueAnimating,
    setQueueAnimating,
    removeFromQueue,
    moveInQueue,
    clearQueue,
    toggleShuffle,
    restoreOriginalOrder,
    setQueueWithContext,
    addToQueueWithContext,
    playTrackCollection,
    addToQueue,
  };
}

module.exports = { usePlaybackQueue };
