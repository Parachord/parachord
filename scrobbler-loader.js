/**
 * Parachord Scrobbler Loader
 *
 * Loads and manages scrobbler plugins for Last.fm, ListenBrainz, and Libre.fm
 * Makes scrobble manager available globally as window.scrobbleManager
 */

// A MusicBrainz MBID (recording, release or artist): a 36-char UUID. Guards
// every MBID that leaves for a service, so a half-set or garbage field never
// replaces a real one and no scrobble sends a value LB or Last.fm would
// reject silently.
const validMbid = (m) => typeof m === 'string' && /^[a-f0-9-]{36}$/i.test(m);

// How long a scrobble waits for its scrobble-time MBID lookup
// (ListenBrainzScrobbler._ensureMbidIdentity) before it goes out without one.
const MBID_LOOKUP_BUDGET_MS = 5000;

// ============================================================================
// ScrobbleManager - Manages scrobbling state and dispatches to enabled plugins
// ============================================================================

class ScrobbleManager {
  constructor() {
    this.plugins = new Map(); // pluginId -> plugin instance
    this.currentTrack = null;
    this.trackStartTime = null;
    this.scrobbleSubmitted = false;
    this.nowPlayingSent = false;
    this.progressCheckInterval = null;
    this.onScrobbleCallback = null; // Callback for when scrobble is submitted
    // Told when the playing track reaches the threshold, whether or not any
    // scrobbler is on: the app's "this counts as played" (the record of
    // unfinished playlists and albums, lib/recent-contexts.js, #1768).
    this.listenedListeners = new Set();
    // The failed-scrobble queue is read, changed and written back by both
    // queueFailedScrobble and retryFailedScrobbles: they run one at a time
    // (_queueTask), or one would write over what the other just saved.
    this._queueChain = Promise.resolve();
    // Set once a retry pass has run this session: a plugin that registers
    // after it (a playing plug-in's init, Subsonic's play reporting, #1546)
    // gets its own queued items retried then.
    this._retriedThisSession = false;
  }

  // Set callback to be notified when a scrobble is submitted
  setOnScrobbleCallback(callback) {
    this.onScrobbleCallback = callback;
  }

  // Hear each track that reaches the scrobble threshold (once per play; not
  // a resumed listen that already counted). Returns the unsubscribe.
  addListenedListener(fn) {
    if (typeof fn !== 'function') return () => {};
    this.listenedListeners.add(fn);
    return () => this.listenedListeners.delete(fn);
  }

  // Register a scrobbler plugin
  registerPlugin(plugin) {
    if (!plugin.id || !plugin.scrobble || !plugin.updateNowPlaying) {
      console.error('[ScrobbleManager] Invalid plugin:', plugin);
      return;
    }
    this.plugins.set(plugin.id, plugin);
    console.log(`[ScrobbleManager] Registered plugin: ${plugin.id}`);
    // Registered after this session's retry pass (the built-in scrobblers
    // register before it; a plugin's init runs once plugins load): retry
    // what was queued for it, which that pass kept waiting for it.
    if (this._retriedThisSession) {
      this.retryFailedScrobbles(plugin.id).catch((err) => {
        console.error(`[ScrobbleManager] Retry for ${plugin.id} failed:`, err);
      });
    }
  }

  // Unregister a plugin
  unregisterPlugin(pluginId) {
    this.plugins.delete(pluginId);
    console.log(`[ScrobbleManager] Unregistered plugin: ${pluginId}`);
  }

  // Get all registered plugins
  getPlugins() {
    return Array.from(this.plugins.values());
  }

  // Get enabled plugins only
  async getEnabledPlugins() {
    const enabled = [];
    for (const plugin of this.plugins.values()) {
      if (await plugin.isEnabled()) {
        enabled.push(plugin);
      }
    }
    return enabled;
  }

  // Called when a new track starts playing. continuesScrobbled: this play
  // carries on a listen that was already scrobbled (a restored queue's track
  // resumed where it was, #1319), so it isn't submitted again. The resume
  // threshold is on position, so a track paused past it scrobbled a second
  // time within a second of Play. Now Playing still goes out.
  async onTrackStart(track, { continuesScrobbled = false } = {}) {
    // Reset state for new track
    this.currentTrack = track;
    this.trackStartTime = Date.now();
    this.scrobbleSubmitted = !!continuesScrobbled;
    this.nowPlayingSent = false;
    if (continuesScrobbled) console.log('[ScrobbleManager] Resumed a listen that was already scrobbled; not scrobbling it again');

    // Validate track has required fields
    if (!track.title || !track.artist) {
      console.log('[ScrobbleManager] Track missing required fields, skipping');
      return;
    }

    // Skip tracks under 30 seconds
    if (track.duration && track.duration < 30) {
      console.log('[ScrobbleManager] Track under 30s, skipping');
      return;
    }

    // Send "Now Playing" to all enabled plugins
    const enabledPlugins = await this.getEnabledPlugins();
    for (const plugin of enabledPlugins) {
      try {
        await plugin.updateNowPlaying(track);
        console.log(`[ScrobbleManager] Now Playing sent to ${plugin.id}`);
      } catch (error) {
        console.error(`[ScrobbleManager] Now Playing failed for ${plugin.id}:`, error);
      }
    }
    this.nowPlayingSent = true;
  }

  // The player pollers learn the real duration from the media element after
  // onTrackStart already ran (search results carry duration 0). Patch the
  // stored track so the scrobble threshold can fire — without this, a track
  // whose duration was unknown at start never scrobbles: onProgressUpdate
  // returns immediately on a falsy duration.
  updateTrackDuration(seconds) {
    if (!this.currentTrack || typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0) return;
    if (!this.currentTrack.duration || this.currentTrack.duration <= 0 ||
        Math.abs(this.currentTrack.duration - seconds) > 2) {
      this.currentTrack.duration = seconds;
    }
  }

  // Called periodically with current playback progress (in seconds)
  async onProgressUpdate(progressSeconds) {
    if (!this.currentTrack || this.scrobbleSubmitted) {
      return;
    }

    const track = this.currentTrack;
    const duration = track.duration;

    if (!duration || duration < 30) {
      return;
    }

    // Scrobble threshold per Last.fm/ListenBrainz spec:
    // - At least 30 seconds of listening
    // - At least 50% of track OR 4 minutes, whichever is earlier
    const halfDuration = duration / 2;
    const fourMinutes = 240;
    const minListenTime = 30;
    const threshold = Math.max(minListenTime, Math.min(halfDuration, fourMinutes));

    if (progressSeconds >= threshold) {
      await this.submitScrobble();
    }
  }

