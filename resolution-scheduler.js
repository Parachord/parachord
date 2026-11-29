/**
 * ResolutionScheduler - Manages track resolution across visibility contexts
 *
 * Resolves only imminently-playable tracks based on:
 * 1. Queue (viewport + overscan + playback lookahead)
 * 2. Hover (single hovered track)
 * 3. Pools (spinoff/listen-along next 5)
 * 4. Page (viewport + overscan)
 * 5. Sidebar (visible friend tracks)
 * 6. Background (idle pre-resolution for collection/playlist tracks)
 */

// IIFE to avoid polluting global scope
(function() {
  const CONTEXT_PRIORITY = {
    queue: 1,
    hover: 2,
    pool: 3,
    page: 4,
    sidebar: 5,
    background: 6
  };
  const priorityType = (priority) =>
    Object.keys(CONTEXT_PRIORITY).find(type => CONTEXT_PRIORITY[type] === priority) || null;

  class ResolutionScheduler {
    constructor() {
      // Map of contextId -> { type, abortController, visibleTracks }
      this.contexts = new Map();

      // Map of trackKey -> { contextId, data, abortController, priority }
      this.pending = new Map();

      // Set of trackKeys currently being resolved
      this.inProgress = new Set();

      // Set of trackKeys that have been successfully resolved (to avoid re-resolution)
      this.resolved = new Set();

      // Currently hovered track
      this.hoverTrack = null;

      // Processing state
      this.isProcessing = false;
      this.resolveCallback = null;

      // Idle callback for background pre-resolution
      this.idleCallback = null;
      this.idleTimeoutId = null;
    }

    /**
     * Set the resolve callback function
     * @param {Function} callback - (trackData, signal) => Promise
     */
    // Whether work may start. A scheduler that isn't ready still takes work
    // (enqueue, visibility, aborts) but starts none: the app holds it until
    // the plug-ins have loaded, because a track resolved against no plug-ins
    // gets an empty answer, is marked resolved and is never asked again that
    // session. setReady(true) starts what was queued.
    setReady(ready) {
      this.ready = !!ready;
      if (this.ready) this._maybeProcess();
    }

    setResolveCallback(callback) {
      this.resolveCallback = callback;
    }

    /**
     * Set the idle callback function
     * Called when the scheduler becomes idle (no pending tracks)
     * @param {Function|null} callback - Callback to invoke when idle
     */
    setOnIdleCallback(callback) {
      this.idleCallback = callback;
      // Clear any existing idle timeout
      if (this.idleTimeoutId) {
        clearTimeout(this.idleTimeoutId);
        this.idleTimeoutId = null;
      }
      // If setting a callback and we're currently idle, schedule it
      if (callback && this.pending.size === 0 && !this.isProcessing) {
        this._scheduleIdleCallback();
      }
    }

    /**
     * Schedule the idle callback with a delay
     * @private
     */
    _scheduleIdleCallback() {
      if (!this.idleCallback) return;
      // Not ready: no idle pass either (setReady(true) gets one going).
      if (this.ready === false) return;
      // Clear any existing timeout
      if (this.idleTimeoutId) {
        clearTimeout(this.idleTimeoutId);
      }
      // Schedule idle callback after 2 seconds of inactivity
      this.idleTimeoutId = setTimeout(() => {
        this.idleTimeoutId = null;
        if (this.idleCallback && this.pending.size === 0 && !this.isProcessing) {
          this.idleCallback();
          // Re-schedule if still idle after callback
          if (this.pending.size === 0 && !this.isProcessing) {
            this._scheduleIdleCallback();
          }
        }
      }, 2000);
    }

    /**
     * Register a visibility context
     * @param {string} id - Unique context ID
     * @param {'queue'|'pool'|'page'|'sidebar'|'background'} type - Context type
     * @param {object} options - Context options
     * @param {number} options.playbackLookahead - Number of tracks ahead to keep resolved
     */
    registerContext(id, type, options = {}) {
      if (!CONTEXT_PRIORITY[type]) {
        throw new Error(`Invalid context type: ${type}`);
      }

      console.log(`📋 Scheduler: registerContext ${id} (type: ${type})`);
      this.contexts.set(id, {
        type,
        abortController: new AbortController(),
        visibleTracks: new Set(),
        playbackLookahead: options.playbackLookahead || 0,
        playbackIndex: 0
      });
    }

    /**
     * Unregister a context and abort its pending tracks
     * @param {string} id - Context ID
     */
    unregisterContext(id) {
      const context = this.contexts.get(id);
      if (!context) return;

      // Abort all tracks in this context
      this.abortContext(id);

      this.contexts.delete(id);
    }

    /**
     * Check if a context exists
     * @param {string} id - Context ID
     * @returns {boolean}
     */
    hasContext(id) {
      return this.contexts.has(id);
    }

    /**
     * Update which tracks are visible in a context
     * @param {string} contextId - Context ID
     * @param {Array<{key: string, data: object}>} visibleTracks - Currently visible tracks
     */
    updateVisibility(contextId, visibleTracks) {
      const context = this.contexts.get(contextId);
      if (!context) {
        // Silently no-op. IntersectionObserver callbacks fire asynchronously,
        // so during page-navigation transitions an in-flight callback can fire
        // between the old context's cleanup and the new context's register.
        // The caller can't prevent this without expensive synchronization;
        // dropping the visibility update is the correct behavior — the next
        // observer tick (or scroll event) will re-fire against the new
        // context with the current visible set.
        return;
      }
      // Hot path — only log in debug mode to avoid console storm

      const newVisibleKeys = new Set(visibleTracks.map(t => t.key));
      const oldVisibleKeys = context.visibleTracks;
      const newPriority = CONTEXT_PRIORITY[context.type];

      // Abort tracks that scrolled out of view
      for (const key of oldVisibleKeys) {
        if (!newVisibleKeys.has(key)) {
          this.abort(key);
        }
      }

      // Enqueue new visible tracks (or promote priority for already-pending ones)
      for (let i = 0; i < visibleTracks.length; i++) {
        const track = visibleTracks[i];
        if (oldVisibleKeys.has(track.key)) continue; // Already visible in this context

        const existing = this.pending.get(track.key);
        if (existing) {
          // Track already pending from another context — promote priority if higher
          if (newPriority < existing.priority) {
            existing.priority = newPriority;
            existing.visibilityIndex = i;
          }
        } else {
          this.enqueue(track.key, contextId, track.data, i);
        }
      }

      context.visibleTracks = newVisibleKeys;
    }

    /**
     * Enqueue a track for resolution
     * @param {string} trackKey - Unique track key
     * @param {string} contextId - Context ID
     * @param {object} data - Track data
     * @param {number} [visibilityIndex] - Position in the visible track list (for tiebreaking)
     */
    enqueue(trackKey, contextId, data, visibilityIndex) {
      if (this.pending.has(trackKey)) {
        // console.log(`📋 Scheduler: enqueue skipped (already pending): ${trackKey}`);
        return;
      }
      if (this.resolved.has(trackKey)) {
        // console.log(`📋 Scheduler: enqueue skipped (already resolved): ${trackKey}`);
        return;
      }

      const context = this.contexts.get(contextId);
      if (!context) {
        console.warn(`📋 Scheduler: enqueue failed (context not found): ${contextId}`);
        return;
      }
      // Hot path — skip per-track logging

      const priority = CONTEXT_PRIORITY[context.type];

      this.pending.set(trackKey, {
        contextId,
        data,
        priority,
        visibilityIndex: visibilityIndex ?? Infinity,
        abortController: new AbortController()
      });

      // Start processing if not already
      this._maybeProcess();
    }

    /**
     * Set the currently hovered track (promotes to priority 2)
     * @param {string} trackKey - Track key
     * @param {string} contextId - Context ID
     */
    setHoverTrack(trackKey, contextId) {
      this.hoverTrack = { trackKey, contextId };
    }

    /**
     * Clear the hover track
     */
    clearHoverTrack() {
      this.hoverTrack = null;
    }

    /**
     * Peek at the next track to resolve (highest priority, then by visibility position)
     * @returns {object|null}
     */
    peekNext() {
      let best = null;
      let bestPriority = Infinity;
      let bestVisibilityIndex = Infinity;

      for (const [trackKey, entry] of this.pending) {
        let priority = entry.priority;
        let isHover = false;

        // Check if this is the hover track
        if (this.hoverTrack?.trackKey === trackKey) {
          priority = CONTEXT_PRIORITY.hover;
          isHover = true;
        }

        // Pick by priority first, then by visibility index (top-of-list first)
        if (priority < bestPriority || (priority === bestPriority && (entry.visibilityIndex ?? Infinity) < bestVisibilityIndex)) {
          bestPriority = priority;
          bestVisibilityIndex = entry.visibilityIndex ?? Infinity;
          best = { trackKey, ...entry, isHover };
        }
      }

      return best;
    }

    /**
     * Dequeue a track (mark as no longer pending)
     * @param {string} trackKey - Track key
     */
    dequeue(trackKey) {
      const entry = this.pending.get(trackKey);
      if (entry) {
        this.pending.delete(trackKey);
        this.inProgress.delete(trackKey);

        // Remove from context's visible set
        const context = this.contexts.get(entry.contextId);
        if (context) {
          context.visibleTracks.delete(trackKey);
        }
      }
    }

    /**
     * Get abort signal for a track
     * @param {string} trackKey - Track key
     * @returns {AbortSignal|null}
     */
    getAbortSignal(trackKey) {
      const entry = this.pending.get(trackKey);
      return entry?.abortController.signal || null;
    }

    /**
     * Abort a specific track's resolution
     * @param {string} trackKey - Track key
     */
    abort(trackKey) {
      const entry = this.pending.get(trackKey);
      if (entry) {
        entry.abortController.abort();
        this.pending.delete(trackKey);
        this.inProgress.delete(trackKey);
      }

      // Clear hover if this was the hover track
      if (this.hoverTrack?.trackKey === trackKey) {
        this.hoverTrack = null;
      }
    }

    /**
     * Abort all pending tracks in a context
     * @param {string} contextId - Context ID
     * @param {object} options - Options
     * @param {boolean} options.afterCurrentBatch - If true, preserve in-progress tracks
     */
    abortContext(contextId, options = {}) {
      const { afterCurrentBatch = false } = options;
      const context = this.contexts.get(contextId);
      if (!context) return;

      // Abort context-level controller
      context.abortController.abort();

      // Abort all tracks in this context (except in-progress if afterCurrentBatch)
      for (const [trackKey, entry] of this.pending) {
        if (entry.contextId === contextId) {
          if (afterCurrentBatch && this.inProgress.has(trackKey)) {
            continue; // Preserve in-progress track
          }
          entry.abortController.abort();
          this.pending.delete(trackKey);
        }
      }

      context.visibleTracks.clear();

      // Create new controller for future use
      context.abortController = new AbortController();
    }

    /**
     * Check if a track is pending resolution
     * @param {string} trackKey - Track key
     * @returns {boolean}
     */
    hasPending(trackKey) {
      return this.pending.has(trackKey);
    }

    /**
     * Check if a track has been resolved
     * @param {string} trackKey - Track key
     * @returns {boolean}
     */
    hasResolved(trackKey) {
      return this.resolved.has(trackKey);
    }

    /**
     * Clear the resolved set and reset context visibility so all tracks
     * can be re-queued on the next updateVisibility call.
     * Call this when resolver settings change (enabled/disabled/reordered).
     */
    clearResolved() {
      const count = this.resolved.size;
      this.resolved.clear();
      // Clear visible track sets so updateVisibility treats them as new
      for (const [, context] of this.contexts) {
        context.visibleTracks.clear();
      }
      console.log(`📋 Scheduler: cleared ${count} resolved entries and reset visibility`);
    }

    /**
     * Get count of pending tracks
     * @returns {number}
     */
    getPendingCount() {
      return this.pending.size;
    }

    /**
     * Mark a track as in-progress (currently being resolved)
     * @param {string} trackKey - Track key
     */
    markInProgress(trackKey) {
      if (this.pending.has(trackKey)) {
        this.inProgress.add(trackKey);
      }
    }

    /**
     * Get count of in-progress tracks
     * @returns {number}
     */
    getInProgressCount() {
      return this.inProgress.size;
    }

    /**
     * Set the current playback index for a context
     * @param {string} contextId - Context ID
     * @param {number} index - Current playback index
     */
    setPlaybackIndex(contextId, index) {
      const context = this.contexts.get(contextId);
      if (context) {
        context.playbackIndex = index;
      }
    }

    /**
     * Get the playback lookahead range for a context
     * @param {string} contextId - Context ID
     * @returns {{start: number, end: number}|null}
     */
    getPlaybackLookaheadRange(contextId) {
      const context = this.contexts.get(contextId);
      if (!context || !context.playbackLookahead) return null;

      return {
        start: context.playbackIndex,
        end: context.playbackIndex + context.playbackLookahead
      };
    }

    /**
     * Check if an index is within the playback lookahead range
     * @param {string} contextId - Context ID
     * @param {number} index - Index to check
     * @returns {boolean}
     */
    isInPlaybackLookahead(contextId, index) {
      const range = this.getPlaybackLookaheadRange(contextId);
      if (!range) return false;

      return index >= range.start && index < range.end;
    }

    /**
     * Start processing if not already
     * @private
     */
    _maybeProcess() {
      if (this.ready === false) return;
      if (this.isProcessing) {
        // Hot path — skip logging when processor is busy
        return;
      }
      if (!this.resolveCallback) {
        console.warn(`📋 Scheduler: _maybeProcess skipped (no resolveCallback set)`);
        return;
      }
      // Only log process start (not skips)
      this._processNext();
    }

    /**
     * Process the next track in the queue
     * @private
     */
    async _processNext() {
      const next = this.peekNext();
      if (!next) {
        this.isProcessing = false;
        // Schedule idle callback when processing completes
        this._scheduleIdleCallback();
        return;
      }

      this.isProcessing = true;
      const { trackKey, data, abortController } = next;

      // Mark this track as in-progress before resolving
      this.markInProgress(trackKey);

      try {
        // Check if still visible before resolving
        if (!this.pending.has(trackKey)) {
          // Already aborted, move on
          this._processNext();
          return;
        }

        // The third argument says why the track is being resolved: the
        // context type of its (possibly promoted) priority, 'hover' for the
        // hovered row. resolveTrack treats a 'page' or 'hover' resolution
        // as on screen (#1532: a track with a local file then still gets
        // the cross-resolver fill; lib/enrichment-gate.js).
        await this.resolveCallback(data, abortController.signal, {
          contextId: next.contextId,
          contextType: next.isHover ? 'hover' : priorityType(next.priority),
        });

        // Only mark as resolved if the resolution wasn't aborted
        // The callback may return early without throwing if signal was aborted
        if (!abortController.signal.aborted) {
          this.resolved.add(trackKey);
        }

        // Remove from pending after resolution attempt
        this.dequeue(trackKey);
      } catch (error) {
        if (error.name !== 'AbortError') {
          console.error(`Resolution error for ${trackKey}:`, error);
        }
        // Don't add to resolved on error/abort - allow retry
        this.dequeue(trackKey);
      }

      // Rate limit: 150ms between resolutions
      await new Promise(resolve => setTimeout(resolve, 150));

      this._processNext();
    }
  }

  // Expose to global scope for browser
  if (typeof window !== 'undefined') {
    window.ResolutionScheduler = ResolutionScheduler;
  }

  // Export for Node.js (tests)
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { ResolutionScheduler, CONTEXT_PRIORITY };
  }
})();
