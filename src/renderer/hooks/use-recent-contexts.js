// src/renderer/hooks/use-recent-contexts.js: the playlists, albums and mixes
// you started and didn't finish (#1768), for Home's Jump back in. The rules
// are lib/recent-contexts.js; this keeps the list, saved on this device under
// `recent_play_contexts` (read once at startup here, not in the bulk load).
//
// A track start is recorded when a track with a playlist, album or mix
// context starts playing (not when a restored queue only shows it), with the
// tracks queued behind it under the same context. A track counts as played
// when the scrobble manager says it reached the threshold, whether or not a
// scrobbler is on (addListenedListener).
//
// React.-qualified hooks only (an extracted module; see renderer-patterns.md).
// Loads under plain Node: `window` is read only inside effects.

'use strict';

const { contextKey, noteTrackStart, noteTrackPlayed, pruneRecentContexts } = require('../lib/recent-contexts');
const { trackPositionKey } = require('../lib/playback-helpers');

const STORE_KEY = 'recent_play_contexts';
const SAVE_DELAY_MS = 2000;

function useRecentContexts({ currentTrack, isPlaying, currentQueueRef }) {
  const [recent, setRecent] = React.useState([]);
  const loadedRef = React.useRef(false);
  const pendingRef = React.useRef([]);
  const dirtyRef = React.useRef(false);
  const lastStartRef = React.useRef(null);
  const currentTrackRef = React.useRef(currentTrack);
  currentTrackRef.current = currentTrack;

  // Every change goes through here: before the saved list has loaded it
  // waits, then applies on top of it, so a play in the first second isn't
  // lost under the load.
  const apply = React.useCallback((change) => {
    if (!loadedRef.current) { pendingRef.current.push(change); return; }
    dirtyRef.current = true;
    setRecent((list) => change(list));
  }, []);

  React.useEffect(() => {
    let cancelled = false;
    const store = typeof window !== 'undefined' && window.electron && window.electron.store;
    Promise.resolve(store && store.get ? store.get(STORE_KEY) : null)
      .catch(() => null)
      .then((saved) => {
        if (cancelled) return;
        let list = pruneRecentContexts(saved);
        const pending = pendingRef.current;
        pendingRef.current = [];
        for (const change of pending) list = change(list);
        loadedRef.current = true;
        dirtyRef.current = pending.length > 0;
        setRecent(list);
      });
    return () => { cancelled = true; };
  }, []);

  // Saved a moment after it changes (a track start and its threshold can
  // come close together), never before the saved list has loaded.
  React.useEffect(() => {
    if (!loadedRef.current || !dirtyRef.current) return undefined;
    const timer = setTimeout(() => {
      dirtyRef.current = false;
      const store = window.electron && window.electron.store;
      if (store && store.set) Promise.resolve(store.set(STORE_KEY, recent)).catch(() => {});
    }, SAVE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [recent]);

  // A track start: once per track, and only once it plays.
  const trackKey = trackPositionKey(currentTrack);
  const ctxKey = currentTrack ? contextKey(currentTrack._playbackContext, currentTrack) : null;
  React.useEffect(() => {
    if (!isPlaying || !trackKey || !ctxKey) return;
    const id = `${ctxKey}#${trackKey}`;
    if (lastStartRef.current === id) return;
    lastStartRef.current = id;
    const track = currentTrackRef.current;
    const context = track._playbackContext;
    const upcoming = ((currentQueueRef && currentQueueRef.current) || []).filter((t) => t
      && trackPositionKey(t) !== trackKey && contextKey(t._playbackContext, t) === ctxKey);
    const now = Date.now();
    apply((list) => noteTrackStart(list, { context, track, upcoming }, now));
  }, [isPlaying, trackKey, ctxKey, apply, currentQueueRef]);

  // A track reaching the scrobble threshold counts as played.
  React.useEffect(() => {
    const mgr = window.scrobbleManager;
    if (!mgr || typeof mgr.addListenedListener !== 'function') return undefined;
    return mgr.addListenedListener((track) => {
      const context = track && track._playbackContext;
      if (!contextKey(context, track)) return;
      const now = Date.now();
      apply((list) => noteTrackPlayed(list, { context, track }, now));
    });
  }, [apply]);

  return recent;
}

module.exports = { useRecentContexts, RECENT_CONTEXTS_KEY: STORE_KEY };