  // Submit scrobble to all enabled plugins
  async submitScrobble() {
    if (this.scrobbleSubmitted || !this.currentTrack) {
      return;
    }

    this.scrobbleSubmitted = true;
    const track = this.currentTrack;
    const timestamp = Math.floor(this.trackStartTime / 1000); // Unix timestamp

    for (const listener of this.listenedListeners) {
      try { listener(track); } catch (error) {
        console.error('[ScrobbleManager] listened listener failed:', error);
      }
    }

    console.log(`[ScrobbleManager] Submitting scrobble: ${track.artist} - ${track.title}`);

    const enabledPlugins = await this.getEnabledPlugins();
    let anySuccess = false;
    const tookIt = [];
    for (const plugin of enabledPlugins) {
      try {
        await plugin.scrobble(track, timestamp);
        console.log(`[ScrobbleManager] Scrobble submitted to ${plugin.id}`);
        anySuccess = true;
        tookIt.push(plugin.id);
      } catch (error) {
        console.error(`[ScrobbleManager] Scrobble failed for ${plugin.id}:`, error);
        // Every failure is queued, auth errors too: a scrobble isn't lost
        // because the session ended. retryFailedScrobbles keeps a signed-out
        // scrobbler's items until the person signs in again (or 14 days).
        await this.queueFailedScrobble(plugin.id, track, timestamp, error.message);
      }
    }

    // A scrobbler the service signed out gets the play held for it (#1698):
    // queued without a call, kept by the retry pass while it's off (no attempt
    // counted), and sent once the person signs in again (setConfig). One the
    // person switched off themselves gets nothing.
    const enabledIds = new Set(enabledPlugins.map((p) => p.id));
    for (const plugin of this.plugins.values()) {
      if (enabledIds.has(plugin.id) || typeof plugin.signedOutByService !== 'function') continue;
      let held = false;
      try { held = await plugin.signedOutByService(); } catch (_e) { held = false; }
      if (held) await this.queueFailedScrobble(plugin.id, track, timestamp, 'Signed out by the service');
    }

    // A service that just took a scrobble is reachable and signed in, so send
    // what's queued for it now rather than at the next launch: a play that
    // failed on a network blip, or while its session had ended, goes as soon
    // as the service works again. That service's items only; a pass with
    // nothing queued for it reads the queue and stops.
    for (const pluginId of tookIt) {
      this.retryFailedScrobbles(pluginId).catch((err) => {
        console.error(`[ScrobbleManager] Retry for ${pluginId} failed:`, err);
      });
    }

    // Notify callback if any scrobble succeeded
    if (anySuccess && this.onScrobbleCallback) {
      try {
        this.onScrobbleCallback(track, timestamp);
      } catch (error) {
        console.error('[ScrobbleManager] onScrobbleCallback error:', error);
      }
    }
  }

  // Whether the playing track (isSameTrack picks it) has been scrobbled. The
  // queue's saved position records it, so a resume after a restart doesn't
  // scrobble it again.
  hasScrobbled(isSameTrack) {
    return !!(this.scrobbleSubmitted && this.currentTrack && typeof isSameTrack === 'function' && isSameTrack(this.currentTrack));
  }

  // Called when track ends or is skipped
  onTrackEnd() {
    this.currentTrack = null;
    this.trackStartTime = null;
  }

  // Run a read-change-write of the failed-scrobble queue after any that's
  // already running.
  _queueTask(fn) {
    const run = this._queueChain.then(fn, fn);
    this._queueChain = run.catch(() => {});
    return run;
  }

  // What a queued item keeps of the track: its title, artist, album and
  // length, plus what the plugin says its retry needs (an optional
  // plugin.queuedTrack(track) returning a small plain object: Subsonic's
  // song id and the source that played it). Never the whole track.
  _queuedTrackFor(pluginId, track) {
    const kept = {
      title: track.title,
      artist: track.artist,
      album: track.album,
      duration: track.duration
    };
    const plugin = this.plugins.get(pluginId);
    if (plugin && typeof plugin.queuedTrack === 'function') {
      try {
        const extra = plugin.queuedTrack(track);
        if (extra && typeof extra === 'object' && !Array.isArray(extra)) {
          for (const [key, value] of Object.entries(extra)) {
            if (key in kept) continue;
            if (value === null || ['string', 'number', 'boolean'].includes(typeof value)) kept[key] = value;
          }
        }
      } catch (err) {
        console.error(`[ScrobbleManager] queuedTrack failed for ${pluginId}:`, err);
      }
    }
    return kept;
  }

  // Queue failed scrobble for retry
  queueFailedScrobble(pluginId, track, timestamp, error) {
    return this._queueTask(() => this._queueFailedScrobble(pluginId, track, timestamp, error));
  }

  async _queueFailedScrobble(pluginId, track, timestamp, error) {
    try {
      const queue = await window.electron.store.get('scrobble-failed-queue') || [];
      queue.push({
        pluginId,
        track: this._queuedTrackFor(pluginId, track),
        timestamp,
        error,
        attempts: 1,
        queuedAt: Date.now()
      });
      // Keep only last 500 failed scrobbles
      if (queue.length > 500) {
        queue.splice(0, queue.length - 500);
      }
      await window.electron.store.set('scrobble-failed-queue', queue);
      console.log(`[ScrobbleManager] Queued failed scrobble for retry`);
    } catch (err) {
      console.error('[ScrobbleManager] Failed to queue scrobble:', err);
    }
  }

  // Retry failed scrobbles (call periodically or on app start). onlyPluginId:
  // retry that plugin's items only (it registered after this session's pass).
  retryFailedScrobbles(onlyPluginId = null) {
    this._retriedThisSession = true;
    return this._queueTask(() => this._retryFailedScrobbles(onlyPluginId));
  }

  async _retryFailedScrobbles(onlyPluginId) {
    const queue = await window.electron.store.get('scrobble-failed-queue') || [];
    if (queue.length === 0) return;
    const mine = onlyPluginId ? queue.filter(item => item.pluginId === onlyPluginId).length : queue.length;
    if (mine === 0) return;

    console.log(`[ScrobbleManager] Retrying ${mine} failed scrobbles${onlyPluginId ? ` for ${onlyPluginId}` : ''}`);
    const remaining = [];
    const failedPlugins = new Set(); // Skip remaining items after auth error for a plugin

    // Pre-check which plugins are enabled (one check per plugin, not per item)
    const pluginEnabled = new Map();
    for (const item of queue) {
      if (onlyPluginId && item.pluginId !== onlyPluginId) continue;
      if (!pluginEnabled.has(item.pluginId)) {
        const plugin = this.plugins.get(item.pluginId);
        pluginEnabled.set(item.pluginId, plugin && await plugin.isEnabled());
      }
    }

    for (const item of queue) {
      // Drop items older than 14 days
      if ((Date.now() - item.queuedAt) >= 14 * 24 * 60 * 60 * 1000) {
        console.log(`[ScrobbleManager] Dropping expired scrobble: ${item.track?.artist} - ${item.track?.title}`);
        continue;
      }

      // Another plugin's item, on a pass for one plugin: untouched.
      if (onlyPluginId && item.pluginId !== onlyPluginId) {
        remaining.push(item);
        continue;
      }

      // A plugin that hasn't registered (yet): keep the item. A playing
      // plug-in registers once plugins load, after the startup pass, and its
      // registration retries it then; one that never comes back expires
      // with the 14 days above. These used to be dropped here.
      if (!this.plugins.has(item.pluginId)) {
        remaining.push(item);
        continue;
      }

      // Skip disabled plugins — keep items for when user re-authenticates
      if (!pluginEnabled.get(item.pluginId)) {
        remaining.push(item);
        continue;
      }

      // Skip plugin entirely if an earlier retry hit an auth error
      if (failedPlugins.has(item.pluginId)) {
        remaining.push(item);
        continue;
      }

      try {
        await this.plugins.get(item.pluginId).scrobble(item.track, item.timestamp);
        console.log(`[ScrobbleManager] Retry successful for ${item.pluginId}`);
      } catch (error) {
        // Auth errors: stop retrying this plugin (session is dead)
        if (error.authError) {
          failedPlugins.add(item.pluginId);
          remaining.push(item);
          continue;
        }
        item.attempts++;
        item.error = error.message;
        if (item.attempts < 10) {
          remaining.push(item);
        } else {
          console.log(`[ScrobbleManager] Dropping scrobble after ${item.attempts} attempts`);
        }
      }
    }

    await window.electron.store.set('scrobble-failed-queue', remaining);
    if (remaining.length > 0) {
      console.log(`[ScrobbleManager] ${queue.length - remaining.length} retried/dropped, ${remaining.length} remaining`);
    }
  }
}


// ============================================================================
// BaseScrobbler - Base class for scrobbler plugins
// ============================================================================

class BaseScrobbler {
  constructor(id, name) {
    this.id = id;
    this.name = name;
  }

  // Check if this scrobbler is enabled and configured
  async isEnabled() {
    throw new Error('Subclass must implement isEnabled()');
  }

  // Signed in, whether or not scrobbling is switched on. Loved-track
  // syncing reads this, not isEnabled(): the "Scrobble to X" switch pauses
  // scrobbling only, and used to stop loved tracks too (2026-11-17).
  async isSignedIn() {
    return this.isEnabled();
  }

  // Get current configuration
  async getConfig() {
    const config = await window.electron.store.get(`scrobbler-config-${this.id}`);
    return config || {};
  }

  // Save configuration. A config that turns it on (a sign-in, or scrobbling
  // switched back on) sends the plays held for it while it was off (#1698).
  async setConfig(config) {
    const before = await this.getConfig();
    await window.electron.store.set(`scrobbler-config-${this.id}`, config);
    if (config && config.enabled && !(before && before.enabled)) {
      const manager = typeof window !== 'undefined' ? window.scrobbleManager : null;
      if (manager && typeof manager.retryFailedScrobbles === 'function') {
        manager.retryFailedScrobbles(this.id).catch((err) => {
          console.error(`[${this.name}] Sending held scrobbles failed:`, err);
        });
      }
    }
  }

  // Off because the service ended the session (it cleared it, turned
  // scrobbling off and kept why, `authError`), not because the person
  // switched it off: its plays are held until they sign in again (#1698).
  // Signing in writes a config without `authError`.
  async signedOutByService() {
    const config = await this.getConfig();
    // Not "switched off": unable to scrobble (no session), whatever the
    // switch says, since flipping it on doesn't sign anyone back in.
    return !!(config && config.authError) && !(await this.isEnabled());
  }

  // Update "Now Playing" status
  // track: { title, artist, album, duration, albumArt }
  async updateNowPlaying(track) {
    throw new Error('Subclass must implement updateNowPlaying()');
  }

  // Submit a scrobble
  // track: { title, artist, album, duration }
  // timestamp: Unix timestamp (seconds) when track started playing
  async scrobble(track, timestamp) {
    throw new Error('Subclass must implement scrobble()');
  }

  // Get authentication URL (for OAuth-based services)
  getAuthUrl() {
    return null;
  }

  // Handle OAuth callback (for OAuth-based services)
  async handleAuthCallback(params) {
    throw new Error('Subclass must implement handleAuthCallback() if using OAuth');
  }

  // Disconnect/logout
  async disconnect() {
    await window.electron.store.delete(`scrobbler-config-${this.id}`);
  }

  // Get connection status for UI
  async getConnectionStatus() {
    const config = await this.getConfig();
    return {
      connected: await this.isEnabled(),
      username: config.username || null,
      error: config.lastError || null
    };
  }
}


// ============================================================================
// ListenBrainzScrobbler - ListenBrainz scrobbler with token auth
// ============================================================================

// additional_info.submission_client_version: "<app version> (desktop)".
// It used to be a hard-coded "1.1.0" on every client, so two Parachord
// clients on one token were indistinguishable in duplicate-listen reports
// (parachord#1125). Mobile sends "<version> (android|ios)"; the platform
// names match the X-Parachord-Client allowlist. A missing version reads
// "unknown" rather than an invented one.
function formatSubmissionClientVersion(version) {
  const v = typeof version === 'string' ? version.trim() : '';
  return `${v || 'unknown'} (desktop)`;
}

class ListenBrainzScrobbler extends BaseScrobbler {
  constructor() {
    super('listenbrainz', 'ListenBrainz');
    this.apiBase = 'https://api.listenbrainz.org/1';
    this._appVersion = null;
  }

  // The app version from main (updater-get-version), fetched once and kept
  // for the session. A failed lookup is not kept, so the next submit retries.
  async _submissionClientVersion() {
    if (!this._appVersion) {
      try {
        const getVersion = window.electron && window.electron.updater && window.electron.updater.getVersion;
        const version = getVersion ? await getVersion() : null;
        if (typeof version === 'string' && version.trim()) this._appVersion = version.trim();
      } catch (e) {
        console.warn('[ListenBrainz] App version lookup failed:', e && e.message);
      }
    }
    return formatSubmissionClientVersion(this._appVersion);
  }

  async isEnabled() {
    const config = await this.getConfig();
    return !!(config.enabled && config.userToken);
  }

  async isSignedIn() {
    const config = await this.getConfig();
    return !!config.userToken;
  }

  // Derive playback-source enrichment for ListenBrainz `additional_info`.
  //
  // Three groups of fields:
  //
  //  1. `origin_url` + `music_service` + `music_service_name` — reflect the
  //     resolver that actually streamed (`track._activeResolver`). Lets
  //     readers (Achordion's track-links cache, the LB UI's "listen with"
  //     link, etc.) know the exact URL the user heard.
  //
  //  2. `spotify_id` and any future provider-specific ID slots LB adds —
  //     populated from the highest-confidence source available on the
  //     track regardless of which played. Even if we streamed via Apple
  //     Music, having a verified Spotify track ID on hand gives the
  //     read-side a known-correct cross-platform anchor.
  //
  //  3. `recording_mbid` / `release_mbid` / `artist_mbids` — when present
  //     on the track (typically via the MBID Mapper enrichment). LB itself
  //     accepts these and will skip its own mapping hop; Achordion uses
  //     them to key the match-cache row by MBID instead of waiting for
  //     LB's mapping to land.
  //
  // Designed to never throw — every field is independently optional. If
  // we can't derive a value (no _activeResolver, source missing IDs,
  // playback was localfiles, etc.) we just omit that key.
  //
  // This addresses the 46% Parachord-played-but-no-link gap reported in
  // https://github.com/jherskowitz/achordion/issues/72 (lever 2).
  _deriveSourceEnrichment(track) {
    const out = {};
    const sources = (track && track.sources) || {};
    const isHttp = (u) => typeof u === 'string' && /^https?:\/\//i.test(u);

    // Group 1 + 2: scan high-confidence sources for provider IDs, then
    // pick out the played source's URL/service identity.
    for (const resolverId of Object.keys(sources)) {
      const s = sources[resolverId];
      if (!s || s.noMatch) continue;
      const conf = typeof s.confidence === 'number' ? s.confidence : 0;
      if (conf < 0.95) continue;
      if (resolverId === 'spotify' && s.spotifyId && !out.spotify_id) {
        out.spotify_id = 'https://open.spotify.com/track/' + s.spotifyId;
      }
    }

    const playedId = track && track._activeResolver;
    const played = playedId ? sources[playedId] : null;
    if (played && !played.noMatch) {
      let originUrl = null, host = null, label = null;
      if (playedId === 'spotify' && played.spotifyId) {
        originUrl = 'https://open.spotify.com/track/' + played.spotifyId;
        host = 'spotify.com'; label = 'Spotify';
      } else if (playedId === 'applemusic') {
        originUrl = played.appleMusicUrl
          || (played.appleMusicId ? 'https://music.apple.com/us/song/' + played.appleMusicId : null);
        host = 'music.apple.com'; label = 'Apple Music';
      } else if (playedId === 'bandcamp') {
        originUrl = isHttp(played.bandcampUrl) ? played.bandcampUrl
          : (isHttp(played.url) ? played.url : null);
        host = 'bandcamp.com'; label = 'Bandcamp';
      } else if (playedId === 'soundcloud') {
        originUrl = isHttp(played.soundcloudUrl) ? played.soundcloudUrl
          : (isHttp(played.permalink_url) ? played.permalink_url
          : (isHttp(played.url) ? played.url : null));
        host = 'soundcloud.com'; label = 'SoundCloud';
      } else if (playedId === 'youtube' && played.youtubeId) {
        originUrl = 'https://www.youtube.com/watch?v=' + played.youtubeId;
        host = 'youtube.com'; label = 'YouTube';
      }
      // localfiles intentionally skipped — file:// is not shareable
      if (originUrl) out.origin_url = originUrl;
      if (host) out.music_service = host;
      if (label) out.music_service_name = label;
    }

    // Group 3: MBID enrichment.
    if (validMbid(track && track.mbid)) {
      out.recording_mbid = track.mbid;
    }
    if (validMbid(track && track.releaseMbid)) {
      out.release_mbid = track.releaseMbid;
    }
    if (Array.isArray(track && track.artistMbids)) {
      const valid = track.artistMbids.filter(validMbid);
      if (valid.length > 0) out.artist_mbids = valid;
    }

    // Group 4: ISRC. Recognized `additional_info` field on LB — server
    // preserves and surfaces it on the listen. Once the listen carries
    // the ISRC, Achordion's reader matches the play to the exact
    // recording directly, no fuzzy artist/title hop. Resolution reuses
    // window.pickTrackIsrc (parachord#894) — top-level then sources walk,
    // canonical regex + uppercase normalization — so byte-equivalent to
    // what the achordion track-links submit (parachord#892) sends.
    if (typeof window !== 'undefined' && typeof window.pickTrackIsrc === 'function') {
      const isrc = window.pickTrackIsrc(track);
      if (isrc) out.isrc = isrc;
    }

    return out;
  }

  // Give a listen its MBID identity if it never got one. The played track
  // carries `mbid` / `releaseMbid` / `artistMbids` when the MBID Mapper batch
  // enrichment (queue adds, playlist loads) ran before the play — but a track
  // played straight from search, or before its batch enrichment landed, or a
  // queued retry (the manager's retry queue keeps only title, artist, album
  // and length), reaches the scrobble threshold with none. This is the last
  // place that can ask: one lookup through window.resolveRecordingMbid (the
  // same mapper + labs acr-lookup path the rest of the app uses,
  // mbid-lookup.js), filling only what's missing, so an enrichment already on
  // the track always wins. A listen that carries recording_mbid / release_mbid
  // pins LB to the exact recording and release, and LB skips its own mapping
  // hop. Best-effort by contract: nothing here may fail or slow the scrobble
  // beyond the one lookup — a mapper that can't be reached submits the listen
  // without MBIDs, exactly as before. The lookup gets MBID_LOOKUP_BUDGET_MS:
  // the manager scrobbles to each plug-in in turn, ListenBrainz first, so a
  // mapper that takes the connection and never answers would otherwise hold
  // this listen and the Last.fm / Libre.fm scrobbles behind it. An answer
  // that lands after the budget is dropped, so it never changes the track
  // once the listen has gone.
  async _ensureMbidIdentity(track) {
    if (!track || !track.artist || !track.title) return;
    if (validMbid(track.mbid) && validMbid(track.releaseMbid)) return;
    if (typeof window === 'undefined' || typeof window.resolveRecordingMbid !== 'function') return;
    try {
      let timer;
      const outOfTime = new Promise((resolve) => {
        timer = setTimeout(() => resolve({ status: 'timeout', result: null }), MBID_LOOKUP_BUDGET_MS);
      });
      const lookup = window.resolveRecordingMbid(track.artist, track.title, track.album, { background: true });
      let answer;
      try {
        answer = await Promise.race([lookup, outOfTime]);
      } finally {
        clearTimeout(timer);
      }
      const { status, result } = answer || {};
      if (status !== 'hit' || !result || !validMbid(result.recording_mbid)) return;
      // The lookup goes by artist and title, so the answer can be another
      // recording of the song. Its release and artists belong to that
      // recording: take them only when the track had no recording of its own
      // (it takes the answer's) or the answer is the track's recording.
      // Otherwise leave them out and LB picks the release from the recording,
      // rather than pinning the listen to an album the played recording may
      // not be on (#1670).
      if (!validMbid(track.mbid)) track.mbid = result.recording_mbid;
      if (track.mbid.toLowerCase() !== result.recording_mbid.toLowerCase()) return;
      if (!validMbid(track.releaseMbid) && validMbid(result.release_mbid)) track.releaseMbid = result.release_mbid;
      if (!Array.isArray(track.artistMbids) && Array.isArray(result.artist_credit_mbids) && result.artist_credit_mbids.length > 0) {
        track.artistMbids = result.artist_credit_mbids;
      }
    } catch {
      // Mapper unreachable: the listen goes out without MBIDs, as before.
    }
  }

  async updateNowPlaying(track) {
    const config = await this.getConfig();
    if (!config.userToken) {
      throw new Error('ListenBrainz token not configured');
    }

    const payload = {
      listen_type: 'playing_now',
      payload: [{
        track_metadata: {
          artist_name: track.artist,
          track_name: track.title,
          release_name: track.album || undefined,
          additional_info: {
            media_player: 'Parachord',
            submission_client: 'Parachord',
            submission_client_version: await this._submissionClientVersion(),
            duration_ms: track.duration ? track.duration * 1000 : undefined,
            ...this._deriveSourceEnrichment(track)
          }
        }
      }]
    };

    const response = await window.electron.proxyFetch(`${this.apiBase}/submit-listens`, {
      method: 'POST',
      headers: {
        'Authorization': `Token ${config.userToken}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(payload)
    });

    if (!response.success) {
      throw new Error(`ListenBrainz API error: ${response.status || 'unknown'} - ${response.error || response.text}`);
    }

    return true;
  }

  async scrobble(track, timestamp) {
    const config = await this.getConfig();
    if (!config.userToken) {
      throw new Error('ListenBrainz token not configured');
    }

    // Last chance for the listen's MBID identity (see _ensureMbidIdentity):
    // the scrobble is the payload that matters, and the threshold wait has
    // given slower enrichments 30+ seconds to land.
    await this._ensureMbidIdentity(track);

    const payload = {
      listen_type: 'single',
      payload: [{
        listened_at: timestamp,
        track_metadata: {
          artist_name: track.artist,
          track_name: track.title,
          release_name: track.album || undefined,
          additional_info: {
            media_player: 'Parachord',
            submission_client: 'Parachord',
            submission_client_version: await this._submissionClientVersion(),
            duration_ms: track.duration ? track.duration * 1000 : undefined,
            ...this._deriveSourceEnrichment(track)
          }
        }
      }]
    };

    const response = await window.electron.proxyFetch(`${this.apiBase}/submit-listens`, {
      method: 'POST',
      headers: {
        'Authorization': `Token ${config.userToken}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(payload)
    });

    if (!response.success) {
      throw new Error(`ListenBrainz API error: ${response.status || 'unknown'} - ${response.error || response.text}`);
    }

    return true;
  }

  // What a queued retry of a failed scrobble keeps beyond title, artist,
  // album and length (the manager's _queuedTrackFor asks): the listen's MBID
  // identity, so a retry after a network failure carries the recording_mbid
  // and release_mbid the original listen had — both known means no second
  // mapper ask; only one known and the backstop below re-asks for the other.
  // artist_mbids can't ride (the queue keeps plain values only); LB re-derives
  // it.
  queuedTrack(track) {
    const out = {};
    if (validMbid(track && track.mbid)) out.mbid = track.mbid;
    if (validMbid(track && track.releaseMbid)) out.releaseMbid = track.releaseMbid;
    return out;
  }

  // Submit love feedback to ListenBrainz. Used by the optional opt-in
  // "push loved tracks" feature (see docs/plans/2026-05-03-loved-tracks-
  // scrobbler-push-design.md). LB requires a recording_mbid — caller is
  // responsible for resolving via track.mbid or the MBID Mapper before
  // calling. /feedback/recording-feedback does not accept a backdate;
  // the remote stamps "loved at" the call time.
  async loveTrack(track) {
    const config = await this.getConfig();
    if (!config.userToken) {
      throw new Error('ListenBrainz token not configured');
    }
    if (!track?.mbid || !/^[a-f0-9-]{36}$/i.test(track.mbid)) {
      throw new Error('loveTrack requires track.mbid (36-char UUID)');
    }
    const response = await window.electron.proxyFetch(`${this.apiBase}/feedback/recording-feedback`, {
      method: 'POST',
      headers: {
        'Authorization': `Token ${config.userToken}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ recording_mbid: track.mbid, score: 1 })
    });
    if (!response.success) {
      throw new Error(`ListenBrainz love failed: ${response.status || 'unknown'} - ${response.error || response.text}`);
    }
    return true;
  }

  // Fetch one page of the user's loved-recording feedback (parachord#1071,
  // the import half of the loved-tracks sync). Public endpoint: no token
  // needed and none sent. The caller maps the page via
  // parseListenbrainzFeedbackPage (src/renderer/lib/love-import.js) and
  // walks offset pages newest-first (feedback is ORDER BY created DESC) until
  // the import cursor's stop marker. A user the server doesn't know answers
  // 404.
  // `username` reads someone's loves without the scrobbling sign-in (the
  // plug-in account's username); without it, the sign-in's.
  async getLovedTracksPage({ offset = 0, count = 100, username } = {}) {
    const user = username || (await this.getConfig()).username;
    if (!user) {
      throw new Error('Not connected');
    }
    const url = `${this.apiBase}/feedback/user/${encodeURIComponent(user)}/get-feedback`
      + `?score=1&count=${count}&offset=${offset}&metadata=true`;
    const response = await window.electron.proxyFetch(url);
    if (!response.success) {
      if (response.status === 404) throw new Error('ListenBrainz user not found');
      throw new Error(`ListenBrainz loved-feedback fetch failed: ${response.status || 'unknown'} - ${response.error || response.text}`);
    }
    try {
      return JSON.parse(response.text);
    } catch (parseErr) {
      throw new Error(`Failed to parse API response as JSON: ${(response.text || '').substring(0, 200)}`);
    }
  }

  // Validate token by fetching user info
  async validateToken(token) {
    const response = await window.electron.proxyFetch(`${this.apiBase}/validate-token`, {
      headers: {
        'Authorization': `Token ${token}`
      }
    });

    if (!response.success) {
      return { valid: false, error: 'Invalid token' };
    }

    let data;
    try {
      data = JSON.parse(response.text);
    } catch (parseErr) {
      throw new Error(`Failed to parse API response as JSON: ${(response.text || '').substring(0, 200)}`);
    }
    return {
      valid: data.valid,
      username: data.user_name,
      error: data.valid ? null : 'Token validation failed'
    };
  }

  // Connect with token
  async connect(token) {
    const validation = await this.validateToken(token);
    if (!validation.valid) {
      throw new Error(validation.error || 'Invalid token');
    }

    await this.setConfig({
      enabled: true,
      userToken: token,
      username: validation.username,
      connectedAt: Date.now()
    });

    return { username: validation.username };
  }
}


// ============================================================================
// LastFmScrobbler - Last.fm scrobbler with API key + session key + MD5 sigs
// ============================================================================

// A Last.fm error code from a parsed reply body, or null. (The same rule as
// lastfmErrorCode in src/renderer/lib/lastfm-key.js; this file is a classic
// script and can't require it.)
function lastfmReplyCode(body) {
  if (!body || typeof body !== 'object' || body.error === undefined || body.error === null) return null;
  const code = Number(body.error);
  return Number.isFinite(code) ? code : null;
}

class LastFmScrobbler extends BaseScrobbler {
  constructor() {
    super('lastfm', 'Last.fm');
    this.apiBase = 'https://ws.audioscrobbler.com/2.0/';
    // These would be set from environment or config
    this.apiKey = null;
    this.apiSecret = null;
  }

  // Set API credentials (called during app init). Last.fm's own scrobbler
  // then reads them from its key source instead (setKeySource); these stay
  // the pair for a scrobbler without one (Libre.fm, tests).
  setApiCredentials(apiKey, apiSecret) {
    this.apiKey = apiKey;
    this.apiSecret = apiSecret;
  }

  // The app's Last.fm key state (src/renderer/lib/lastfm-key.js,
  // window.lastfmKeys), read at every call so a key saved in Settings counts
  // at once (#1538). Reads and sign-in use its choice (the person's own key
  // unless Last.fm turned it down this session, else the built-in pair);
  // session calls use the pair their session was made with (sessionPair).
  setKeySource(keys) {
    this.keySource = keys || null;
  }

  // The key and secret for a call that carries no session, always as a pair.
  credentials(signed = true) {
    if (this.keySource) return signed ? this.keySource.signedPair() : this.keySource.readPair();
    return { apiKey: this.apiKey, apiSecret: this.apiSecret, own: false };
  }

  // The pair a session-carrying call (`sk`) is signed with: the pair the
  // session was made with (config.sessionApiKey, recorded at sign-in or on
  // the first call that works), never a fallback, since a session belongs to
  // its API key. A session from before that field uses the pair the
  // scrobbler always used: the person's key and secret if both are saved.
  sessionPair(config) {
    if (!this.keySource) return this.credentials();
    return this.keySource.pairForKey(config && config.sessionApiKey) || this.keySource.storedSignedPair();
  }

  // Runs attempt(pair) → { code, result } for a call with no session. With a
  // key source, a refusal of the person's key (error 10/26) retries once with
  // the built-in pair, and a refusal of the built-in key throws "Last.fm
  // unavailable" (err.lastfmUnavailable).
  async withKey(signed, attempt) {
    if (this.keySource && typeof this.keySource.call === 'function') {
      return this.keySource.call({ signed }, attempt);
    }
    return (await attempt(this.credentials(signed))).result;
  }

  async isEnabled() {
    const config = await this.getConfig();
    return !!(config.enabled && config.sessionKey && this.credentials().apiKey);
  }

  async isSignedIn() {
    const config = await this.getConfig();
    return !!(config.sessionKey && this.credentials().apiKey);
  }

  // Generate MD5 signature for Last.fm API. `apiSecret` is the secret of the
  // pair the call is made with (never another pair's).
  async generateSignature(params, apiSecret = this.credentials().apiSecret) {
    // Sort parameters alphabetically and concatenate
    const sortedKeys = Object.keys(params).sort();
    let sigString = '';
    for (const key of sortedKeys) {
      if (key !== 'format' && params[key] !== undefined) {
        sigString += key + params[key];
      }
    }
    sigString += apiSecret;

    // MD5 hash - use IPC to main process for crypto
    return window.electron.crypto.md5(sigString);
  }

  // Make signed API request
  async apiRequest(method, params, httpMethod = 'POST') {
    const config = await this.getConfig();

    // Signed with the session's own pair (sessionPair): a session call never
    // switches keys, whatever reads are doing.
    const pair = this.sessionPair(config);
    const requestParams = {
      method,
      api_key: pair.apiKey,
      sk: config.sessionKey,
      format: 'json',
      ...params
    };

    // Generate signature (excluding 'format' parameter)
    const sig = await this.generateSignature(requestParams, pair.apiSecret);
    requestParams.api_sig = sig;

    // Build form body
    const body = new URLSearchParams();
    for (const [key, value] of Object.entries(requestParams)) {
      if (value !== undefined) {
        body.append(key, value);
      }
    }

    const response = await window.electron.proxyFetch(this.apiBase, {
      method: httpMethod,
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded'
      },
      body: body.toString()
    });

    // Parse response body (Last.fm returns JSON with error details even on non-2xx status)
    let data;
    const responseText = response.text || '';
    try {
      data = JSON.parse(responseText);
    } catch (parseErr) {
      // If we can't parse JSON and the request failed, throw with HTTP status
      if (!response.success) {
        throw new Error(`Last.fm API request failed: ${response.error || `HTTP ${response.status}`}`);
      }
      throw new Error(`Failed to parse API response as JSON: ${responseText.substring(0, 200)}`);
    }

    // Check for Last.fm API error in the parsed response
    if (data.error) {
      const errorCode = Number(data.error);
      const errorMessage = data.message || 'Unknown error';

      // The session's API key refused (10 invalid, 26 suspended), #1538.
      // The built-in key: Last.fm is unavailable, the session is kept and the
      // scrobble is queued. The person's own key: reads switch to the
      // built-in key at once (noteReply), but the session stays until the
      // refusal repeats on the next signed call, since a 10 or 26 can be a
      // blip; then it's signed out and they're asked to sign in again (the
      // new session is made with the built-in pair, signedPair()).
      if (this.keySource && (errorCode === 10 || errorCode === 26)) {
        if (!pair.own) throw this.keySource.unavailableError(errorCode);
        this.keySource.noteReply(pair, errorCode);
        this._ownKeyRefusals = (this._ownKeyRefusals || 0) + 1;
        const OWN_KEY_REFUSAL_THRESHOLD = 2;
        if (this._ownKeyRefusals >= OWN_KEY_REFUSAL_THRESHOLD) {
          console.warn(`[${this.name}] The session's API key was refused ${this._ownKeyRefusals} times in a row (error ${errorCode}). Clearing session key.`);
          const userMessage = 'Last.fm turned down your own API key, and your Last.fm sign-in was made with it. Sign in to Last.fm again to keep scrobbling.';
          const latest = await this.getConfig();
          await this.setConfig({ ...latest, sessionKey: null, sessionApiKey: null, enabled: false, authError: userMessage });
          window.dispatchEvent(new CustomEvent('scrobbler-auth-error', {
            detail: { scrobblerId: this.id, errorCode, errorMessage, userMessage }
          }));
          this._ownKeyRefusals = 0;
          const err = new Error(`${this.name} API error ${errorCode}: ${errorMessage}`);
          err.authError = true;
          err.userMessage = userMessage;
          throw err;
        }
        console.warn(`[${this.name}] The session's API key was refused (error ${errorCode}, ${this._ownKeyRefusals}/${OWN_KEY_REFUSAL_THRESHOLD}). Checking again on the next call.`);
        const err = new Error(`${this.name} API error ${errorCode}: ${errorMessage}`);
        err.authErrorTransient = true;
        throw err;
      }

      // Auth errors (9, and 10/26 without a key source): session key invalid,
      // API key invalid, or suspended.
      // Last.fm returns these for genuine session expiry but ALSO occasionally
      // returns code 9 during transient backend hiccups (rate-limit windows,
      // replication lag). To avoid killing a healthy session on a single
      // transient blip, require 3 CONSECUTIVE auth errors before clearing.
      // Any successful API request resets the counter.
      if (errorCode === 9 || errorCode === 10 || errorCode === 26) {
        this._consecutiveAuthErrors = (this._consecutiveAuthErrors || 0) + 1;
        const AUTH_ERROR_THRESHOLD = 3;
        if (this._consecutiveAuthErrors >= AUTH_ERROR_THRESHOLD) {
          console.warn(`[${this.name}] Auth error ${errorCode} (${this._consecutiveAuthErrors} consecutive): ${errorMessage}. Clearing session key.`);
          const config = await this.getConfig();
          await this.setConfig({ ...config, sessionKey: null, enabled: false, authError: errorMessage });
          window.dispatchEvent(new CustomEvent('scrobbler-auth-error', {
            detail: { scrobblerId: this.id, errorCode, errorMessage }
          }));
          this._consecutiveAuthErrors = 0;
          const err = new Error(`${this.name} API error ${errorCode}: ${errorMessage}`);
          err.authError = true;
          throw err;
        }
        console.warn(`[${this.name}] Auth error ${errorCode} (${this._consecutiveAuthErrors}/${AUTH_ERROR_THRESHOLD}): ${errorMessage}. Treating as transient — will retry on next call.`);
        const err = new Error(`${this.name} API error ${errorCode}: ${errorMessage}`);
        err.authErrorTransient = true;
        throw err;
      }

      throw new Error(`${this.name} API error ${errorCode}: ${errorMessage}`);
    }

    // If HTTP request failed but no JSON error code, throw generic error
    if (!response.success) {
      throw new Error(`Last.fm API request failed: ${response.error || `HTTP ${response.status}`}`);
    }

    // Successful response — reset the consecutive auth-error counters so any
    // future transient blip doesn't get conflated with stale prior errors.
    this._consecutiveAuthErrors = 0;
    this._ownKeyRefusals = 0;

    // A session from before sessionApiKey was recorded: the pair that just
    // worked is the session's, so later calls keep signing with it (#1538).
    if (this.keySource && config.sessionKey && !config.sessionApiKey && pair.apiKey) {
      const latest = await this.getConfig();
      if (latest.sessionKey === config.sessionKey && !latest.sessionApiKey) {
        await this.setConfig({ ...latest, sessionApiKey: pair.apiKey });
      }
    }

    return data;
  }

  async updateNowPlaying(track) {
    await this.apiRequest('track.updateNowPlaying', {
      artist: track.artist,
      track: track.title,
      album: track.album || undefined,
      duration: track.duration || undefined
    });
    return true;
  }

  async scrobble(track, timestamp) {
    await this.apiRequest('track.scrobble', {
      'artist[0]': track.artist,
      'track[0]': track.title,
      'timestamp[0]': timestamp,
      'album[0]': track.album || undefined,
      'duration[0]': track.duration || undefined,
      // Recording MBID from the track's MBID Mapper enrichment, when it
      // reached the played track (use-playback-engine.js mbidIdentity):
      // scrobbling by MBID pins the scrobble to the exact recording instead
      // of a fuzzy artist/title match. ListenBrainz listens get the same
      // identity in additional_info (ListenBrainzScrobble
      // _deriveSourceEnrichment).
      'mbid[0]': validMbid(track.mbid) ? track.mbid : undefined
    });
    return true;
  }

  // Mark a track as loved on Last.fm. Used by the optional opt-in
  // "push loved tracks" feature (see docs/plans/2026-05-03-loved-tracks-
  // scrobbler-push-design.md). track.love does not accept a backdate
  // param — the remote stamps the love at the time of the call.
  async loveTrack(track) {
    if (!track || !track.artist || !track.title) {
      throw new Error('loveTrack requires artist + title');
    }
    const params = {
      artist: track.artist,
      track: track.title,
    };
    if (track.mbid && /^[a-f0-9-]{36}$/i.test(track.mbid)) params.mbid = track.mbid;
    await this.apiRequest('track.love', params);
    return true;
  }

  // Fetch one page of the user's loved tracks (parachord#1071, the import
  // half of the loved-tracks sync). user.getLovedTracks is a read method: API
  // key + username only, no session key and no signature, which also keeps
  // the signed-request auth-error handling out of a read path that can't
  // auth-expire. The caller maps the page via parseLastfmLovedPage
  // (src/renderer/lib/love-import.js) and walks pages newest-first until the
  // import cursor's stop marker. Past the last page Last.fm returns an empty
  // list rather than an error.
  // `username` reads someone's loves without the scrobbling sign-in (the
  // plug-in account's username); without it, the sign-in's.
  async getLovedTracksPage({ page = 1, count = 200, username } = {}) {
    const user = username || (await this.getConfig()).username;
    if (!user || !this.credentials(false).apiKey) {
      throw new Error('Not connected');
    }
    const data = await this.withKey(false, async (pair) => {
      const params = new URLSearchParams({
        method: 'user.getLovedTracks',
        user,
        api_key: pair.apiKey,
        format: 'json',
        page: String(page),
        limit: String(count),
      });
      const { response, data: body } = await this.getJson(`${this.apiBase}?${params.toString()}`);
      const code = lastfmReplyCode(body);
      if (code !== null) return { code, result: body };
      if (!response.success) {
        throw new Error(`Last.fm request failed: ${response.error || `HTTP ${response.status}`}`);
      }
      if (body === undefined) {
        throw new Error(`Failed to parse API response as JSON: ${(response.text || '').substring(0, 200)}`);
      }
      return { code: null, result: body };
    });
    if (data && data.error) {
      throw new Error(data.message || `Last.fm error ${data.error}`);
    }
    return data;
  }

  // A GET through main's proxyFetch: the reply and its parsed JSON body
  // (undefined when it isn't JSON). Last.fm sends a JSON error body with a
  // non-2xx status, so the body is read either way.
  async getJson(url) {
    const response = await window.electron.proxyFetch(url);
    let data;
    try { data = JSON.parse(response.text); } catch (_e) { data = undefined; }
    return { response, data };
  }

  // Get auth token for desktop auth flow. The token belongs to the API key
  // it was asked with, so that pair is kept (authPair) for the sign-in page
  // and the session exchange.
  async getAuthToken() {
    return this.withKey(true, async (pair) => {
      const { response, data } = await this.getJson(
        `${this.apiBase}?method=auth.getToken&api_key=${encodeURIComponent(pair.apiKey)}&format=json`
      );
      const code = lastfmReplyCode(data);
      if (code === 10 || code === 26) return { code, result: null };
      if (code !== null) {
        throw new Error(`Failed to get auth token: ${data.message}`);
      }
      if (!response.success) {
        throw new Error(`Failed to get auth token: ${response.error || response.status}`);
      }
      if (data === undefined) {
        throw new Error(`Failed to parse API response as JSON: ${(response.text || '').substring(0, 200)}`);
      }
      this.authPair = pair;
      return { code: null, result: data.token };
    });
  }

  // Get auth URL for user to authorize
  getAuthUrl(token, pair = this.authPair || this.credentials()) {
    return `https://www.last.fm/api/auth/?api_key=${pair.apiKey}&token=${token}`;
  }

  // Exchange token for session key after user authorizes, with the pair the
  // token was asked with (a token is no good with another key). A refused key
  // (10/26) or a dead token (4 invalid, 15 expired) can't come right by
  // polling: the error asks for a new sign-in and stops the poll.
  async getSession(token, pair = this.authPair || this.credentials()) {
    const params = {
      method: 'auth.getSession',
      api_key: pair.apiKey,
      token: token
    };
    const sig = await this.generateSignature(params, pair.apiSecret);

    const { response, data } = await this.getJson(
      `${this.apiBase}?method=auth.getSession&api_key=${pair.apiKey}&token=${token}&api_sig=${sig}&format=json`
    );
    const code = lastfmReplyCode(data);
    if (code !== null) {
      const err = new Error(`Failed to get session: ${data.message}`);
      if (code === 10 || code === 26 || code === 4 || code === 15) {
        if (this.keySource && typeof this.keySource.noteReply === 'function') this.keySource.noteReply(pair, code);
        err.stopPolling = true;
        err.userMessage = `Couldn’t finish signing in to ${this.name}. Sign in to ${this.name} again.`;
      }
      throw err;
    }
    if (!response.success) {
      throw new Error(`Failed to get session: ${response.error || response.status}`);
    }
    if (data === undefined) {
      throw new Error(`Failed to parse API response as JSON: ${(response.text || '').substring(0, 200)}`);
    }

    return {
      sessionKey: data.session.key,
      username: data.session.name,
      apiKey: pair.apiKey
    };
  }

  // Full auth flow - returns URL, then auto-polls for completion
  async startAuth() {
    const token = await this.getAuthToken();
    const authUrl = this.getAuthUrl(token);

    // Store token temporarily
    await this.setConfig({
      ...await this.getConfig(),
      pendingToken: token,
      authPolling: true
    });

    // Start polling for auth completion in background
    this.startAuthPolling(token);

    return { authUrl, token };
  }

  // Poll for auth completion (called automatically after startAuth)
  startAuthPolling(token) {
    // Clear any existing polling
    if (this.authPollInterval) {
      clearInterval(this.authPollInterval);
    }

    let attempts = 0;
    const maxAttempts = 60; // 5 minutes at 5-second intervals

    console.log(`[${this.name}] Starting auth polling...`);

    this.authPollInterval = setInterval(async () => {
      attempts++;

      try {
        const session = await this.getSession(token);

        // Success! User has authorized
        console.log(`[${this.name}] Auth polling: authorization detected!`);
        clearInterval(this.authPollInterval);
        this.authPollInterval = null;

        await this.setConfig({
          enabled: true,
          sessionKey: session.sessionKey,
          // The API key the session belongs to (apiRequest's error 9 check).
          sessionApiKey: session.apiKey || null,
          username: session.username,
          connectedAt: Date.now(),
          pendingToken: null,
          authPolling: false
        });

        // Emit event for UI to update
        window.dispatchEvent(new CustomEvent('scrobbler-auth-complete', {
          detail: { scrobblerId: this.id, username: session.username }
        }));
      } catch (error) {
        // A refused key or a dead token: stop, and ask for a new sign-in.
        if (error && error.stopPolling) {
          console.warn(`[${this.name}] Auth polling stopped: ${error.message}`);
          clearInterval(this.authPollInterval);
          this.authPollInterval = null;
          const config = await this.getConfig();
          await this.setConfig({ ...config, pendingToken: null, authPolling: false });
          window.dispatchEvent(new CustomEvent('scrobbler-auth-error', {
            detail: { scrobblerId: this.id, errorMessage: error.message, userMessage: error.userMessage }
          }));
          return;
        }
        // Token not yet authorized, keep polling
        if (attempts >= maxAttempts) {
          console.log(`[${this.name}] Auth polling timed out after ${maxAttempts} attempts`);
          clearInterval(this.authPollInterval);
          this.authPollInterval = null;

          // Clear pending state
          const config = await this.getConfig();
          await this.setConfig({
            ...config,
            pendingToken: null,
            authPolling: false
          });
        }
      }
    }, 5000); // Poll every 5 seconds
  }

  // Stop polling (if user cancels)
  stopAuthPolling() {
    if (this.authPollInterval) {
      clearInterval(this.authPollInterval);
      this.authPollInterval = null;
      console.log(`[${this.name}] Auth polling stopped`);
    }
  }

  // Complete auth after user approves (manual fallback)
  async completeAuth() {
    const config = await this.getConfig();
    if (!config.pendingToken) {
      throw new Error('No pending auth token');
    }

    const session = await this.getSession(config.pendingToken);

    await this.setConfig({
      enabled: true,
      sessionKey: session.sessionKey,
      sessionApiKey: session.apiKey || null,
      username: session.username,
      connectedAt: Date.now(),
      pendingToken: null
    });

    return { username: session.username };
  }
}


// ============================================================================
// LibreFmScrobbler - Libre.fm scrobbler (Last.fm-compatible API)
// ============================================================================

class LibreFmScrobbler extends LastFmScrobbler {
  constructor() {
    super();
    this.id = 'librefm';
    this.name = 'Libre.fm';
    this.apiBase = 'https://libre.fm/2.0/';
    // Libre.fm accepts placeholder API key/secret
    this.apiKey = '00000000000000000000000000000000';
    this.apiSecret = '00000000000000000000000000000000';
  }

  // Override to use username/password auth instead of OAuth
  async connectWithPassword(username, password) {
    // Libre.fm uses authToken = md5(lowercased_username + md5(password))
    const passwordHash = await window.electron.crypto.md5(password);
    const authToken = await window.electron.crypto.md5(username.toLowerCase() + passwordHash);

    const params = {
      method: 'auth.getMobileSession',
      username: username,
      authToken: authToken,
      api_key: this.apiKey
    };
    const sig = await this.generateSignature(params);

    const body = new URLSearchParams();
    body.append('method', 'auth.getMobileSession');
    body.append('username', username);
    body.append('authToken', authToken);
    body.append('api_key', this.apiKey);
    body.append('api_sig', sig);
    body.append('format', 'json');

    const response = await window.electron.proxyFetch(this.apiBase, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded'
      },
      body: body.toString()
    });

    if (!response.success) {
      throw new Error(`Libre.fm auth request failed: ${response.error || response.status}`);
    }

    let data;
    try {
      data = JSON.parse(response.text);
    } catch (parseErr) {
      throw new Error(`Failed to parse API response as JSON: ${(response.text || '').substring(0, 200)}`);
    }

    if (data.error) {
      throw new Error(`Libre.fm auth failed: ${data.message}`);
    }

    await this.setConfig({
      enabled: true,
      sessionKey: data.session.key,
      username: data.session.name,
      connectedAt: Date.now()
    });

    return { username: data.session.name };
  }

  // Override auth URL for Libre.fm
  getAuthUrl(token) {
    return `https://libre.fm/api/auth/?api_key=${this.apiKey}&token=${token}`;
  }

  // Libre.fm also supports the desktop auth flow
  async startAuth() {
    // Use same flow as Last.fm but with Libre.fm endpoints
    const response = await window.electron.proxyFetch(
      `${this.apiBase}?method=auth.getToken&api_key=${this.apiKey}&format=json`
    );
    if (!response.success) {
      throw new Error(`Failed to get auth token: ${response.error || response.status}`);
    }
    let data;
    try {
      data = JSON.parse(response.text);
    } catch (parseErr) {
      throw new Error(`Failed to parse API response as JSON: ${(response.text || '').substring(0, 200)}`);
    }

    if (data.error) {
      throw new Error(`Failed to get auth token: ${data.message}`);
    }

    const authUrl = this.getAuthUrl(data.token);

    await this.setConfig({
      ...await this.getConfig(),
      pendingToken: data.token,
      authPolling: true
    });

    // Start polling for auth completion (inherited from parent)
    this.startAuthPolling(data.token);

    return { authUrl, token: data.token };
  }
}


// ============================================================================
// Create singleton instances and export globally
// ============================================================================

// Create singleton scrobble manager
const scrobbleManager = new ScrobbleManager();

// Create singleton scrobbler instances
const listenbrainzScrobbler = new ListenBrainzScrobbler();
const lastfmScrobbler = new LastFmScrobbler();
const librefmScrobbler = new LibreFmScrobbler();

// All available scrobblers
const scrobblers = [
  listenbrainzScrobbler,
  lastfmScrobbler,
  librefmScrobbler
];

// Initialize all scrobblers and register with manager
async function initializeScrobblers(config = {}) {
  // Set Last.fm API credentials if provided
  if (config.lastfmApiKey && config.lastfmApiSecret) {
    lastfmScrobbler.setApiCredentials(config.lastfmApiKey, config.lastfmApiSecret);
  }
  // The app's key state (src/renderer/lib/lastfm-key.js): Last.fm's key and
  // secret are read from it at each call from now on.
  if (config.lastfmKeys) {
    lastfmScrobbler.setKeySource(config.lastfmKeys);
  }

  // Register all scrobblers with the manager
  for (const scrobbler of scrobblers) {
    scrobbleManager.registerPlugin(scrobbler);
  }

  // Retry any failed scrobbles from previous session
  await scrobbleManager.retryFailedScrobbles();

  console.log('[Scrobblers] Initialized', scrobblers.length, 'scrobbler plugins');
  return scrobblers;
}

// Get scrobbler by ID
function getScrobbler(id) {
  return scrobblers.find(s => s.id === id);
}

// Export for use in main app via window object
if (typeof window !== 'undefined') {
  window.scrobbleManager = scrobbleManager;
  window.scrobblers = scrobblers;
  window.initializeScrobblers = initializeScrobblers;
  window.getScrobbler = getScrobbler;
  window.listenbrainzScrobbler = listenbrainzScrobbler;
  window.lastfmScrobbler = lastfmScrobbler;
  window.librefmScrobbler = librefmScrobbler;

  // Also export the classes for advanced usage
  window.ScrobbleManager = ScrobbleManager;
  window.BaseScrobbler = BaseScrobbler;
  window.ListenBrainzScrobbler = ListenBrainzScrobbler;
  window.LastFmScrobbler = LastFmScrobbler;
  window.LibreFmScrobbler = LibreFmScrobbler;
}

// CommonJS export for Node.js/testing
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    scrobbleManager,
    scrobblers,
    initializeScrobblers,
    getScrobbler,
    listenbrainzScrobbler,
    lastfmScrobbler,
    librefmScrobbler,
    ScrobbleManager,
    BaseScrobbler,
    ListenBrainzScrobbler,
    LastFmScrobbler,
    LibreFmScrobbler,
    formatSubmissionClientVersion,
    MBID_LOOKUP_BUDGET_MS
  };
}
